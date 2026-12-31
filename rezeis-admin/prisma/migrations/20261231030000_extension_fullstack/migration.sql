ALTER TABLE "extension_platforms" ADD COLUMN "approval" JSONB;

-- Permit the larger SDK 6 program only in a host-authenticated package
-- index. The old limits still apply to native and legacy formats.
ALTER TABLE "extension_packages"
  DROP CONSTRAINT "extension_packages_archive_check",
  ADD CONSTRAINT "extension_packages_archive_check" CHECK (
    octet_length(archive) BETWEEN 1 AND 18432 OR
    (octet_length(archive) BETWEEN 18433 AND 1048576 AND
      substring(archive from 1 for 15) = decode('525a582f534f555243452f332e300a','hex')) OR
    (octet_length(archive) BETWEEN 18433 AND 3145728 AND
      substring(archive from 1 for 14) = decode('525a582f494e4445582f332e330a','hex'))
  );
