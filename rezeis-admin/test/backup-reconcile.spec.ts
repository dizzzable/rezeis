import assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { BackupService } from '../src/modules/backup/services/backup.service';
import { EVENT_TYPES } from '../src/common/services/system-events.service';

/**
 * B5 — the two states nothing repaired.
 *
 * A killed process leaves the record at `sizeBytes = 0` with no error for ever
 * (the only writer of `errorMessage` is `runDump`'s own catch), and an archive
 * on disk that no row names is permanent, invisible and outside retention. The
 * reaper must repair exactly those two and touch nothing else — in particular
 * `pre-migration.sql.gz`, which the entrypoint writes into the same directory
 * with no record on purpose.
 */
describe('BackupService.reconcileBackupStorage', () => {
  let directory = '';
  let previousLocation: string | undefined;

  beforeEach(async () => {
    previousLocation = process.env.BACKUP_LOCATION;
    directory = await fsp.mkdtemp(path.join(os.tmpdir(), 'rezeis-backup-reconcile-'));
    process.env.BACKUP_LOCATION = directory;
  });

  afterEach(async () => {
    if (previousLocation === undefined) delete process.env.BACKUP_LOCATION;
    else process.env.BACKUP_LOCATION = previousLocation;
    await fsp.rm(directory, { recursive: true, force: true });
  });

  it('marks a stuck record and reaps only the abandoned files', async () => {
    const service = createService({
      stuck: [{ id: 'stuck-1', filename: 'rezeis-db-stuck-2026.sql.gz' }],
      records: [
        { filename: 'rezeis-db-known-2026.sql.gz' },
        { filename: 'rezeis-full-known-2026.sql.gz' },
      ],
    });
    await writeOld('rezeis-db-known-2026.sql.gz');
    await writeOld('rezeis-full-known-2026.sql.gz');
    await writeOld('rezeis-full-known-2026.assets.tar.gz');
    await writeOld('rezeis-full-known-2026.assets.tar.gz.provenance');
    await writeOld('rezeis-db-orphan-2026.sql.gz');
    await writeOld('rezeis-db-orphan-2026.sql.gz.provenance');
    // Record-less by design (container entrypoint), never ours to delete.
    await writeOld('pre-migration.sql.gz');
    // Younger than the grace period: an upload lands before the handler adopts
    // it, so this must survive the sweep.
    await fsp.writeFile(path.join(directory, 'uploaded-db-fresh-2026.sql.gz'), 'fresh');

    const result = await service.reconcileBackupStorage();

    assert.deepEqual(result, { stuckMarked: 1, orphansRemoved: 2 });
    const left = await fsp.readdir(directory);
    assert.ok(left.includes('rezeis-db-orphan-2026.sql.gz') === false, 'the orphan archive survived');
    assert.ok(left.includes('rezeis-db-orphan-2026.sql.gz.provenance') === false, 'its sidecar survived');
    assert.ok(left.includes('pre-migration.sql.gz'), 'the entrypoint dump was deleted');
    assert.ok(left.includes('rezeis-full-known-2026.assets.tar.gz'), 'a record companion was deleted');
    assert.ok(left.includes('uploaded-db-fresh-2026.sql.gz'), 'a fresh upload was deleted before adoption');
    assert.match(
      String(service.updates[0]?.data.errorMessage ?? ''),
      /stopped before writing/u,
      'the stuck record must say why it will never finish',
    );
  });

  it('leaves a finished record alone and says nothing when there is nothing to fix', async () => {
    const events: unknown[] = [];
    const service = createService({
      stuck: [],
      records: [{ filename: 'rezeis-db-known-2026.sql.gz' }],
      onWarn: (...args: unknown[]) => events.push(args),
    });

    const result = await service.reconcileBackupStorage();

    assert.deepEqual(result, { stuckMarked: 0, orphansRemoved: 0 });
    assert.deepEqual(events, [], 'a clean sweep must not produce a card');
    assert.deepEqual(service.updates, []);
  });

  it('reports what it repaired in one card an operator can act on', async () => {
    const events: Array<{ type: string; message: string; metadata?: Record<string, unknown> }> = [];
    const service = createService({
      stuck: [{ id: 'stuck-1', filename: 'rezeis-db-stuck-2026.sql.gz' }],
      records: [],
      onWarn: (type: string, _category: string, message: string, metadata?: Record<string, unknown>) => {
        events.push({ type, message, metadata });
      },
    });
    await writeOld('rezeis-db-orphan2-2026.sql.gz');

    const result = await service.reconcileBackupStorage();

    assert.equal(result.stuckMarked, 1);
    assert.equal(events.length, 1);
    assert.equal(events[0]?.type, EVENT_TYPES.SYSTEM_BACKUP_RECONCILED);
    assert.equal(events[0]?.metadata?.['stuckMarked'], 1);
    assert.equal(events[0]?.metadata?.['orphansRemoved'], 1);
    assert.match(String(events[0]?.metadata?.['note'] ?? ''), /зависших|Файлов/iu);
  });

  async function writeOld(name: string): Promise<void> {
    const fullPath = path.join(directory, name);
    await fsp.writeFile(fullPath, 'archive');
    const old = new Date(Date.now() - 2 * 3_600_000);
    await fsp.utimes(fullPath, old, old);
  }
});

interface UpdateCall {
  readonly data: { readonly errorMessage?: string };
}

function createService(input: {
  readonly stuck: ReadonlyArray<{ readonly id: string; readonly filename: string }>;
  readonly records: ReadonlyArray<{ readonly filename: string }>;
  readonly onWarn?: (
    type: string,
    category: string,
    message: string,
    metadata?: Record<string, unknown>,
  ) => void;
}): BackupService & { readonly updates: UpdateCall[] } {
  const updates: UpdateCall[] = [];
  let stuckPending = [...input.stuck];
  const prisma = {
    settings: { findFirst: async () => null },
    backupRecord: {
      findMany: async (args?: { readonly where?: unknown }) => {
        if (args?.where !== undefined) {
          const pending = stuckPending;
          stuckPending = [];
          return pending;
        }
        return input.records;
      },
      update: async (args: UpdateCall) => {
        updates.push(args);
        return {};
      },
    },
  };
  const events = {
    emit: () => undefined,
    info: () => undefined,
    warn: input.onWarn ?? ((): void => undefined),
    error: () => undefined,
  };
  const service = new BackupService(
    { host: 'postgres', port: 5432, user: 'rezeis', password: 'x', name: 'rezeis' } as never,
    prisma as never,
    events as never,
    {} as never,
    { add: async () => ({ id: 'job-1' }) } as never,
  );
  return Object.assign(service, { updates });
}
