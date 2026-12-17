ALTER TABLE "contests"
  ADD COLUMN "manual_draw" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "draw_style" TEXT NOT NULL DEFAULT 'WHEEL',
  ADD COLUMN "show_odds" BOOLEAN NOT NULL DEFAULT false,
  ADD CONSTRAINT "contest_draw_style_check" CHECK ("draw_style" IN ('WHEEL', 'DRUM'));
