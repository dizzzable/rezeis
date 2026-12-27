-- Keep writes available while indexing long histories. One concurrent build per migration.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "notification_user_history_idx"
ON "user_notification_events" ("user_id", "created_at" DESC, "id" DESC);
