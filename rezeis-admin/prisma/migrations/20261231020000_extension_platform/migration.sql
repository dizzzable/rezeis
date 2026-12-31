CREATE TABLE "extension_platforms" (
  "installation_id" TEXT PRIMARY KEY REFERENCES "extension_installations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "generation" INTEGER NOT NULL,
  "disabled" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "destinations" TEXT,
  "quota" INTEGER NOT NULL DEFAULT 60 CHECK ("quota" BETWEEN 1 AND 120)
);
CREATE TABLE "extension_calls" (
  "installation_id" TEXT NOT NULL REFERENCES "extension_installations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "generation" INTEGER NOT NULL, "principal" TEXT NOT NULL, "token" TEXT NOT NULL,
  "route" TEXT NOT NULL, "duration" INTEGER NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("installation_id","generation","principal","token")
);
CREATE INDEX "extension_calls_installation_id_principal_created_at_idx" ON "extension_calls" ("installation_id","principal","created_at");
CREATE INDEX "extension_calls_installation_id_created_at_idx" ON "extension_calls" ("installation_id","created_at");
CREATE INDEX "extension_calls_created_at_idx" ON "extension_calls" ("created_at");
CREATE TABLE "extension_deliveries" (
  "id" TEXT PRIMARY KEY,
  "installation_id" TEXT NOT NULL REFERENCES "extension_installations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "generation" INTEGER NOT NULL, "player_id" TEXT NOT NULL, "route" TEXT NOT NULL, "event" TEXT NOT NULL,
  "entry" TEXT NOT NULL, "status" TEXT NOT NULL DEFAULT 'queued', "attempts" INTEGER NOT NULL DEFAULT 0,
  "next_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "extension_deliveries_installation_id_entry_route_key" ON "extension_deliveries" ("installation_id","entry","route");
CREATE INDEX "extension_deliveries_status_next_at_idx" ON "extension_deliveries" ("status","next_at");
CREATE INDEX "extension_deliveries_installation_id_created_at_idx" ON "extension_deliveries" ("installation_id","created_at");
CREATE INDEX "extension_deliveries_created_at_idx" ON "extension_deliveries" ("created_at");
