-- Resumable restore staging is expendable. Exclude it from WAL/replication.
CREATE UNLOGGED TABLE extension_transfers80 (
  token text PRIMARY KEY, owner_hash text NOT NULL UNIQUE,
  installation_id text NOT NULL UNIQUE REFERENCES extension_installations(id) ON DELETE CASCADE,
  generation int NOT NULL,
  total int NOT NULL CHECK (total BETWEEN 44 AND 314572800),
  position_bytes int NOT NULL DEFAULT 0 CHECK (position_bytes BETWEEN 0 AND total),
  fingerprint text NOT NULL, expires_at timestamptz NOT NULL
);
CREATE UNLOGGED TABLE extension_chunks80 (
  token text REFERENCES extension_transfers80(token) ON DELETE CASCADE,
  start_byte int NOT NULL CHECK (start_byte >= 0),
  payload bytea NOT NULL CHECK (octet_length(payload) BETWEEN 29 AND 524316),
  PRIMARY KEY (token, start_byte)
);

CREATE TABLE extension_submissions80 (
  request_id text PRIMARY KEY, installation_id text NOT NULL REFERENCES extension_installations(id) ON DELETE CASCADE,
  generation int NOT NULL, player_id text NOT NULL REFERENCES extension_players(id) ON DELETE CASCADE,
  form_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  state text NOT NULL CHECK (state IN ('pending','accepted','declined','withdrawn')),
  delivery text NOT NULL CHECK (delivery IN ('local','unconfirmed','delivered')),
  payload bytea CHECK (octet_length(payload) <= 65536)
);
CREATE INDEX submissions_owner80 ON extension_submissions80(player_id, generation, created_at DESC);
CREATE INDEX submissions_queue80 ON extension_submissions80(installation_id, generation, created_at DESC);
CREATE UNIQUE INDEX submissions_pending80 ON extension_submissions80(player_id, generation, form_id) WHERE state='pending';
