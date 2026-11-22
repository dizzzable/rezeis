-- A plan of two parts: the second part is its own Remnawave profile (own squads and
-- traffic limit) on every subscription of the plan, merged into one link.
ALTER TABLE "plans" ADD COLUMN IF NOT EXISTS "second_part" JSONB;

ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "second_part" JSONB;
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "second_remnawave_id" TEXT;
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "second_config_url" TEXT;
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "merged_link_token" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "subscriptions_merged_link_token_key" ON "subscriptions"("merged_link_token");
