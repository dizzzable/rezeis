-- Add-ons address a part of a subscription of two parts (23.11.2026): extra
-- traffic and a traffic reset go to the part the customer chose — the first
-- Remnawave profile or the second.
--
--   subscriptions.second_traffic_limit
--       the second part's EFFECTIVE limit in GB (NULL = unlimited): what its
--       profile is given. `second_part->>'trafficLimit'` stays what the plan
--       issued; this is that plus the add-ons addressed to the second part,
--       or what an operator typed. Backfilled from the issued value.
--   subscriptions.second_remnawave_profile_created_at
--       the second Remnawave profile's own `createdAt`. A MONTH_ROLLING profile
--       is reset on the day of month it was created; a «до сброса» add-on is
--       sold for the second part only when both profiles share that day.
--       NULL = not known yet: the next sync of the subscription stamps it.
--   subscription_traffic_resets.part
--       which part a reset zeroed ('primary' / 'secondary'); NULL on a
--       subscription of one part and on every earlier row.
--   subscription_effective_projections.active_second_traffic_contribution_bytes,
--   subscription_effective_projections.desired_second_traffic_limit_bytes
--       the ledger's sum of the ACTIVE traffic add-ons addressed to the second
--       part, and the limit they make — beside the first part's pair.
--
-- Additive: no existing column changes, and every new one is nullable or has
-- a default, so a panel of the previous version keeps writing these tables.
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "second_traffic_limit" INTEGER;

-- Only a whole positive number of gigabytes is a limit (`readPlanSecondPart`);
-- anything else in the JSON reads as unlimited, which is the column's NULL.
UPDATE "subscriptions"
   SET "second_traffic_limit" = ("second_part"->>'trafficLimit')::integer
 WHERE "second_part" IS NOT NULL
   AND "second_traffic_limit" IS NULL
   AND jsonb_typeof("second_part"->'trafficLimit') = 'number'
   AND ("second_part"->>'trafficLimit') ~ '^[1-9][0-9]{0,8}$';

ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "second_remnawave_profile_created_at" TIMESTAMPTZ(3);

ALTER TABLE "subscription_traffic_resets" ADD COLUMN IF NOT EXISTS "part" TEXT;

ALTER TABLE "subscription_effective_projections"
  ADD COLUMN IF NOT EXISTS "active_second_traffic_contribution_bytes" BIGINT NOT NULL DEFAULT 0;
ALTER TABLE "subscription_effective_projections"
  ADD COLUMN IF NOT EXISTS "desired_second_traffic_limit_bytes" BIGINT;

-- Every Remnawave user event, the importers and the second-profile sweep ask
-- which subscription records a profile as its second; without an index each
-- of them scans the table.
CREATE INDEX IF NOT EXISTS "subscriptions_second_remnawave_id_idx" ON "subscriptions"("second_remnawave_id");
