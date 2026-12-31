-- Never reconstruct historical consent from today's membership. Bootstrap
-- only currently active installations and only from this migration onwards.
CREATE TABLE extension_approvals80 (
  revision text PRIMARY KEY, installation_id text NOT NULL, generation int NOT NULL,
  kinds text[] NOT NULL, schedules text[] NOT NULL, destination_hash bytea NOT NULL,
  opened_at timestamptz NOT NULL, closed_at timestamptz
);
CREATE INDEX extension_approvals80_history ON extension_approvals80(installation_id,generation,opened_at DESC);
CREATE TABLE extension_members80 (
  epoch uuid PRIMARY KEY DEFAULT gen_random_uuid(), installation_id text NOT NULL,
  generation int NOT NULL, player_id text NOT NULL, joined_at timestamptz(3) NOT NULL,
  opened_at timestamptz NOT NULL, closed_at timestamptz
);
CREATE UNIQUE INDEX extension_members80_current ON extension_members80(player_id) WHERE closed_at IS NULL;
CREATE INDEX extension_members80_close ON extension_members80(installation_id,generation) WHERE closed_at IS NULL;

-- Only the minimum facts needed to reconstruct a lost queue entry. The
-- payload, ticket, price, URL and credentials never enter the journal.
CREATE TABLE extension_sources80 (
  id text PRIMARY KEY, installation_id text NOT NULL, generation int NOT NULL, revision text NOT NULL,
  epoch uuid NOT NULL, event text NOT NULL, token text NOT NULL, source text NOT NULL,
  reverses text, reversal text, at timestamptz(3) NOT NULL, expires_at timestamptz(3) NOT NULL,
  state text NOT NULL CHECK(state IN ('captured','missing','recovered','denied','expired')),
  UNIQUE(revision,token)
);
CREATE INDEX extension_sources80_pending ON extension_sources80(at,id) WHERE state='missing';
CREATE INDEX extension_sources80_audit ON extension_sources80(installation_id,generation,at);
CREATE INDEX extension_sources80_expiry ON extension_sources80(expires_at);

-- A released lease still counts in the rolling minute. The row contains
-- only a hash of the hostname and opaque local identifiers.
CREATE TABLE extension_delivery_slots80 (
  id uuid PRIMARY KEY, domain bytea NOT NULL, acquired_at timestamptz NOT NULL,
  busy_until timestamptz NOT NULL, released_at timestamptz
);
CREATE INDEX extension_delivery_slots80_domain ON extension_delivery_slots80(domain,acquired_at);
CREATE INDEX extension_delivery_slots80_expiry ON extension_delivery_slots80(acquired_at);

CREATE FUNCTION public.extension_approval80() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP<>'INSERT' THEN
    UPDATE extension_approvals80 SET closed_at=clock_timestamp()
      WHERE revision=OLD.revision AND closed_at IS NULL;
  END IF;
  IF TG_OP<>'DELETE' AND NEW.destinations<>'' AND
      (cardinality(NEW.kinds)>0 OR cardinality(NEW.schedules)>0) THEN
    INSERT INTO extension_approvals80
      (revision,installation_id,generation,kinds,schedules,destination_hash,opened_at)
    VALUES (NEW.revision,NEW.installation_id,NEW.generation,NEW.kinds,NEW.schedules,
      sha256(convert_to(NEW.destinations,'UTF8')),NEW.activated_at)
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER sdk80_policy_history AFTER INSERT OR UPDATE OF generation,revision,kinds,schedules,destinations,activated_at
  OR DELETE ON extension_job_policies FOR EACH ROW EXECUTE FUNCTION public.extension_approval80();

CREATE FUNCTION public.extension_member80() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP<>'INSERT' THEN
    IF TG_OP='UPDATE' AND (OLD.generation,OLD.user_id,OLD.installation_id,OLD.subscription_id,OLD.joined_at)
      IS NOT DISTINCT FROM (NEW.generation,NEW.user_id,NEW.installation_id,NEW.subscription_id,NEW.joined_at)
      THEN RETURN NULL; END IF;
    UPDATE extension_members80 SET closed_at=clock_timestamp()
      WHERE player_id=OLD.id AND closed_at IS NULL;
  END IF;
  IF TG_OP<>'DELETE' AND NEW.generation>0 AND EXISTS(
    SELECT 1 FROM extension_installations i WHERE i.id=NEW.installation_id AND i.enabled AND NOT i.removed
      AND i.generation=NEW.generation AND 'fullstack.events'=ANY(i.grants)
  ) THEN
    INSERT INTO extension_members80(installation_id,generation,player_id,joined_at,opened_at)
    VALUES(NEW.installation_id,NEW.generation,NEW.id,NEW.joined_at,NEW.joined_at);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER sdk80_member_history AFTER INSERT OR UPDATE OF generation,user_id,installation_id,subscription_id,joined_at
  OR DELETE ON extension_players FOR EACH ROW EXECUTE FUNCTION public.extension_member80();

CREATE FUNCTION public.extension_close80() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    DELETE FROM extension_sources80 WHERE installation_id=OLD.id;
    DELETE FROM extension_members80 WHERE installation_id=OLD.id;
    DELETE FROM extension_approvals80 WHERE installation_id=OLD.id;
  ELSE
    UPDATE extension_members80 SET closed_at=clock_timestamp()
      WHERE installation_id=OLD.id AND generation=OLD.generation AND closed_at IS NULL;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER sdk80_member_revoke AFTER UPDATE OF generation,enabled,removed,grants ON extension_installations
  FOR EACH ROW WHEN (NEW.generation<>OLD.generation OR NOT NEW.enabled OR NEW.removed OR NEW.grants IS DISTINCT FROM OLD.grants)
  EXECUTE FUNCTION public.extension_close80();
CREATE TRIGGER sdk80_history_erase AFTER DELETE ON extension_installations
  FOR EACH ROW EXECUTE FUNCTION public.extension_close80();

INSERT INTO extension_approvals80(revision,installation_id,generation,kinds,schedules,destination_hash,opened_at)
SELECT revision,installation_id,generation,kinds,schedules,sha256(convert_to(destinations,'UTF8')),
  greatest(activated_at,clock_timestamp()) FROM extension_job_policies
WHERE destinations<>'' AND (cardinality(kinds)>0 OR cardinality(schedules)>0);
INSERT INTO extension_members80(installation_id,generation,player_id,joined_at,opened_at)
SELECT i.id,i.generation,p.id,p.joined_at,greatest(p.joined_at,clock_timestamp())
FROM extension_players p JOIN extension_installations i ON i.id=p.installation_id AND i.generation=p.generation
WHERE i.enabled AND NOT i.removed AND 'fullstack.events'=ANY(i.grants);

-- If a repeat provider update repairs the queue before our sweep, retain
-- the original journal UUID. This also keeps pre-existing reversal links valid.
CREATE FUNCTION public.extension_repair_identity80() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE original record;
BEGIN
  SELECT s.id,s.at,s.expires_at INTO original FROM extension_sources80 s
  WHERE s.revision=NEW.revision AND s.token=NEW.token AND s.state='missing';
  IF FOUND THEN
    NEW.id:=original.id;
    NEW.at:=original.at;
    NEW.expires_at:=original.expires_at;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER sdk80_identity BEFORE INSERT ON extension_jobs FOR EACH ROW
  WHEN (NEW.event<>'calendar') EXECUTE FUNCTION public.extension_repair_identity80();

-- Independent capture, ordered after sdk70_* on the same business writes.
-- It remains active if the queue trigger is disabled or fails. Recording a
-- missed fact never sends it; revalidation occurs before repair AND delivery.
CREATE FUNCTION public.capture_extension_source80() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  owner_id text;
  sub_id text;
  kind text;
  source_id text;
  token_key text;
  reversed text;
  provider text;
  total numeric;
  stamp timestamptz(3) := clock_timestamp();
  happened timestamptz(3);
  payer record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.extension_job_policies WHERE cardinality(kinds)>0) THEN
    RETURN NULL;
  END IF;
  happened := stamp;
  source_id := NEW.id;
  IF TG_TABLE_NAME = 'transactions' THEN
    SELECT id, user_id, fulfilled_at, amount, gateway_data, status::text AS status, subscription_id
      INTO payer FROM public.transactions WHERE id=NEW.id;
    IF NOT FOUND OR payer.amount<=0 OR payer.fulfilled_at IS NULL THEN RETURN NULL; END IF;
    owner_id := payer.user_id;
    sub_id := payer.subscription_id;
    provider := upper(coalesce(payer.gateway_data->>'providerStatus',''));
    IF payer.gateway_data->>'refundedAmountTotal' ~ '^[0-9]{1,20}([.][0-9]{1,8})?$' THEN
      total := (payer.gateway_data->>'refundedAmountTotal')::numeric;
    END IF;
    IF total > 0 AND total < payer.amount THEN reversed := 'partial';
    ELSIF provider IN ('CHARGEBACK','CHARGEBACKED') THEN reversed := 'chargeback';
    ELSIF payer.status IN ('REFUNDED','CANCELED') OR provider IN ('REVERSED','REFUNDED','REFUNDED_PAYMENT','REFUND_PAID')
      OR nullif(payer.gateway_data->>'refundReversedAt','') IS NOT NULL THEN reversed := 'full';
    ELSIF total > 0 OR payer.gateway_data->>'partialRefundAt' IS NOT NULL OR payer.status<>'COMPLETED'
      OR provider IN ('DISPUTED','PARTIAL_REFUND','PARTIALLY_REFUNDED','REFUND_PROCESS') THEN RETURN NULL;
    END IF;
    IF reversed IS NULL THEN
      kind := 'purchaseConfirmed';
      happened := payer.fulfilled_at;
      token_key := 'paid:'||source_id;
    ELSE
      kind := 'paymentReversed';
      token_key := 'reverse:'||source_id||':'||CASE WHEN reversed='partial' THEN trim_scale(total)::text ELSE 'final' END;
    END IF;
  ELSIF TG_TABLE_NAME = 'subscriptions' THEN
    IF NEW.user_id<>OLD.user_id OR nullif(NEW.plan_snapshot->>'id','') IS NULL OR
       nullif(OLD.plan_snapshot->>'id','') IS NULL OR NEW.plan_snapshot->>'id'=OLD.plan_snapshot->>'id'
      THEN RETURN NULL; END IF;
    owner_id := NEW.user_id;
    sub_id := NEW.id;
    kind := 'planChanged';
    token_key := 'plan:'||NEW.id||':'||pg_current_xact_id()::text;
  ELSIF TG_TABLE_NAME = 'support_ticket_messages' THEN
    IF NEW.author_type <> 'ADMIN' THEN RETURN NULL; END IF;
    SELECT user_id INTO owner_id FROM public.support_tickets WHERE id=NEW.ticket_id AND channel='CABINET';
    IF owner_id IS NULL THEN RETURN NULL; END IF;
    kind := 'supportReply';
    happened := NEW.created_at;
    token_key := 'support:'||NEW.id;
  ELSE RETURN NULL;
  END IF;
  INSERT INTO public.extension_sources80
    (id,installation_id,generation,revision,epoch,event,token,source,reverses,reversal,at,expires_at,state)
  SELECT coalesce(queued.id,gen_random_uuid()::text),i.id,i.generation,a.revision,m.epoch,kind,token_key,source_id,
      CASE WHEN reversed IS NOT NULL THEN coalesce(original.id,prior.id) END,reversed,
      coalesce(queued.at,stamp),coalesce(queued.expires_at,stamp+interval '1 day'),
      CASE WHEN queued.id IS NULL THEN 'missing' ELSE 'captured' END
    FROM public.extension_players p
    JOIN public.extension_installations i ON i.id=p.installation_id AND p.generation=i.generation
    JOIN public.extension_job_policies a ON a.installation_id=i.id AND a.generation=i.generation
    JOIN public.users u ON u.id=p.user_id AND NOT u.is_blocked AND u.anonymized_at IS NULL
    JOIN public.extension_members80 m ON m.player_id=p.id AND m.generation=p.generation
      AND m.installation_id=i.id AND m.joined_at=p.joined_at AND m.opened_at<=happened AND m.closed_at IS NULL
    JOIN public.extension_approvals80 h ON h.revision=a.revision AND h.installation_id=i.id
      AND h.generation=i.generation AND h.opened_at<=happened AND h.closed_at IS NULL AND kind=ANY(h.kinds)
      AND h.destination_hash=sha256(convert_to(a.destinations,'UTF8'))
    LEFT JOIN public.extension_jobs queued ON queued.revision=a.revision AND queued.token=token_key
    LEFT JOIN public.extension_sources80 prior ON prior.revision=a.revision AND prior.token='paid:'||source_id
      AND prior.epoch=m.epoch
    LEFT JOIN public.extension_jobs original ON original.revision=a.revision AND original.token='paid:'||source_id
       AND original.player_id=p.id AND original.joined_at=p.joined_at
    WHERE p.user_id=owner_id AND i.enabled AND NOT i.removed AND kind=ANY(a.kinds)
      AND i.grants @> ARRAY['fullstack.events','platform.webhook','fullstack.service']::text[]
      AND a.activated_at<=happened AND p.joined_at<=happened
      AND NOT EXISTS(SELECT 1 FROM public.settings WHERE id=1 AND access_mode IN ('RESTRICTED','PURCHASE_BLOCKED'))
      AND NOT EXISTS(SELECT 1 FROM public.extension_game_entries g WHERE g.installation_id=i.id AND g.status='manual')
      AND (reversed IS NULL OR original.id IS NOT NULL OR prior.id IS NOT NULL)
      AND (p.subscription_id IS NULL OR kind='supportReply'
        OR (kind='planChanged' AND sub_id=p.subscription_id)
        OR (kind IN ('purchaseConfirmed','paymentReversed') AND (
          (sub_id=p.subscription_id AND NOT EXISTS(SELECT 1 FROM public.transaction_items WHERE transaction_id=source_id))
          OR EXISTS(SELECT 1 FROM public.transaction_items WHERE transaction_id=source_id AND subscription_id=p.subscription_id
            AND applied_at IS NOT NULL AND amount>0))))
    ON CONFLICT (revision,token) DO NOTHING;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'EXTENSION_SOURCE_CAPTURE_FAILED (%)', SQLSTATE;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER sdk80_transaction_source AFTER INSERT OR UPDATE OF status,fulfilled_at,gateway_data ON transactions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.capture_extension_source80();
CREATE TRIGGER sdk80_plan_source AFTER UPDATE OF plan_snapshot ON subscriptions FOR EACH ROW
  WHEN ((NEW.plan_snapshot->>'id') IS DISTINCT FROM (OLD.plan_snapshot->>'id'))
  EXECUTE FUNCTION public.capture_extension_source80();
CREATE TRIGGER sdk80_support_source AFTER INSERT ON support_ticket_messages FOR EACH ROW
  WHEN (NEW.author_type='ADMIN') EXECUTE FUNCTION public.capture_extension_source80();
