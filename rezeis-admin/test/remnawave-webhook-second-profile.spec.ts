import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { SubscriptionStatus } from '@prisma/client';

import { RemnawaveWebhookService } from '../src/modules/remnawave/services/remnawave-webhook.service';

/**
 * A REMNAWAVE EVENT ABOUT THE SECOND PROFILE IS NOT AN EVENT ABOUT THE
 * SUBSCRIPTION.
 *
 * A subscription of a plan of two parts is one row with two Remnawave
 * profiles. When the second part's traffic is spent Remnawave sets ONLY the
 * second profile LIMITED: the first goes on working, and the customer must not
 * be told «Подписка ограничена», nor see the row leave ACTIVE. The same holds
 * for every other state the second profile reports about itself.
 *
 * What the event may do: record that the customer connected (the merged link
 * puts both parts in one app), clear the link of a second profile an operator
 * deleted in Remnawave, so the next sync creates it again — and tell the part's
 * own traffic in words of the part (the owner, 29.11): «Трафик «Обход»
 * закончился» to the customer, and the operator's card under the part's own
 * types, never the subscription's.
 */

type Row = Record<string, unknown>;

const PART = { internalSquads: ['squad-bypass'], trafficLimit: 100, primaryLabel: 'Обычные', serverLabel: 'Обход', shownInApp: 'secondary' };

const USER = { id: 'user-1', telegramId: BigInt(4242), name: 'Дима', username: 'dizzable' };

function subscriptionRow(overrides: Row = {}): Row {
  return {
    id: 'sub-1',
    userId: 'user-1',
    createdAt: new Date('2026-11-01T00:00:00.000Z'),
    status: SubscriptionStatus.ACTIVE,
    trafficLimit: 300,
    deviceLimit: 3,
    expiresAt: new Date('2026-12-22T00:00:00.000Z'),
    planSnapshot: { name: 'Два в одном' },
    remnawaveId: '41',
    remnawavePanelId: 41,
    remnawavePanelUsername: 'ivan',
    secondPart: PART,
    secondTrafficLimit: 100,
    secondRemnawaveId: '77',
    secondConfigUrl: 'https://sub.example.com/77',
    user: USER,
    ...overrides,
  };
}

interface Emitted {
  readonly type: string;
  readonly metadata: Record<string, unknown>;
}

/**
 * The service over one table of subscriptions, with a `where` that is really
 * evaluated: a fake that answered every question with the same rows could not
 * tell "the event reached the subscription" from "it reached nothing".
 */
function buildService(
  rows: Row[],
  options: {
    readonly firstTrafficClaimed?: boolean;
    /** The customer's notices already written, as the dedup read finds them. */
    readonly earlierNotices?: ReadonlyArray<{ readonly type: string; readonly createdAt: Date; readonly payload: Row }>;
  } = {},
) {
  // The person's first traffic is claimed once, ever. By default it already
  // is: a profile whose traffic ran out connected long ago.
  let firstTrafficClaimed = options.firstTrafficClaimed ?? true;
  const emitted: Emitted[] = [];
  const notices: Row[] = [];
  const writes: Array<{ readonly where: Row; readonly data: Row }> = [];
  const connectWrites: unknown[][] = [];
  const firstTrafficClaims: Row[] = [];
  const noticeReads: Row[] = [];

  const matches = (row: Row, where: Row): boolean =>
    Object.entries(where).every(([key, condition]) => {
      if (condition === undefined) return true;
      if (key === 'OR') return (condition as Row[]).some((arm) => matches(row, arm));
      if (key === 'AND') return (condition as Row[]).every((arm) => matches(row, arm));
      // The autopay grace's exclusion, and any other Prisma `NOT`: the row is
      // matched by the inner clause and then negated (`autopay-grace.util.ts`).
      if (key === 'NOT') return !matches(row, condition as Row);
      // No row here is in the term model: `terms: { none }` holds, `terms: { some }` does not.
      if (key === 'terms') return 'none' in (condition as Row);
      if (condition !== null && typeof condition === 'object' && !(condition instanceof Date)) {
        const filter = condition as Row;
        if ('not' in filter) return filter['not'] === null || typeof filter['not'] !== 'object' ? row[key] !== filter['not'] : row[key] !== null && row[key] !== undefined;
        if ('in' in filter) return (filter['in'] as unknown[]).includes(row[key]);
        // A range on a date column, as `autopayGraceEndRange` builds one.
        if ('gte' in filter || 'lt' in filter || 'gt' in filter || 'lte' in filter) {
          const value = row[key];
          if (!(value instanceof Date)) return false;
          const at = value.getTime();
          if ('gte' in filter && at < (filter['gte'] as Date).getTime()) return false;
          if ('lt' in filter && at >= (filter['lt'] as Date).getTime()) return false;
          if ('gt' in filter && at <= (filter['gt'] as Date).getTime()) return false;
          if ('lte' in filter && at > (filter['lte'] as Date).getTime()) return false;
          return true;
        }
        throw new Error(`unsupported filter on ${key}: ${JSON.stringify(condition)}`);
      }
      return row[key] === condition;
    });

  const prisma = {
    remnawaveWebhookEvent: { create: async () => ({}) },
    subscription: {
      // Copies, as a database answers: the service reads a row BEFORE it
      // writes and compares the two.
      findMany: async ({ where }: { where: Row }) => rows.filter((row) => matches(row, where)).map((row) => ({ ...row })),
      findFirst: async ({ where }: { where: Row }) => {
        const row = rows.find((candidate) => matches(candidate, where));
        return row === undefined ? null : { ...row };
      },
      findUnique: async ({ where }: { where: { id: string } }) => {
        const row = rows.find((candidate) => candidate['id'] === where.id);
        return row === undefined ? null : { ...row };
      },
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        const hit = rows.filter((row) => matches(row, where));
        if (hit.length > 0) writes.push({ where, data });
        for (const row of hit) Object.assign(row, data);
        return { count: hit.length };
      },
      update: async ({ where, data }: { where: { id: string }; data: Row }) => {
        writes.push({ where, data });
        const row = rows.find((candidate) => candidate['id'] === where.id);
        if (row !== undefined) Object.assign(row, data);
        return row ?? {};
      },
    },
    // The second part's notice asks what was already written (its dedup).
    userNotificationEvent: {
      findMany: async ({ where }: { where: { type: string; createdAt: { gt: Date } } }) => {
        noticeReads.push(where as unknown as Row);
        return (options.earlierNotices ?? [])
          .filter((notice) => notice.type === where.type && notice.createdAt > where.createdAt.gt)
          .map((notice) => ({ payload: notice.payload }));
      },
    },
    user: {
      findUnique: async () => null,
      // `claimFirstTraffic`: the person's first traffic, claimed once.
      updateMany: async (args: Row) => {
        firstTrafficClaims.push(args);
        if (firstTrafficClaimed) return { count: 0 };
        firstTrafficClaimed = true;
        return { count: 1 };
      },
    },
    // `recordConnectEvidence` writes through one raw statement.
    $queryRaw: async (...args: unknown[]) => {
      connectWrites.push(args);
      return [{ subscription_id: 'sub-1' }];
    },
  };

  const service = new RemnawaveWebhookService(
    prisma as never,
    { webhookSecret: 'secret' } as never,
    {
      emit: (event: Emitted) => {
        emitted.push(event);
      },
      info: (type: string, _category: string, _message: string, metadata: Record<string, unknown>) => {
        emitted.push({ type, metadata });
      },
      warn: () => undefined,
      error: () => undefined,
    } as never,
    { getPanelUserUsage: async () => null } as never,
    { build: async (subscription: Row) => ({ subscriptionId: subscription['id'], plan: 'Два в одном' }) } as never,
    {
      create: async (notice: Row) => {
        notices.push(notice);
      },
    } as never,
  );

  return { service, rows, emitted, notices, writes, connectWrites, firstTrafficClaims, noticeReads };
}

/** A user event as a 3.x panel sends it about the SECOND profile. */
function secondProfileEvent(overrides: Row = {}): Record<string, unknown> {
  return {
    timestamp: new Date().toISOString(),
    data: {
      id: 77,
      username: 'ivan-2',
      description: 'Rezeis: вторая часть ivan',
      telegramId: null,
      email: null,
      status: 'LIMITED',
      expireAt: '2026-12-22T00:00:00.000Z',
      trafficLimitBytes: 100 * 1024 ** 3,
      hwidDeviceLimit: 3,
      userTraffic: { usedTrafficBytes: 100 * 1024 ** 3, lifetimeUsedTrafficBytes: 100 * 1024 ** 3, onlineAt: null, firstConnectedAt: null },
      ...overrides,
    },
  };
}

describe('user.limited about the second profile', () => {
  it('leaves the subscription ACTIVE with its own limits, and never tells anybody the subscription is limited', async () => {
    const { service, rows, emitted, notices, writes } = buildService([subscriptionRow()]);

    await service.handleEvent('user.limited', secondProfileEvent(), null);

    assert.equal(rows[0]['status'], SubscriptionStatus.ACTIVE);
    assert.equal(rows[0]['trafficLimit'], 300, "the second part's limit was mirrored onto the subscription");
    assert.deepEqual(writes, []);
    assert.equal(notices.some((notice) => notice['type'] === 'limited'), false, 'the customer was told «Подписка ограничена» about one part');
    assert.equal(
      emitted.some((event) => event.type === 'remnawave.user.limited'),
      false,
      'the event was forwarded as the subscription\'s own',
    );
  });

  it('tells the customer «Трафик «Обход» закончился» with the part\'s traffic, once', async () => {
    const { service, notices } = buildService([subscriptionRow()]);

    await service.handleEvent(
      'user.limited',
      secondProfileEvent({ userTraffic: { usedTrafficBytes: 100.5 * 1024 ** 3, lifetimeUsedTrafficBytes: 0, onlineAt: null, firstConnectedAt: null } }),
      null,
    );

    assert.deepEqual(notices, [
      {
        userId: 'user-1',
        type: 'second_part_limited',
        payload: {
          subscriptionId: 'sub-1',
          plan: 'Два в одном',
          part: 'Обход',
          primaryPart: 'Обычные',
          partTrafficLimitGb: 100,
          partTrafficUsedGb: 100.5,
        },
      },
    ]);
  });

  it('gives the operator the part\'s own card, naming the customer, the subscription and the part', async () => {
    const { service, emitted } = buildService([subscriptionRow()]);

    await service.handleEvent('user.limited', secondProfileEvent(), null);

    assert.deepEqual(emitted.map((event) => event.type), ['remnawave.user.second_part_limited']);
    const card = emitted[0]!.metadata;
    assert.equal(card['partLabel'], 'Обход');
    assert.equal(card['userId'], 'user-1');
    assert.equal(card['subscriptionId'], 'sub-1');
    assert.equal(card['remnawaveUsername'], 'ivan-2', 'the profile the card points at is the second one');
    assert.equal(card['trafficLimitBytes'], 100 * 1024 ** 3, "the part's limit, not the subscription's 300 GB");
  });

  it('a report made against a limit raised since — a top-up of the part — tells nobody', async () => {
    const { service, emitted, notices } = buildService([subscriptionRow({ secondTrafficLimit: 150 })]);

    await service.handleEvent('user.limited', secondProfileEvent(), null);

    assert.deepEqual(notices, []);
    assert.deepEqual(emitted, []);
  });

  it('a part made unlimited since, and a subscription that is not running, tell nobody either', async () => {
    for (const row of [subscriptionRow({ secondTrafficLimit: null }), subscriptionRow({ status: SubscriptionStatus.EXPIRED })]) {
      const { service, emitted, notices } = buildService([row]);

      await service.handleEvent('user.limited', secondProfileEvent(), null);

      assert.deepEqual(notices, []);
      assert.deepEqual(emitted, []);
    }
  });

  it('the same crossing reported twice within the hour is told once; after a traffic reset it is a new one', async () => {
    const told = { type: 'second_part_limited', createdAt: new Date(Date.now() - 10 * 60_000), payload: { subscriptionId: 'sub-1' } };
    const again = buildService([subscriptionRow()], { earlierNotices: [told] });
    await again.service.handleEvent('user.limited', secondProfileEvent(), null);
    assert.deepEqual(again.notices, [], 'the redelivered webhook told the customer twice');
    assert.equal(again.emitted.length, 1, 'the operator\'s card is the event\'s own and goes out');

    const afterReset = buildService([subscriptionRow()], { earlierNotices: [told] });
    await afterReset.service.handleEvent(
      'user.limited',
      secondProfileEvent({ lastTrafficResetAt: new Date(Date.now() - 5 * 60_000).toISOString() }),
      null,
    );
    assert.equal(afterReset.notices.length, 1);

    const otherSubscription = buildService([subscriptionRow()], {
      earlierNotices: [{ ...told, payload: { subscriptionId: 'sub-9' } }],
    });
    await otherSubscription.service.handleEvent('user.limited', secondProfileEvent(), null);
    assert.equal(otherSubscription.notices.length, 1, 'a notice about another subscription is not this one\'s');
  });

  it('ANTI-VACUITY: the same event about the FIRST profile limits the subscription and notifies', async () => {
    const { service, rows, emitted, notices } = buildService([subscriptionRow()]);

    await service.handleEvent(
      'user.limited',
      secondProfileEvent({ id: 41, username: 'ivan', description: 'name: Ivan\nreiwa_id: user-1', telegramId: 4242 }),
      null,
    );

    assert.equal(rows[0]['status'], SubscriptionStatus.LIMITED);
    assert.equal(notices.length, 1);
    assert.ok(emitted.some((event) => event.type === 'remnawave.user.limited'));
  });
});

describe('every other state the second profile reports about itself', () => {
  const STATES = [
    ['user.expired', 'EXPIRED'],
    ['user.disabled', 'DISABLED'],
    ['user.enabled', 'ACTIVE'],
    ['user.modified', 'ACTIVE'],
    ['user.expiration', 'ACTIVE'],
    ['user.traffic_reset', 'ACTIVE'],
  ] as const;

  for (const [event, panelStatus] of STATES) {
    it(`${event} writes nothing to the subscription and is not forwarded`, async () => {
      // A subscription the first profile has DISABLED: an ACTIVE read off the
      // second profile must not switch it back on either.
      const { service, rows, emitted, notices, writes } = buildService([
        subscriptionRow({ status: SubscriptionStatus.DISABLED }),
      ]);

      await service.handleEvent(
        event,
        secondProfileEvent({ status: panelStatus, expireAt: '2027-06-01T00:00:00.000Z', hwidDeviceLimit: 9, lastTrafficResetAt: '2026-11-20T00:00:00.000Z' }),
        null,
      );

      assert.equal(rows[0]['status'], SubscriptionStatus.DISABLED);
      assert.equal((rows[0]['expiresAt'] as Date).toISOString(), '2026-12-22T00:00:00.000Z');
      assert.equal(rows[0]['deviceLimit'], 3);
      assert.deepEqual(writes, []);
      assert.deepEqual(notices, []);
      assert.deepEqual(emitted, []);
    });
  }
});

describe('user.bandwidth_usage_threshold_reached about the second profile', () => {
  it('goes to the operator as the part\'s own threshold, writes nothing and tells the customer nothing', async () => {
    // Where the first part's threshold goes: the operator's card, and nothing
    // the customer is sent by itself.
    const { service, rows, emitted, notices, writes } = buildService([subscriptionRow({ status: SubscriptionStatus.DISABLED })]);

    await service.handleEvent(
      'user.bandwidth_usage_threshold_reached',
      secondProfileEvent({ status: 'ACTIVE', userTraffic: { usedTrafficBytes: 80 * 1024 ** 3, lifetimeUsedTrafficBytes: 0, onlineAt: null, firstConnectedAt: null } }),
      null,
    );

    assert.equal(rows[0]['status'], SubscriptionStatus.DISABLED);
    assert.deepEqual(writes, []);
    assert.deepEqual(notices, []);
    assert.deepEqual(emitted, [], 'a subscription that is not running hears nothing of one part');
  });

  it('on a running subscription: the card of remnawave.user.second_part_bandwidth_threshold with the part\'s traffic', async () => {
    const { service, emitted, notices } = buildService([subscriptionRow()]);

    await service.handleEvent(
      'user.bandwidth_usage_threshold_reached',
      secondProfileEvent({ status: 'ACTIVE', userTraffic: { usedTrafficBytes: 80 * 1024 ** 3, lifetimeUsedTrafficBytes: 0, onlineAt: null, firstConnectedAt: null } }),
      null,
    );

    assert.deepEqual(notices, []);
    assert.deepEqual(emitted.map((event) => event.type), ['remnawave.user.second_part_bandwidth_threshold']);
    assert.equal(emitted[0]!.metadata['usedTrafficBytes'], 80 * 1024 ** 3);
    assert.equal(emitted[0]!.metadata['partLabel'], 'Обход');
  });
});

describe('user.deleted about the second profile', () => {
  it('clears the link so the next sync creates the profile again, and leaves the subscription alone', async () => {
    const { service, rows, emitted, writes } = buildService([subscriptionRow()]);

    await service.handleEvent('user.deleted', secondProfileEvent({ status: 'ACTIVE' }), null);

    assert.equal(rows[0]['secondRemnawaveId'], null);
    assert.equal(rows[0]['secondConfigUrl'], null);
    assert.equal(rows[0]['status'], SubscriptionStatus.ACTIVE);
    assert.equal(rows[0]['remnawaveId'], '41');
    assert.deepEqual(
      writes.map((write) => write.data),
      [{ secondRemnawaveId: null, secondConfigUrl: null }],
    );
    assert.deepEqual(emitted, []);
  });

  it('a late event about a profile the subscription has already replaced clears nothing', async () => {
    // The sync created profile 78 after 77 was removed; 77's event arrives now.
    const { service, rows, writes } = buildService([subscriptionRow({ secondRemnawaveId: '78', secondConfigUrl: 'https://sub.example.com/78' })]);

    await service.handleEvent('user.deleted', secondProfileEvent({ status: 'ACTIVE' }), null);

    assert.equal(rows[0]['secondRemnawaveId'], '78');
    assert.equal(rows[0]['secondConfigUrl'], 'https://sub.example.com/78');
    assert.deepEqual(writes, []);
  });

  it('clears the record a DELETED subscription still holds', async () => {
    const { service, rows } = buildService([subscriptionRow({ status: SubscriptionStatus.DELETED })]);

    await service.handleEvent('user.deleted', secondProfileEvent({ status: 'ACTIVE' }), null);

    assert.equal(rows[0]['secondRemnawaveId'], null);
    assert.equal(rows[0]['status'], SubscriptionStatus.DELETED);
  });
});

describe('a connection on the second profile', () => {
  it('user.first_connected counts as the customer connecting: evidence on the subscription, first traffic claimed once', async () => {
    const { service, emitted, connectWrites, firstTrafficClaims, writes } = buildService([subscriptionRow()], {
      firstTrafficClaimed: false,
    });
    const connectedAt = new Date(Date.now() - 60_000).toISOString();

    await service.handleEvent(
      'user.first_connected',
      secondProfileEvent({
        status: 'ACTIVE',
        userTraffic: { usedTrafficBytes: 0, lifetimeUsedTrafficBytes: 0, onlineAt: connectedAt, firstConnectedAt: connectedAt },
      }),
      null,
    );

    assert.equal(connectWrites.length, 1, 'no connection evidence was written for the owning subscription');
    assert.equal(firstTrafficClaims.length, 1);
    assert.deepEqual(firstTrafficClaims[0]['where'] === undefined ? null : (firstTrafficClaims[0]['where'] as Row)['id'], 'user-1');
    // The person's first traffic names the customer and the subscription…
    const firstTraffic = emitted.find((event) => event.type === 'user.first_traffic');
    assert.ok(firstTraffic, 'the customer connecting through the second part was not announced');
    assert.equal(firstTraffic.metadata['userId'], 'user-1');
    assert.equal(firstTraffic.metadata['subscriptionId'], 'sub-1');
    // …and the per-profile card is the first profile's to send.
    assert.equal(emitted.some((event) => event.type === 'remnawave.user.first_connected'), false);
    assert.deepEqual(writes, []);
  });

  it('any event whose traffic block shows a connection records it too', async () => {
    const { service, connectWrites } = buildService([subscriptionRow()]);
    const connectedAt = new Date(Date.now() - 3_600_000).toISOString();

    await service.handleEvent(
      'user.modified',
      secondProfileEvent({
        status: 'ACTIVE',
        userTraffic: { usedTrafficBytes: 5, lifetimeUsedTrafficBytes: 5, onlineAt: connectedAt, firstConnectedAt: connectedAt },
      }),
      null,
    );

    assert.equal(connectWrites.length, 1);
  });

  it('user.not_connected about the second profile says nothing about the first: no check is recorded', async () => {
    const { service, connectWrites } = buildService([subscriptionRow()]);

    await service.handleEvent('user.not_connected', secondProfileEvent({ status: 'ACTIVE' }), null);

    assert.deepEqual(connectWrites, []);
  });
});

describe('telling a second profile from everything else', () => {
  it('a profile whose link was never written is recognised by its description and name', async () => {
    const { service, rows, emitted, notices, writes } = buildService([subscriptionRow({ secondRemnawaveId: null, secondConfigUrl: null })]);

    await service.handleEvent('user.limited', secondProfileEvent(), null);

    assert.equal(rows[0]['status'], SubscriptionStatus.ACTIVE);
    assert.deepEqual(writes, []);
    assert.deepEqual(notices, []);
    assert.deepEqual(emitted, []);
  });

  it('a second profile of a DELETED subscription is nobody\'s: nothing is written, nothing is forwarded', async () => {
    const { service, emitted, connectWrites, writes } = buildService([subscriptionRow({ status: SubscriptionStatus.DELETED })]);
    const connectedAt = new Date(Date.now() - 60_000).toISOString();

    await service.handleEvent(
      'user.first_connected',
      secondProfileEvent({ status: 'ACTIVE', userTraffic: { usedTrafficBytes: 0, lifetimeUsedTrafficBytes: 0, onlineAt: connectedAt, firstConnectedAt: connectedAt } }),
      null,
    );

    assert.deepEqual(connectWrites, []);
    assert.deepEqual(writes, []);
    assert.deepEqual(emitted, []);
  });

  it('a profile that is some live subscription\'s OWN first profile is never taken for a second one', async () => {
    // Another row records profile 41 as its second — a link that should not
    // exist. Subscription sub-1 still follows Remnawave through profile 41.
    const { service, rows, notices } = buildService([
      subscriptionRow(),
      subscriptionRow({ id: 'sub-2', userId: 'user-2', remnawaveId: '50', remnawavePanelId: 50, remnawavePanelUsername: 'petr', secondRemnawaveId: '41' }),
    ]);

    await service.handleEvent(
      'user.limited',
      secondProfileEvent({ id: 41, username: 'petr-2', description: 'name: Ivan\nreiwa_id: user-1', telegramId: 4242 }),
      null,
    );

    assert.equal(rows[0]['status'], SubscriptionStatus.LIMITED);
    assert.equal(rows[1]['status'], SubscriptionStatus.ACTIVE);
    assert.equal(notices.length, 1);
  });

  it('a customer\'s own profile whose name merely ends in -2 is handled as ever', async () => {
    const { service, rows, emitted } = buildService([
      subscriptionRow({ remnawaveId: '90', remnawavePanelId: 90, remnawavePanelUsername: 'rz-ivan-sub-2', secondPart: null, secondRemnawaveId: null }),
    ]);

    await service.handleEvent(
      'user.expired',
      secondProfileEvent({ id: 90, username: 'rz-ivan-sub-2', description: 'reiwa_id: user-1', telegramId: 4242, status: 'EXPIRED' }),
      null,
    );

    assert.equal(rows[0]['status'], SubscriptionStatus.EXPIRED);
    assert.ok(emitted.some((event) => event.type === 'remnawave.user.expired'));
  });

  it('an event about an ordinary profile asks nothing about second profiles', async () => {
    // The hot path: `second_remnawave_id` has no index, so the question must
    // cost nothing for a profile that cannot be one.
    const asked: Row[] = [];
    const { service } = buildService([subscriptionRow()]);
    const prisma = (service as unknown as { prismaService: { subscription: { findMany: (args: { where: Row }) => Promise<Row[]> } } }).prismaService;
    const findMany = prisma.subscription.findMany;
    prisma.subscription.findMany = async (args) => {
      asked.push(args.where);
      return findMany(args);
    };

    await service.handleEvent('user.modified', secondProfileEvent({ id: 41, username: 'ivan', description: 'reiwa_id: user-1', telegramId: 4242, status: 'ACTIVE' }), null);

    assert.equal(
      asked.some((where) => JSON.stringify(where).includes('secondRemnawaveId')),
      false,
      'an ordinary profile paid for a second-profile lookup',
    );
  });
});
