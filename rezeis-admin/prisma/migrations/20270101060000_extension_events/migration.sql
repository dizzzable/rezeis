-- A new approval is always required on generation or destination changes.
CREATE TABLE extension_event_policy90 (
  installation_id text PRIMARY KEY REFERENCES extension_installations(id) ON DELETE CASCADE,
  revision text NOT NULL UNIQUE, generation int NOT NULL, decision text NOT NULL,
  group_name text, parallel int NOT NULL CHECK(parallel BETWEEN 1 AND 2),
  rate int NOT NULL CHECK(rate BETWEEN 1 AND 30), receipts boolean NOT NULL
);
CREATE TABLE extension_event_domains90 (
  revision text NOT NULL REFERENCES extension_event_policy90(revision) ON DELETE CASCADE,
  domain bytea NOT NULL, PRIMARY KEY(revision,domain)
);
CREATE INDEX extension_event_domains90_domain ON extension_event_domains90(domain);
ALTER TABLE extension_delivery_slots80 ADD COLUMN approved_group text;
CREATE INDEX extension_delivery_group90_budget ON extension_delivery_slots80(approved_group,acquired_at)
  WHERE approved_group IS NOT NULL;
CREATE TABLE extension_event_trace90 (
  seq bigserial PRIMARY KEY, installation_id text NOT NULL, generation int NOT NULL,
  event_id text NOT NULL, phase text NOT NULL, attempt int NOT NULL, reason text,
  at timestamptz(3) NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX extension_trace90_event ON extension_event_trace90(installation_id,generation,event_id,seq);
CREATE INDEX extension_trace90_time ON extension_event_trace90(at);
CREATE TABLE extension_event_receipts90 (
  id text PRIMARY KEY, installation_id text NOT NULL REFERENCES extension_installations(id) ON DELETE CASCADE,
  event_id text NOT NULL, outcome text NOT NULL CHECK(outcome IN ('received','absent')),
  at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE INDEX extension_receipts90_time ON extension_event_receipts90(at);
CREATE FUNCTION public.close_event_policy90() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  DELETE FROM extension_event_policy90 WHERE revision=OLD.revision;
  RETURN NULL;
END;
$$;
CREATE TRIGGER sdk90_revoke_event_policy AFTER DELETE OR UPDATE OF generation,revision,kinds,schedules,destinations
  ON extension_job_policies FOR EACH ROW EXECUTE FUNCTION public.close_event_policy90();

CREATE FUNCTION public.log_event90() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  INSERT INTO extension_event_trace90(installation_id,generation,event_id,phase,attempt,reason)
    VALUES(NEW.installation_id,NEW.generation,NEW.id,
      CASE WHEN NEW.state='queued' AND NEW.reason='awaiting-receipt' THEN 'dispatch'
           WHEN NEW.state='queued' AND NEW.attempts>0 AND NEW.reason IS NULL THEN 'lease'
           ELSE NEW.state END,NEW.attempts,NEW.reason);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'EXTENSION_TRACE_FAILED (%)', SQLSTATE;
  RETURN NULL;
END;
$$;
CREATE TRIGGER sdk90_event_trace AFTER INSERT OR UPDATE OF attempts,state,reason
  ON extension_jobs FOR EACH ROW EXECUTE FUNCTION public.log_event90();
