import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { promises as fsp } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { BackupService } from '../src/modules/backup/services/backup.service';

/**
 * The one backup property no double can prove: a real `pg_dump` is restored by
 * a real `psql` and the rows come back.
 *
 * Every backup specification in this repository replaces `pg_dump`/`psql` with
 * doubles (`backup-dump-output-failure.spec.ts`, `backup-restore-exit-status.spec.ts`
 * and the rest), and the PostgreSQL job's list had no backup spec at all — so
 * the pipeline's own claim, "these bytes can be fed back into PostgreSQL", was
 * never exercised. This spec dumps a scratch database with the same arguments
 * the service uses, deletes the row, restores the archive through
 * `BackupService.runRestore` and reads the row back.
 *
 * Skipped unless `TEST_DATABASE_URL` is set (the CI `postgres-concurrency` job
 * sets it, matching every other `*-postgres.spec.ts`) AND `pg_dump`/`psql` are
 * on PATH with a version the server accepts. The role in that URL must be
 * allowed to `CREATE DATABASE` — the CI service user is the cluster superuser.
 *
 * A SCRATCH database, not the job's own: `runDump` uses `pg_dump --clean`, so a
 * restore into the shared database would drop and recreate every table while
 * the other specs of the same job were using it.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const TOOLS_AVAILABLE = hasBinary('pg_dump') && hasBinary('psql');
const SKIP_REASON: string | false =
  TEST_DATABASE_URL === undefined
    ? 'TEST_DATABASE_URL is not set'
    : !TOOLS_AVAILABLE
      ? 'pg_dump/psql are not on PATH'
      : false;

const SCRATCH_DATABASE = `w2_backup_live_${process.pid}_${Date.now()}`;

describe(
  'BackupService live pg_dump → psql round trip',
  { skip: SKIP_REASON },
  () => {
    let workDirectory = '';
    let previousBackupLocation: string | undefined;
    let previousCryptKey: string | undefined;
    let target: DatabaseTarget;

    before(async () => {
      // The service dumps and restores the database it is configured with, so it
      // must be configured with the SCRATCH one: pointed at the job's own
      // database it dumped (and `--clean`-restored over) every table the other
      // specs use, and the scratch probe row was never in the archive.
      target = { ...parseDatabaseUrl(TEST_DATABASE_URL ?? ''), name: SCRATCH_DATABASE };
      // `runDump` signs the archive with `REZEIS_CRYPT_KEY` and `runRestore`
      // verifies that signature before piping a byte to psql. Without a key the
      // archive is foreign and the restore is refused — which is the correct
      // production behaviour, and it is what the restore-admission specs pin.
      previousCryptKey = process.env.REZEIS_CRYPT_KEY;
      process.env.REZEIS_CRYPT_KEY = 'w2-backup-live-spec-key-0123456789abcdef';
      previousBackupLocation = process.env.BACKUP_LOCATION;
      workDirectory = await fsp.mkdtemp(path.join(os.tmpdir(), 'rezeis-backup-live-'));
      process.env.BACKUP_LOCATION = workDirectory;

      // CREATE DATABASE cannot run inside a transaction block, hence no
      // `--single-transaction` in this helper.
      runPsql(TEST_DATABASE_URL ?? '', `CREATE DATABASE "${SCRATCH_DATABASE}"`);
      runPsql(
        scratchUrl(),
        `CREATE TABLE w2_probe_rows (id integer PRIMARY KEY, label text NOT NULL);
         INSERT INTO w2_probe_rows VALUES (1, 'keep-me');`,
      );
    });

    after(async () => {
      await fsp.rm(workDirectory, { recursive: true, force: true }).catch((): void => undefined);
      if (TEST_DATABASE_URL !== undefined && TOOLS_AVAILABLE) {
        // FORCE (PostgreSQL 13+) closes the probe's lingering connections.
        runPsqlQuietly(TEST_DATABASE_URL, `DROP DATABASE IF EXISTS "${SCRATCH_DATABASE}" WITH (FORCE)`);
      }
      if (previousBackupLocation === undefined) delete process.env.BACKUP_LOCATION;
      else process.env.BACKUP_LOCATION = previousBackupLocation;
      if (previousCryptKey === undefined) delete process.env.REZEIS_CRYPT_KEY;
      else process.env.REZEIS_CRYPT_KEY = previousCryptKey;
    });

    it('writes a signed gzip dump with pg_dump and brings a deleted row back with psql', async () => {
      const service = createService(target);
      const filename = `rezeis-db-live-${new Date().toISOString().replace(/[:.]/gu, '-')}.sql.gz`;

      const result = await service.runDump('record-live-1', filename, 'DB', null, false);

      assert.ok(result.sizeBytes > 0, 'pg_dump wrote nothing');
      assert.match(result.checksum, /^[0-9a-f]{64}$/u, 'the dump has no sha256');
      const dump = await fsp.readFile(path.join(workDirectory, filename));
      assert.deepEqual([dump[0], dump[1]], [0x1f, 0x8b], 'the archive is not gzip');

      // Prove the restore did something: the row is gone before it runs.
      runPsql(scratchUrl(), 'DELETE FROM w2_probe_rows');
      assert.equal(rowCount(), 0, 'the probe row was not deleted');

      const restored = await service.runRestore(filename);

      assert.equal(restored, true);
      assert.equal(rowCount(), 1, 'the restored database lost the row the dump contained');
      assert.equal(label(), 'keep-me');
    });

    it('refuses the same archive on a deployment that cannot verify its stamp', async () => {
      const service = createService(target);
      // The provenance trailer is an HMAC over the file; a different key means
      // "this archive is not provably ours", and `runRestore` must refuse it
      // BEFORE psql sees a byte — the same rule the unit specs pin with doubles,
      // checked here against a real archive produced by pg_dump.
      const filename = `rezeis-db-live-mismatch-${Date.now()}.sql.gz`;
      await service.runDump('record-live-2', filename, 'DB', null, false);

      const savedKey = process.env.REZEIS_CRYPT_KEY;
      process.env.REZEIS_CRYPT_KEY = 'a-different-deployment-key-0123456789abcdef';
      try {
        await assert.rejects(
          () => service.runRestore(filename),
          /cannot verify/u,
        );
      } finally {
        process.env.REZEIS_CRYPT_KEY = savedKey;
      }
    });

    function scratchUrl(): string {
      const url = new URL(TEST_DATABASE_URL ?? '');
      url.pathname = `/${SCRATCH_DATABASE}`;
      return url.toString();
    }

    function rowCount(): number {
      return Number.parseInt(
        runPsql(scratchUrl(), 'SELECT count(*) FROM w2_probe_rows'),
        10,
      );
    }

    function label(): string {
      return runPsql(scratchUrl(), 'SELECT label FROM w2_probe_rows ORDER BY id LIMIT 1');
    }
  },
);

interface DatabaseTarget {
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly password: string;
  readonly name: string;
}

function createService(target: DatabaseTarget): BackupService {
  const prisma = {
    settings: {
      findFirst: async () => ({ systemNotifications: { backup: { autoEnabled: false } } }),
    },
    backupRecord: {
      update: async () => ({}),
      findMany: async () => [],
      findFirst: async () => null,
    },
  };
  const events = { emit: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
  return new BackupService(
    target as never,
    prisma as never,
    events as never,
    {} as never,
    { add: async () => ({ id: 'job-1' }) } as never,
  );
}

function parseDatabaseUrl(raw: string): DatabaseTarget {
  const url = new URL(raw);
  return {
    host: url.hostname,
    port: url.port.length > 0 ? Number.parseInt(url.port, 10) : 5432,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    name: decodeURIComponent(url.pathname.replace(/^\//u, '')),
  };
}

function hasBinary(name: string): boolean {
  const result = spawnSync(name, ['--version'], { stdio: 'ignore' });
  return result.status === 0;
}

/** psql against the given DSN; throws with psql's own stderr on failure. */
function runPsql(dsn: string, sql: string): string {
  const result = spawnSync(
    'psql',
    [dsn, '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c', sql],
    { encoding: 'utf8', env: { ...process.env } },
  );
  if (result.status !== 0) {
    throw new Error(`psql exited ${String(result.status)}: ${result.stderr || result.stdout}`);
  }
  return (result.stdout ?? '').trim();
}

/** Best-effort variant, for cleanup. */
function runPsqlQuietly(dsn: string, sql: string): void {
  try {
    runPsql(dsn, sql);
  } catch {
    // Cleanup of a database the spec never created is not a failure.
  }
}
