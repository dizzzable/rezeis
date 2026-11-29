import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { SubscriptionStatus, SyncJobStatus } from '@prisma/client';

import {
  PANEL_PROFILE_COMPARISON_MAX_CUSTOMERS,
  PANEL_PROFILE_COMPARISON_MAX_UNKNOWN_OWNERS,
  PanelProfileComparisonService,
} from '../src/modules/profile-sync/panel-profile-comparison.service';
import {
  strictInvalidContract,
  strictOk,
  strictUnavailable,
} from '../src/modules/remnawave/interfaces/remnawave-strict-outcome.interface';

/**
 * The per-customer comparison (owner's decision, 24.09.2026): every Remnawave
 * profile whose `reiwa_id` line names a customer, set against that customer's
 * live subscriptions — and the ONE automatic link it may make.
 *
 * The owner's worry is the frame: «мы не удалим случайно чужую подписку». So
 * every case that may not link asserts the table is untouched, and every case
 * that links pins WHICH row got WHICH profile and what it held before.
 */

type Row = Record<string, unknown>;

/** Evaluates the Prisma `where` shapes the service uses; anything else throws. */
function matches(row: Row, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([field, condition]) => {
    if (field === 'OR') return (condition as Row[]).some((alt) => matches(row, alt));
    if (condition !== null && typeof condition === 'object' && !Array.isArray(condition)) {
      const operators = condition as Record<string, unknown>;
      if ('in' in operators) return (operators['in'] as unknown[]).includes(row[field]);
      if ('not' in operators) return row[field] !== operators['not'];
      throw new Error(`unsupported operator ${JSON.stringify(condition)}`);
    }
    return row[field] === condition;
  });
}

function pick(row: Row, select: Record<string, boolean> | undefined): Row {
  return select === undefined ? { ...row } : Object.fromEntries(Object.keys(select).map((key) => [key, row[key]]));
}

interface Harness {
  readonly client: unknown;
  readonly subscriptions: Row[];
  readonly writes: Array<{ where: Row; data: Row }>;
  readonly locks: string[];
  /** Runs inside the transaction, after the lock and before the probe. */
  beforeProbe: (() => void) | null;
  /** Every profile-facts stamp sent outside a transaction: the ids it named and its values. */
  readonly stamps: Array<{ ids: string[]; values: unknown[] }>;
  /** Set to make every stamp fail. */
  failStamp: boolean;
}

function harness(input: {
  users?: string[];
  subscriptions?: Row[];
  jobs?: Row[];
  /** The audit log: `action` and `metadata.userId`, as the deletions write them. */
  audit?: Array<{ action: string; userId: string; at: Date }>;
}): Harness {
  const users = (input.users ?? ['user-1']).map((id) => ({ id }));
  const subscriptions = input.subscriptions ?? [];
  const jobs = input.jobs ?? [];
  const audit = input.audit ?? [];
  const writes: Array<{ where: Row; data: Row }> = [];
  const locks: string[] = [];
  const state: Harness = {
    client: null,
    subscriptions,
    writes,
    locks,
    beforeProbe: null,
    stamps: [],
    failStamp: false,
  };
  const subscription = {
    findMany: async (args: { where: Record<string, unknown>; select?: Record<string, boolean> }) =>
      subscriptions.filter((row) => matches(row, args.where)).map((row) => pick(row, args.select)),
    updateMany: async (args: { where: Record<string, unknown>; data: Row }) => {
      const hit = subscriptions.filter((row) => matches(row, args.where));
      writes.push({ where: args.where, data: args.data });
      hit.forEach((row) => Object.assign(row, args.data));
      return { count: hit.length };
    },
  };
  (state as { client: unknown }).client = {
    user: {
      findMany: async (args: { where: Record<string, unknown> }) => users.filter((row) => matches(row, args.where)),
    },
    // The deletions read: the newest audit row of the action asked, per user asked.
    $queryRaw: async (query: { values?: unknown[] }) => {
      const [action, userIds] = (query.values ?? []) as [string, string[]];
      const newest = new Map<string, Date>();
      for (const entry of audit) {
        if (entry.action !== action || !userIds.includes(entry.userId)) continue;
        const known = newest.get(entry.userId);
        if (known === undefined || entry.at > known) newest.set(entry.userId, entry.at);
      }
      return [...newest.entries()].map(([userId, deletedAt]) => ({ userId, deletedAt }));
    },
    subscription,
    // The profile-facts stamp (`stampRemnawaveProfileFacts`): its ids are the
    // one array among the statement's values.
    $executeRaw: async (query: { values?: unknown[] }) => {
      if (state.failStamp) throw new Error('stamp refused');
      const values = (query.values ?? []).slice();
      const ids = (values.find((value): value is string[] => Array.isArray(value)) ?? []).slice();
      state.stamps.push({ ids, values });
      return ids.length;
    },
    profileSyncJob: {
      findMany: async (args: { where: Record<string, unknown>; select?: Record<string, boolean> }) =>
        jobs.filter((row) => matches(row, args.where)).map((row) => pick(row, args.select)),
    },
    $transaction: async (callback: (tx: unknown) => Promise<unknown>) =>
      callback({
        $executeRaw: async (query: { values?: unknown[] }) => {
          locks.push(String(query.values?.[0]));
          return 1;
        },
        // The collision probe under the lock: any OTHER live row naming the
        // profile by either identifier.
        $queryRaw: async (query: { values?: unknown[] }) => {
          state.beforeProbe?.();
          const [candidateId, remnawaveId, panelId] = query.values ?? [];
          return subscriptions
            .filter(
              (row) =>
                row['id'] !== candidateId &&
                row['status'] !== SubscriptionStatus.DELETED &&
                (row['remnawaveId'] === remnawaveId || row['remnawavePanelId'] === panelId),
            )
            .slice(0, 1)
            .map((row) => ({ id: row['id'] }));
        },
        subscription,
      }),
  };
  return state;
}

function profile(panelId: number, description: string | null, extra: Row = {}): Row {
  return {
    uuid: String(panelId),
    panelId,
    username: `rz_user_${panelId}`,
    status: 'ACTIVE',
    subscriptionUrl: `https://sub.example.test/SHORT${panelId}`,
    createdAt: '2026-09-01T10:00:00.000Z',
    description,
    userTraffic: { usedTrafficBytes: 1024, lifetimeUsedTrafficBytes: 2048, onlineAt: null, firstConnectedAt: null },
    ...extra,
  };
}

function subscription(id: string, extra: Row = {}): Row {
  return {
    id,
    userId: 'user-1',
    status: SubscriptionStatus.ACTIVE,
    remnawaveId: null,
    remnawavePanelId: null,
    remnawavePanelUsername: null,
    configUrl: null,
    remnawavePendingUsername: 'rz_user_pending',
    remnawavePendingOwnerId: 'user-1',
    ...extra,
  };
}

function service(prisma: Harness, users: Row[] | { outcome: unknown }): PanelProfileComparisonService {
  const outcome = Array.isArray(users)
    ? strictOk({ users, total: users.length, complete: true })
    : users.outcome;
  return new PanelProfileComparisonService(prisma.client as never, {
    strictGetAllPanelUsers: async () => outcome,
  } as never);
}

async function compareOk(prisma: Harness, users: Row[] | { outcome: unknown }) {
  const outcome = await service(prisma, users).compare(new Date('2026-09-24T12:00:00.000Z'));
  assert.equal(outcome.kind, 'ok');
  if (outcome.kind !== 'ok') throw new Error('unreachable');
  return outcome.result;
}

describe('PanelProfileComparisonService — the one automatic link', () => {
  it("links the customer's one extra profile to their one subscription with an empty link", async () => {
    const prisma = harness({ subscriptions: [subscription('sub-a')] });

    const result = await compareOk(prisma, [profile(4711, 'name: Ann\nreiwa_id: user-1')]);

    assert.equal(result.autoLinked, 1);
    const row = prisma.subscriptions[0];
    assert.equal(row['remnawaveId'], '4711');
    assert.equal(row['remnawavePanelId'], 4711);
    assert.equal(row['remnawavePanelUsername'], 'rz_user_4711');
    assert.equal(row['configUrl'], 'https://sub.example.test/SHORT4711');
    assert.equal(row['remnawavePendingUsername'], null, 'nothing is left for a CREATE to look for');
    assert.equal(row['remnawavePendingOwnerId'], null);
    assert.deepEqual(prisma.locks, ['remnawave-profile:4711'], 'the same advisory lock every link takes');
    assert.deepEqual(result.links, [
      {
        subscriptionId: 'sub-a',
        userId: 'user-1',
        previousRemnawaveId: null,
        previousPanelId: null,
        remnawaveId: '4711',
        panelId: 4711,
        panelUsername: 'rz_user_4711',
        proof: 'reiwa_id',
      },
    ]);
    const [customer] = result.customers;
    assert.equal(customer?.userId, 'user-1');
    assert.equal(customer?.profiles[0]?.autoLink, 'linked');
    assert.equal(customer?.profiles[0]?.autoLinkedSubscriptionId, 'sub-a');
    assert.equal(customer?.profiles[0]?.autoLinkedAt, '2026-09-24T12:00:00.000Z');
  });

  it('rewrites a non-decimal link (a 2.x uuid kept after the upgrade) the same way, and records what it held', async () => {
    const uuid = '330f2b38-1f1e-4f6a-9f2b-0a1b2c3d4e5f';
    const prisma = harness({ subscriptions: [subscription('sub-a', { remnawaveId: uuid })] });

    const result = await compareOk(prisma, [profile(4711, 'reiwa_id: user-1')]);

    assert.equal(prisma.subscriptions[0]['remnawaveId'], '4711');
    assert.equal(result.links[0]?.previousRemnawaveId, uuid);
    // The fence is what the row held when it was read, the uuid included.
    assert.equal(prisma.writes[0]?.where['remnawaveId'], uuid);
  });

  it('writes nothing but the link: our own ids never change', async () => {
    const prisma = harness({ subscriptions: [subscription('sub-a')] });

    await compareOk(prisma, [profile(4711, 'reiwa_id: user-1')]);

    assert.deepEqual(Object.keys(prisma.writes[0]?.data ?? {}).sort(), [
      'configUrl',
      'remnawaveId',
      'remnawavePanelId',
      'remnawavePanelUsername',
      'remnawavePendingOwnerId',
      'remnawavePendingUsername',
    ]);
    assert.equal(prisma.subscriptions[0]['id'], 'sub-a');
    assert.equal(prisma.subscriptions[0]['userId'], 'user-1');
  });

  it('links when the subscription_id line names that very subscription, and says so in the proof', async () => {
    const prisma = harness({ subscriptions: [subscription('sub-a')] });

    const result = await compareOk(prisma, [profile(4711, 'reiwa_id: user-1\nsubscription_id: sub-a')]);

    assert.equal(result.links[0]?.proof, 'reiwa_id+subscription_id');
    assert.equal(result.customers[0]?.profiles[0]?.subscriptionMarker, 'sub-a');
  });
});

describe('PanelProfileComparisonService — never a guess', () => {
  it('two subscriptions without a link: listed, not linked', async () => {
    const prisma = harness({ subscriptions: [subscription('sub-a'), subscription('sub-b')] });

    const result = await compareOk(prisma, [profile(4711, 'reiwa_id: user-1')]);

    assert.equal(result.customers[0]?.profiles[0]?.autoLink, 'severalSubscriptions');
    assert.deepEqual(prisma.writes, []);
  });

  it('two extra profiles: listed, not linked', async () => {
    const prisma = harness({ subscriptions: [subscription('sub-a')] });

    const result = await compareOk(prisma, [profile(4711, 'reiwa_id: user-1'), profile(4712, 'reiwa_id: user-1')]);

    assert.deepEqual(
      result.customers[0]?.profiles.map((entry) => entry.autoLink),
      ['severalProfiles', 'severalProfiles'],
    );
    assert.deepEqual(prisma.writes, []);
  });

  it('a subscription_id line naming another subscription refuses the link', async () => {
    const prisma = harness({ subscriptions: [subscription('sub-a')] });

    const result = await compareOk(prisma, [profile(4711, 'reiwa_id: user-1\nsubscription_id: sub-other')]);

    assert.equal(result.customers[0]?.profiles[0]?.autoLink, 'subscriptionMarkerMismatch');
    assert.deepEqual(prisma.writes, []);
  });

  it('the one candidate recording ANOTHER profile id refuses the link', async () => {
    const prisma = harness({ subscriptions: [subscription('sub-a', { remnawavePanelId: 9999 })] });

    const result = await compareOk(prisma, [profile(4711, 'reiwa_id: user-1')]);

    assert.equal(result.customers[0]?.profiles[0]?.autoLink, 'subscriptionRecordsAnotherProfile');
    assert.deepEqual(prisma.writes, []);
  });

  it('a sync job in flight decides first', async () => {
    const prisma = harness({
      subscriptions: [subscription('sub-a')],
      jobs: [{ subscriptionId: 'sub-a', status: SyncJobStatus.RUNNING }],
    });

    const result = await compareOk(prisma, [profile(4711, 'reiwa_id: user-1')]);

    assert.equal(result.customers[0]?.profiles[0]?.autoLink, 'syncInFlight');
    assert.deepEqual(prisma.writes, []);
  });

  it('a finished sync job does not hold the link back', async () => {
    const prisma = harness({
      subscriptions: [subscription('sub-a')],
      jobs: [{ subscriptionId: 'sub-a', status: SyncJobStatus.FAILED }],
    });

    const result = await compareOk(prisma, [profile(4711, 'reiwa_id: user-1')]);

    assert.equal(result.autoLinked, 1);
  });

  it("a profile another customer's live row links is listed with that row and never taken", async () => {
    const prisma = harness({
      users: ['user-1', 'user-9'],
      subscriptions: [
        subscription('sub-a'),
        subscription('sub-z', { userId: 'user-9', remnawaveId: '4711', remnawavePanelId: 4711 }),
      ],
    });

    const result = await compareOk(prisma, [profile(4711, 'reiwa_id: user-1')]);

    const entry = result.customers[0]?.profiles[0];
    assert.equal(entry?.autoLink, 'takenByOtherRow');
    assert.equal(entry?.linkedBySubscriptionId, 'sub-z');
    assert.deepEqual(prisma.writes, []);
  });

  it("a profile one of the customer's own live rows links is not extra at all", async () => {
    const prisma = harness({
      subscriptions: [
        subscription('sub-a', { remnawaveId: '4711', remnawavePanelId: 4711 }),
        subscription('sub-b'),
      ],
    });

    const result = await compareOk(prisma, [profile(4711, 'reiwa_id: user-1')]);

    assert.deepEqual(result.customers, []);
    assert.deepEqual(prisma.writes, []);
  });

  it('a row that names the profile only by its numeric panel id links it too', async () => {
    const prisma = harness({
      subscriptions: [subscription('sub-a', { remnawaveId: 'abc', remnawavePanelId: 4711 })],
    });

    const result = await compareOk(prisma, [profile(4711, 'reiwa_id: user-1')]);

    assert.deepEqual(result.customers, [], 'the walk rewrites that spelling; the comparison has nothing to add');
  });

  it('profiles with no owner line, or lines naming two owners, are counted and left alone', async () => {
    const prisma = harness({ subscriptions: [subscription('sub-a')] });

    const result = await compareOk(prisma, [
      profile(4711, 'imported from a donor'),
      profile(4712, 'reiwa_id: user-1\nreiwa_id: user-9'),
      profile(4713, 'name: reiwa_id: user-1'),
    ]);

    assert.equal(result.profilesWithoutOwner, 3);
    assert.deepEqual(result.customers, []);
    assert.deepEqual(prisma.writes, []);
  });

  it('an owner who is not a user of this install is listed APART, never as a customer and never linked', async () => {
    // A customer deleted here whose profile the deletion could not remove, or
    // another install's on a shared Remnawave (reviews R2b-04, R3b-03): the
    // line names a user that exists nowhere here.
    const prisma = harness({ users: [], subscriptions: [] });

    const result = await compareOk(prisma, [profile(4711, 'reiwa_id: user-gone')]);

    assert.deepEqual(result.customers, []);
    assert.equal(result.truncated, false);
    assert.deepEqual(result.unknownOwners, [
      {
        userId: 'user-gone',
        deletedAt: null,
        profiles: [
          {
            profileId: '4711',
            username: 'rz_user_4711',
            status: 'ACTIVE',
            createdAt: '2026-09-01T10:00:00.000Z',
            usedTrafficBytes: 1024,
            subscriptionMarker: null,
            linkedBySubscriptionId: null,
            autoLink: 'ownerNotInPanel',
            autoLinkedSubscriptionId: null,
            autoLinkedAt: null,
          },
        ],
      },
    ]);
    assert.equal(result.unknownOwnersTotal, 1);
    assert.deepEqual(prisma.writes, []);
  });

  it('a missing owner\'s profile a live row links, or a DELETED row names, is said so like a customer\'s', async () => {
    const prisma = harness({
      users: ['user-9'],
      subscriptions: [
        subscription('sub-z', { userId: 'user-9', remnawaveId: '4711', remnawavePanelId: 4711 }),
        subscription('sub-old', { userId: 'user-9', status: SubscriptionStatus.DELETED, remnawaveId: '4712', remnawavePanelId: 4712 }),
      ],
    });

    const result = await compareOk(prisma, [profile(4711, 'reiwa_id: user-gone'), profile(4712, 'reiwa_id: user-gone')]);

    assert.deepEqual(
      result.unknownOwners[0]?.profiles.map((entry) => [entry.profileId, entry.autoLink, entry.linkedBySubscriptionId]),
      [
        ['4711', 'takenByOtherRow', 'sub-z'],
        ['4712', 'namedByDeletedSubscription', 'sub-old'],
      ],
    );
    assert.deepEqual(prisma.writes, []);
  });

  it('a customer of this install with no live subscription at all is still listed with their profile', async () => {
    const prisma = harness({ users: ['user-1'], subscriptions: [] });

    const result = await compareOk(prisma, [profile(4711, 'reiwa_id: user-1')]);

    assert.equal(result.customers[0]?.userId, 'user-1');
    assert.equal(result.customers[0]?.profiles[0]?.autoLink, 'noSubscriptionWithoutLink');
    assert.deepEqual(prisma.writes, []);
  });

  it('a DELETED subscription without a link is not a candidate', async () => {
    const prisma = harness({
      subscriptions: [subscription('sub-old', { status: SubscriptionStatus.DELETED })],
    });

    const result = await compareOk(prisma, [profile(4711, 'reiwa_id: user-1')]);

    assert.equal(result.customers[0]?.profiles[0]?.autoLink, 'noSubscriptionWithoutLink');
    assert.deepEqual(prisma.writes, []);
  });

  it('a profile a DELETED subscription still names is that subscription\'s: listed, never given to another', async () => {
    const prisma = harness({
      subscriptions: [
        subscription('sub-new'),
        subscription('sub-gone', { status: SubscriptionStatus.DELETED, remnawaveId: '4711', remnawavePanelId: 4711 }),
      ],
    });

    const result = await compareOk(prisma, [profile(4711, 'reiwa_id: user-1')]);

    const entry = result.customers[0]?.profiles[0];
    assert.equal(entry?.autoLink, 'namedByDeletedSubscription');
    assert.equal(entry?.linkedBySubscriptionId, 'sub-gone');
    assert.deepEqual(prisma.writes, [], 'the new subscription is not handed the deleted one\'s profile');
  });

  it('a profile a DELETED subscription names does not make another free profile ambiguous', async () => {
    const prisma = harness({
      subscriptions: [
        subscription('sub-new'),
        subscription('sub-gone', { status: SubscriptionStatus.DELETED, remnawaveId: '4711', remnawavePanelId: 4711 }),
      ],
    });

    const result = await compareOk(prisma, [profile(4711, 'reiwa_id: user-1'), profile(4712, 'reiwa_id: user-1')]);

    assert.equal(result.autoLinked, 1);
    assert.equal(prisma.subscriptions[0]['remnawaveId'], '4712');
  });
});

/**
 * ONE REMNAWAVE, TWO INSTALLS (review R2b-04). The other install writes the same
 * `reiwa_id` lines for ITS users — ids that exist nowhere here. Sorted and cut
 * to the cap before anybody asked whether they are customers here, 500 of them
 * filled the list: this install's own customers were never compared or linked.
 */
describe('PanelProfileComparisonService — a Remnawave shared with another install', () => {
  it("keeps the other install's customers OUT of the customers' cap: this install's customer is compared and linked", async () => {
    assert.equal(PANEL_PROFILE_COMPARISON_MAX_CUSTOMERS, 500, 'the fixture below is sized to the cap');
    assert.equal(PANEL_PROFILE_COMPARISON_MAX_UNKNOWN_OWNERS, 50);
    // 500 foreign owners, every one of them sorting before 'user-1'.
    const foreign = Array.from({ length: 500 }, (_unused, index) =>
      profile(9000 + index, `reiwa_id: aaa-other-install-${String(index).padStart(3, '0')}`),
    );
    const prisma = harness({ users: ['user-1', 'user-2'], subscriptions: [subscription('sub-a')] });

    const result = await compareOk(prisma, [
      ...foreign,
      profile(4711, 'reiwa_id: user-1'),
      // A customer here with no live subscription: listed all the same.
      profile(4712, 'reiwa_id: user-2'),
    ]);

    assert.equal(result.autoLinked, 1, "this install's own customer is linked");
    assert.equal(prisma.subscriptions[0]['remnawaveId'], '4711');
    assert.deepEqual(
      result.customers.map((customer) => customer.userId),
      ['user-1', 'user-2'],
      "none of the other install's customers is listed as a customer",
    );
    assert.equal(result.customers[1]?.profiles[0]?.autoLink, 'noSubscriptionWithoutLink');
    assert.equal(result.truncated, false, "the other install's customers do not count towards the cap");
    // …they are listed apart, under a cap of their own, and all are counted.
    assert.equal(result.unknownOwners.length, 50);
    assert.equal(result.unknownOwners[0]?.userId, 'aaa-other-install-000');
    assert.equal(result.unknownOwnersTotal, 500);
    assert.deepEqual(prisma.writes.filter((write) => write.where['id'] !== 'sub-a'), [], 'nothing of theirs is written');
  });

  it('a customer DELETED here leads that list, dated — the audit row proves the deletion; the other install cannot push it out', async () => {
    // Deleting a customer removes their profile from Remnawave only
    // best-effort (`UserDeletionService`): a failed or skipped DELETE leaves it
    // live, naming a user this install no longer has (review R3b-03).
    const foreign = Array.from({ length: 60 }, (_unused, index) =>
      profile(9000 + index, `reiwa_id: aaa-other-install-${String(index).padStart(3, '0')}`),
    );
    const prisma = harness({
      users: ['user-1'],
      subscriptions: [],
      audit: [
        { action: 'user.deleted', userId: 'zzz-deleted-early', at: new Date('2026-09-01T08:00:00.000Z') },
        { action: 'user.deleted', userId: 'zzz-deleted-late', at: new Date('2026-09-20T08:00:00.000Z') },
        // Another action about the same user proves nothing.
        { action: 'user.blocked', userId: 'zzz-blocked-only', at: new Date('2026-09-21T08:00:00.000Z') },
      ],
    });

    const result = await compareOk(prisma, [
      ...foreign,
      profile(7001, 'reiwa_id: zzz-deleted-early'),
      profile(7002, 'reiwa_id: zzz-deleted-late'),
      profile(7003, 'reiwa_id: zzz-blocked-only'),
    ]);

    assert.deepEqual(
      result.unknownOwners.slice(0, 3).map((owner) => [owner.userId, owner.deletedAt]),
      [
        ['zzz-deleted-late', '2026-09-20T08:00:00.000Z'],
        ['zzz-deleted-early', '2026-09-01T08:00:00.000Z'],
        ['aaa-other-install-000', null],
      ],
      'deleted here first, newest first; then the rest by id',
    );
    assert.equal(result.unknownOwners.length, 50);
    assert.equal(result.unknownOwnersTotal, 63);
    assert.equal(
      result.unknownOwners.some((owner) => owner.userId === 'zzz-blocked-only'),
      false,
      'with no deletion on record it sorts by id, after the foreign owners, past the cap',
    );
  });

  it("the cap still cuts this install's own customers, and says so", async () => {
    const owners = Array.from({ length: 501 }, (_unused, index) => `user-${String(index).padStart(3, '0')}`);
    const prisma = harness({ users: owners, subscriptions: [] });

    const result = await compareOk(
      prisma,
      owners.map((owner, index) => profile(20_000 + index, `reiwa_id: ${owner}`)),
    );

    assert.equal(result.truncated, true);
    assert.equal(result.customers.length, 500);
    assert.equal(result.customers[0]?.userId, 'user-000');
  });
});

describe('PanelProfileComparisonService — under the lock', () => {
  it('a row that took the profile while the comparison read the panel wins', async () => {
    const prisma = harness({
      users: ['user-1', 'user-9'],
      subscriptions: [subscription('sub-a'), subscription('sub-late', { userId: 'user-9' })],
    });
    prisma.beforeProbe = () => {
      prisma.subscriptions[1]['remnawaveId'] = '4711';
    };

    const result = await compareOk(prisma, [profile(4711, 'reiwa_id: user-1')]);

    assert.equal(result.customers[0]?.profiles[0]?.autoLink, 'takenByOtherRow');
    assert.equal(prisma.subscriptions[0]['remnawaveId'], null);
    assert.deepEqual(prisma.writes, [], 'nothing is written once the probe finds a holder');
  });

  it('a subscription whose link changed since it was read is left alone', async () => {
    const prisma = harness({ subscriptions: [subscription('sub-a')] });
    prisma.beforeProbe = () => {
      prisma.subscriptions[0]['remnawaveId'] = '5150';
    };

    const result = await compareOk(prisma, [profile(4711, 'reiwa_id: user-1')]);

    assert.equal(result.customers[0]?.profiles[0]?.autoLink, 'changedDuringCheck');
    assert.equal(prisma.subscriptions[0]['remnawaveId'], '5150', 'the newer link survives');
    assert.equal(result.autoLinked, 0);
  });
});

describe('PanelProfileComparisonService — reading Remnawave', () => {
  it('links nothing from a list Remnawave served only in part', async () => {
    const prisma = harness({ subscriptions: [subscription('sub-a')] });

    const result = await compareOk(prisma, {
      outcome: strictOk({ users: [profile(4711, 'reiwa_id: user-1')], total: 30_000, complete: false }),
    });

    assert.equal(result.readOutcome, 'partial');
    assert.equal(result.customers[0]?.profiles[0]?.autoLink, 'panelUnavailable');
    assert.deepEqual(prisma.writes, []);
  });

  it('answers unavailable, and reads and writes nothing, when the list cannot be read', async () => {
    for (const outcome of [strictUnavailable(), strictInvalidContract('no users array')]) {
      const prisma = harness({ subscriptions: [subscription('sub-a')] });
      const answer = await service(prisma, { outcome }).compare();
      assert.equal(answer.kind, 'unavailable');
      assert.deepEqual(prisma.writes, []);
    }
  });

  it('reports what the profile says about itself', async () => {
    const prisma = harness({ subscriptions: [subscription('sub-a'), subscription('sub-b')] });

    const result = await compareOk(prisma, [profile(4711, 'reiwa_id: user-1', { status: 'DISABLED' })]);

    assert.deepEqual(result.customers[0]?.profiles[0], {
      profileId: '4711',
      username: 'rz_user_4711',
      status: 'DISABLED',
      createdAt: '2026-09-01T10:00:00.000Z',
      usedTrafficBytes: 1024,
      subscriptionMarker: null,
      linkedBySubscriptionId: null,
      autoLink: 'severalSubscriptions',
      autoLinkedSubscriptionId: null,
      autoLinkedAt: null,
    });
    assert.equal(result.profilesRead, 1);
    assert.equal(result.readOutcome, 'complete');
  });
});

describe('PanelProfileComparisonService — the facts of every profile it read', () => {
  // The comparison reads EVERY Remnawave user in full. Like every other full
  // read it stamps each profile's `createdAt` and `lastTrafficResetAt` onto the
  // live rows that link it, through `stampRemnawaveProfileFacts` (the rules
  // themselves are proven on PostgreSQL in `panel-link-check-postgres.spec.ts`).
  const CREATED = '2025-03-20T09:15:00.000Z';
  const RESET = '2026-09-25T00:10:00.123Z';
  const facts = { createdAt: CREATED, lastTrafficResetAt: RESET };
  const unstamped = { remnawaveProfileCreatedAt: null, remnawaveLastTrafficResetAt: null };
  const stampedIds = (prisma: Harness) => prisma.stamps.map((stamp) => [...stamp.ids].sort()).sort();

  it('stamps the rows that link each profile — its own customers\', another owner\'s, one it just linked, one linked by panel id', async () => {
    const prisma = harness({
      users: ['user-1', 'user-2'],
      subscriptions: [
        // Linked by the decimal `remnawave_id` alone, as a row from before the
        // numeric column was recorded is.
        subscription('sub-linked', { remnawaveId: '4700', remnawavePanelId: null, ...unstamped }),
        subscription('sub-a', unstamped),
        subscription('sub-by-panel-id', {
          userId: 'user-2',
          remnawaveId: '330f2b38-1f1e-4f6a-9f2b-0a1b2c3d4e5f',
          remnawavePanelId: 4703,
          ...unstamped,
        }),
        subscription('sub-deleted', { status: SubscriptionStatus.DELETED, remnawaveId: '4702', ...unstamped }),
      ],
    });

    const result = await compareOk(prisma, [
      profile(4700, 'reiwa_id: user-1', facts),
      profile(4711, 'reiwa_id: user-1', facts),
      profile(4702, null, facts),
      profile(4703, null, facts),
      profile(4704, 'reiwa_id: user-9', facts),
    ]);

    assert.equal(result.autoLinked, 1, 'sub-a took 4711');
    assert.deepEqual(stampedIds(prisma), [['sub-a'], ['sub-by-panel-id'], ['sub-linked']]);
    for (const stamp of prisma.stamps) {
      assert.ok(stamp.values.some((value) => value instanceof Date && value.toISOString() === CREATED));
      assert.ok(stamp.values.some((value) => value instanceof Date && value.toISOString() === RESET));
    }
  });

  it('a row whose facts would not move costs no statement; an older reset, or another createdAt, does', async () => {
    const prisma = harness({
      users: ['user-1'],
      subscriptions: [
        subscription('sub-same', {
          remnawaveId: '4700',
          remnawavePanelId: 4700,
          remnawaveProfileCreatedAt: new Date(CREATED),
          // Later than the profile says: the reset only moves forward.
          remnawaveLastTrafficResetAt: new Date('2026-09-26T00:00:00.000Z'),
        }),
        subscription('sub-older-reset', {
          remnawaveId: '4701',
          remnawavePanelId: 4701,
          remnawaveProfileCreatedAt: new Date(CREATED),
          remnawaveLastTrafficResetAt: new Date('2026-08-25T00:00:00.000Z'),
        }),
        subscription('sub-other-created', {
          remnawaveId: '4705',
          remnawavePanelId: 4705,
          remnawaveProfileCreatedAt: new Date('2024-01-01T00:00:00.000Z'),
          remnawaveLastTrafficResetAt: new Date(RESET),
        }),
        subscription('sub-profile-without-facts', { remnawaveId: '4706', remnawavePanelId: 4706, ...unstamped }),
      ],
    });

    await compareOk(prisma, [
      profile(4700, 'reiwa_id: user-1', facts),
      profile(4701, 'reiwa_id: user-1', facts),
      profile(4705, 'reiwa_id: user-1', facts),
      profile(4706, 'reiwa_id: user-1', { createdAt: '', lastTrafficResetAt: null }),
    ]);

    assert.deepEqual(stampedIds(prisma), [['sub-older-reset'], ['sub-other-created']]);
  });

  it('a stamp that fails costs the stamp, not the comparison or its link', async () => {
    const prisma = harness({ subscriptions: [subscription('sub-a', unstamped)] });
    prisma.failStamp = true;

    const result = await compareOk(prisma, [profile(4711, 'reiwa_id: user-1', facts)]);

    assert.equal(result.autoLinked, 1);
    assert.equal(prisma.subscriptions[0]['remnawaveId'], '4711');
  });
});

describe('PanelProfileComparisonService — the second profile of a subscription of two parts', () => {
  const PART = { internalSquads: ['squad-bypass'], trafficLimit: 100, primaryLabel: 'Обычные', serverLabel: 'Обход', shownInApp: 'secondary' };
  /** The subscription of two parts: profile 41 is its own, profile 77 its second. */
  const twoParts = (extra: Row = {}): Row =>
    subscription('sub-two-parts', {
      remnawaveId: '41',
      remnawavePanelId: 41,
      remnawavePanelUsername: 'rz_user_41',
      secondPart: PART,
      secondRemnawaveId: '77',
      ...extra,
    });
  const second = (description: string | null): Row => profile(77, description, { username: 'rz_user_41-2' });

  it('is not a profile without an owner, and is listed nowhere', async () => {
    const prisma = harness({ subscriptions: [twoParts()] });

    const result = await compareOk(prisma, [
      profile(41, 'name: Ann\nreiwa_id: user-1'),
      second('Rezeis: вторая часть rz_user_41'),
    ]);

    assert.equal(result.profilesRead, 2);
    assert.equal(result.profilesWithoutOwner, 0, 'the second profile was counted as nobody\'s');
    assert.deepEqual(result.customers, []);
    assert.deepEqual(result.unknownOwners, []);
    assert.deepEqual(prisma.writes, []);
  });

  it('is never linked to another subscription of its customer, even with their reiwa_id line on it', async () => {
    // The one automatic link's own conditions, all met: the customer has one
    // subscription with an empty link and "one extra profile" naming them.
    const prisma = harness({ subscriptions: [twoParts(), subscription('sub-unlinked')] });

    const result = await compareOk(prisma, [
      profile(41, 'name: Ann\nreiwa_id: user-1'),
      second('Rezeis: вторая часть rz_user_41\nreiwa_id: user-1'),
    ]);

    assert.equal(result.autoLinked, 0);
    assert.deepEqual(result.customers, [], 'the second profile was listed as an extra profile');
    assert.deepEqual(prisma.writes, []);
    assert.equal(prisma.subscriptions[1]['remnawaveId'], null);
  });

  it('ANTI-VACUITY: the same profile that is nobody\'s second profile is linked', async () => {
    const prisma = harness({
      subscriptions: [twoParts({ secondPart: null, secondRemnawaveId: null }), subscription('sub-unlinked')],
    });

    const result = await compareOk(prisma, [
      profile(41, 'name: Ann\nreiwa_id: user-1'),
      profile(77, 'name: Ann\nreiwa_id: user-1'),
    ]);

    assert.equal(result.autoLinked, 1);
    assert.equal(prisma.subscriptions[1]['remnawaveId'], '77');
  });

  it('is skipped on the row\'s record alone, whatever its description says', async () => {
    const prisma = harness({ subscriptions: [twoParts(), subscription('sub-unlinked')] });

    const result = await compareOk(prisma, [profile(41, 'reiwa_id: user-1'), second('reiwa_id: user-1')]);

    assert.equal(result.autoLinked, 0);
    assert.deepEqual(result.customers, []);
    assert.deepEqual(prisma.writes, []);
  });

  it('is skipped on its description alone, when its link was never written', async () => {
    const prisma = harness({ subscriptions: [twoParts({ secondRemnawaveId: null }), subscription('sub-unlinked')] });

    const result = await compareOk(prisma, [
      profile(41, 'reiwa_id: user-1'),
      second('Rezeis: вторая часть rz_user_41\nreiwa_id: user-1'),
    ]);

    assert.equal(result.autoLinked, 0);
    assert.equal(result.profilesWithoutOwner, 0);
    assert.deepEqual(result.customers, []);
    assert.deepEqual(prisma.writes, []);
  });

  it('is skipped when only a DELETED subscription still records it', async () => {
    const prisma = harness({
      subscriptions: [twoParts({ status: SubscriptionStatus.DELETED }), subscription('sub-unlinked')],
    });

    const result = await compareOk(prisma, [second('reiwa_id: user-1')]);

    assert.equal(result.autoLinked, 0);
    assert.deepEqual(result.customers, []);
    assert.deepEqual(prisma.writes, []);
  });
});
