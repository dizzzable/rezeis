-- AlterEnum
ALTER TYPE "PointsLedgerSource" ADD VALUE 'PLUGIN';

-- AlterTable
ALTER TABLE "promocodes" ADD COLUMN     "owner_user_id" TEXT;

-- CreateTable
CREATE TABLE "extension_games" (
    "installation_id" TEXT NOT NULL,
    "generation" INTEGER NOT NULL,
    "policy" JSONB NOT NULL,
    "activated_at" TIMESTAMPTZ(3),

    CONSTRAINT "extension_games_pkey" PRIMARY KEY ("installation_id")
);

-- CreateTable
CREATE TABLE "extension_players" (
    "id" TEXT NOT NULL,
    "installation_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "schema_id" INTEGER NOT NULL,
    "generation" INTEGER NOT NULL,
    "sequence" INTEGER NOT NULL DEFAULT 0,
    "score" INTEGER NOT NULL DEFAULT 0,
    "values" INTEGER[],
    "subscription_id" TEXT,
    "birthday" INTEGER,
    "joined_at" TIMESTAMPTZ(3) NOT NULL,
    "next_check" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_visit" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "extension_players_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "extension_game_entries" (
    "id" TEXT NOT NULL,
    "installation_id" TEXT NOT NULL,
    "generation" INTEGER NOT NULL,
    "player_id" TEXT NOT NULL,
    "principal" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "kind" TEXT,
    "amount" INTEGER NOT NULL DEFAULT 0,
    "cost" INTEGER NOT NULL DEFAULT 0,
    "source_id" TEXT,
    "snapshot" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "extension_game_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "extension_players_user_id_idx" ON "extension_players"("user_id");

-- CreateIndex
CREATE INDEX "extension_players_installation_id_generation_next_check_idx" ON "extension_players"("installation_id", "generation", "next_check");

-- CreateIndex
CREATE INDEX "extension_players_installation_id_schema_id_generation_scor_idx" ON "extension_players"("installation_id", "schema_id", "generation", "score");

-- CreateIndex
CREATE UNIQUE INDEX "extension_players_installation_id_user_id_schema_id_key" ON "extension_players"("installation_id", "user_id", "schema_id");

-- CreateIndex
CREATE INDEX "extension_game_entries_installation_id_created_at_idx" ON "extension_game_entries"("installation_id", "created_at");

-- CreateIndex
CREATE INDEX "extension_game_entries_installation_id_principal_created_at_idx" ON "extension_game_entries"("installation_id", "principal", "created_at");

-- CreateIndex
CREATE INDEX "extension_game_entries_status_source_id_idx" ON "extension_game_entries"("status", "source_id");

-- CreateIndex
CREATE UNIQUE INDEX "extension_game_entries_installation_id_principal_token_key" ON "extension_game_entries"("installation_id", "principal", "token");

-- AddForeignKey
ALTER TABLE "extension_games" ADD CONSTRAINT "extension_games_installation_id_fkey" FOREIGN KEY ("installation_id") REFERENCES "extension_installations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extension_players" ADD CONSTRAINT "extension_players_installation_id_fkey" FOREIGN KEY ("installation_id") REFERENCES "extension_installations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extension_players" ADD CONSTRAINT "extension_players_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "extension_game_entries" ADD CONSTRAINT "extension_game_entries_installation_id_fkey" FOREIGN KEY ("installation_id") REFERENCES "extension_installations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
