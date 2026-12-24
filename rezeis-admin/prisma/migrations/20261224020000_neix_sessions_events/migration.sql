-- CreateTable
CREATE TABLE "neix_connect_sessions" (
    "token_hash" TEXT NOT NULL,
    "project" TEXT NOT NULL,
    "attempt_id" TEXT NOT NULL,
    "subscription_ref" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "neix_connect_sessions_pkey" PRIMARY KEY ("token_hash")
);

-- CreateTable
CREATE TABLE "neix_connect_events" (
    "project" TEXT NOT NULL,
    "event_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "subscriber_ref" TEXT NOT NULL,
    "subscription_ref" TEXT NOT NULL,
    "period_ref" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "operation" TEXT NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "published_at" TIMESTAMPTZ(3),
    "read_synced_at" TIMESTAMPTZ(3),
    "notification_id" TEXT,

    CONSTRAINT "neix_connect_events_pkey" PRIMARY KEY ("project","event_id")
);

-- CreateTable
CREATE TABLE "neix_connect_deliveries" (
    "project" TEXT NOT NULL,
    "delivery_id" TEXT NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "neix_connect_deliveries_pkey" PRIMARY KEY ("project","delivery_id")
);

-- CreateTable
CREATE TABLE "neix_connect_cursors" (
    "project" TEXT NOT NULL,
    "cursor" TEXT NOT NULL,

    CONSTRAINT "neix_connect_cursors_pkey" PRIMARY KEY ("project")
);

-- CreateIndex
CREATE INDEX "neix_connect_sessions_project_attempt_id_idx" ON "neix_connect_sessions"("project", "attempt_id");

-- CreateIndex
CREATE INDEX "neix_connect_sessions_expires_at_idx" ON "neix_connect_sessions"("expires_at");

-- CreateIndex
CREATE INDEX "neix_connect_events_project_published_at_idx" ON "neix_connect_events"("project", "published_at");

-- CreateIndex
CREATE INDEX "neix_connect_events_notification_id_idx" ON "neix_connect_events"("notification_id");

-- CreateIndex
CREATE INDEX "neix_connect_events_user_id_idx" ON "neix_connect_events"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "neix_connect_events_project_subscription_ref_revision_key" ON "neix_connect_events"("project", "subscription_ref", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "neix_connect_events_project_subscription_ref_period_ref_ope_key" ON "neix_connect_events"("project", "subscription_ref", "period_ref", "operation");

-- CreateIndex
CREATE INDEX "neix_connect_consents_project_binding_id_generation_idx" ON "neix_connect_consents"("project", "binding_id", "generation");

-- AddForeignKey
ALTER TABLE "neix_connect_sessions" ADD CONSTRAINT "neix_connect_sessions_project_attempt_id_fkey" FOREIGN KEY ("project", "attempt_id") REFERENCES "neix_connect_consents"("project", "attempt_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "neix_connect_events" ADD CONSTRAINT "neix_connect_events_notification_id_fkey" FOREIGN KEY ("notification_id") REFERENCES "user_notification_events"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "neix_connect_events" ADD CONSTRAINT "neix_connect_events_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

