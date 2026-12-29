ALTER TABLE "extension_package_limits" ADD COLUMN "wasm" JSONB;

CREATE TABLE "extension_wasm_usage" (
    "installation_id" TEXT PRIMARY KEY REFERENCES "extension_installations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "generation" INTEGER NOT NULL,
    "calls" DOUBLE PRECISION NOT NULL,
    "errors" DOUBLE PRECISION NOT NULL,
    "peak_pages" INTEGER NOT NULL,
    "cpu_ms" DOUBLE PRECISION NOT NULL,
    "violations" TIMESTAMPTZ(3)[] NOT NULL CHECK (cardinality("violations") <= 20),
    "auto_disabled" BOOLEAN NOT NULL,
    "last_reason" TEXT,
    "last_at" TIMESTAMPTZ(3) NOT NULL
);
