-- Only the generation actually live before this rollout may still match the old list.
ALTER TABLE "extension_installations" ADD COLUMN "neix_legacy_generation" INTEGER;
UPDATE "extension_installations" SET "neix_legacy_generation" = "generation"
WHERE "enabled" AND NOT "removed" AND 'ui.cabinet.tabs' = ANY("grants");

CREATE TABLE "neix_tab_access" (
  "project" TEXT NOT NULL,
  "installation_id" TEXT NOT NULL,
  "generation" INTEGER NOT NULL,
  "revision" INTEGER NOT NULL DEFAULT 1,
  "allowed" BOOLEAN NOT NULL DEFAULT false,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "neix_tab_access_pkey" PRIMARY KEY ("project", "installation_id"),
  CONSTRAINT "neix_tab_access_installation_id_fkey" FOREIGN KEY ("installation_id")
    REFERENCES "extension_installations"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "neix_tab_access_installation_id_idx" ON "neix_tab_access"("installation_id");
