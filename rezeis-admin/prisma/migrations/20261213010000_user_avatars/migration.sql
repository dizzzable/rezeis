CREATE TABLE "user_avatars" (
  "user_id" TEXT PRIMARY KEY,
  "image" BYTEA,
  "thumbnail" BYTEA,
  "telegram_photo" TEXT,
  "photo_telegram_id" BIGINT,
  CONSTRAINT "user_avatars_user_id_fkey" FOREIGN KEY ("user_id")
    REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
