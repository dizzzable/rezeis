import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BroadcastMessageStatus, BroadcastStatus } from '@prisma/client';

import { AdminBroadcastController } from '../src/modules/broadcast/controllers/admin-broadcast.controller';
import { REQUIRE_PERMISSION_KEY } from '../src/modules/rbac/decorators/require-permission.decorator';
import { BroadcastDeliveryService } from '../src/modules/broadcast/services/broadcast-delivery.service';
import { BroadcastReconcilerService } from '../src/modules/broadcast/services/broadcast-reconciler.service';
import { BroadcastService } from '../src/modules/broadcast/services/broadcast.service';

/**
 * D4: pause / resume of a running broadcast — the worker side and the queue
 * side. The transitions themselves (one conditional UPDATE each) are proven
 * against PostgreSQL in `broadcast-pause-postgres.spec.ts`.
 */

function delivery(broadcast: Record<string, unknown>) {
  const touched: string[] = [];
  const service = new BroadcastDeliveryService(
    {
      broadcast: {
        findUnique: async () => broadcast,
        update: async () => undefined,
        updateMany: async () => ({ count: 0 }),
      },
      broadcastMessage: {
        findUnique: async () => {
          touched.push('findUnique');
          return { status: BroadcastMessageStatus.PENDING };
        },
        findMany: async () => {
          touched.push('findMany');
          return [{ id: 'm1', userId: 'u1' }];
        },
        updateMany: async () => {
          touched.push('updateMany');
          return { count: 1 };
        },
        update: async () => {
          touched.push('update');
        },
        count: async () => 0,
      },
      userNotificationEvent: { findMany: async () => [] },
      user: { findUnique: async () => null, findMany: async () => [] },
    } as never,
    { get: () => null } as never,
    { info: () => undefined, warn: () => undefined, error: () => undefined } as never,
    { create: async () => 'evt' } as never,
    { getDecryptedBotToken: async () => null } as never,
    { isEnabled: true, notifyUser: async () => ({ status: 'confirmed', messageId: 1, detail: null }) } as never,
    { enqueue: async () => undefined } as never,
    { checkPromoCodeDispatchable: async () => ({ ok: true }) } as never,
  );
  return { service, touched };
}

describe('the worker while a broadcast is paused', () => {
  it('a batch that reaches deliverBatch during a pause touches no row', async () => {
    const { service, touched } = delivery({
      id: 'b1',
      status: BroadcastStatus.PROCESSING,
      payload: { text: 'Hi' },
      promoCode: null,
      pausedAt: new Date(),
    });
    const result = await service.deliverBatch('b1', ['m1']);
    assert.deepEqual(result, { sent: 0, failed: 0, unresolved: 0, emailAttempted: 0, emailSent: 0 });
    assert.deepEqual(touched, [], 'its recipients stay PENDING for the resume');
  });

  it('a start job that fires during a pause stages and batches nothing', async () => {
    const { service } = delivery({
      id: 'b1',
      status: BroadcastStatus.PROCESSING,
      audience: 'ALL',
      audienceFilter: null,
      audiencePlanId: null,
      payload: { text: 'Hi' },
      promoCode: null,
      pausedAt: new Date(),
    });
    assert.deepEqual(await service.stageRecipients('b1'), []);
  });

  it('a running, unpaused broadcast resumes its PENDING recipients as before', async () => {
    const { service } = delivery({
      id: 'b1',
      status: BroadcastStatus.PROCESSING,
      audience: 'ALL',
      audienceFilter: null,
      audiencePlanId: null,
      payload: { text: 'Hi' },
      promoCode: null,
      pausedAt: null,
    });
    assert.deepEqual(await service.stageRecipients('b1'), ['m1']);
  });
});

describe('the reconciler leaves a paused broadcast alone', () => {
  it('asks only for unpaused PROCESSING broadcasts', async () => {
    const wheres: unknown[] = [];
    const reconciler = new BroadcastReconcilerService(
      {
        broadcast: {
          findMany: async (args: { readonly where: Record<string, unknown> }) => {
            wheres.push(args.where);
            return [];
          },
        },
      } as never,
      {} as never,
      {} as never,
      {} as never,
    );
    // The scan itself, without the cron's process-role gate.
    await (reconciler as unknown as { reviveStalledDeliveries: () => Promise<void> }).reviveStalledDeliveries();
    assert.equal(wheres.length, 1);
    const stalled = wheres[0] as { status?: unknown; pausedAt?: unknown };
    assert.equal(stalled.status, BroadcastStatus.PROCESSING);
    assert.equal(stalled.pausedAt, null);
  });
});

describe('the pause and resume routes', () => {
  function controller(calls: string[], pauseFails = false) {
    return new AdminBroadcastController(
      {
        pauseBroadcast: async () => {
          calls.push('transition:pause');
          if (pauseFails) throw new Error('refused');
          return new Date('2026-12-07T10:00:00.000Z');
        },
        resumeBroadcast: async () => {
          calls.push('transition:resume');
        },
      } as unknown as BroadcastService,
      {} as never,
      {
        dropPendingStart: async () => {
          calls.push('queue:dropStart');
          return false;
        },
        dropPendingBatches: async () => {
          calls.push('queue:dropBatches');
          return 3;
        },
        enqueueStart: async () => {
          calls.push('queue:enqueueStart');
          return 'job-1';
        },
      } as never,
      {} as never,
      {} as never,
    );
  }
  const admin = { id: 'admin-1' } as never;
  const req = { headers: {}, socket: {} } as never;

  it('pause wins the transition, then drops the waiting start and batch jobs', async () => {
    const calls: string[] = [];
    const result = await controller(calls).pauseBroadcast('b1', admin, req);
    assert.deepEqual(calls, ['transition:pause', 'queue:dropStart', 'queue:dropBatches']);
    assert.equal(result.droppedBatches, 3);
    assert.equal(result.pausedAt, '2026-12-07T10:00:00.000Z');
  });

  it('a refused pause touches no job', async () => {
    const calls: string[] = [];
    await assert.rejects(controller(calls, true).pauseBroadcast('b1', admin, req));
    assert.deepEqual(calls, ['transition:pause']);
  });

  it('resume wins the transition, then enqueues ONE start job that continues from PENDING', async () => {
    const calls: string[] = [];
    const result = await controller(calls).resumeBroadcast('b1', admin, req);
    assert.deepEqual(calls, ['transition:resume', 'queue:enqueueStart']);
    assert.equal(result.jobId, 'job-1');
  });

  it('pause and resume carry the permissions of cancel and send', () => {
    const permissionOf = (name: 'pauseBroadcast' | 'resumeBroadcast' | 'cancelBroadcast' | 'sendBroadcast'): unknown =>
      Reflect.getMetadata(REQUIRE_PERMISSION_KEY, AdminBroadcastController.prototype[name]);
    assert.deepEqual(permissionOf('pauseBroadcast'), [{ resource: 'broadcasts', action: 'edit' }]);
    assert.deepEqual(permissionOf('pauseBroadcast'), permissionOf('cancelBroadcast'));
    assert.deepEqual(permissionOf('resumeBroadcast'), [{ resource: 'broadcasts', action: 'run' }]);
    assert.deepEqual(permissionOf('resumeBroadcast'), permissionOf('sendBroadcast'));
  });
});
