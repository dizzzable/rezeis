CREATE TABLE "extension_progress" (
  "installation_id" TEXT NOT NULL REFERENCES "extension_installations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "user_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "version" TEXT NOT NULL,
  "answers" INTEGER[] NOT NULL,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  PRIMARY KEY ("installation_id", "version", "user_id")
);
CREATE INDEX "extension_progress_user_id_idx" ON "extension_progress"("user_id");
