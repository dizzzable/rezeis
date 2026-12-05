import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { HealthService } from '../src/modules/health/health.service';

interface Counts {
  readonly waiting: number;
  readonly active: number;
  readonly delayed: number;
  readonly failed: number;
  readonly completed: number;
  readonly paused: number;
  readonly prioritized: number;
  readonly 'waiting-children': number;
}

const EMPTY: Counts = {
  waiting: 0,
  active: 0,
  delayed: 0,
  failed: 0,
  completed: 0,
  paused: 0,
  prioritized: 0,
  'waiting-children': 0,
};

interface QueueFake {
  readonly name: string;
  getJobCounts(): Promise<Counts>;
  getWorkersCount?(): Promise<number>;
}

type QueueHealth = { readonly status: 'up' | 'down'; readonly details?: string };

describe('HealthService queue probe covers every queue', () => {
  it('reports up when every queue has workers and no backlog', async () => {
    const service = createService([
      fakeQueue('backup', { counts: { ...EMPTY, waiting: 3 }, workers: 1 }),
      fakeQueue('broadcast', { counts: { ...EMPTY, active: 1 }, workers: 2 }),
    ]);

    const health = await queueHealth(service);

    assert.equal(health.status, 'up');
    assert.match(health.details ?? '', /queues=2/u);
  });

  it('reports down when a queue has active jobs and no workers (stalled)', async () => {
    const service = createService([
      fakeQueue('backup', { counts: { ...EMPTY, active: 4 }, workers: 0 }),
      fakeQueue('broadcast', { counts: EMPTY, workers: 1 }),
    ]);

    const health = await queueHealth(service);

    assert.equal(health.status, 'down');
    assert.match(health.details ?? '', /stalled=backup/u);
  });

  it('reports down when delayed work is past the threshold', async () => {
    const service = createService([
      fakeQueue('scheduler', { counts: { ...EMPTY, delayed: 5_000 }, workers: 1 }),
      fakeQueue('broadcast', { counts: EMPTY, workers: 1 }),
    ]);

    const health = await queueHealth(service);

    assert.equal(health.status, 'down');
    assert.match(health.details ?? '', /delayed=5000/u);
  });

  it('keeps the old single-queue rule when only the sample queue is available', async () => {
    const sample = fakeQueue('broadcast', { counts: { ...EMPTY, active: 50 }, workers: 1 });
    const service = createService(undefined, sample);

    const health = await queueHealth(service);

    assert.deepEqual(health, { status: 'down', details: 'waiting=0 active=50 failed=0' });
  });

  it('reports queue_unavailable when a probe cannot answer', async () => {
    const service = createService([
      fakeQueue('backup', { counts: EMPTY, workers: 1 }),
      {
        name: 'broken',
        getJobCounts: async () => {
          throw new Error('redis://admin:secret@redis.internal/0');
        },
        getWorkersCount: async () => 0,
      },
    ]);

    const health = await queueHealth(service);

    assert.deepEqual(health, { status: 'down', details: 'queue_unavailable' });
  });
});

function createService(probes?: readonly QueueFake[], sample?: QueueFake): HealthService {
  return new HealthService(
    { $queryRawUnsafe: async () => [{ ok: 1 }] } as never,
    { serviceName: 'rezeis-admin' } as never,
    { url: 'redis://redis.internal/0' } as never,
    (sample ?? fakeQueue('broadcast', { counts: EMPTY, workers: 1 })) as never,
    {} as never,
    {} as never,
    probes as never,
  );
}

function fakeQueue(
  name: string,
  input: { readonly counts: Counts; readonly workers: number },
): QueueFake {
  return {
    name,
    getJobCounts: async () => input.counts,
    getWorkersCount: async () => input.workers,
  };
}

async function queueHealth(service: HealthService): Promise<QueueHealth> {
  const internal = service as unknown as { checkQueues(): Promise<QueueHealth> };
  return internal.checkQueues();
}
