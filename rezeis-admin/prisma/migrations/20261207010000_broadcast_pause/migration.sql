-- Pause / resume of a running broadcast (completeness D4, 07.12.2026).
--
-- A broadcast in PROCESSING could only be cancelled: there was no way to stop
-- it for a moment (a wrong link noticed half-way, a relay misbehaving) and go
-- on later. paused_at marks the pause: while it is set the worker takes no new
-- batch (the one in flight finishes), the reconciler leaves the broadcast
-- alone, and resume clears it and hands every recipient still PENDING to a
-- fresh start job.
--
-- A column and not a new BroadcastStatus value: the status stays PROCESSING,
-- so every place that already reads "running" (cancel, finalise, the list's
-- live counts) keeps working, and a paused broadcast is still cancellable.
-- Nullable, no default: every existing broadcast reads as not paused.

ALTER TABLE "broadcasts" ADD COLUMN IF NOT EXISTS "paused_at" TIMESTAMPTZ(3);
