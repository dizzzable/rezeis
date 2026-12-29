-- SDK 3.3 stores the compact authenticated index where older registries
-- expect a small archive. Legacy and source envelope limits are unchanged.
ALTER TABLE "extension_packages"
  DROP CONSTRAINT "extension_packages_archive_check",
  ADD CONSTRAINT "extension_packages_archive_check" CHECK (
    octet_length("archive") BETWEEN 1 AND 18432 OR (
      octet_length("archive") BETWEEN 18433 AND 1048576 AND (
        substring("archive" FROM 1 FOR 15) = decode('525a582f534f555243452f332e300a', 'hex') OR
        substring("archive" FROM 1 FOR 14) = decode('525a582f494e4445582f332e330a', 'hex')
      )
    )
  );

CREATE TABLE "extension_package_parts" (
  "installation_id" TEXT NOT NULL,
  "version" TEXT NOT NULL,
  "part" INTEGER NOT NULL CHECK ("part" BETWEEN 0 AND 49),
  "data" BYTEA NOT NULL CHECK (octet_length("data") BETWEEN 1 AND 1048576),
  PRIMARY KEY ("installation_id", "version", "part"),
  FOREIGN KEY ("installation_id", "version") REFERENCES "extension_packages" ("installation_id", "version")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "extension_package_limits" (
  "id" INTEGER PRIMARY KEY CHECK ("id" = 1),
  "revision" INTEGER NOT NULL CHECK ("revision" > 0),
  "fix" INTEGER NOT NULL CHECK ("fix" BETWEEN 1024 AND 262144),
  "theme" INTEGER NOT NULL CHECK ("theme" BETWEEN 1024 AND 10485760),
  "page" INTEGER NOT NULL CHECK ("page" BETWEEN 1024 AND 20971520),
  "game" INTEGER NOT NULL CHECK ("game" BETWEEN 1024 AND 52428800),
  "module" INTEGER NOT NULL CHECK ("module" BETWEEN 1024 AND 52428800)
);
INSERT INTO "extension_package_limits" ("id", "revision", "fix", "theme", "page", "game", "module")
VALUES (1, 1, 262144, 10485760, 20971520, 52428800, 52428800);
