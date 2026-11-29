import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { SyncAction, SyncJobStatus } from '@prisma/client';

import { ProfileSyncProcessor } from '../src/modules/profile-sync/profile-sync.processor';

/**
 * A DELETE job's second step. The first step declines a DELETE of a profile
 * its subscription is live on again (the job predates a renewal); the second
 * step used to be `remove` all the same, so the renewed customer lost the
 * second part's servers until the next sync recreated the profile, its usage
 * zeroed. It is `sync` now, which removes the second profile only for a row
 * that is DELETED (`second-profile-sync.service.spec.ts`).
 */
function deleteJob(subscriptionStatus: string) {
  const secondSteps: string[] = [];
  const jobWrites: Array<Record<string, unknown>> = [];
  const panelCalls: string[] = [];
  const processor = new ProfileSyncProcessor(
    {
      profileSyncJob: {
        findUnique: async () => ({
          id: 'job-1',
          action: SyncAction.DELETE,
          status: SyncJobStatus.PENDING,
          attempts: 0,
          supersededAt: null,
          cause: null,
          payload: {},
          createdAt: new Date(),
          subscription: {
            id: 'sub-1',
            userId: 'user-1',
            status: subscriptionStatus,
            remnawaveId: '41',
            remnawavePanelId: 41,
            remnawavePanelUsername: 'rz_ivan_sub',
            configUrl: null,
            trafficLimit: 100,
            deviceLimit: 3,
            internalSquads: [],
            externalSquad: null,
            expiresAt: new Date('2099-01-01T00:00:00.000Z'),
            planSnapshot: {},
          },
        }),
        updateMany: async ({ data }: { data: Record<string, unknown> }) => {
          jobWrites.push(data);
          return { count: 1 };
        },
        update: async ({ data }: { data: Record<string, unknown> }) => {
          jobWrites.push(data);
          return undefined;
        },
      },
    } as never,
    new Proxy(
      {},
      {
        get: (_target, method) => async () => {
          panelCalls.push(String(method));
          return { kind: 'ok' as const, data: { response: { id: 41, status: 'ACTIVE' } } };
        },
      },
    ) as never,
    {} as never,
    { error: () => undefined, info: () => undefined, warn: () => undefined } as never,
    { enqueue: async () => undefined } as never,
    undefined,
    undefined,
    {
      sync: async () => {
        secondSteps.push('sync');
      },
      remove: async () => {
        secondSteps.push('remove');
      },
    } as never,
  );
  const run = () => processor.process({ data: { syncJobId: 'job-1' } } as never);
  const completed = () => jobWrites.some((write) => write['status'] === SyncJobStatus.COMPLETED);
  return { run, secondSteps, panelCalls, completed };
}

describe('the second step of a DELETE job', () => {
  it('keeps the second profile of a subscription live on its first one again — the job predates a renewal', async () => {
    const job = deleteJob('ACTIVE');

    await job.run();

    // The first step declined without asking Remnawave anything…
    assert.deepEqual(job.panelCalls, []);
    // …and the second follows the subscription instead of deleting its profile.
    assert.deepEqual(job.secondSteps, ['sync']);
    assert.equal(job.completed(), true);
  });
});
