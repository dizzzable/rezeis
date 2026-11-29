import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Prisma } from '@prisma/client';

import { carrySecondPartOntoPlan } from '../src/modules/add-on-entitlements/domain/second-part-limit';
import { EntitlementBoundaryService } from '../src/modules/add-on-entitlements/services/entitlement-boundary.service';
import { PaymentSubscriptionMutationService } from '../src/modules/payments/services/payment-subscription-mutation.service';
import { pinAddOnStagesOffForThisFile } from './helpers/rollout-flags';

// The renewals below stay on the columns: these fakes do not stage the durable
// model's reads. The term's own activation is driven directly.
pinAddOnStagesOffForThisFile();

/**
 * A RENEWAL AND A TERM'S START GIVE THE SUBSCRIPTION ITS PLAN'S SECOND PART
 * (23.11.2026).
 *
 * Where the plan reaches a subscription again — a paid renewal that refreshes
 * it, a queued term that starts, a plan change — the second part follows: its
 * squads, labels and issued limit become the plan's, and its effective limit is
 * reset to the plan's, the live add-ons of the second part kept on top, unless
 * that limit is the subscription's own (an operator's number, a legacy add-on's
 * permanent increment) — exactly what happens to `trafficLimit` in the same
 * place.
 */

const GIB = 1024n * 1024n * 1024n;

const part = (trafficLimit: number | null, squad = 'squad-bypass') => ({
  internalSquads: [squad],
  trafficLimit,
  primaryLabel: 'Обычные',
  serverLabel: 'Обход',
  shownInApp: 'secondary' as const,
});

// ── The rule ─────────────────────────────────────────────────────────────────

describe('what a move onto a plan writes for the second part', () => {
  const carry = (
    current: { secondPart: unknown; secondTrafficLimit: number | null },
    plan: ReturnType<typeof part> | null,
    move: 'RENEWAL' | 'PLAN_CHANGE',
    recorded = 0n,
  ) => carrySecondPartOntoPlan({ current, plan, recordedContributionBytes: recorded, move });

  it('a limit still what the plan issued takes the plan\'s limit now, on either move', () => {
    for (const move of ['RENEWAL', 'PLAN_CHANGE'] as const) {
      assert.deepEqual(carry({ secondPart: part(50), secondTrafficLimit: 50 }, part(80, 'squad-new'), move), {
        secondPart: part(80, 'squad-new'),
        secondTrafficLimit: 80,
      });
    }
  });

  it('keeps the live add-ons of the second part on top of the plan\'s limit', () => {
    // 50 issued + 20 ledgered = 70 in the column; the plan now issues 80.
    assert.equal(carry({ secondPart: part(50), secondTrafficLimit: 70 }, part(80), 'RENEWAL', 20n * GIB).secondTrafficLimit, 100);
    assert.equal(carry({ secondPart: part(50), secondTrafficLimit: 70 }, part(80), 'PLAN_CHANGE', 20n * GIB).secondTrafficLimit, 100);
  });

  it('a RENEWAL leaves the subscription\'s own limit alone, and still refreshes the part itself', () => {
    // A legacy add-on's permanent +20, or an operator's 70.
    const raised = carry({ secondPart: part(50), secondTrafficLimit: 70 }, part(80, 'squad-new'), 'RENEWAL');
    assert.equal(raised.secondTrafficLimit, 70);
    assert.deepEqual(raised.secondPart, part(80, 'squad-new'));
    // An operator's limit below the issued one.
    assert.equal(carry({ secondPart: part(50), secondTrafficLimit: 30 }, part(80), 'RENEWAL').secondTrafficLimit, 30);
    // An operator's «без ограничений» over a finite issued limit.
    assert.equal(carry({ secondPart: part(50), secondTrafficLimit: null }, part(80), 'RENEWAL').secondTrafficLimit, null);
  });

  it('a PLAN CHANGE carries what was held above the old plan, and only that', () => {
    // +20 above the old plan's 50 → the new plan's 80 + 20.
    assert.equal(carry({ secondPart: part(50), secondTrafficLimit: 70 }, part(80), 'PLAN_CHANGE').secondTrafficLimit, 100);
    // …with a live add-on recorded as well: 50 + 20 legacy + 10 ledgered → 80 + 20 + 10.
    assert.equal(carry({ secondPart: part(50), secondTrafficLimit: 80 }, part(80), 'PLAN_CHANGE', 10n * GIB).secondTrafficLimit, 110);
    // A lowered limit does not carry.
    assert.equal(carry({ secondPart: part(50), secondTrafficLimit: 30 }, part(80), 'PLAN_CHANGE').secondTrafficLimit, 80);
    // «Без ограничений» set over a finite old plan stays.
    assert.equal(carry({ secondPart: part(50), secondTrafficLimit: null }, part(80), 'PLAN_CHANGE').secondTrafficLimit, null);
  });

  it('a plan that issues the part unlimited makes it unlimited, and one of one part takes it away', () => {
    assert.deepEqual(carry({ secondPart: part(50), secondTrafficLimit: 70 }, part(null), 'RENEWAL'), {
      secondPart: part(null),
      secondTrafficLimit: null,
    });
    assert.deepEqual(carry({ secondPart: part(50), secondTrafficLimit: 70 }, null, 'PLAN_CHANGE'), {
      secondPart: Prisma.DbNull,
      secondTrafficLimit: null,
    });
  });

  it('a subscription that had no second part gets the plan\'s as issued; one issued unlimited takes the plan\'s limit', () => {
    assert.deepEqual(carry({ secondPart: null, secondTrafficLimit: null }, part(80), 'RENEWAL'), {
      secondPart: part(80),
      secondTrafficLimit: 80,
    });
    assert.equal(carry({ secondPart: part(null), secondTrafficLimit: null }, part(80), 'RENEWAL').secondTrafficLimit, 80);
  });
});

// ── A paid renewal on the columns ────────────────────────────────────────────

async function renew(input: {
  readonly subscription: { secondPart: unknown; secondTrafficLimit: number | null };
  readonly planSecondPart: unknown;
  readonly recordedSecondBytes?: bigint;
}): Promise<Record<string, unknown>> {
  let written: Record<string, unknown> = {};
  const tx = {
    $queryRaw: async () => [{ id: 'sub-1' }],
    subscription: {
      findUnique: async () => ({
        id: 'sub-1',
        status: 'ACTIVE',
        isTrial: false,
        expiresAt: new Date(Date.now() + 86_400_000),
        remnawaveId: 'rw-1',
        trafficLimit: 100,
        deviceLimit: 1,
        internalSquads: [],
        externalSquad: null,
        planSnapshot: { id: 'plan-1', trafficLimit: 100, deviceLimit: 1, internalSquads: [], externalSquad: null },
        ...input.subscription,
      }),
      update: async ({ data }: { data: Record<string, unknown> }) => {
        written = data;
        return { id: 'sub-1', remnawaveId: 'rw-1', expiresAt: data['expiresAt'] };
      },
    },
    subscriptionEffectiveProjection: {
      findUnique: async () =>
        input.recordedSecondBytes === undefined
          ? null
          : {
              activeTrafficContributionBytes: 0n,
              activeDeviceContribution: 0,
              activeSecondTrafficContributionBytes: input.recordedSecondBytes,
            },
    },
    subscriptionTerm: { findFirst: async () => null },
    profileSyncJob: { create: async () => ({ id: 'job-1', subscriptionId: 'sub-1' }) },
    transaction: { update: async () => undefined },
  };
  const service = new PaymentSubscriptionMutationService(
    { $transaction: async (cb: (client: unknown) => unknown) => cb(tx) } as never,
    { info: () => undefined } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  const run = (
    service as unknown as {
      renewSubscriptionFromPayment(args: { transaction: unknown; purchasedPlan: unknown; selectedDurationDays: number }): Promise<unknown>;
    }
  ).renewSubscriptionFromPayment.bind(service);
  await run({
    transaction: {
      id: 'tx-1',
      paymentId: 'pay-1',
      subscriptionId: 'sub-1',
      planSnapshot: { availability: 'ALL', selectedDurationDays: 30 },
      gatewayType: 'YOOKASSA',
      amount: '10',
      currency: 'USD',
      userId: 'user-1',
      purchaseType: 'RENEW',
      createdAt: new Date(),
    },
    purchasedPlan: {
      id: 'plan-1',
      availability: 'ALL',
      name: 'Plan',
      description: null,
      tag: null,
      type: 'BOTH',
      trafficLimit: 100,
      deviceLimit: 1,
      trafficLimitStrategy: 'NO_RESET',
      internalSquads: [],
      externalSquad: null,
      secondPart: input.planSecondPart,
    },
    selectedDurationDays: 30,
  });
  return written;
}

describe('a paid renewal refreshes the second part from the plan', () => {
  it('resets a limit that is still the plan\'s to what the plan issues now, and takes the part\'s squads', async () => {
    const written = await renew({
      subscription: { secondPart: part(50), secondTrafficLimit: 50 },
      planSecondPart: part(80, 'squad-new'),
    });

    assert.deepEqual(written['secondPart'], part(80, 'squad-new'));
    assert.equal(written['secondTrafficLimit'], 80);
  });

  it('keeps the still-live add-ons of the second part on top', async () => {
    const written = await renew({
      subscription: { secondPart: part(50), secondTrafficLimit: 70 },
      planSecondPart: part(50),
      recordedSecondBytes: 20n * GIB,
    });

    assert.equal(written['secondTrafficLimit'], 70, 'the plan\'s 50 and the add-on\'s 20');
  });

  it('leaves alone a limit that is the subscription\'s own', async () => {
    const written = await renew({
      subscription: { secondPart: part(50), secondTrafficLimit: 70 },
      planSecondPart: part(80),
    });

    assert.equal(written['secondTrafficLimit'], 70, 'a legacy add-on\'s +20 is permanent, as on the first part');
    assert.deepEqual(written['secondPart'], part(80));
  });

  it('gives a subscription the second part its plan has gained, and takes away one the plan has lost', async () => {
    const gained = await renew({ subscription: { secondPart: null, secondTrafficLimit: null }, planSecondPart: part(80) });
    assert.deepEqual(gained['secondPart'], part(80));
    assert.equal(gained['secondTrafficLimit'], 80);

    const lost = await renew({ subscription: { secondPart: part(50), secondTrafficLimit: 50 }, planSecondPart: null });
    assert.equal(lost['secondPart'], Prisma.DbNull);
    assert.equal(lost['secondTrafficLimit'], null);
  });

  it('writes nothing about a second part for a subscription and a plan of one part', async () => {
    const written = await renew({ subscription: { secondPart: null, secondTrafficLimit: null }, planSecondPart: null });

    assert.equal('secondPart' in written, false);
    assert.equal('secondTrafficLimit' in written, false);
  });
});

// ── A queued term that starts ────────────────────────────────────────────────

function activation(input: {
  readonly termSnapshot: Record<string, unknown>;
  readonly planId?: string | null;
  readonly plan?: { secondPart: unknown } | null;
  readonly subscription: { secondPart: unknown; secondTrafficLimit: number | null };
}) {
  const steps: string[] = [];
  const subscriptionUpdates: Array<Record<string, unknown>> = [];
  const planReads: string[] = [];
  const tx = {
    subscriptionTerm: {
      findFirst: async () => ({
        id: 'term-2',
        planId: input.planId === undefined ? 'plan-1' : input.planId,
        startsAt: new Date('2026-12-01T00:00:00.000Z'),
        trafficResetStrategy: 'NO_RESET',
        resetAnchorAt: null,
        planSnapshot: input.termSnapshot,
      }),
    },
    plan: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        planReads.push(where.id);
        return input.plan ?? null;
      },
    },
    subscriptionEffectiveProjection: { findUnique: async () => null },
    subscription: {
      findUnique: async () => ({
        internalSquads: [],
        externalSquad: null,
        planSnapshot: { internalSquads: [], externalSquad: null },
        ...input.subscription,
      }),
      update: async ({ data }: { data: Record<string, unknown> }) => {
        steps.push('subscription.update');
        subscriptionUpdates.push(data);
        return { remnawaveId: 'rem-1' };
      },
    },
    profileSyncJob: { create: async () => ({ id: 'job-1' }) },
  };
  const service = new EntitlementBoundaryService(
    { subscriptionTerm: { findFirst: async () => null }, $transaction: async (cb: (t: unknown) => Promise<unknown>) => cb(tx) } as never,
    {} as never,
    { activateInTransaction: async () => ({ id: 'term-2', status: 'ACTIVE', changed: true }) } as never,
    {
      recomputeInTransaction: async () => {
        steps.push('recompute');
        return { desiredRevision: 5n, changed: true, desiredTrafficLimitBytes: 100n * GIB, desiredDeviceLimit: 1 };
      },
    } as never,
  );
  const run = () => service.activateDueScheduledTerm('sub-1', new Date('2026-12-01T00:00:00.000Z'));
  return { run, steps, subscriptionUpdates, planReads };
}

describe('a queued term that starts gives the subscription its plan\'s second part', () => {
  const TERM = { id: 'plan-1', internalSquads: [], externalSquad: null };

  it('from the term\'s own snapshot, written before the recompute — and never into the subscription\'s snapshot', async () => {
    const env = activation({
      termSnapshot: { ...TERM, secondPart: part(80, 'squad-new') },
      subscription: { secondPart: part(50), secondTrafficLimit: 50 },
    });

    await env.run();

    assert.deepEqual(env.steps, ['subscription.update', 'recompute', 'subscription.update']);
    assert.deepEqual(env.subscriptionUpdates[0], { secondPart: part(80, 'squad-new'), secondTrafficLimit: 80 });
    assert.deepEqual(env.planReads, [], 'the term says what it gives');
    const snapshot = env.subscriptionUpdates[1]?.['planSnapshot'] as Record<string, unknown>;
    assert.equal('secondPart' in snapshot, false, 'the second part lives in its own column');
    // The recompute's mirror of the second limit is the last word: the final
    // write touches the first part's columns only.
    assert.equal('secondTrafficLimit' in (env.subscriptionUpdates[1] ?? {}), false);
  });

  it('a term whose snapshot says nothing asks the plan it was minted from', async () => {
    const env = activation({
      termSnapshot: TERM,
      plan: { secondPart: part(80) },
      subscription: { secondPart: null, secondTrafficLimit: null },
    });

    await env.run();

    assert.deepEqual(env.planReads, ['plan-1']);
    assert.deepEqual(env.subscriptionUpdates[0], { secondPart: part(80), secondTrafficLimit: 80 });
  });

  it('a term that says «one part» takes the second part away', async () => {
    const env = activation({
      termSnapshot: { ...TERM, secondPart: null },
      subscription: { secondPart: part(50), secondTrafficLimit: 50 },
    });

    await env.run();

    assert.deepEqual(env.subscriptionUpdates[0], { secondPart: Prisma.DbNull, secondTrafficLimit: null });
  });

  it('keeps what the subscription has when neither the term nor a plan can say', async () => {
    const env = activation({
      termSnapshot: TERM,
      plan: null,
      subscription: { secondPart: part(50), secondTrafficLimit: 50 },
    });

    await env.run();

    assert.deepEqual(env.steps, ['recompute', 'subscription.update']);
    assert.equal('secondPart' in (env.subscriptionUpdates[0] ?? {}), false);
  });

  it('writes nothing about a second part when neither side has one', async () => {
    const env = activation({
      termSnapshot: { ...TERM, secondPart: null },
      subscription: { secondPart: null, secondTrafficLimit: null },
    });

    await env.run();

    assert.deepEqual(env.steps, ['recompute', 'subscription.update']);
  });
});
