ALTER TABLE "neix_plugin_hosts" ADD COLUMN "native_workspace" JSONB;
CREATE TABLE "neix_native_plans" (
  "id" TEXT PRIMARY KEY,
  "installation_id" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "owner_id" TEXT NOT NULL,
  "revision" INTEGER NOT NULL,
  "broadcast_id" TEXT,
  "projects" TEXT[] NOT NULL,
  "snapshot" TEXT NOT NULL,
  "preview" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "results" JSONB NOT NULL,
  "schedule" JSONB,
  "due_at" TIMESTAMPTZ(3),
  "run" INTEGER NOT NULL DEFAULT 0,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "native_plans_host_idx" ON "neix_native_plans" ("installation_id","provider","created_at");
CREATE INDEX "native_plans_due_idx" ON "neix_native_plans" ("state","due_at");
CREATE INDEX "native_plans_broadcast_idx" ON "neix_native_plans" ("broadcast_id");
