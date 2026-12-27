CREATE TABLE "branding_revisions" (
    "id" SERIAL PRIMARY KEY,
    "snapshot" JSONB NOT NULL,
    "fields" TEXT[] NOT NULL,
    "byte_size" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
