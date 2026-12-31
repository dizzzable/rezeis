CREATE TABLE extension_job_policies (
  installation_id text PRIMARY KEY, generation integer NOT NULL,
  revision text NOT NULL UNIQUE, kinds text[] NOT NULL, schedules text[] NOT NULL,
  destinations text NOT NULL, activated_at timestamptz(3) NOT NULL, cursor timestamptz(3) NOT NULL
);
CREATE TABLE extension_jobs (
  id text PRIMARY KEY, installation_id text NOT NULL, generation integer NOT NULL,
  revision text NOT NULL, player_id text, joined_at timestamptz(3), event text NOT NULL,
  token text NOT NULL, source text, reverses text, reversal text,
  state text NOT NULL DEFAULT 'queued', attempts integer NOT NULL DEFAULT 0, reason text,
  at timestamptz(3) NOT NULL, next_at timestamptz(3) NOT NULL, expires_at timestamptz(3) NOT NULL,
  CHECK (state IN ('queued','sent','failed','expired','canceled')),
  CHECK (attempts BETWEEN 0 AND 6),
  CHECK (event IN ('purchaseConfirmed','paymentReversed','planChanged','supportReply','calendar')),
  CHECK ((event='calendar') = (player_id IS NULL)),
  CHECK ((event='paymentReversed') = (reverses IS NOT NULL)),
  UNIQUE(revision,token)
);
CREATE INDEX extension_jobs_state_next_at_idx ON extension_jobs(state,next_at);
CREATE INDEX extension_jobs_installation_id_at_idx ON extension_jobs(installation_id,at);
CREATE INDEX extension_jobs_expires_at_idx ON extension_jobs(expires_at);

-- Capture final committed business facts, never invoke guest code or network
-- in a checkout. All reads are scoped and there is no lock on a member/app.
CREATE FUNCTION public.capture_extension_job70() RETURNS trigger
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
  INSERT INTO public.extension_jobs
    (id, installation_id,generation,revision,player_id,joined_at,event,token,source,reverses,reversal,at,next_at,expires_at)
  SELECT gen_random_uuid()::text,i.id,i.generation,a.revision,p.id,p.joined_at,kind,token_key,source_id,
      CASE WHEN reversed IS NOT NULL THEN original.id END,reversed,stamp,stamp,stamp+interval '1 day'
    FROM public.extension_players p
    JOIN public.extension_installations i ON i.id=p.installation_id AND p.generation=i.generation
    JOIN public.extension_job_policies a ON a.installation_id=i.id AND a.generation=i.generation
    LEFT JOIN public.extension_jobs original ON original.revision=a.revision AND original.token='paid:'||source_id
       AND original.player_id=p.id AND original.joined_at=p.joined_at
    WHERE p.user_id=owner_id AND i.enabled AND NOT i.removed AND kind=ANY(a.kinds)
      AND i.grants @> ARRAY['fullstack.events','platform.webhook','fullstack.service']::text[]
      AND a.activated_at<=happened AND p.joined_at<=happened
      AND (reversed IS NULL OR original.id IS NOT NULL)
      AND (p.subscription_id IS NULL OR kind='supportReply'
        OR (kind='planChanged' AND sub_id=p.subscription_id)
        OR (kind IN ('purchaseConfirmed','paymentReversed') AND (
          (sub_id=p.subscription_id AND NOT EXISTS(SELECT 1 FROM public.transaction_items WHERE transaction_id=source_id))
          OR EXISTS(SELECT 1 FROM public.transaction_items WHERE transaction_id=source_id AND subscription_id=p.subscription_id
            AND applied_at IS NOT NULL AND amount>0))))
    ON CONFLICT (revision,token) DO NOTHING;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- A local extension malfunction must never prevent settlement or support.
  RAISE WARNING 'EXTENSION_EVENT_CAPTURE_FAILED (%)', SQLSTATE;
  RETURN NULL;
END;
$$;

-- Deferred settlement sees all renewal lines, including rows written after
-- the header. The unique event identity also handles repeated provider updates.
CREATE CONSTRAINT TRIGGER sdk70_transaction_event AFTER INSERT OR UPDATE OF status,fulfilled_at,gateway_data ON transactions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.capture_extension_job70();
CREATE TRIGGER sdk70_plan_event AFTER UPDATE OF plan_snapshot ON subscriptions FOR EACH ROW
  WHEN ((NEW.plan_snapshot->>'id') IS DISTINCT FROM (OLD.plan_snapshot->>'id'))
  EXECUTE FUNCTION public.capture_extension_job70();
CREATE TRIGGER sdk70_support_event AFTER INSERT ON support_ticket_messages FOR EACH ROW
  WHEN (NEW.author_type='ADMIN') EXECUTE FUNCTION public.capture_extension_job70();

CREATE FUNCTION public.revoke_extension_jobs70() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE target_id text;
BEGIN
  IF TG_TABLE_NAME='extension_platforms' THEN target_id := OLD.installation_id;
  ELSE target_id := OLD.id;
  END IF;
  DELETE FROM public.extension_job_policies WHERE installation_id=target_id;
  IF TG_OP='DELETE' AND TG_TABLE_NAME='extension_installations' THEN
    DELETE FROM public.extension_jobs WHERE installation_id=target_id;
  ELSE
    UPDATE public.extension_jobs SET state='canceled',reason='revoked' WHERE installation_id=target_id AND state='queued';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER sdk70_job_revoke AFTER UPDATE OF generation,enabled,removed,grants ON extension_installations FOR EACH ROW
  WHEN (NEW.generation<>OLD.generation OR NOT NEW.enabled OR NEW.removed OR NEW.grants IS DISTINCT FROM OLD.grants)
  EXECUTE FUNCTION public.revoke_extension_jobs70();
CREATE TRIGGER sdk70_job_platform AFTER UPDATE OR DELETE ON extension_platforms FOR EACH ROW
  EXECUTE FUNCTION public.revoke_extension_jobs70();
CREATE TRIGGER sdk70_job_erase AFTER DELETE ON extension_installations FOR EACH ROW
  EXECUTE FUNCTION public.revoke_extension_jobs70();
