CREATE TABLE "extension_game_rooms" (
  "installation_id" TEXT NOT NULL,
  "room" INTEGER NOT NULL CHECK ("room" BETWEEN 1 AND 64),
  "generation" INTEGER NOT NULL CHECK ("generation" > 0),
  "version" INTEGER NOT NULL CHECK ("version" > 0),
  "values" INTEGER[] NOT NULL CHECK (
    array_ndims("values") = 1 AND array_lower("values", 1) = 1 AND
    cardinality("values") = 8 AND array_position("values", NULL) IS NULL
  ),
  CONSTRAINT "extension_game_rooms_pkey" PRIMARY KEY ("installation_id", "room"),
  CONSTRAINT "extension_game_rooms_installation_id_fkey" FOREIGN KEY ("installation_id")
    REFERENCES "extension_installations"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
