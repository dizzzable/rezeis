ALTER TABLE "neix_plugin_hosts" ADD COLUMN "native_settings" JSONB;
CREATE TABLE "neix_native_dispatches" (
  "request_id" TEXT PRIMARY KEY,
  "installation_id" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "project" TEXT NOT NULL,
  "domain" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "revision" INTEGER NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "preview" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "count" INTEGER NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "neix_native_scope_source_key" UNIQUE ("installation_id","provider","project","domain","source")
);
CREATE INDEX "neix_native_dispatches_project_source_idx" ON "neix_native_dispatches" ("project","source");
