CREATE TABLE "extension_installations" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "extension_id" TEXT NOT NULL UNIQUE,
    "publisher" TEXT NOT NULL,
    "generation" INTEGER NOT NULL DEFAULT 1,
    "current_version" TEXT NOT NULL,
    "previous_version" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "removed" BOOLEAN NOT NULL DEFAULT false,
    "grants" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "settings" JSONB,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CHECK (NOT "enabled" OR (NOT "removed" AND cardinality("grants") > 0))
);

CREATE TABLE "extension_packages" (
    "installation_id" TEXT NOT NULL REFERENCES "extension_installations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "version" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "archive" BYTEA NOT NULL CHECK (octet_length("archive") BETWEEN 1 AND 18432),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY ("installation_id", "version")
);

CREATE TABLE "extension_receipts" (
    "actor_id" TEXT NOT NULL,
    "request_id" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "installation_id" TEXT NOT NULL REFERENCES "extension_installations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "generation" INTEGER NOT NULL,
    PRIMARY KEY ("actor_id", "request_id")
);
CREATE INDEX "extension_receipts_installation_id_idx" ON "extension_receipts"("installation_id");
