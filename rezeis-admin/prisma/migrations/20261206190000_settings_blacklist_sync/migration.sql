-- The remote blocklist sync's own settings.
--
-- Shape `{ enabled?: boolean, url?: string }`, sparse: `{}` means every
-- setting is at its default — the SCHEDULED sync is off and the source is the
-- upstream list. Off by default is the only safe default here: a fresh
-- install must not start refusing strangers because a column exists.
--
-- A constant default on PostgreSQL 11+ is a catalogue change, not a table
-- rewrite, and "settings" is one row. `lock_timeout` bounds the wait for the
-- brief exclusive lock behind a long-running reader of the row. Timed out, the
-- next start replays this file (`is_auto_recoverable_migration` in
-- `docker-entrypoint.sh`), and `IF NOT EXISTS` makes the replay safe.

SET lock_timeout = '5s';

ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "blacklist_sync_settings" JSONB NOT NULL DEFAULT '{}';

-- The bound is a SESSION setting and `prisma migrate deploy` applies every
-- pending file over one connection, so it is taken off again here — after the
-- last statement, so everything this file runs is bounded and nothing after it
-- is. RESET and not `SET lock_timeout = 0`: RESET returns the session to
-- whatever the role or database was configured with, where `= 0` would switch
-- the bound off for every file applied after this one.
RESET lock_timeout;
