import assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { BackupService } from '../src/modules/backup/services/backup.service';
import { BackupScope } from '@prisma/client';

/**
 * B6 — the backup page's cards.
 *
 * They used to be computed in the SPA from the first fifty records the list had
 * loaded, and "last backup" was the newest row of any kind — so after one failed
 * run the page said a backup existed minutes ago while the newest restorable
 * copy was days old. These assertions pin that the server answers over the whole
 * table and that "last" means last SUCCESSFUL.
 */
describe('BackupService.getStats', () => {
  let directory = '';
  let previousLocation: string | undefined;

  before(async () => {
    previousLocation = process.env.BACKUP_LOCATION;
    directory = await fsp.mkdtemp(path.join(os.tmpdir(), 'rezeis-backup-stats-'));
    process.env.BACKUP_LOCATION = directory;
    await fsp.writeFile(path.join(directory, 'rezeis-db-old.sql.gz'), 'abc');
    await fsp.writeFile(path.join(directory, 'rezeis-full-old.assets.tar.gz'), 'defgh');
    // Not a backup artifact, and deliberately record-less (the entrypoint's
    // pre-migration dump): it is not part of the "backups footprint" story and
    // must not be counted as one.
    await fsp.writeFile(path.join(directory, 'pre-migration.sql.gz'), 'ignore-me');
  });

  after(async () => {
    if (previousLocation === undefined) delete process.env.BACKUP_LOCATION;
    else process.env.BACKUP_LOCATION = previousLocation;
    await fsp.rm(directory, { recursive: true, force: true });
  });

  it('counts over the whole table rather than over one page of records', async () => {
    const service = createService({
      counts: { total: 120, ready: 100, failed: 15 },
      lastSuccessful: {
        id: 'b-100',
        filename: 'rezeis-db-new.sql.gz',
        scope: BackupScope.DB,
        sizeBytes: 4096n,
        checksum: 'c'.repeat(64),
        deliveryChannel: 'local',
        deliveryRecipient: null,
        deliveredAt: new Date('2026-12-04T00:00:00.000Z'),
        errorMessage: null,
        createdAt: new Date('2026-12-04T00:00:00.000Z'),
      },
    });

    const stats = await service.getStats();

    assert.equal(stats.total, 120, 'the page must not present a 50-row sample as the total');
    assert.equal(stats.ready, 100);
    assert.equal(stats.failed, 15);
    assert.equal(stats.processing, 5, 'the rest are being written right now');
    assert.equal(stats.lastSuccessful?.filename, 'rezeis-db-new.sql.gz');
    // Recorded sizes and the directory are different facts: a FULL dump's
    // companion archive is on disk but not in the row's `sizeBytes`.
    assert.equal(stats.totalRecordedBytes, 4096);
    assert.equal(stats.directoryBytes, 'abc'.length + 'defgh'.length);
    if (stats.disk !== null) {
      assert.ok(stats.disk.totalBytes > 0);
      assert.ok(stats.disk.usagePercent >= 0 && stats.disk.usagePercent <= 100);
    }
  });

  it('reports no last successful copy when every record failed', async () => {
    const service = createService({
      counts: { total: 2, ready: 0, failed: 2 },
      lastSuccessful: null,
    });

    const stats = await service.getStats();

    assert.equal(stats.lastSuccessful, null);
    assert.equal(stats.processing, 0);
  });

  it('asks the database only for restorable records as "last successful"', async () => {
    const calls: unknown[] = [];
    const service = createService({
      counts: { total: 1, ready: 1, failed: 0 },
      lastSuccessful: null,
      recordCalls: calls,
    });

    await service.getStats();

    const findFirst = calls.find(
      (call): call is { findFirst?: { where?: Record<string, unknown> } } =>
        typeof call === 'object' && call !== null && 'findFirst' in call,
    );
    assert.ok(findFirst, 'getStats must read the newest successful record');
    assert.deepEqual(findFirst.findFirst?.where, { errorMessage: null, sizeBytes: { gt: 0n } });
  });
});

function createService(input: {
  readonly counts: { readonly total: number; readonly ready: number; readonly failed: number };
  readonly lastSuccessful: {
    readonly id: string;
    readonly filename: string;
    readonly scope: BackupScope;
    readonly sizeBytes: bigint;
    readonly checksum: string | null;
    readonly deliveryChannel: string;
    readonly deliveryRecipient: string | null;
    readonly deliveredAt: Date | null;
    readonly errorMessage: string | null;
    readonly createdAt: Date;
  } | null;
  readonly recordCalls?: unknown[];
}): BackupService {
  const prisma = {
    backupRecord: {
      count: async (args?: { readonly where?: unknown }) => {
        if (args?.where === undefined) return input.counts.total;
        const where = args.where as { errorMessage?: unknown };
        return where.errorMessage === null ? input.counts.ready : input.counts.failed;
      },
      findFirst: async (args?: unknown) => {
        input.recordCalls?.push({ findFirst: args });
        return input.lastSuccessful;
      },
      aggregate: async () => ({ _sum: { sizeBytes: 4096n } }),
    },
  };
  const events = { emit: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
  return new BackupService(
    { host: 'postgres', port: 5432, user: 'rezeis', password: 'x', name: 'rezeis' } as never,
    prisma as never,
    events as never,
    {} as never,
    { add: async () => ({ id: 'job-1' }) } as never,
  );
}
