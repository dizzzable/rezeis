ALTER TABLE "neix_connect_aliases"
  ADD COLUMN "rotation" TEXT, ADD COLUMN "link_hash" TEXT,
  ADD COLUMN "approved_by" TEXT, ADD COLUMN "approved_scope" BIGINT,
  ADD COLUMN "approved_until" TIMESTAMPTZ(3);
ALTER TABLE "neix_connect_consents"
  ADD COLUMN "device_id" TEXT NOT NULL DEFAULT gen_random_uuid()::text,
  ADD COLUMN "device_label" TEXT, ADD COLUMN "feed_ref" TEXT,
  ADD COLUMN "channels" TEXT[] NOT NULL DEFAULT ARRAY['renewal']::TEXT[];
ALTER TABLE "neix_connect_consents" ALTER COLUMN "device_id" DROP DEFAULT;
CREATE UNIQUE INDEX "neix_connect_consents_device_id_key" ON "neix_connect_consents" ("device_id");
ALTER TABLE "neix_connect_sessions" ADD COLUMN "full_cabinet" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "neix_connect_events" ADD COLUMN "stream" TEXT NOT NULL DEFAULT 'renewal', ADD COLUMN "envelope" JSONB;
CREATE UNIQUE INDEX "neix_stream_revision" ON "neix_connect_events" ("project","subscription_ref","stream","revision");
CREATE UNIQUE INDEX "neix_feed_delivery" ON "neix_connect_events" ("project","notification_id","subscription_ref");
DROP INDEX "neix_connect_events_project_subscription_ref_revision_key";
