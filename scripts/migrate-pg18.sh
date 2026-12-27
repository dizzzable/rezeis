#!/usr/bin/env bash
# Offline, single-database transfer for the stock Docker volume. No active service is stopped.
set -Eeuo pipefail
umask 077
fail() { printf '%s\n' "$*" >&2; exit 1; }
[[ $# == 4 ]] || fail 'Usage: bash migrate-pg18.sh SOURCE_VOLUME NEW_VOLUME DB_USER DB_NAME'
source_volume=$1
target_volume=$2
role=$3
db=$4
for v in "$source_volume" "$target_volume"; do
  [[ $v =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]+$ ]] || fail 'Invalid Docker volume name'
done
for id in "$role" "$db"; do
  [[ $id =~ ^[a-zA-Z_][a-zA-Z0-9_]{0,62}$ ]] || fail 'Only ordinary PostgreSQL identifiers are supported'
done
[[ "$db" != postgres && "$db" != template* ]] || fail 'A dedicated database is required'
[[ $source_volume != "$target_volume" ]] || fail 'Use a new volume'
old_image=postgres:17-alpine
new_image=postgres:18-alpine
docker image inspect "$old_image" "$new_image" >/dev/null || fail 'Pull both official images first'
docker volume inspect "$source_volume" >/dev/null || fail 'Source volume does not exist'
all_volumes=$(docker volume ls -q)
if grep -Fxq "$target_volume" <<< "$all_volumes"; then fail 'Target already exists. Never reuse a previous transfer'; fi
assert_stopped() {
  local running
  running=$(docker ps -q --filter "volume=$source_volume") || fail 'Cannot check source volume'
  [[ -z "$running" ]] || fail 'Stop all writers and the PostgreSQL 17 container before copying'
}
assert_stopped
backup=$(mktemp -d ./rezeis-upgrade.XXXXXXXX)
prefix="rezeis-offline-${backup##*.}"
prefix=${prefix,,}
old="$prefix-source"
new="$prefix-target"
scratch="$prefix-scratch"
printf 'Private backup directory %s\n' "$backup"
if [[ -t 0 ]]; then
  read -rsp 'Current database password: ' POSTGRES_PASSWORD
  printf '\n'
else
  IFS= read -r POSTGRES_PASSWORD || fail "Could not read database password"
fi
[[ -n $POSTGRES_PASSWORD ]] || fail 'Empty password'
export POSTGRES_PASSWORD
# Clean only containers and the temporary clone created by this invocation.
cleanup() {
  local id
  for id in "${new_id:-}" "${old_id:-}"; do
    [[ -z "$id" ]] || docker rm -fv "$id" >/dev/null || true
  done
  if [[ "${own_scratch:-}" == yes ]]; then docker volume rm "$scratch" >/dev/null || true; fi
}
trap cleanup EXIT
trap 'exit 130' INT TERM
docker volume create --label "rezeis.transfer=$prefix" "$scratch" >/dev/null
check_owner() {
  [[ $(docker volume inspect --format '{{index .Labels "rezeis.transfer"}}' "$1") == "$prefix" ]] || fail 'Volume conflict'
}
check_owner "$scratch"
own_scratch=yes
docker run --rm --network none -v "$source_volume:/source:ro" -v "$scratch:/var/lib/postgresql/data" \
  --entrypoint sh "$old_image" -ec '
    test "$(cat /source/PG_VERSION)" = 17 || { echo "Expected PG17 at volume root" >&2; exit 1; }
    test ! -e /source/postmaster.pid || { echo "PG17 is not shut down cleanly" >&2; exit 1; }
    test -z "$(ls -A /source/pg_tblspc)" || { echo "External tablespaces require manual migration" >&2; exit 1; }
    cp -a /source/. /var/lib/postgresql/data/
  '
assert_stopped
old_id=$(docker run -d --network none --name "$old" -v "$scratch:/var/lib/postgresql/data" "$old_image")
wait_db() {
  local i
  for i in {1..120}; do
    if docker exec "$1" pg_isready -h 127.0.0.1 -U "$role" -d "$db" >/dev/null 2>&1; then return; fi
    sleep 1
  done
  fail "PostgreSQL start failed on $1"
}
wait_db "$old"
query() { docker exec -i "$1" psql -X -U "$role" -d "$db" -v ON_ERROR_STOP=1 -At; }
verify_login() {
  docker exec -e POSTGRES_PASSWORD "$1" sh -ec 'PGPASSWORD="$POSTGRES_PASSWORD" psql -w -X -h 127.0.0.1 -U "$1" -d "$2" -Atc "select 1"' sh "$role" "$db" >/dev/null
}
verify_login "$old"
[[ $(query "$old" <<'SQL'
SELECT count(*) FROM pg_database WHERE NOT datistemplate AND datname NOT IN ('postgres',current_database());
SELECT count(*) FROM pg_roles WHERE rolname !~ '^pg_' AND rolname <> current_user;
SELECT count(*) FROM pg_extension WHERE extname <> 'plpgsql';
SELECT count(*) FROM pg_namespace WHERE nspname NOT IN ('public','information_schema') AND nspname !~ '^pg_';
SELECT count(*) FROM pg_class WHERE relnamespace='public'::regnamespace AND relname='_prisma_migrations';
SQL
) == $'0\n0\n0\n0\n1' ]] || fail 'Non-standard cluster or missing Prisma history. Manual migration required'
inventory() {
  query "$1" <<'SQL'
SELECT format('SELECT %L, count(*) FROM %I.%I', tablename, schemaname, tablename)
FROM pg_tables WHERE schemaname='public' ORDER BY tablename COLLATE "C"
\gexec
SELECT format('SELECT %L, last_value, is_called FROM %I.%I', sequencename, schemaname, sequencename)
FROM pg_sequences WHERE schemaname='public' ORDER BY sequencename COLLATE "C"
\gexec
SELECT migration_name, checksum FROM "_prisma_migrations" ORDER BY migration_name COLLATE "C", id;
SQL
}
inventory "$old" > "$backup/17.txt"
docker exec "$old" pg_dump -Fc -U "$role" -d "$db" > "$backup/database.dump"
docker exec -i "$old" pg_restore --list < "$backup/database.dump" > "$backup/contents.txt"
test -s "$backup/database.dump" && test -s "$backup/17.txt" || fail 'Empty backup'
(cd "$backup" && sha256sum database.dump > SHA256SUMS && sha256sum -c SHA256SUMS)
docker volume create --label "rezeis.transfer=$prefix" "$target_volume" >/dev/null
check_owner "$target_volume"
docker run --rm --network none -v "$target_volume:/var/lib/postgresql" --entrypoint sh "$new_image" -ec '
  test -z "$(ls -A /var/lib/postgresql)"
  touch /var/lib/postgresql/.rezeis-restore'
new_id=$(docker run -d --network none --name "$new" -e POSTGRES_PASSWORD -e "POSTGRES_USER=$role" -e "POSTGRES_DB=$db" \
  -v "$target_volume:/var/lib/postgresql" "$new_image")
wait_db "$new"
verify_login "$new"
unset POSTGRES_PASSWORD
docker exec -i "$new" pg_restore -U "$role" -d "$db" --exit-on-error --single-transaction < "$backup/database.dump"
inventory "$new" > "$backup/18.txt"
cmp "$backup/17.txt" "$backup/18.txt" || fail 'Inventory mismatch'
query "$new" <<< 'ANALYZE;'
docker stop -t 120 "$new" >/dev/null
[[ $(docker inspect -f '{{.State.ExitCode}}' "$new") == 0 ]] || fail 'Database did not stop cleanly'
assert_stopped
docker run --rm --network none -v "$target_volume:/var/lib/postgresql" --entrypoint sh "$new_image" -ec '
  test "$(cat /var/lib/postgresql/18/docker/PG_VERSION)" = 18
  rm /var/lib/postgresql/.rezeis-restore'
printf 'volumes:\n  rezeis-db-data:\n    external: true\n    name: "%s"\n' "$target_volume" > "$backup/pg18.override.yml"
printf 'Verified PG18 volume %s. Source unchanged. No switch made. See docs/install/postgresql-18.md\n' "$target_volume"
