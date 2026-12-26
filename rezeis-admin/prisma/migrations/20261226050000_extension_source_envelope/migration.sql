-- Preserve the regular RZX bound. Only the SDK 3 source envelope has a larger budget.
-- This is a storage guard. The registry separately requires exact offline approval.
ALTER TABLE "extension_packages"
  DROP CONSTRAINT "extension_packages_archive_check",
  ADD CONSTRAINT "extension_packages_archive_check" CHECK (
    octet_length("archive") BETWEEN 1 AND 18432 OR (
      octet_length("archive") BETWEEN 18433 AND 1048576 AND
      substring("archive" FROM 1 FOR 15) = decode('525a582f534f555243452f332e300a', 'hex')
    )
  );
