import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { SubscriptionStatus } from '@prisma/client';

import type {
  InternalUserSubscriptionInterface,
  InternalUserSubscriptionPartInterface,
} from '../src/modules/internal-user/interfaces/internal-user-subscription.interface';
import { InternalUserService } from '../src/modules/internal-user/services/internal-user.service';

/**
 * `parts` in the cabinet's and the bot's subscription payload: present, with
 * exactly two rows, for a subscription of two parts (`Subscription.secondPart`),
 * absent for one part — through the real `getSubscription` and
 * `getAllSubscriptions`, with the second profile read beside the first one.
 */

const GIB = 1024 ** 3;

const SECOND_PART = {
  internalSquads: ['squad-bypass'],
  trafficLimit: 50,
  primaryLabel: 'Обычные',
  serverLabel: 'Обход',
  shownInApp: 'secondary',
} as const;

interface PanelUsage {
  readonly username: string | null;
  readonly usedTrafficBytes: number | null;
  readonly status: string | null;
  readonly expireAt: string | null;
  readonly trafficLimitBytes: number | null;
  readonly hwidDeviceLimit: number | null;
  readonly userTraffic: null;
}

function usage(overrides: Partial<PanelUsage> = {}): PanelUsage {
  return {
    username: 'rz_anna_1',
    usedTrafficBytes: 0,
    status: 'ACTIVE',
    expireAt: null,
    trafficLimitBytes: null,
    hwidDeviceLimit: 3,
    userTraffic: null,
    ...overrides,
  };
}

function subscriptionRow(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    userId: 'user-1',
    status: SubscriptionStatus.ACTIVE,
    isTrial: false,
    planSnapshot: { name: 'Two parts', type: 'BOTH' },
    trafficLimit: 100,
    deviceLimit: 3,
    // The second part's EFFECTIVE limit, as `Subscription.secondTrafficLimit`
    // holds it: the plan's issued 50 GB until something — a traffic add-on
    // bought for the part, an operator's edit — raises it.
    secondTrafficLimit: 50,
    remnawaveId: '4471',
    remnawavePanelId: 4471,
    remnawavePanelUsername: 'rz_anna_1',
    configUrl: 'https://sub.example.test/first',
    secondPart: null,
    secondRemnawaveId: null,
    secondConfigUrl: null,
    mergedLinkToken: null,
    startedAt: new Date('2026-11-01T00:00:00.000Z'),
    expiresAt: new Date('2027-11-01T00:00:00.000Z'),
    createdAt: new Date('2026-11-01T00:00:00.000Z'),
    updatedAt: new Date('2026-11-10T00:00:00.000Z'),
    ...overrides,
  };
}

function twoPartRow(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return subscriptionRow(id, {
    secondPart: SECOND_PART,
    secondRemnawaveId: '4472',
    secondConfigUrl: 'https://sub.example.test/second',
    mergedLinkToken: 'merged-token',
    ...overrides,
  });
}

interface Harness {
  readonly service: InternalUserService;
  /** Every panel read, by the key it was addressed with: `first:<id>` (identity object) or `second:<id>` (bare id). */
  readonly reads: string[];
  /** Starts and ends of the panel reads, in order. */
  readonly trace: string[];
}

function harness(options: {
  readonly rows: readonly Record<string, unknown>[];
  /** Per read key (`first:4471`, `second:4472`): the answer; `'throw'` throws, absent answers `null`. */
  readonly panel?: Readonly<Record<string, PanelUsage | 'throw'>>;
  /** No Remnawave client at all, as in the worker. */
  readonly withoutPanel?: boolean;
}): Harness {
  const reads: string[] = [];
  const trace: string[] = [];
  const prisma = {
    user: {
      findUnique: async () => ({
        id: 'user-1',
        telegramId: null,
        name: 'Anna',
        username: 'anna',
        firstTrafficAt: null,
        notificationPrefs: null,
        webAccount: null,
      }),
    },
    subscription: {
      findMany: async () => options.rows,
    },
    subscriptionConnectState: {
      findMany: async () => [],
    },
    $queryRaw: async () => [],
  };
  const remnawave = {
    getPanelUserUsage: async (ref: string | { readonly remnawaveId: string }) => {
      const key = typeof ref === 'string' ? `second:${ref}` : `first:${ref.remnawaveId}`;
      reads.push(key);
      trace.push(`start:${key}`);
      // Yields, so a read that is awaited before the other one starts shows up
      // in the trace as an end before the other's start.
      await new Promise((resolve) => setImmediate(resolve));
      trace.push(`end:${key}`);
      const answer = options.panel?.[key];
      if (answer === 'throw') throw new Error('socket hang up');
      return answer ?? null;
    },
  };
  const service = new InternalUserService(
    prisma as never,
    {} as never,
    {} as never,
    undefined,
    options.withoutPanel === true ? undefined : (remnawave as never),
  );
  return { service, reads, trace };
}

const QUERY = { userId: 'user-1' } as never;

async function current(h: Harness): Promise<InternalUserSubscriptionInterface> {
  const payload = await h.service.getSubscription(QUERY);
  assert.notEqual(payload, null);
  return payload as InternalUserSubscriptionInterface;
}

function part(
  key: InternalUserSubscriptionPartInterface['key'],
  values: Omit<InternalUserSubscriptionPartInterface, 'key' | 'label'>,
): InternalUserSubscriptionPartInterface {
  return { key, label: key === 'primary' ? 'Обычные' : 'Обход', ...values };
}

describe('parts in the subscription payload', () => {
  it('carries no parts key for a subscription of one part, and reads one profile', async () => {
    const h = harness({
      rows: [subscriptionRow('sub-one')],
      panel: { 'first:4471': usage({ usedTrafficBytes: 2 * GIB, trafficLimitBytes: 100 * GIB }) },
    });

    const payload = await current(h);

    assert.equal('parts' in payload, false);
    assert.equal(payload.trafficUsed, 2);
    const list = await h.service.getAllSubscriptions(QUERY);
    assert.equal('parts' in list.subscriptions[0], false);
    assert.deepStrictEqual(h.reads, ['first:4471', 'first:4471']);
  });

  it('shows both parts of a linked subscription of two parts, the first one first', async () => {
    const h = harness({
      rows: [twoPartRow('sub-two')],
      panel: {
        'first:4471': usage({ usedTrafficBytes: 1.5 * GIB, trafficLimitBytes: 100 * GIB }),
        // A limit other than the copied 50 GB: the row shows what Remnawave says.
        'second:4472': usage({
          username: 'rz_anna_1-2',
          usedTrafficBytes: 0.25 * GIB,
          trafficLimitBytes: 40 * GIB,
          status: 'LIMITED',
        }),
      },
    });

    const payload = await current(h);

    assert.deepStrictEqual(payload.parts, [
      part('primary', { trafficLimit: 100, trafficUsed: 1.5, limited: false, shownInApp: false }),
      part('secondary', { trafficLimit: 40, trafficUsed: 0.25, limited: true, shownInApp: true }),
    ]);
    // The first part repeats the top level; the second part's state stays its own.
    assert.equal(payload.trafficLimit, 100);
    assert.equal(payload.trafficUsed, 1.5);
    assert.equal(payload.status, SubscriptionStatus.ACTIVE);
    assert.equal(payload.mergedLinkToken, 'merged-token');
    // The second profile is named by its bare numeric id, and both reads are in
    // flight before either answers.
    assert.deepStrictEqual([...h.reads].sort(), ['first:4471', 'second:4472']);
    assert.deepStrictEqual(
      h.trace.slice(0, 2).map((entry) => entry.split(':')[0]),
      ['start', 'start'],
    );
  });

  it('marks the first part limited from the first profile and an unlimited second part as null', async () => {
    const h = harness({
      rows: [twoPartRow('sub-two', { secondPart: { ...SECOND_PART, shownInApp: 'primary' } })],
      panel: {
        'first:4471': usage({ usedTrafficBytes: 100 * GIB, trafficLimitBytes: 100 * GIB, status: 'LIMITED' }),
        'second:4472': usage({ usedTrafficBytes: 3 * GIB, trafficLimitBytes: 0 }),
      },
    });

    const payload = await current(h);

    assert.equal(payload.status, SubscriptionStatus.LIMITED);
    assert.deepStrictEqual(payload.parts, [
      part('primary', { trafficLimit: 100, trafficUsed: 100, limited: true, shownInApp: true }),
      part('secondary', { trafficLimit: null, trafficUsed: 3, limited: false, shownInApp: false }),
    ]);
  });

  it('keeps the payload when the second profile cannot be read', async () => {
    for (const failure of [undefined, 'throw'] as const) {
      const h = harness({
        rows: [twoPartRow('sub-two')],
        panel: {
          'first:4471': usage({ usedTrafficBytes: 1.5 * GIB, trafficLimitBytes: 100 * GIB }),
          ...(failure === undefined ? {} : { 'second:4472': failure }),
        },
      });

      const payload = await current(h);

      assert.equal(payload.trafficUsed, 1.5, `first part (${failure ?? 'null answer'})`);
      assert.equal(payload.profileName, 'rz_anna_1');
      assert.deepStrictEqual(payload.parts, [
        part('primary', { trafficLimit: 100, trafficUsed: 1.5, limited: false, shownInApp: false }),
        // The copied limit, no usage, not limited.
        part('secondary', { trafficLimit: 50, trafficUsed: null, limited: false, shownInApp: true }),
      ]);
      assert.deepStrictEqual([...h.reads].sort(), ['first:4471', 'second:4472']);
    }
  });

  it('shows the second part’s EFFECTIVE limit, not the plan’s, when its profile cannot be read', async () => {
    // The customer bought +20 GB for the second part: `secondTrafficLimit` is
    // 70 while the plan still issues 50. Remnawave is not reachable, and the
    // row must still say 70 — falling back to the part's issued 50 would hide
    // the gigabytes that were paid for, exactly when the profile cannot speak.
    for (const failure of [undefined, 'throw'] as const) {
      const h = harness({
        rows: [twoPartRow('sub-two', { secondTrafficLimit: 70 })],
        panel: {
          'first:4471': usage({ usedTrafficBytes: 1.5 * GIB, trafficLimitBytes: 100 * GIB }),
          ...(failure === undefined ? {} : { 'second:4472': failure }),
        },
      });

      const payload = await current(h);

      assert.deepStrictEqual(
        payload.parts?.[1],
        part('secondary', { trafficLimit: 70, trafficUsed: null, limited: false, shownInApp: true }),
        String(failure ?? 'null answer'),
      );
    }
    // A part whose profile the sync has not created yet is the same case: no
    // read is made at all, and the effective limit still stands.
    const unlinked = harness({
      rows: [twoPartRow('sub-two', { secondTrafficLimit: 70, secondRemnawaveId: null })],
      panel: { 'first:4471': usage({ usedTrafficBytes: 0, trafficLimitBytes: 100 * GIB }) },
    });
    assert.equal((await current(unlinked)).parts?.[1]?.trafficLimit, 70);
    // Remnawave's own number still wins when it answers: it is the profile's.
    const read = harness({
      rows: [twoPartRow('sub-two', { secondTrafficLimit: 70 })],
      panel: {
        'first:4471': usage({ usedTrafficBytes: 0, trafficLimitBytes: 100 * GIB }),
        'second:4472': usage({ usedTrafficBytes: 0.5 * GIB, trafficLimitBytes: 40 * GIB }),
      },
    });
    assert.equal((await current(read)).parts?.[1]?.trafficLimit, 40);
  });

  it('shows the second part before its profile is linked, without reading it', async () => {
    const h = harness({
      rows: [
        twoPartRow('sub-two', {
          secondRemnawaveId: null,
          secondConfigUrl: null,
          // A plan that issues the part unlimited writes both columns that way
          // (`secondPartColumns`): the part's issued limit AND its effective one.
          secondPart: { ...SECOND_PART, trafficLimit: null },
          secondTrafficLimit: null,
        }),
      ],
      panel: { 'first:4471': usage({ usedTrafficBytes: 0, trafficLimitBytes: 100 * GIB }) },
    });

    const payload = await current(h);

    assert.deepStrictEqual(payload.parts, [
      part('primary', { trafficLimit: 100, trafficUsed: 0, limited: false, shownInApp: false }),
      part('secondary', { trafficLimit: null, trafficUsed: null, limited: false, shownInApp: true }),
    ]);
    assert.equal('mergedLinkToken' in payload, false);
    assert.deepStrictEqual(h.reads, ['first:4471']);
  });

  it('answers nulls for both parts without a Remnawave client (worker)', async () => {
    const h = harness({ rows: [twoPartRow('sub-two')], withoutPanel: true });

    const payload = await current(h);

    assert.deepStrictEqual(payload.parts, [
      part('primary', { trafficLimit: 100, trafficUsed: null, limited: false, shownInApp: false }),
      part('secondary', { trafficLimit: 50, trafficUsed: null, limited: false, shownInApp: true }),
    ]);
  });

  it('gives each card of the list its own parts', async () => {
    const h = harness({
      rows: [subscriptionRow('one'), twoPartRow('two-parts', { remnawaveId: '5150', remnawavePanelId: 5150 })],
      panel: {
        'first:4471': usage({ usedTrafficBytes: GIB, trafficLimitBytes: 100 * GIB }),
        'first:5150': usage({ usedTrafficBytes: 2 * GIB, trafficLimitBytes: 200 * GIB }),
        'second:4472': usage({ usedTrafficBytes: 0.5 * GIB, trafficLimitBytes: 50 * GIB }),
      },
    });

    const { subscriptions } = await h.service.getAllSubscriptions(QUERY);

    assert.equal(subscriptions.length, 2);
    assert.equal('parts' in subscriptions[0], false);
    assert.deepStrictEqual(subscriptions[1].parts, [
      part('primary', { trafficLimit: 200, trafficUsed: 2, limited: false, shownInApp: false }),
      part('secondary', { trafficLimit: 50, trafficUsed: 0.5, limited: false, shownInApp: true }),
    ]);
    assert.deepStrictEqual([...h.reads].sort(), ['first:4471', 'first:5150', 'second:4472']);
  });

  /**
   * «ОТСРОЧКА ОТКЛЮЧЕНИЯ ПРИ АВТОПЛАТЕЖЕ» — the cabinet and the bot see the
   * subscription's own end, never the date a provider autopay charge keeps the
   * profile alive on (`autopay-grace.util.ts`): the grace is not an extension,
   * and the ACTIVE Remnawave derives from it is not a revival.
   */
  it('shows the subscription’s own end while the profile holds the autopay grace', async () => {
    const end = new Date(Date.now() - 30 * 60_000);
    const grace = new Date(end.getTime() + 60 * 60_000);
    const h = harness({
      rows: [subscriptionRow('sub-grace', { status: SubscriptionStatus.EXPIRED, expiresAt: end })],
      panel: { 'first:4471': usage({ status: 'ACTIVE', expireAt: grace.toISOString() }) },
    });

    const payload = await current(h);

    assert.equal(payload.expiresAt, end.toISOString(), 'the paid end, not the grace');
    assert.equal(payload.status, SubscriptionStatus.EXPIRED, 'the grace keeps running upstream only');

    const list = await h.service.getAllSubscriptions(QUERY);
    assert.equal(list.subscriptions[0].expiresAt, end.toISOString());
    assert.equal(list.subscriptions[0].status, SubscriptionStatus.EXPIRED);
  });

  it('still takes a Remnawave date beyond the grace, and the status it states', async () => {
    const end = new Date(Date.now() - 60 * 60_000);
    // Past the window the grace can ever reach: an operator's extension in the
    // panel, which the cabinet has always shown.
    const extended = new Date(end.getTime() + 4 * 60 * 60_000);
    const h = harness({
      rows: [subscriptionRow('sub-extended', { expiresAt: end })],
      panel: { 'first:4471': usage({ status: 'LIMITED', expireAt: extended.toISOString() }) },
    });

    const payload = await current(h);

    assert.equal(payload.expiresAt, extended.toISOString());
    assert.equal(payload.status, SubscriptionStatus.LIMITED);
  });

  it('keeps the running row’s status while its date is the grace, and still shows its own end', async () => {
    const end = new Date(Date.now() + 30 * 60_000);
    const grace = new Date(end.getTime() + 60 * 60_000);
    const h = harness({
      rows: [subscriptionRow('sub-running', { expiresAt: end })],
      panel: { 'first:4471': usage({ status: 'LIMITED', expireAt: grace.toISOString() }) },
    });

    const payload = await current(h);

    assert.equal(payload.expiresAt, end.toISOString());
    assert.equal(payload.status, SubscriptionStatus.LIMITED, 'out of traffic is real news while the row runs');
  });
});
