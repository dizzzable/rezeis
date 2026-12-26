CREATE TABLE "neix_plugin_hosts" (
  "installation_id" TEXT PRIMARY KEY REFERENCES "extension_installations"("id") ON DELETE RESTRICT,
  "owner_id" TEXT NOT NULL,
  "revision" INTEGER NOT NULL DEFAULT 1,
  "provider_id" TEXT,
  "project" TEXT,
  "vault" TEXT,
  "challenge" TEXT,
  "challenge_until" TIMESTAMPTZ(3),
  "paused" BOOLEAN NOT NULL DEFAULT false,
  "imported" BOOLEAN NOT NULL DEFAULT false
);
