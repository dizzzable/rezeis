CREATE TABLE "neix_connect_aliases" (
    "project" TEXT NOT NULL,
    "user_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "subscription_id" TEXT NOT NULL,
    "ref" TEXT NOT NULL UNIQUE,
    PRIMARY KEY ("project", "user_id", "subscription_id")
);
CREATE INDEX "neix_connect_aliases_user_id_idx" ON "neix_connect_aliases"("user_id");

CREATE TABLE "neix_connect_consents" (
    "project" TEXT NOT NULL,
    "attempt_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "session_ref" TEXT NOT NULL,
    "subscription_ids" TEXT[] NOT NULL,
    "subscriber_ref" TEXT NOT NULL,
    "subscription_refs" TEXT[] NOT NULL,
    "grants" TEXT[] NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "binding_id" TEXT,
    "generation" BIGINT,
    "scope_version" BIGINT,
    "revoked_at" TIMESTAMPTZ(3),
    PRIMARY KEY ("project", "attempt_id")
);
CREATE INDEX "neix_connect_consents_user_id_idx" ON "neix_connect_consents"("user_id");
