-- The email leg's own counters on a broadcast (05.12.2026).
--
-- «Отправлено» in a broadcast was the Telegram side only: a recipient handed to
-- SMTP was counted nowhere, so an operator could not tell fifty letters sent
-- from zero — and a broadcast with SMTP switched off completed looking exactly
-- like one whose letters had gone out. Worse, the one tally that did exist was
-- incremented when the mail QUEUE took the job, which is not the same claim as
-- "the letter went out". These columns keep the pair on the broadcast itself.
--
--   broadcasts.email_attempted — addresses the email leg was called for,
--                                written per delivery batch.
--   broadcasts.email_sent      — of those, the letters SMTP ACCEPTED, written
--                                one at a time by the mail worker, which is the
--                                only place that outcome is known.
--
-- Why not derive them from message rows: an email attempt leaves no
-- per-recipient state behind — the row records the Telegram outcome only.
--
-- Additive and NOT NULL DEFAULT 0: every broadcast that existed before this
-- column reads as "no letters counted", which is what the panel showed anyway.

ALTER TABLE "broadcasts" ADD COLUMN IF NOT EXISTS "email_attempted" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "broadcasts" ADD COLUMN IF NOT EXISTS "email_sent" INTEGER NOT NULL DEFAULT 0;
