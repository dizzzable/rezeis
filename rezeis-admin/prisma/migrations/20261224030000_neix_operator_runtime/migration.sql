-- AlterTable
ALTER TABLE "neix_connect_consents" ADD COLUMN     "revoke_pending" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "neix_connect_settings" (
    "project" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "reminders" BOOLEAN NOT NULL DEFAULT false,
    "renewals" BOOLEAN NOT NULL DEFAULT false,
    "support_url" TEXT,
    "lead_hours" INTEGER NOT NULL DEFAULT 72,
    "interval_seconds" INTEGER NOT NULL DEFAULT 60,
    "retention_days" INTEGER NOT NULL DEFAULT 30,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "owner" TEXT,
    "lease_until" TIMESTAMPTZ(3),
    "next_run_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_run_at" TIMESTAMPTZ(3),
    "last_cleanup_at" TIMESTAMPTZ(3),
    "last_failed" BOOLEAN NOT NULL DEFAULT false,
    "user_cursor" TEXT,
    "attempt_cursor" TEXT,

    CONSTRAINT "neix_connect_settings_pkey" PRIMARY KEY ("project")
);

-- CreateIndex
CREATE INDEX "neix_connect_consents_project_user_id_idx" ON "neix_connect_consents"("project", "user_id");

-- CreateIndex
CREATE INDEX "neix_connect_consents_project_revoked_at_idx" ON "neix_connect_consents"("project", "revoked_at");

