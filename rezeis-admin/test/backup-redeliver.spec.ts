import assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { BackupService } from '../src/modules/backup/services/backup.service';

/**
 * B7 — "send this archive to Telegram again".
 *
 * The only caller of `enqueueDeliverTelegram` was the processor, right after a
 * dump, so a delivery that failed for a reason the operator has since fixed (a
 * wrong chat id, a token added afterwards) could not be retried at all: the only
 * way was to take another backup and wait. These assertions pin both the happy
 * path and every refusal, because a button that silently does nothing is
 * indistinguishable from a delivery in flight.
 */
describe('BackupService.redeliverTelegram', () => {
  let directory = '';
  let previousLocation: string | undefined;

  before(async () => {
    previousLocation = process.env.BACKUP_LOCATION;
    directory = await fsp.mkdtemp(path.join(os.tmpdir(), 'rezeis-backup-redeliver-'));
    process.env.BACKUP_LOCATION = directory;
    await fsp.writeFile(path.join(directory, 'rezeis-db-ready.sql.gz'), 'archive');
  });

  after(async () => {
    if (previousLocation === undefined) delete process.env.BACKUP_LOCATION;
    else process.env.BACKUP_LOCATION = previousLocation;
    await fsp.rm(directory, { recursive: true, force: true });
  });

  it('re-enqueues delivery of a ready archive and says which job it created', async () => {
    const queueAdds: unknown[][] = [];
    const service = createService({
      record: record({ filename: 'rezeis-db-ready.sql.gz' }),
      queue: { add: async (...args: unknown[]) => { queueAdds.push(args); return { id: 'job-42' }; } },
      telegram: { enabled: true, chatId: '-100123', botToken: 'token' },
    });

    const result = await service.redeliverTelegram('backup-1');

    assert.deepEqual(result, { jobId: 'job-42', filename: 'rezeis-db-ready.sql.gz' });
    assert.equal(queueAdds.length, 1);
    assert.equal(queueAdds[0]?.[0], 'backup.deliver-telegram');
    assert.deepEqual(queueAdds[0]?.[1], { recordId: 'backup-1', filename: 'rezeis-db-ready.sql.gz' });
  });

  it('refuses a record whose run failed', async () => {
    const service = createService({
      record: record({ errorMessage: 'pg_dump exited 1: disk full', sizeBytes: 0n }),
      telegram: { enabled: true, chatId: '-100123', botToken: 'token' },
    });

    await assert.rejects(() => service.redeliverTelegram('backup-1'), /no archive to deliver/u);
  });

  it('refuses an archive that is still being written', async () => {
    const service = createService({
      record: record({ sizeBytes: 0n }),
      telegram: { enabled: true, chatId: '-100123', botToken: 'token' },
    });

    await assert.rejects(() => service.redeliverTelegram('backup-1'), /still being written/u);
  });

  it('refuses when the file is gone from the backup directory', async () => {
    const service = createService({
      record: record({ filename: 'deleted-by-hand.sql.gz' }),
      telegram: { enabled: true, chatId: '-100123', botToken: 'token' },
    });

    await assert.rejects(() => service.redeliverTelegram('backup-1'), /missing from the backup directory/u);
  });

  it('refuses when Telegram delivery is off in the settings', async () => {
    const service = createService({
      record: record({ filename: 'rezeis-db-ready.sql.gz' }),
      telegram: { enabled: false, chatId: '-100123', botToken: 'token' },
    });

    await assert.rejects(() => service.redeliverTelegram('backup-1'), /switched off/u);
  });

  it('refuses when the chat id or the bot token is not configured', async () => {
    const noChat = createService({
      record: record({ filename: 'rezeis-db-ready.sql.gz' }),
      telegram: { enabled: true, chatId: null, botToken: 'token' },
    });
    await assert.rejects(() => noChat.redeliverTelegram('backup-1'), /not configured/u);

    const noToken = createService({
      record: record({ filename: 'rezeis-db-ready.sql.gz' }),
      telegram: { enabled: true, chatId: '-100123', botToken: null },
    });
    await assert.rejects(() => noToken.redeliverTelegram('backup-1'), /not configured/u);
  });

  it('refuses an unknown record', async () => {
    const service = createService({ record: null, telegram: { enabled: true, chatId: '1', botToken: 't' } });

    await assert.rejects(() => service.redeliverTelegram('missing'), /Backup not found/u);
  });
});

function record(overrides: {
  readonly filename?: string;
  readonly sizeBytes?: bigint;
  readonly errorMessage?: string | null;
} = {}): {
  readonly id: string;
  readonly filename: string;
  readonly sizeBytes: bigint;
  readonly errorMessage: string | null;
} {
  return {
    id: 'backup-1',
    filename: overrides.filename ?? 'rezeis-db-ready.sql.gz',
    sizeBytes: overrides.sizeBytes ?? 4096n,
    errorMessage: overrides.errorMessage ?? null,
  };
}

function createService(input: {
  readonly record: ReturnType<typeof record> | null;
  readonly queue?: { add: (...args: unknown[]) => Promise<unknown> };
  readonly telegram: { readonly enabled: boolean; readonly chatId: string | null; readonly botToken: string | null };
}): BackupService {
  const prisma = {
    settings: {
      findFirst: async () => ({
        systemNotifications: {
          backup: { telegram: { enabled: input.telegram.enabled, chatId: input.telegram.chatId } },
        },
      }),
    },
    backupRecord: {
      findUnique: async () => input.record,
    },
  };
  const events = { emit: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
  return new BackupService(
    { host: 'postgres', port: 5432, user: 'rezeis', password: 'x', name: 'rezeis' } as never,
    prisma as never,
    events as never,
    { getDecryptedBotToken: async () => input.telegram.botToken } as never,
    (input.queue ?? { add: async () => ({ id: 'job-1' }) }) as never,
  );
}
