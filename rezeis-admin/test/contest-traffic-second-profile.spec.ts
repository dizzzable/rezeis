import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { SubscriptionStatus } from '@prisma/client';

import { ContestTrafficService } from '../src/modules/contests/services/contest-traffic.service';
import { strictOk } from '../src/modules/remnawave/interfaces/remnawave-strict-outcome.interface';

/**
 * A TRAFFIC LEADERBOARD COUNTS BOTH PARTS OF A SUBSCRIPTION FOR ITS CUSTOMER.
 *
 * A subscription of two parts has two Remnawave users, and what the customer
 * uses through the second part's servers is counted on the second one. No row
 * links that user as its own profile, so its traffic was nobody's: a customer
 * who used only the second part stood at zero.
 */

type Row = Record<string, unknown>;

const NOW = new Date('2026-11-28T12:00:00.000Z');
const GB = 1024 ** 3;
const PART = { internalSquads: ['squad-bypass'], trafficLimit: 100, primaryLabel: 'Обычные', serverLabel: 'Обход', shownInApp: 'secondary' };

function subscription(overrides: Row = {}): Row {
  return {
    id: 'sub-ivan',
    userId: 'user-ivan',
    createdAt: new Date('2026-10-01T00:00:00.000Z'),
    status: SubscriptionStatus.ACTIVE,
    remnawaveId: '41',
    remnawavePanelId: 41,
    remnawavePanelUsername: 'ivan',
    secondPart: PART,
    secondRemnawaveId: '77',
    ...overrides,
  };
}

function panelUser(panelId: number, username: string, lifetimeGb: number, extra: Row = {}): Row {
  return {
    uuid: String(panelId),
    panelId,
    username,
    description: null,
    telegramId: null,
    email: null,
    userTraffic: { usedTrafficBytes: 0, lifetimeUsedTrafficBytes: lifetimeGb * GB, onlineAt: null, firstConnectedAt: null },
    ...extra,
  };
}

function harness(subscriptions: readonly Row[], users: readonly Row[], known: readonly Row[] = []) {
  const created: Row[] = [];
  const prisma = {
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => run(prisma),
    contest: {
      findMany: async () => [{ id: 'contest-1', startAt: new Date('2026-11-01T00:00:00.000Z'), endAt: new Date('2026-12-01T00:00:00.000Z'), trafficReadAt: null }],
      updateMany: async () => ({ count: 1 }),
    },
    subscription: {
      // Two reads: the rows that link a profile as their own, and the rows
      // with a second part. Both are answered from the same table.
      findMany: async (args: { where: { OR: Row[] } }) =>
        'secondRemnawaveId' in args.where.OR[0]
          ? subscriptions.filter((row) => row['secondRemnawaveId'] !== null || row['secondPart'] !== null)
          : subscriptions.filter((row) => row['remnawaveId'] !== null || row['remnawavePanelId'] !== null),
    },
    contestTrafficCounter: {
      findMany: async () => known,
      createMany: async (args: { data: Row[] }) => {
        created.push(...args.data);
        return { count: args.data.length };
      },
    },
    $executeRaw: async () => 0,
  };
  const remnawave = { strictGetAllPanelUsers: async () => strictOk({ users, total: users.length, complete: true }) };
  return { service: new ContestTrafficService(prisma as never, remnawave as never), created };
}

const byProfile = (created: readonly Row[]): Record<string, unknown> =>
  Object.fromEntries(created.map((row) => [row['remnawaveId'], row['userId']]));

describe('a traffic leaderboard and a subscription of two parts', () => {
  it("counts the second profile's traffic for the customer, in a counter of its own", async () => {
    const { service, created } = harness(
      [subscription()],
      [panelUser(41, 'ivan', 10), panelUser(77, 'ivan-2', 30, { description: 'Rezeis: вторая часть ivan' })],
    );

    assert.equal(await service.readDue(NOW), 1);

    assert.deepEqual(byProfile(created), { '41': 'user-ivan', '77': 'user-ivan' });
    const second = created.find((row) => row['remnawaveId'] === '77');
    assert.equal(second?.['lastBytes'], BigInt(30 * GB));
  });

  it("starts the second profile's counter like the subscription's own: nothing counted before the first reading", async () => {
    // The subscription is older than the contest, so what the profile had used
    // by the first reading is not the contest's.
    const { service, created } = harness([subscription()], [panelUser(77, 'ivan-2', 30)]);

    await service.readDue(NOW);

    assert.equal(created[0]['startBytes'], BigInt(30 * GB));
  });

  it('counts a second profile of a DELETED subscription, or one two rows record, for nobody', async () => {
    const deleted = harness([subscription({ status: SubscriptionStatus.DELETED, remnawaveId: null, remnawavePanelId: null })], [panelUser(77, 'ivan-2', 30)]);
    await deleted.service.readDue(NOW);
    assert.deepEqual(deleted.created, []);

    const twice = harness(
      [subscription(), subscription({ id: 'sub-petr', userId: 'user-petr', remnawaveId: '50', remnawavePanelId: 50 })],
      [panelUser(77, 'ivan-2', 30)],
    );
    await twice.service.readDue(NOW);
    assert.deepEqual(twice.created, []);
  });

  it('a row that links the panel user as its own profile still comes first', async () => {
    // Profile 77 is Petr's own, and another row records it as a second
    // profile: Petr's traffic stays Petr's.
    const { service, created } = harness(
      [subscription(), subscription({ id: 'sub-petr', userId: 'user-petr', remnawaveId: '77', remnawavePanelId: 77, secondPart: null, secondRemnawaveId: null })],
      [panelUser(77, 'petr', 30, { telegramId: 5151 })],
    );

    await service.readDue(NOW);

    assert.deepEqual(byProfile(created), { '77': 'user-petr' });
  });

  it('ANTI-VACUITY: a panel user nobody links and nobody records is counted for nobody', async () => {
    const { service, created } = harness([subscription({ secondPart: null, secondRemnawaveId: null })], [panelUser(77, 'ivan-2', 30)]);

    await service.readDue(NOW);

    assert.deepEqual(created, []);
  });
});
