-- The subscriber's own light/dark choice (05.12.2026).
--
-- The cabinet kept it in `localStorage`, keyed by the operator's theme preset:
-- the same account on a second device, or in another browser, fell back to the
-- operator's default. Language already follows the account (`users.language`);
-- this is the same choice for brightness.
--
--   users.theme_mode
--       'light' | 'dark', or NULL for "never chosen" (the cabinet's own
--       per-browser copy stays the only record, exactly as before). The panel
--       writes it through `PATCH /internal/user/theme-mode`, called by the
--       cabinet when the operator's policy allows a choice.
--
-- Additive and nullable: no backfill, and every existing row reads as "never
-- chosen", which is the behaviour these installs have today.

ALTER TABLE "users" ADD COLUMN "theme_mode" TEXT;
