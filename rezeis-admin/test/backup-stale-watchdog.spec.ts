import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';

import { BackupService } from '../src/modules/backup/services/backup.service';
import { EVENT_TYPES } from '../src/common/services/system-events.service';
import {
  _resetProcessRoleCacheForTests,
  getProcessRole,
} from '../src/common/runtime/process-role.util';

const savedRole = process.env.RUID_PROCESS_ROLE;

beforeEach(() => {
  process.env.RUID_PROCESS_ROLE = 'worker';
  _resetProcessRoleCacheForTests();
});

after(() => {
  if (savedRole === undefined) delete process.env.RUID_PROCESS_ROLE;
  else process.env.RUID_PROCESS_ROLE = savedRole;
  _resetProcessRoleCacheForTests();
});

describe('BackupService.checkBackupFreshness', () => {
  it('warns once when the newest successful backup is older than the interval', async () => {
    const events: Array<{ type: string; message: string; metadata?: Record<string, unknown> }> = [];
    const service = createService({
      lastBackup: {
        createdAt: new Date(Date.now() - 30 * 3_600_000),
        filename: 'rezeis-db-old.sql.gz',
      },
      warn: (type: string, _category: string, message: string, metadata?: Record<string, unknown>) => {
        events.push({ type, message, metadata });
      },
    });

    await service.checkBackupFreshness();
    await service.checkBackupFreshness();

    assert.equal(events.length, 1, 'the hourly watcher must not repeat the card every tick');
    assert.equal(events[0]?.type, EVENT_TYPES.SYSTEM_BACKUP_STALE);
    assert.match(events[0]?.message ?? '', /(?:30|31) h old/u);
    assert.equal(events[0]?.metadata?.['filename'], 'rezeis-db-old.sql.gz');
    assert.equal(events[0]?.metadata?.['intervalHours'], 24);
    assert.match(String(events[0]?.metadata?.['note'] ?? ''), /воркер/iu);
  });

  it('says nothing while the newest backup is inside the interval', async () => {
    const events: unknown[] = [];
    const service = createService({
      lastBackup: { createdAt: new Date(Date.now() - 3_600_000), filename: 'rezeis-db-new.sql.gz' },
      warn: (...args: unknown[]) => events.push(args),
    });

    await service.checkBackupFreshness();

    assert.deepEqual(events, []);
  });

  it('says nothing when no backup was ever taken (fresh install)', async () => {
    const events: unknown[] = [];
    const service = createService({
      lastBackup: null,
      warn: (...args: unknown[]) => events.push(args),
    });

    await service.checkBackupFreshness();

    assert.deepEqual(events, []);
  });

  it('says nothing when automatic backups are switched off', async () => {
    const events: unknown[] = [];
    const service = createService({
      lastBackup: { createdAt: new Date(0), filename: 'rezeis-db-old.sql.gz' },
      autoEnabled: false,
      warn: (...args: unknown[]) => events.push(args),
    });

    await service.checkBackupFreshness();

    assert.deepEqual(events, []);
  });

  it('says nothing in the API container, where schedules do not run', async () => {
    process.env.RUID_PROCESS_ROLE = 'api';
    _resetProcessRoleCacheForTests();
    assert.equal(getProcessRole(), 'api');
    const events: unknown[] = [];
    const service = createService({
      lastBackup: { createdAt: new Date(0), filename: 'rezeis-db-old.sql.gz' },
      warn: (...args: unknown[]) => events.push(args),
    });

    await service.checkBackupFreshness();

    assert.deepEqual(events, []);
  });
});

function createService(input: {
  readonly lastBackup: { readonly createdAt: Date; readonly filename: string } | null;
  readonly autoEnabled?: boolean;
  readonly warn: (
    type: string,
    category: string,
    message: string,
    metadata?: Record<string, unknown>,
  ) => void;
}): BackupService {
  const settingsRow = {
    systemNotifications: {
      backup: {
        autoEnabled: input.autoEnabled ?? true,
        intervalHours: 24,
        maxKeep: 7,
        telegram: { enabled: false },
      },
    },
  };
  const prisma = {
    settings: { findFirst: async () => settingsRow },
    backupRecord: {
      findFirst: async () => input.lastBackup,
      count: async () => 0,
    },
  };
  const events = {
    warn: input.warn,
    info: () => undefined,
    error: () => undefined,
    emit: () => undefined,
  };
  return new BackupService(
    {
      host: 'postgres',
      port: 5432,
      user: 'rezeis',
      password: 'not-a-real-password',
      name: 'rezeis',
    } as never,
    prisma as never,
    events as never,
    { getDecryptedBotToken: async () => null } as never,
    { add: async () => ({ id: 'job-1' }), getJobCounts: async () => ({}) } as never,
  );
}
