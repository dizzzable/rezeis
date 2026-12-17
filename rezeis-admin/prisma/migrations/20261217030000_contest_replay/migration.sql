ALTER TABLE "contests"
  ADD COLUMN "replay_options" JSONB,
  ADD COLUMN "replay_frames" JSONB;

CREATE TABLE "contest_replay_views" (
  "contest_id" TEXT NOT NULL REFERENCES "contests"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "user_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "viewed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("contest_id", "user_id")
);
CREATE INDEX "contest_replay_views_user_id_idx" ON "contest_replay_views" ("user_id");
