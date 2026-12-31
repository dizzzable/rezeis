# Sourced once by the PostgreSQL image in a fresh, dedicated cluster.
psql -X --set=ON_ERROR_STOP=1 --username postgres --dbname developer <<'SQL'
BEGIN;
DO $init$
DECLARE pw text := btrim(pg_read_file('/run/secrets/db_app'), E' \r\n');
BEGIN
  IF pw !~ '^[a-zA-Z0-9_=-]{32,128}$' OR pw = btrim(pg_read_file('/run/secrets/db_admin'), E' \r\n') THEN
    RAISE EXCEPTION 'Invalid or reused sidecar password';
  END IF;
  EXECUTE format('CREATE ROLE sidecar LOGIN NOSUPERUSER NOINHERIT NOCREATEDB NOCREATEROLE NOREPLICATION CONNECTION LIMIT 6 PASSWORD %L', pw);
END
$init$;
REVOKE ALL ON DATABASE postgres, template1, developer FROM PUBLIC;
GRANT CONNECT ON DATABASE developer TO sidecar;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
CREATE SCHEMA sidecar AUTHORIZATION sidecar;
ALTER ROLE sidecar SET search_path = pg_catalog, sidecar;
ALTER ROLE sidecar SET timezone = 'UTC';
COMMIT;
SQL
