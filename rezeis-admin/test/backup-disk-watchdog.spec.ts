import assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';

import { BackupService } from '../src/modules/backup/services/backup.service';
import { EVENT_TYPES } from '../src/common/services/system-events.service';
import {
  _resetProcessRoleCacheForTests,
  getProcessRole,
} from '../src/common/runtime/process-role.util';

const savedRole = process.env.RUID_PROCESS_ROLE;
const savedPercent = process.env.BACKUP_MIN_FREE_PERCENT;
const savedBytes = process.env.BACKUP_MIN_FREE_BYTES;

/**
 * B4 — the backup volume, measured where the dumps are written.
 *
 * The dashboard gauge read `df -B1 /` — the container's root overlay — and
 * health only proved that a file could be written. Neither noticed the
 * `rezeis-data` volume filling up, so the first symptom was a `pg_dump` failing
 * with ENOSPC and no card anywhere.
 */
describe('BackupService.checkBackupDiskSpace', () => {
  let directory = '';
  let previousLocation: string | undefined;

  before(() => {
    process.env.RUID_PROCESS_ROLE = 'worker';
    _resetProcessRoleCacheForTests();
  });

  beforeEach(async () => {
    previousLocation = process.env.BACKUP_LOCATION;
    directory = await fsp.mkdtemp(path.join(os.tmpdir(), 'rezeis-backup-disk-'));
    process.env.BACKUP_LOCATION = directory;
  });

  afterEach(async () => {
    if (previousLocation === undefined) delete process.env.BACKUP_LOCATION;
    else process.env.BACKUP_LOCATION = previousLocation;
    await fsp.rm(directory, { recursive: true, force: true });
  });

  after(() => {
    if (savedRole === undefined) delete process.env.RUID_PROCESS_ROLE;
    else process.env.RUID_PROCESS_ROLE = savedRole;
    restoreEnv('BACKUP_MIN_FREE_PERCENT', savedPercent);
    restoreEnv('BACKUP_MIN_FREE_BYTES', savedBytes);
    _resetProcessRoleCacheForTests();
  });

  it('warns once when the backup volume is below the free-space threshold, with a next step', async () => {
    // Any real filesystem has less than 99 % free, so this makes the snapshot
    // "low" without mocking statfs.
    process.env.BACKUP_MIN_FREE_PERCENT = '99';
    delete process.env.BACKUP_MIN_FREE_BYTES;
    const events: Array<{ type: string; message: string; metadata?: Record<string, unknown> }> = [];
    const service = createService({
      warn: (type: string, _category: string, message: string, metadata?: Record<string, unknown>) => {
        events.push({ type, message, metadata });
      },
    });

    await service.checkBackupDiskSpace();
    await service.checkBackupDiskSpace();

    assert.equal(events.length, 1, 'the hourly watcher must not repeat the card every tick');
    assert.equal(events[0]?.type, EVENT_TYPES.SYSTEM_DISK_LOW);
    assert.equal(events[0]?.metadata?.['reason'], 'backup_disk_low');
    assert.equal(events[0]?.metadata?.['minFreePercent'], 99);
    assert.match(String(events[0]?.metadata?.['path'] ?? ''), /rezeis-backup-disk-/u);
    assert.match(String(events[0]?.metadata?.['note'] ?? ''), /бэкап/iu);
    assert.match(String(events[0]?.metadata?.['note'] ?? ''), /rezeis-data/u);
  });

  it('says nothing while the volume has room', async () => {
    process.env.BACKUP_MIN_FREE_PERCENT = '0';
    process.env.BACKUP_MIN_FREE_BYTES = '0';
    const events: unknown[] = [];
    const service = createService({ warn: (...args: unknown[]) => events.push(args) });

    await service.checkBackupDiskSpace();

    assert.deepEqual(events, []);
  });

  it('says nothing when the platform cannot answer (no fabricated alarm)', async () => {
    process.env.BACKUP_MIN_FREE_PERCENT = '99';
    process.env.BACKUP_LOCATION = path.join(directory, 'does-not-exist');
    const events: unknown[] = [];
    const service = createService({ warn: (...args: unknown[]) => events.push(args) });

    await service.checkBackupDiskSpace();

    assert.deepEqual(events, []);
  });

  it('says nothing in the API container, where schedules do not run', async () => {
    process.env.RUID_PROCESS_ROLE = 'api';
    _resetProcessRoleCacheForTests();
    assert.equal(getProcessRole(), 'api');
    process.env.BACKUP_MIN_FREE_PERCENT = '99';
    const events: unknown[] = [];
    const service = createService({ warn: (...args: unknown[]) => events.push(args) });

    await service.checkBackupDiskSpace();

    assert.deepEqual(events, []);
    process.env.RUID_PROCESS_ROLE = 'worker';
    _resetProcessRoleCacheForTests();
  });
});

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function createService(input: {
  readonly warn: (
    type: string,
    category: string,
    message: string,
    metadata?: Record<string, unknown>,
  ) => void;
}): BackupService {
  const prisma = {
    settings: { findFirst: async () => null },
    backupRecord: { findMany: async () => [], findFirst: async () => null, count: async () => 0 },
  };
  const events = {
    emit: () => undefined,
    info: () => undefined,
    warn: input.warn,
    error: () => undefined,
  };
  return new BackupService(
    { host: 'postgres', port: 5432, user: 'rezeis', password: 'x', name: 'rezeis' } as never,
    prisma as never,
    events as never,
    {} as never,
    { add: async () => ({ id: 'job-1' }) } as never,
  );
}
