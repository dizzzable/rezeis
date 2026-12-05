import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { of } from 'rxjs';

import { BadRequestException } from '@nestjs/common';

import { RemnawaveApiService, LIVE_SESSION_NAME_LIMIT } from '../src/modules/remnawave/services/remnawave-api.service';
import {
  RemnawaveWebhookService,
  WEBHOOK_RECEIVER_PATH,
} from '../src/modules/remnawave/services/remnawave-webhook.service';

/**
 * The admin surface this wave added to the Remnawave adapter.
 *
 * Every case is about a distinction that used to collapse:
 *   • a LIVE session carries a numeric id only (B6) — naming it must address
 *     that id, and a non-decimal id must address NOBODY rather than be encoded
 *     into a path that resolves to another customer;
 *   • rotating the subscription link (C1) is irreversible, so the route must be
 *     the panel's revoke verb and nothing else;
 *   • `PATCH /api/hosts/` replaces the WHOLE tag array (D5) — sending only the
 *     changed tag would silently drop every other label on the host;
 *   • an infra-billing read that failed is `null`, never an empty list;
 *   • the webhook card must know when every payload is being refused (D2).
 */

interface Call {
  readonly method: string;
  readonly url: string;
  readonly data?: unknown;
}

const CONFIG = { host: 'remnawave', port: 3000, token: 'secret', webhookSecret: 'whsec' };

function serviceOver(routes: (input: Call) => unknown): {
  service: RemnawaveApiService;
  calls: Call[];
} {
  const calls: Call[] = [];
  const service = new RemnawaveApiService(
    {
      request: (input: { readonly method?: string; readonly url: string; readonly data?: unknown }) => {
        const call: Call = {
          method: (input.method ?? 'get').toLowerCase(),
          url: input.url,
          data: input.data,
        };
        calls.push(call);
        return of({ data: routes(call) });
      },
    } as never,
    CONFIG,
  );
  return { service, calls };
}

const USER_ROW = {
  id: 77,
  shortUuid: 'abc12345',
  username: 'alice',
  status: 'ACTIVE',
  telegramId: 5550001,
  email: null,
  tag: null,
  expireAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  userTraffic: { usedTrafficBytes: 10, lifetimeUsedTrafficBytes: 10, trafficLimitBytes: 100, trafficLimitStrategy: 'NO_RESET' },
  hwidDeviceLimit: 3,
  subscriptionUrl: 'https://sub.example/abc12345',
};

describe('B6 — a live session id can be named', () => {
  it('addresses the panel numeric id with GET /api/users/{id}', async () => {
    const { service, calls } = serviceOver(() => ({ response: USER_ROW }));

    const summary = await service.resolveRemnawaveUser({ panelId: '77' });

    assert.deepStrictEqual(calls.map((call) => call.url), ['/api/users/77']);
    assert.equal(summary?.username, 'alice');
    assert.equal(summary?.panelId, 77);
  });

  it('refuses a non-decimal id without asking the panel', async () => {
    const { service, calls } = serviceOver(() => ({ response: USER_ROW }));

    const summary = await service.resolveRemnawaveUser({ panelId: '../users/1' });

    // `PANEL_ROUTES.user` would have encoded it into a path; the refusal is
    // what keeps a garbage id from naming somebody else.
    assert.equal(summary, null);
    assert.deepStrictEqual(calls, []);
  });

  it('names a batch of session ids, each once, and skips what is not a decimal id', async () => {
    const { service, calls } = serviceOver(() => ({ response: USER_ROW }));

    const summaries = await service.resolveRemnawaveUsersByPanelIds(['77', '77', ' ', 'bar', '88']);

    assert.deepStrictEqual(calls.map((call) => call.url), ['/api/users/77', '/api/users/88']);
    assert.equal(summaries.length, 2);
  });

  it('bounds a batch lookup, so a big node does not become hundreds of panel calls', async () => {
    const { service, calls } = serviceOver(() => ({ response: USER_ROW }));
    const ids = Array.from({ length: LIVE_SESSION_NAME_LIMIT + 25 }, (_, index) => String(index + 1));

    await service.resolveRemnawaveUsersByPanelIds(ids);

    assert.equal(calls.length, LIVE_SESSION_NAME_LIMIT);
  });

  it('drops a profile the panel could not return instead of inventing one', async () => {
    const { service } = serviceOver(() => null);

    assert.deepStrictEqual(await service.resolveRemnawaveUsersByPanelIds(['77']), []);
  });
});

describe('C1 — link rotation from the admin side', () => {
  it('calls the panel revoke verb and returns the fresh link', async () => {
    const { service, calls } = serviceOver(() => ({ response: { subscriptionUrl: 'https://sub.example/new' } }));

    const result = await service.regeneratePanelUserSubscription('77');

    assert.deepStrictEqual(calls.map((call) => `${call.method} ${call.url}`), [
      'post /api/users/77/actions/revoke',
    ]);
    assert.deepStrictEqual(result, { subscriptionUrl: 'https://sub.example/new' });
  });
});

describe('D5 — a host tag is written without dropping the others', () => {
  const HOSTS = {
    response: [
      { uuid: 'h1', remark: 'DE', tags: ['PREMIUM'], address: 'a', port: 443 },
      { uuid: 'h2', remark: 'PL', tags: [], address: 'b', port: 443 },
    ],
  };

  it('reads the host, then sends the WHOLE tag list — not a delta', async () => {
    const { service, calls } = serviceOver((call) =>
      call.method === 'get' ? HOSTS : { response: { uuid: 'h1' } },
    );

    const result = await service.setHostTag('h1', 'REZEIS:SEPARATOR', true);

    assert.deepStrictEqual(result, { tags: ['PREMIUM', 'REZEIS:SEPARATOR'] });
    const write = calls.find((call) => call.method === 'patch');
    assert.equal(write?.url, '/api/hosts/');
    // The panel replaces `tags`, so `PREMIUM` must ride along or it is lost.
    assert.deepStrictEqual(write?.data, { uuid: 'h1', tags: ['PREMIUM', 'REZEIS:SEPARATOR'] });
  });

  it('removes just that tag and keeps the rest', async () => {
    const { service, calls } = serviceOver((call) =>
      call.method === 'get' ? HOSTS : { response: { uuid: 'h1' } },
    );

    const result = await service.setHostTag('h1', 'PREMIUM', false);

    assert.deepStrictEqual(result, { tags: [] });
    assert.deepStrictEqual(calls.find((call) => call.method === 'patch')?.data, {
      uuid: 'h1',
      tags: [],
    });
  });

  it('refuses a tag the panel would reject, before spending a request', async () => {
    const { service, calls } = serviceOver(() => HOSTS);

    await assert.rejects(() => service.setHostTag('h1', 'bad tag!', true), BadRequestException);
    assert.deepStrictEqual(calls, []);
  });

  it('answers null for a host that is not there — a missing host is not an empty tag list', async () => {
    const { service, calls } = serviceOver(() => HOSTS);

    assert.equal(await service.setHostTag('nope', 'REZEIS:SEPARATOR', true), null);
    assert.equal(calls.filter((call) => call.method === 'patch').length, 0);
  });
});

describe('A2 — per-node billing is read, and a failed read is not an empty one', () => {
  it('maps the per-node lines and the panel month tally', async () => {
    const { service, calls } = serviceOver(() => ({
      response: {
        totalBillingNodes: 1,
        billingNodes: [
          {
            uuid: 'b1',
            nodeUuid: 'n1',
            name: 'Hetzner DE',
            providerUuid: 'p1',
            provider: { uuid: 'p1', name: 'Hetzner' },
            node: { uuid: 'n1', name: 'DE 01', countryCode: 'DE' },
            nextBillingAt: '2027-01-15T00:00:00.000Z',
          },
        ],
        totalAvailableBillingNodes: 0,
        availableBillingNodes: [],
        stats: { upcomingNodesCount: 1, currentMonthPayments: 12, totalSpent: 240 },
      },
    }));

    const billing = await service.getInfraBillingNodes();

    assert.deepStrictEqual(calls.map((call) => call.url), ['/api/infra-billing/nodes']);
    assert.equal(billing?.nodes.length, 1);
    assert.equal(billing?.nodes[0]?.name, 'Hetzner DE');
    assert.equal(billing?.nodes[0]?.providerName, 'Hetzner');
    assert.equal(billing?.nextBillingAt, '2027-01-15T00:00:00.000Z');
    assert.deepStrictEqual(billing?.stats, {
      upcomingNodesCount: 1,
      currentMonthPayments: 12,
      totalSpent: 240,
    });
  });

  it('answers null, not [], when the body carries no records array', async () => {
    const { service } = serviceOver(() => ({ response: {} }));

    assert.equal(await service.getInfraBillingHistory(), null);
  });

  it('maps bill records with their unlabelled amount', async () => {
    const { service, calls } = serviceOver(() => ({
      response: {
        records: [
          {
            uuid: 'r1',
            providerUuid: 'p1',
            amount: 12.5,
            billedAt: '2026-12-01T00:00:00.000Z',
            provider: { uuid: 'p1', name: 'Hetzner' },
          },
        ],
        total: 1,
      },
    }));

    const records = await service.getInfraBillingHistory(10);

    assert.equal(calls[0]?.url, '/api/infra-billing/history?start=0&size=10');
    assert.deepStrictEqual(records, [
      {
        uuid: 'r1',
        providerUuid: 'p1',
        providerName: 'Hetzner',
        amount: 12.5,
        billedAt: '2026-12-01T00:00:00.000Z',
      },
    ]);
  });
});

describe('D2 — the webhook card sees what the logs saw', () => {
  function webhookService(options: {
    readonly secret: string | null;
    readonly last?: { eventType: string; createdAt: Date } | null;
    readonly lastDay?: number;
  }): RemnawaveWebhookService {
    const prisma = {
      remnawaveWebhookEvent: {
        findFirst: async () => options.last ?? null,
        count: async () => options.lastDay ?? 0,
      },
    };
    return new RemnawaveWebhookService(
      prisma as never,
      { ...CONFIG, webhookSecret: options.secret },
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
  }

  it('reports the receiver address and the last delivery', async () => {
    const service = webhookService({
      secret: 'whsec',
      last: { eventType: 'user.updated', createdAt: new Date('2026-12-05T10:00:00.000Z') },
      lastDay: 12,
    });

    const health = await service.getWebhookHealth();

    assert.equal(health.receiverPath, WEBHOOK_RECEIVER_PATH);
    assert.equal(health.secretConfigured, true);
    assert.equal(health.failClosed, false);
    assert.equal(health.lastEventType, 'user.updated');
    assert.equal(health.lastEventAt, '2026-12-05T10:00:00.000Z');
    assert.equal(health.eventsLastDay, 12);
  });

  it('says production fails closed without a secret', async () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const health = await webhookService({ secret: null }).getWebhookHealth();

      assert.equal(health.secretConfigured, false);
      assert.equal(health.failClosed, true);
      assert.equal(health.lastEventAt, null);
    } finally {
      process.env.NODE_ENV = previous;
    }
  });

  it('counts refused payloads since the process start', async () => {
    const service = webhookService({ secret: 'whsec' });

    assert.equal((await service.getWebhookHealth()).rejectedSinceStart, 0);
    service.logRejectedSignature(true, '203.0.113.9');
    service.logRejectedSignature(false, null);

    const health = await service.getWebhookHealth();
    assert.equal(health.rejectedSinceStart, 2);
    assert.notEqual(health.lastRejectedAt, null);
  });
});
