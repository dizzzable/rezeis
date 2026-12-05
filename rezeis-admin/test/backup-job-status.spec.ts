import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BackupService } from '../src/modules/backup/services/backup.service';

/**
 * B8 — the restore job's state.
 *
 * `restore` and `restore-upload` answer `202 { jobId }` and nothing could read
 * that job back: the SPA could not tell a running restore from a finished one,
 * and the outcome arrived only via Telegram or a system event.
 */
describe('BackupService.getJobStatus', () => {
  it('reads state, progress and the failure reason of one job', async () => {
    const service = createService({
      getJob: async () => ({
        id: 'job-7',
        name: 'backup.restore',
        data: { filename: 'rezeis-db-old.sql.gz', initiatedBy: 'admin-1' },
        progress: { stage: 'migrating', percent: 70 },
        failedReason: undefined,
        attemptsMade: 0,
        timestamp: 1_000,
        processedOn: 2_000,
        finishedOn: null,
        getState: async () => 'active',
      }),
    });

    const status = await service.getJobStatus('job-7');

    assert.equal(status.id, 'job-7');
    assert.equal(status.state, 'active');
    assert.deepEqual(status.progress, { stage: 'migrating', percent: 70 });
    assert.equal(status.filename, 'rezeis-db-old.sql.gz');
    assert.equal(status.failedReason, null);
    assert.equal(status.processedOn, 2_000);
  });

  it('carries the failure reason of a failed job', async () => {
    const service = createService({
      getJob: async () => ({
        id: 'job-8',
        name: 'backup.restore',
        data: { filename: 'broken.sql.gz' },
        progress: { stage: 'restoring', percent: 10 },
        failedReason: 'psql exited 1: ON_ERROR_STOP',
        attemptsMade: 1,
        timestamp: 1_000,
        processedOn: 2_000,
        finishedOn: 3_000,
        getState: async () => 'failed',
      }),
    });

    const status = await service.getJobStatus('job-8');

    assert.equal(status.state, 'failed');
    assert.equal(status.failedReason, 'psql exited 1: ON_ERROR_STOP');
    assert.equal(status.finishedOn, 3_000);
  });

  it('answers 404 for a job that retention already cleaned up', async () => {
    const service = createService({ getJob: async () => null });

    await assert.rejects(() => service.getJobStatus('gone'), /job not found/iu);
  });
});

function createService(input: { readonly getJob: (id: string) => Promise<unknown> }): BackupService {
  const prisma = {
    settings: { findFirst: async () => null },
    backupRecord: { findMany: async () => [] },
  };
  const events = { emit: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
  return new BackupService(
    { host: 'postgres', port: 5432, user: 'rezeis', password: 'x', name: 'rezeis' } as never,
    prisma as never,
    events as never,
    {} as never,
    { add: async () => ({ id: 'job-1' }), getJob: input.getJob } as never,
  );
}
