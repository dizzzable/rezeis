-- Each installation and participant has an independent, opaque revision.
-- The active installation row is the serialization lock for all writes.
CREATE TABLE "extension_revisions90" (
  "installation_id" TEXT NOT NULL REFERENCES "extension_installations"("id") ON DELETE CASCADE,
  "generation" INTEGER NOT NULL CHECK ("generation" > 0),
  "membership" TEXT NOT NULL,
  "scope" TEXT NOT NULL CHECK ("scope" ~ '^[0-9a-f]{64}$'),
  "revision" UUID NOT NULL,
  PRIMARY KEY ("installation_id","scope")
);

CREATE FUNCTION rzx90_forget_revisions() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM public.extension_revisions90 WHERE installation_id = NEW.id;
  RETURN NEW;
END $$;

CREATE TRIGGER rzx90_changed_generation
  AFTER UPDATE OF generation ON "extension_installations"
  FOR EACH ROW WHEN (OLD.generation IS DISTINCT FROM NEW.generation)
  EXECUTE FUNCTION rzx90_forget_revisions();
