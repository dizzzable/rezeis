-- Panel-wide admin authentication policy (06.12.2026).
--
-- The 2FA flag it holds is per-admin today (`admin_users.totp_enabled`), so a
-- panel with money surfaces could run with no second factor for any length of
-- time. `require_two_factor = true` makes a second factor mandatory for every
-- admin account: sign-in still succeeds, but the API refuses everything except
-- the 2FA self-service routes until the account has enrolled one.
--
-- Singleton by construction (`id = 1`), so no backfill is needed: an install
-- that never touches the toggle reads `false` and behaves exactly as before.

CREATE TABLE "admin_security_policy" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "require_two_factor" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "admin_security_policy_pkey" PRIMARY KEY ("id")
);
