import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { resolveSecondPartLimit, withRecordedSecondTraffic } from '../src/modules/add-on-entitlements/domain/second-part-limit';
import { EffectiveProjectionService } from '../src/modules/add-on-entitlements/services/effective-projection.service';
import { PaymentSubscriptionMutationService } from '../src/modules/payments/services/payment-subscription-mutation.service';
import { executeGatewayDataWrites } from './helpers/gateway-data-write-double';
import { pinAddOnStagesOffForThisFile } from './helpers/rollout-flags';

// Every stage off, and the captures below turn stage 2 on by themselves: stage
// 1's lazy entry would take a row lock these fakes do not stage.
pinAddOnStagesOffForThisFile();

/**
 * THE LEDGER KEEPS THE SECOND PART'S ADD-ONS APART (23.11.2026).
 *
 * With «Новый учёт докупок» on — the shipped default — a traffic add-on is an
 * entitlement, and the projection sums the ACTIVE ones into the limit Remnawave
 * is given. On a subscription of two parts there are two limits, and an add-on
 * bought for the second part must raise the second and only the second: summed
 * with the first part's it would give the first profile traffic nobody bought
 * and leave the second where it was. Its end and its refund take off exactly
 * what it added, from the part it was added to.
 */

const GIB = 1024n * 1024n * 1024n;

const PART = {
  internalSquads: ['squad-bypass'],
  trafficLimit: 50,
  primaryLabel: 'Обычные',
  serverLabel: 'Обход',
  shownInApp: 'secondary' as const,
};

// ── The rule ─────────────────────────────────────────────────────────────────

describe('the second part\'s limit, as the ledger derives it', () => {
  const none: readonly bigint[] = [];

  it('is the column plus the live add-ons of the second part', () => {
    assert.deepEqual(
      resolveSecondPartLimit({ part: PART, secondTrafficLimit: 50, recordedContributionBytes: 0n, contributions: [20n * GIB] }),
      { activeContributionBytes: 20n * GIB, desiredLimitBytes: 70n * GIB, desiredLimitGb: 70 },
    );
  });

  it('takes off exactly what an add-on added when it ends: the recorded share comes out of the column first', () => {
    // Mirrored at 70 with 20 recorded; the add-on is gone now.
    assert.equal(
      resolveSecondPartLimit({ part: PART, secondTrafficLimit: 70, recordedContributionBytes: 20n * GIB, contributions: none }).desiredLimitGb,
      50,
    );
    // …and a second one bought while the first still counts adds once.
    assert.equal(
      resolveSecondPartLimit({
        part: PART,
        secondTrafficLimit: 70,
        recordedContributionBytes: 20n * GIB,
        contributions: [20n * GIB, 10n * GIB],
      }).desiredLimitGb,
      80,
    );
  });

  it('keeps whatever else is in the column: an operator\'s number, a legacy add-on\'s increment', () => {
    // The operator typed 120 while 20 was live: 120 now, 100 when the add-on ends.
    assert.equal(
      resolveSecondPartLimit({ part: PART, secondTrafficLimit: 120, recordedContributionBytes: 20n * GIB, contributions: [20n * GIB] }).desiredLimitGb,
      120,
    );
    assert.equal(
      resolveSecondPartLimit({ part: PART, secondTrafficLimit: 120, recordedContributionBytes: 20n * GIB, contributions: none }).desiredLimitGb,
      100,
    );
  });

  it('reads a column equal to what the plan issued as what the plan issued — a plan change writes it raw', () => {
    // A move onto a plan wrote the part's own 50 over a column that held a live
    // add-on's 20: the customer keeps 50 + 20, not 50 − 20 + 20.
    assert.equal(
      resolveSecondPartLimit({ part: PART, secondTrafficLimit: 50, recordedContributionBytes: 20n * GIB, contributions: [20n * GIB] }).desiredLimitGb,
      70,
    );
  });

  it('falls back to the issued limit for a column below the recorded share, and never to unlimited', () => {
    assert.equal(
      resolveSecondPartLimit({ part: PART, secondTrafficLimit: 10, recordedContributionBytes: 20n * GIB, contributions: [20n * GIB] }).desiredLimitGb,
      70,
    );
    // The plan issued the part unlimited and an operator limited it: the column stands in.
    assert.equal(
      resolveSecondPartLimit({
        part: { ...PART, trafficLimit: null },
        secondTrafficLimit: 10,
        recordedContributionBytes: 20n * GIB,
        contributions: none,
      }).desiredLimitGb,
      10,
    );
  });

  it('leaves unlimited unlimited, and gives a subscription of one part no second limit', () => {
    assert.deepEqual(
      resolveSecondPartLimit({ part: PART, secondTrafficLimit: null, recordedContributionBytes: 0n, contributions: [20n * GIB] }),
      { activeContributionBytes: 20n * GIB, desiredLimitBytes: null, desiredLimitGb: null },
    );
    assert.deepEqual(
      resolveSecondPartLimit({ part: null, secondTrafficLimit: null, recordedContributionBytes: 0n, contributions: [20n * GIB] }),
      { activeContributionBytes: 0n, desiredLimitBytes: null, desiredLimitGb: null },
    );
  });

  it('a move onto a plan keeps the recorded add-ons on top of the plan\'s own limit', () => {
    assert.equal(withRecordedSecondTraffic(50, 20n * GIB), 70);
    assert.equal(withRecordedSecondTraffic(50, 0n), 50);
    assert.equal(withRecordedSecondTraffic(null, 20n * GIB), null, 'unlimited absorbs');
  });
});

// ── The projection ───────────────────────────────────────────────────────────

type Row = Record<string, unknown>;

function projection(options: {
  readonly subscription: Row;
  readonly contributions: ReadonlyArray<{ type: string; totalValue: bigint; applicabilitySnapshot: unknown }>;
  readonly existing?: Row | null;
}) {
  const subscriptionWrites: Row[] = [];
  const projectionWrites: Row[] = [];
  const subscription = { ...options.subscription };
  let rawCall = 0;
  const tx = {
    $queryRaw: async () => {
      rawCall += 1;
      return rawCall === 1
        ? [{ id: 'sub-1', status: 'ACTIVE' }]
        : [{ id: 'term-1', baseTrafficLimitBytes: 100n * GIB, baseDeviceLimit: 3, planSnapshot: {} }];
    },
    subscription: {
      findUnique: async () => ({ ...subscription }),
      update: async ({ data }: { data: Row }) => {
        subscriptionWrites.push(data);
        Object.assign(subscription, data);
        return { ...subscription };
      },
    },
    addOnEntitlement: { findMany: async () => options.contributions },
    subscriptionEffectiveProjection: {
      findUnique: async () => options.existing ?? null,
      create: async ({ data }: { data: Row }) => {
        projectionWrites.push(data);
        return data;
      },
      update: async ({ data }: { data: Row }) => {
        projectionWrites.push(data);
        return { ...(options.existing ?? {}), ...data };
      },
    },
  };
  const recompute = (mode: 'ACTIVE' | 'SHADOW' = 'ACTIVE') =>
    new EffectiveProjectionService().recomputeInTransaction(tx as never, { subscriptionId: 'sub-1', mode });
  return { recompute, subscriptionWrites, projectionWrites, subscription };
}

const TWO_PARTS = {
  trafficLimit: 100,
  deviceLimit: 3,
  planSnapshot: { trafficLimit: 100, deviceLimit: 3 },
  secondPart: PART,
  secondTrafficLimit: 50,
};

const traffic = (gb: bigint, targetPart?: 'primary' | 'secondary') => ({
  type: 'EXTRA_TRAFFIC',
  totalValue: gb * GIB,
  applicabilitySnapshot: targetPart === undefined ? {} : { targetPart },
});

/** The row a previous recompute left for a subscription holding nothing extra. */
const QUIET_ROW = {
  id: 'proj-1',
  baselineTermId: 'term-1',
  desiredRevision: 3n,
  baseTrafficLimitBytes: 100n * GIB,
  baseDeviceLimit: 3,
  activeTrafficContributionBytes: 0n,
  activeDeviceContribution: 0,
  desiredTrafficLimitBytes: 100n * GIB,
  desiredDeviceLimit: 3,
  activeSecondTrafficContributionBytes: 0n,
  desiredSecondTrafficLimitBytes: 50n * GIB,
  state: 'PENDING',
};

describe('the projection of a subscription of two parts', () => {
  it('sums an add-on of the second part into the second limit and mirrors it; the first part does not move', async () => {
    const env = projection({ subscription: TWO_PARTS, contributions: [traffic(20n, 'secondary')], existing: QUIET_ROW });

    const result = await env.recompute();

    assert.equal(result.activeSecondTrafficContributionBytes, 20n * GIB);
    assert.equal(result.desiredSecondTrafficLimitBytes, 70n * GIB);
    assert.equal(result.activeTrafficContributionBytes, 0n, 'not the first part\'s add-on');
    assert.equal(result.desiredTrafficLimitBytes, 100n * GIB);
    assert.equal(result.changed, true, 'a change of the second limit is a change to push');
    assert.equal(result.desiredRevision, 4n);
    assert.deepEqual(env.subscriptionWrites, [{ secondTrafficLimit: 70 }]);
  });

  it('keeps the two parts\' add-ons apart when both hold one', async () => {
    const env = projection({
      subscription: TWO_PARTS,
      contributions: [traffic(20n, 'secondary'), traffic(30n, 'primary'), traffic(5n)],
      existing: QUIET_ROW,
    });

    const result = await env.recompute();

    assert.equal(result.desiredTrafficLimitBytes, 135n * GIB, 'the first part: its own two');
    assert.equal(result.desiredSecondTrafficLimitBytes, 70n * GIB, 'the second part: its one');
  });

  it('takes the add-on off the second part when it ends — expired or refunded, it is no longer ACTIVE', async () => {
    const env = projection({
      subscription: { ...TWO_PARTS, secondTrafficLimit: 70 },
      contributions: [],
      existing: {
        ...QUIET_ROW,
        activeSecondTrafficContributionBytes: 20n * GIB,
        desiredSecondTrafficLimitBytes: 70n * GIB,
      },
    });

    const result = await env.recompute();

    assert.equal(result.desiredSecondTrafficLimitBytes, 50n * GIB);
    assert.equal(result.activeSecondTrafficContributionBytes, 0n);
    assert.equal(result.changed, true);
    assert.deepEqual(env.subscriptionWrites, [{ secondTrafficLimit: 50 }]);
  });

  it('is value-idempotent: recomputed again it writes nothing and advances nothing', async () => {
    const env = projection({
      subscription: { ...TWO_PARTS, secondTrafficLimit: 70 },
      contributions: [traffic(20n, 'secondary')],
      existing: {
        ...QUIET_ROW,
        activeSecondTrafficContributionBytes: 20n * GIB,
        desiredSecondTrafficLimitBytes: 70n * GIB,
      },
    });

    const result = await env.recompute();

    assert.equal(result.changed, false);
    assert.equal(result.desiredRevision, 3n);
    assert.deepEqual(env.subscriptionWrites, []);
    assert.deepEqual(env.projectionWrites, []);
  });

  it('observes in SHADOW mode and writes no limit', async () => {
    const env = projection({ subscription: TWO_PARTS, contributions: [traffic(20n, 'secondary')] });

    const result = await env.recompute('SHADOW');

    assert.equal(result.desiredSecondTrafficLimitBytes, 70n * GIB);
    assert.deepEqual(env.subscriptionWrites, [], 'a shadow recompute never drives a limit');
  });

  it('counts an add-on once bought for a second part the subscription has lost for nothing — never for the first part', async () => {
    const env = projection({
      subscription: { ...TWO_PARTS, secondPart: null, secondTrafficLimit: null },
      contributions: [traffic(20n, 'secondary')],
      existing: { ...QUIET_ROW, desiredSecondTrafficLimitBytes: null },
    });

    const result = await env.recompute();

    assert.equal(result.desiredTrafficLimitBytes, 100n * GIB);
    assert.equal(result.activeTrafficContributionBytes, 0n);
    assert.equal(result.desiredSecondTrafficLimitBytes, null);
    assert.equal(result.changed, false);
    assert.deepEqual(env.subscriptionWrites, []);
  });

  it('leaves a subscription of one part exactly as it was: no second limit, no extra write', async () => {
    const env = projection({
      // The column mirrors the row below: its own 100 and the add-on's 30.
      subscription: { trafficLimit: 130, deviceLimit: 3, planSnapshot: { trafficLimit: 100, deviceLimit: 3 }, secondPart: null, secondTrafficLimit: null },
      contributions: [traffic(30n)],
      // A row written before the second part's columns existed.
      existing: {
        id: 'proj-1',
        baselineTermId: 'term-1',
        desiredRevision: 3n,
        baseTrafficLimitBytes: 100n * GIB,
        baseDeviceLimit: 3,
        activeTrafficContributionBytes: 30n * GIB,
        activeDeviceContribution: 0,
        desiredTrafficLimitBytes: 130n * GIB,
        desiredDeviceLimit: 3,
        state: 'PENDING',
      },
    });

    const result = await env.recompute();

    assert.equal(result.changed, false);
    assert.equal(result.activeSecondTrafficContributionBytes, 0n);
    assert.equal(result.desiredSecondTrafficLimitBytes, null);
    assert.deepEqual(env.subscriptionWrites, []);
  });
});

// ── The capture ──────────────────────────────────────────────────────────────

afterEach(() => {
  process.env['ADDON_ENTITLEMENT_DIRECT_PURCHASE'] = 'false';
});

function ledgerCapture(input: {
  readonly targetPart?: 'primary' | 'secondary';
  readonly secondPart?: typeof PART | null;
  readonly secondTrafficLimit?: number | null;
  /** The first part's limit; `null` = unlimited. */
  readonly trafficLimit?: number | null;
}) {
  process.env['ADDON_ENTITLEMENT_DIRECT_PURCHASE'] = 'true';
  const entitlements: Row[] = [];
  const subUpdates: Row[] = [];
  const stamps: Row[] = [];
  const cards: Row[] = [];
  const endsAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  const secondPart = input.secondPart === undefined ? PART : input.secondPart;
  const trafficLimit = input.trafficLimit === undefined ? 100 : input.trafficLimit;
  const staged: Row = {
    id: 'sub-1',
    userId: 'user-1',
    status: 'ACTIVE',
    remnawaveId: 'rw-1',
    planSnapshot: { trafficLimit, deviceLimit: 3 },
    trafficLimit,
    deviceLimit: 3,
    secondPart,
    secondTrafficLimit: secondPart === null ? null : input.secondTrafficLimit === undefined ? 50 : input.secondTrafficLimit,
    secondRemnawaveProfileCreatedAt: null,
    remnawaveProfileCreatedAt: null,
    expiresAt: endsAt,
  };
  const prismaService = {
    transactionItem: { findMany: async () => [] },
    $transaction: async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        subscription: {
          findUnique: async () => ({ ...staged }),
          update: async ({ data }: { data: Row }) => {
            subUpdates.push(data);
            Object.assign(staged, data);
            return { ...staged };
          },
        },
        subscriptionTerm: {
          findFirst: async () => ({
            id: 'term-1',
            planId: 'plan-a',
            startsAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
            endsAt,
            baseTrafficLimitBytes: trafficLimit === null ? null : BigInt(trafficLimit) * GIB,
            baseDeviceLimit: 3,
            trafficResetStrategy: 'NO_RESET',
            resetAnchorAt: null,
          }),
        },
        subscriptionEffectiveProjection: { findUnique: async () => null },
        profileSyncJob: { create: async ({ data }: { data: Row }) => ({ id: 'job-1', ...data }) },
        transaction: { update: async () => ({}) },
        $executeRaw: executeGatewayDataWrites({
          currentGatewayData: () => ({}),
          update: async (args) => {
            stamps.push(args.data.gatewayData);
            return {};
          },
        }),
      }),
  };
  const service = new PaymentSubscriptionMutationService(
    prismaService as never,
    {
      info: () => undefined,
      warn: (_type: string, _source: string, _message: string, metadata: Row) => cards.push(metadata),
    } as never,
    {
      createPendingInTransaction: async (_tx: unknown, created: Row) => {
        entitlements.push(created);
        return { entitlementId: 'ent-1', state: 'PENDING_ACTIVATION', created: true, eventId: 'ev' };
      },
      transitionInTransaction: async () => ({ entitlementId: 'ent-1', state: 'ACTIVE', changed: true, eventId: 'ev2' }),
    } as never,
    {
      // The real recompute is held above; here it answers the first part's
      // limits, which the capture mirrors itself.
      recomputeInTransaction: async () => ({
        desiredRevision: 1n,
        desiredTrafficLimitBytes: trafficLimit === null ? null : BigInt(trafficLimit) * GIB,
        desiredDeviceLimit: 3,
      }),
    } as never,
    { alignTailToExpiryInTransaction: async () => ({ outcome: 'UNCHANGED', termId: 'term-1' }) } as never,
    {} as never,
  );
  const transaction = {
    id: 'tx-1',
    paymentId: 'pay-1',
    userId: 'user-1',
    subscriptionId: null,
    purchaseType: 'ADDITIONAL',
    gatewayType: 'YOOKASSA',
    currency: 'RUB',
    amount: { toString: () => '99' },
    createdAt: new Date(),
    planSnapshot: {
      snapshotSource: 'ADDON_PURCHASE',
      addOnId: 'addon-1',
      addOnType: 'EXTRA_TRAFFIC',
      addOnValue: 20,
      name: '+20 ГБ',
      targetSubscriptionId: 'sub-1',
      lifetime: 'UNTIL_SUBSCRIPTION_END',
      sourceLineKey: input.targetPart === 'secondary' ? 'addon-1:secondary' : 'addon-1',
      ...(input.targetPart === undefined ? {} : { targetPart: input.targetPart }),
    },
  };
  const stampedReason = (): unknown => (stamps[0]?.['addOnNotApplied'] as Row | undefined)?.['reason'];
  return { service, transaction, entitlements, subUpdates, cards, stampedReason };
}

describe('the ledger capture of traffic bought for a part', () => {
  it('records the part on the entitlement — what the projection reads — with the second part\'s own line key', async () => {
    const env = ledgerCapture({ targetPart: 'secondary' });

    await env.service.applyCompletedTransaction(env.transaction as never);

    assert.equal(env.entitlements.length, 1);
    assert.deepEqual(env.entitlements[0]?.['applicabilitySnapshot'], { targetPart: 'secondary' });
    assert.equal(env.entitlements[0]?.['sourceLineKey'], 'addon-1:secondary');
    assert.equal(env.entitlements[0]?.['totalValue'], 20n * GIB);
    assert.equal(env.stampedReason(), undefined);
  });

  it('is judged against the SECOND part: an unlimited first part does not make it a no-op', async () => {
    const env = ledgerCapture({ targetPart: 'secondary', trafficLimit: null });

    await env.service.applyCompletedTransaction(env.transaction as never);

    assert.equal(env.entitlements.length, 1, 'the second part has a limit to raise');
    assert.equal(env.stampedReason(), undefined);
  });

  it('adds nothing to a second part made unlimited since the checkout: the recorded no-op, no entitlement', async () => {
    const env = ledgerCapture({ targetPart: 'secondary', secondTrafficLimit: null });

    await env.service.applyCompletedTransaction(env.transaction as never);

    assert.deepEqual(env.entitlements, []);
    assert.deepEqual(env.subUpdates, []);
    assert.equal(env.stampedReason(), 'UNLIMITED_BASELINE');
  });

  it('is not applied — and not given to the first part — when the subscription has lost its second part', async () => {
    const env = ledgerCapture({ targetPart: 'secondary', secondPart: null });

    await env.service.applyCompletedTransaction(env.transaction as never);

    assert.deepEqual(env.entitlements, []);
    assert.deepEqual(env.subUpdates, []);
    assert.equal(env.stampedReason(), 'TARGET_PART_GONE');
    assert.equal(env.cards[0]?.['addOnNotAppliedReason'], 'TARGET_PART_GONE');
  });

  it('for the first part of two says so, and for a subscription of one part says nothing — as before', async () => {
    const first = ledgerCapture({ targetPart: 'primary' });
    await first.service.applyCompletedTransaction(first.transaction as never);
    assert.deepEqual(first.entitlements[0]?.['applicabilitySnapshot'], { targetPart: 'primary' });
    assert.equal(first.entitlements[0]?.['sourceLineKey'], 'addon-1');

    const onePart = ledgerCapture({ secondPart: null });
    await onePart.service.applyCompletedTransaction(onePart.transaction as never);
    assert.deepEqual(onePart.entitlements[0]?.['applicabilitySnapshot'], {});
  });
});
