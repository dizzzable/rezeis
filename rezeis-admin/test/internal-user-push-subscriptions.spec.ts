import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { WebPushService } from '../src/modules/push/services/web-push.service';

/**
 * «Устройства с push» — the subscriber's own browser list (D4).
 *
 * The cabinet had ONE switch, and it could only ever describe the browser it was
 * drawn in: push still arriving on an old phone, or in a browser the customer no
 * longer uses, was neither visible nor removable from the cabinet. The route
 * behind this list is account-scoped and reads the panel's own rows.
 *
 * What is pinned here is the part that matters beyond "it returns rows": a push
 * endpoint is a CAPABILITY URL, so only its host may leave the panel, and a
 * removal is scoped by `userId` in the WHERE clause rather than checked after
 * the fact.
 */

const STUB_SETTINGS = {
  getDecryptedWebPushConfig: async () => null,
};

const NOW = new Date('2026-12-05T10:00:00.000Z');

function row(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'sub-1',
    userId: 'user-1',
    // The secret half of the endpoint — must never reach the answer.
    endpoint: 'https://fcm.googleapis.com/wp/AAAA-secret-token/send',
    p256dhKey: 'p256dh',
    authKey: 'auth',
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
    failureCount: 0,
    createdAt: NOW,
    lastSeenAt: NOW,
    ...overrides,
  };
}

function buildService(prisma: Record<string, unknown>): WebPushService {
  return new WebPushService(prisma as never, STUB_SETTINGS as never);
}

describe('WebPushService.listSubscriptions', () => {
  it('lists the account rows with the endpoint HOST and never the endpoint', async () => {
    const calls: unknown[] = [];
    const service = buildService({
      webPushSubscription: {
        findMany: async (args: unknown) => {
          calls.push(args);
          return [row()];
        },
      },
    });

    const subscriptions = await service.listSubscriptions('user-1');

    assert.deepStrictEqual(calls, [
      { where: { userId: 'user-1' }, orderBy: { lastSeenAt: 'desc' } },
    ]);
    assert.deepStrictEqual(subscriptions, [
      {
        id: 'sub-1',
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
        endpointHost: 'fcm.googleapis.com',
        createdAt: '2026-12-05T10:00:00.000Z',
        lastSeenAt: '2026-12-05T10:00:00.000Z',
        failureCount: 0,
      },
    ]);
    // Belt and braces: the secret path is nowhere in what the cabinet receives.
    assert.equal(JSON.stringify(subscriptions).includes('secret-token'), false);
    assert.equal(JSON.stringify(subscriptions).includes('endpoint"'), false);
  });

  it('answers a hostless endpoint with `null` rather than throwing', async () => {
    const service = buildService({
      webPushSubscription: {
        findMany: async () => [row({ endpoint: 'not a url' })],
      },
    });

    const [only] = await service.listSubscriptions('user-1');

    assert.equal(only?.endpointHost, null);
  });
});

describe('WebPushService.removeSubscription', () => {
  it('deletes by id AND account in one WHERE clause', async () => {
    const calls: unknown[] = [];
    const service = buildService({
      webPushSubscription: {
        deleteMany: async (args: unknown) => {
          calls.push(args);
          return { count: 1 };
        },
      },
    });

    const result = await service.removeSubscription({
      userId: 'user-1',
      subscriptionId: 'sub-1',
    });

    assert.deepStrictEqual(calls, [{ where: { id: 'sub-1', userId: 'user-1' } }]);
    assert.deepStrictEqual(result, { removed: true });
  });

  it('answers "not removed" for an id that is not the account\'s own', async () => {
    const service = buildService({
      webPushSubscription: { deleteMany: async () => ({ count: 0 }) },
    });

    const result = await service.removeSubscription({
      userId: 'user-1',
      subscriptionId: 'somebody-elses',
    });

    assert.deepStrictEqual(result, { removed: false });
  });
});
