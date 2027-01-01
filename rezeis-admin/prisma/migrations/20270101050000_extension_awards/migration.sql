-- No previous tournament is opted in by this migration.
CREATE TABLE extension_seasons90 (
  installation_id text NOT NULL REFERENCES extension_installations(id) ON DELETE CASCADE,
  generation int NOT NULL, season int NOT NULL CHECK(season>=0),
  revision text NOT NULL UNIQUE,
  mode text NOT NULL CHECK(mode IN ('managed','closed','automatic')),
  stock int NOT NULL CHECK(stock BETWEEN 1 AND 10),
  budget int NOT NULL CHECK(budget BETWEEN 1 AND 3650),
  threshold bigint NOT NULL CHECK(threshold BETWEEN 1 AND 90000000000),
  ranking jsonb NOT NULL DEFAULT '[]'::jsonb,
  ends_at timestamptz(3) NOT NULL,
  PRIMARY KEY (installation_id,generation,season)
);
CREATE TABLE extension_prizes90 (
  installation_id text NOT NULL, generation int NOT NULL, season int NOT NULL,
  place int NOT NULL CHECK(place BETWEEN 1 AND 10),
  player_id text NOT NULL, joined_at timestamptz(3) NOT NULL,
  points bigint NOT NULL CHECK(points BETWEEN 1 AND 90000000000),
  days int NOT NULL CHECK(days BETWEEN 1 AND 365), entry_id text UNIQUE,
  state text NOT NULL CHECK(state IN ('held','issued','reversed','manual','settled')),
  CHECK((entry_id IS NULL)=(state='held')),
  PRIMARY KEY (installation_id,generation,season,place),
  UNIQUE (installation_id,generation,season,player_id),
  FOREIGN KEY(installation_id,generation,season)
    REFERENCES extension_seasons90(installation_id,generation,season) ON DELETE CASCADE
);
CREATE TABLE extension_award_ops90 (
  request_id text PRIMARY KEY, actor text NOT NULL, fingerprint text NOT NULL,
  installation_id text NOT NULL REFERENCES extension_installations(id) ON DELETE CASCADE,
  generation int NOT NULL, season int NOT NULL, action text NOT NULL, place int,
  outcome text NOT NULL, at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE INDEX extension_award_ops90_history ON extension_award_ops90(installation_id,generation,at DESC);

-- Withdrawal only releases unissued reservations. Preserve actual receipts
-- so compensation for a confirmed refund still works after an upgrade.
CREATE FUNCTION public.release_prizes90() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  DELETE FROM extension_prizes90 WHERE installation_id=OLD.id AND generation=OLD.generation AND state='held';
  UPDATE extension_seasons90 SET mode='closed',revision=gen_random_uuid()::text
    WHERE installation_id=OLD.id AND generation=OLD.generation AND mode='managed';
  RETURN NULL;
END;
$$;
CREATE TRIGGER sdk90_prize_revoke AFTER UPDATE OF generation,enabled,removed,grants ON extension_installations
  FOR EACH ROW WHEN(NEW.generation<>OLD.generation OR NOT NEW.enabled OR NEW.removed OR NEW.grants IS DISTINCT FROM OLD.grants)
  EXECUTE FUNCTION public.release_prizes90();

CREATE FUNCTION public.sync_prize90() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  UPDATE extension_prizes90 SET state=CASE WHEN NEW.status='resolved' THEN 'settled' ELSE NEW.status END
    WHERE entry_id=NEW.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER sdk90_prize_compensation AFTER UPDATE OF status ON extension_game_entries
  FOR EACH ROW WHEN(NEW.status IN ('reversed','manual','resolved') AND NEW.token LIKE 'studio:prize:%')
  EXECUTE FUNCTION public.sync_prize90();
