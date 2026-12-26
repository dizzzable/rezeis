CREATE TABLE "neix_native_signals" (
  "installation_id" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "batch" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("installation_id","source")
);
CREATE INDEX "neix_native_signals_batch_idx" ON "neix_native_signals" ("batch");
CREATE INDEX "neix_native_signals_created_at_idx" ON "neix_native_signals" ("created_at");
