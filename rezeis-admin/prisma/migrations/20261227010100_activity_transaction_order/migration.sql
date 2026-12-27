-- Keep writes available while indexing long histories. One concurrent build per migration.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "transaction_user_history_idx"
ON "transactions" ("user_id", "created_at" DESC, "id" DESC);
