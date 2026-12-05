-- Drop `MARKDOWN` from `BotFlowParseMode`: the bot never rendered it.
--
-- A screen saved as MARKDOWN was sent as plain text (`dynamic-screen.ts` read
-- only `parseMode === 'html'`), so the operator picked a mode the customer never
-- saw. The editor stopped offering it; this removes it from the storage type
-- too. Existing rows become PLAIN, which is exactly how they were rendered.
--
-- PostgreSQL cannot drop a value from an enum, so the type is recreated. The
-- default is dropped first (it would hold the old type), and the column is cast
-- through text after the MARKDOWN rows are gone.
-- Not applied by the agent that wrote it (completeness `cabinet-bot` B2).

UPDATE "bot_flow_screens" SET "parse_mode" = 'PLAIN' WHERE "parse_mode" = 'MARKDOWN';

ALTER TABLE "bot_flow_screens" ALTER COLUMN "parse_mode" DROP DEFAULT;

ALTER TYPE "BotFlowParseMode" RENAME TO "BotFlowParseMode_old";
CREATE TYPE "BotFlowParseMode" AS ENUM ('HTML', 'PLAIN');

ALTER TABLE "bot_flow_screens"
  ALTER COLUMN "parse_mode" TYPE "BotFlowParseMode"
  USING ("parse_mode"::text::"BotFlowParseMode");

ALTER TABLE "bot_flow_screens" ALTER COLUMN "parse_mode" SET DEFAULT 'HTML';

DROP TYPE "BotFlowParseMode_old";
