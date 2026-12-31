CREATE TABLE "extension_favorites" (
  "user_id" TEXT NOT NULL,
  "installation_id" TEXT NOT NULL,
  "generation" INTEGER NOT NULL CHECK ("generation" > 0),
  CONSTRAINT "extension_favorites_pkey" PRIMARY KEY ("user_id", "installation_id"),
  CONSTRAINT "extension_favorites_user_id_fkey" FOREIGN KEY ("user_id")
    REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "extension_favorites_installation_id_fkey" FOREIGN KEY ("installation_id")
    REFERENCES "extension_installations"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "extension_favorites_installation_id_generation_idx"
  ON "extension_favorites"("installation_id", "generation");
