-- Keep the existing unique pending slot during a correction.
ALTER TABLE extension_submissions80
  ADD COLUMN reviewer_id text REFERENCES admin_users(id) ON DELETE SET NULL,
  ADD COLUMN clarification text,
  ADD COLUMN replaces text,
  ADD COLUMN receipt_digest bytea;
CREATE INDEX extension_workflow90_inbox
  ON extension_submissions80 (installation_id, generation, form_id, state, created_at DESC);
