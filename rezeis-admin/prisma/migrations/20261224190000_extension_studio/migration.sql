CREATE TABLE "extension_states" (
  "installation_id" TEXT NOT NULL REFERENCES "extension_installations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "version" TEXT NOT NULL,
  "principal" TEXT NOT NULL,
  "admin_id" TEXT REFERENCES "admin_users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "user_id" TEXT REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "sequence" INTEGER NOT NULL CHECK ("sequence" >= 0),
  "values" INTEGER[] NOT NULL CHECK (cardinality("values") BETWEEN 1 AND 16),
  PRIMARY KEY ("installation_id","version","principal"),
  CHECK (num_nonnulls("admin_id","user_id") = 1 AND "principal" = CASE WHEN "admin_id" IS NULL THEN 'cabinet:' || "user_id" ELSE 'admin:' || "admin_id" END)
);
CREATE INDEX "extension_states_user_id_idx" ON "extension_states"("user_id");
CREATE INDEX "extension_states_admin_id_idx" ON "extension_states"("admin_id");
