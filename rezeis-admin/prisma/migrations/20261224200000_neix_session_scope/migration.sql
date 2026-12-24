-- Zero invalidates pre-upgrade tokens without extending their five-minute lifetime.
ALTER TABLE "neix_connect_sessions" ADD COLUMN "scope_version" BIGINT NOT NULL DEFAULT 0;
