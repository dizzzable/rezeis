import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { SyncAction, SyncJobStatus } from '@prisma/client';

import { InternalAddOnsController } from '../src/modules/add-ons/controllers/internal-add-ons.controller';
import { TrafficResetService } from '../src/modules/add-ons/services/traffic-reset.service';
import { PaymentSubscriptionMutationService } from '../src/modules/payments/services/payment-subscription-mutation.service';
import { ProfileSyncProcessor, readTrafficResetPart } from '../src/modules/profile-sync/profile-sync.processor';
import { CabinetView } from '../src/modules/reiwa-peers/cabinet-capabilities';

/**
 * A CUSTOMER'S TRAFFIC RESET IS OF ONE PART (23.11.2026).
 *
 * A subscription of two parts has two Remnawave profiles and two counters. A
 * reset the customer takes — free or paid — zeroes the one they chose and
 * leaves the other alone; the history row says which; the free allowance is
 * still one per subscription term, not one per part. A job that names no part
 * (every job made before the parts, and a subscription of one part) means what
 * it always meant.
 */

// ── TrafficResetService ──────────────────────────────────────────────────────

const FIRST_PROFILE = 42;
const SECOND_PROFILE = 77;

function resets(options: { readonly secondRemnawaveId?: string | null; readonly freeUsesPerTerm?: number } = {}) {
  const rows: Array<Record<string, unknown>> = [];
  const resetCalls: number[] = [];
  const deleted: string[] = [];
  let nextId = 1;
  const prisma: Record<string, unknown> = {
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => run(prisma),
    $queryRaw: async () => [{ id: 'sub-1', user_id: 'user-1' }],
    subscriptionTrafficReset: {
      // Obeys the filter it is given — and that filter names no part.
      count: async ({ where }: { where: Record<string, unknown> }) => {
        assert.equal('part' in where, false, 'the allowance is counted over both parts');
        return rows.filter(
          (row) =>
            row['subscriptionId'] === where['subscriptionId'] &&
            row['addOnId'] === where['addOnId'] &&
            row['transactionId'] === where['transactionId'],
        ).length;
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `row-${nextId++}`, ...data };
        rows.push(row);
        return row;
      },
      delete: async ({ where }: { where: { id: string } }) => {
        deleted.push(where.id);
        rows.splice(rows.findIndex((row) => row['id'] === where.id), 1);
        return {};
      },
    },
    addOn: {
      findUnique: async () => ({
        id: 'a-reset',
        type: 'RESET_TRAFFIC',
        isActive: true,
        freeUsesPerTerm: options.freeUsesPerTerm ?? 1,
      }),
    },
    subscriptionTerm: { findFirst: async () => ({ id: 'term-1' }) },
    subscription: {
      findUnique: async () => ({
        id: 'sub-1',
        remnawaveId: String(FIRST_PROFILE),
        remnawavePanelId: null,
        remnawavePanelUsername: null,
        configUrl: null,
        secondRemnawaveId: options.secondRemnawaveId === undefined ? String(SECOND_PROFILE) : options.secondRemnawaveId,
      }),
    },
  };
  const panelUsers = {
    resetTraffic: async (userId: number) => {
      resetCalls.push(userId);
      return { kind: 'ok' as const, data: {} };
    },
  };
  const service = new TrafficResetService(prisma as never, panelUsers as never);
  const claim = (part?: 'primary' | 'secondary') =>
    service.claimFree({
      subscriptionId: 'sub-1',
      addOnId: 'a-reset',
      owner: { userId: 'user-1' },
      ...(part === undefined ? {} : { part }),
    });
  return { service, claim, rows, resetCalls, deleted };
}

describe('a customer\'s traffic reset on a subscription of two parts', () => {
  it('zeroes the second profile and only it when the second part was chosen, and the history says so', async () => {
    const { claim, rows, resetCalls } = resets();

    assert.deepEqual(await claim('secondary'), { ok: true, reason: null });

    assert.deepEqual(resetCalls, [SECOND_PROFILE]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.['part'], 'secondary');
    assert.equal(rows[0]?.['transactionId'], null);
  });

  it('zeroes the first profile and only it when the first part was chosen', async () => {
    const { claim, rows, resetCalls } = resets();

    assert.deepEqual(await claim('primary'), { ok: true, reason: null });

    assert.deepEqual(resetCalls, [FIRST_PROFILE]);
    assert.equal(rows[0]?.['part'], 'primary');
  });

  it('on a subscription of one part is what it always was: its one profile, and no part on the row', async () => {
    const { claim, rows, resetCalls } = resets({ secondRemnawaveId: null });

    assert.deepEqual(await claim(), { ok: true, reason: null });

    assert.deepEqual(resetCalls, [FIRST_PROFILE]);
    assert.equal(rows[0]?.['part'], null);
  });

  it('spends ONE allowance for the term, whichever part it was spent on', async () => {
    const { claim, resetCalls } = resets({ freeUsesPerTerm: 1 });

    assert.equal((await claim('secondary')).ok, true);
    const again = await claim('primary');

    assert.equal(again.ok, false, 'one free reset a term is one reset, not one per part');
    assert.match(String(again.reason), /used up/);
    assert.deepEqual(resetCalls, [SECOND_PROFILE]);
  });

  it('gives the free use back when the second part has no profile to reset', async () => {
    const { claim, rows, resetCalls, deleted } = resets({ secondRemnawaveId: null });

    const answer = await claim('secondary');

    assert.equal(answer.ok, false);
    assert.match(String(answer.reason), /second part/);
    assert.deepEqual(resetCalls, [], 'never the first profile instead');
    assert.equal(deleted.length, 1);
    assert.equal(rows.length, 0);
  });

  it('a paid reset records the part too, after the panel answered', async () => {
    const { service, rows, resetCalls } = resets();

    const performed = await service.perform({
      subscriptionId: 'sub-1',
      termId: 'term-1',
      addOnId: 'a-reset',
      transactionId: 'tx-1',
      part: 'secondary',
    });

    assert.deepEqual(performed, { ok: true, reason: null });
    assert.deepEqual(resetCalls, [SECOND_PROFILE]);
    assert.equal(rows[0]?.['part'], 'secondary');
    assert.equal(rows[0]?.['transactionId'], 'tx-1');
  });
});

// ── POST /internal/add-ons/subscriptions/:id/reset-traffic ───────────────────

function freeResetRoute(targetParts: readonly string[] | undefined) {
  const claims: Array<Record<string, unknown>> = [];
  const eligibility = {
    listForSubscription: async () => ({
      contractVersion: 2,
      availability: 'AVAILABLE',
      target: { subscriptionId: 'sub-1', termId: 'term-1', planId: 'plan-a' },
      addOns: [
        {
          id: 'a-reset',
          type: 'RESET_TRAFFIC',
          freeAllowance: { freeUsesPerTerm: 1, freeRemaining: 1, isFree: true },
          ...(targetParts === undefined ? {} : { targetParts }),
        },
      ],
    }),
  };
  const trafficReset = {
    claimFree: async (input: Record<string, unknown>) => {
      claims.push(input);
      return { ok: true, reason: null };
    },
  };
  const controller = new InternalAddOnsController(
    {} as never,
    eligibility as never,
    trafficReset as never,
    { viewOfRequest: async () => CabinetView.all() } as never,
  );
  const reset = (targetPart?: unknown) =>
    controller.resetTraffic('sub-1', {
      addOnId: 'a-reset',
      userId: 'user-1',
      ...(targetPart === undefined ? {} : { targetPart }),
    });
  return { reset, claims };
}

function refusedWith(code: string): (error: unknown) => boolean {
  return (error: unknown) => {
    const refusal = error as { getStatus?: () => number; getResponse?: () => unknown };
    const body = refusal.getResponse?.() as { code?: unknown; message?: unknown } | undefined;
    return refusal.getStatus?.() === 400 && body?.code === code && typeof body.message === 'string';
  };
}

describe('the free traffic reset of a subscription of two parts, as the cabinet asks for it', () => {
  it('refuses a reset that names no part when either could be reset, and spends nothing', async () => {
    const { reset, claims } = freeResetRoute(['primary', 'secondary']);

    await assert.rejects(() => reset(), refusedWith('ADDON_TARGET_PART_REQUIRED'));
    assert.deepEqual(claims, []);
  });

  it('resets the part named', async () => {
    const { reset, claims } = freeResetRoute(['primary', 'secondary']);

    assert.deepEqual(await reset('secondary'), { ok: true, reason: null });
    assert.equal(claims[0]?.['part'], 'secondary');
    assert.deepEqual(claims[0]?.['owner'], { userId: 'user-1' });
  });

  it('infers the one part that can be reset, and refuses the other', async () => {
    const one = freeResetRoute(['secondary']);
    await one.reset();
    assert.equal(one.claims[0]?.['part'], 'secondary');

    const other = freeResetRoute(['secondary']);
    await assert.rejects(() => other.reset('primary'), refusedWith('ADDON_TARGET_PART_UNAVAILABLE'));
    assert.deepEqual(other.claims, []);
  });

  it('on a subscription of one part passes no part, and refuses `secondary` and anything that is not a part', async () => {
    const plain = freeResetRoute(undefined);
    await plain.reset();
    assert.equal('part' in (plain.claims[0] ?? {}), false);

    const named = freeResetRoute(undefined);
    await named.reset('primary');
    assert.equal('part' in (named.claims[0] ?? {}), false);

    await assert.rejects(() => freeResetRoute(undefined).reset('secondary'), refusedWith('ADDON_TARGET_PART_UNAVAILABLE'));
    await assert.rejects(() => freeResetRoute(['primary', 'secondary']).reset('both'), refusedWith('ADDON_TARGET_PART_UNAVAILABLE'));
  });
});

// ── The paid reset: the job and the capture's own attempt ────────────────────

function paidReset(targetPart?: 'primary' | 'secondary') {
  const jobs: Array<Record<string, unknown>> = [];
  const performs: Array<Record<string, unknown>> = [];
  const tx = {
    subscription: {
      findUnique: async () => ({ id: 'sub-1', userId: 'user-1', status: 'ACTIVE', remnawaveId: 'rw-1', planSnapshot: {} }),
    },
    profileSyncJob: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        jobs.push(data);
        return { id: `job-${jobs.length}`, ...data };
      },
    },
    transaction: { update: async () => ({}), findUnique: async () => null },
    // The claim on the held job, and its settle: both take it.
    $queryRaw: async () => [{ id: 'job-1' }],
    $executeRaw: async () => 1,
  };
  const prismaService = {
    ...tx,
    transactionItem: { findMany: async () => [] },
    $transaction: async (run: (client: unknown) => Promise<unknown>) => run(tx),
  };
  const service = new PaymentSubscriptionMutationService(
    prismaService as never,
    { info: () => undefined, warn: () => undefined } as never,
    {} as never,
    {} as never,
    {} as never,
    {
      currentTermId: async () => 'term-1',
      perform: async (input: Record<string, unknown>) => {
        performs.push(input);
        return { ok: true, reason: null };
      },
    } as never,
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
      addOnId: 'a-reset',
      addOnType: 'RESET_TRAFFIC',
      addOnValue: 0,
      name: 'Сброс трафика',
      targetSubscriptionId: 'sub-1',
      lifetime: 'UNTIL_SUBSCRIPTION_END',
      sourceLineKey: 'a-reset',
      ...(targetPart === undefined ? {} : { targetPart }),
    },
  };
  return { service, transaction, jobs, performs };
}

describe('a paid «Обнулить трафик» bought for a part', () => {
  it('owes the reset of that part: on the held job, and in the capture\'s own attempt', async () => {
    const env = paidReset('secondary');

    await env.service.applyCompletedTransaction(env.transaction as never);

    const held = env.jobs.find((job) => job['action'] === 'TRAFFIC_RESET');
    assert.equal((held?.['payload'] as Record<string, unknown>)['part'], 'secondary');
    assert.equal(env.performs.length, 1);
    assert.equal(env.performs[0]?.['part'], 'secondary');
    assert.equal(env.performs[0]?.['transactionId'], 'tx-1');
  });

  it('names no part on a subscription of one part: the job and the attempt as they always were', async () => {
    const env = paidReset();

    await env.service.applyCompletedTransaction(env.transaction as never);

    const held = env.jobs.find((job) => job['action'] === 'TRAFFIC_RESET');
    assert.equal('part' in (held?.['payload'] as Record<string, unknown>), false);
    assert.equal('part' in (env.performs[0] ?? {}), false);
  });

  it('is read off the job by the worker that takes it over: a part, or both', () => {
    assert.equal(readTrafficResetPart({ part: 'primary' }), 'primary');
    assert.equal(readTrafficResetPart({ part: 'secondary' }), 'secondary');
    // Every job made before the parts, the operator's, and one part.
    assert.equal(readTrafficResetPart({ source: 'PAID_TRAFFIC_RESET' }), 'both');
    assert.equal(readTrafficResetPart({ part: 'both' }), 'both');
    assert.equal(readTrafficResetPart(null), 'both');
  });
});

// ── The worker ───────────────────────────────────────────────────────────────

/** A TRAFFIC_RESET job the profile-sync worker takes, with `payload` as it was written. */
function worker(payload: Record<string, unknown>, options: { readonly secondRemnawaveId?: string | null } = {}) {
  const panelResets: number[] = [];
  const secondSteps: string[] = [];
  const jobWrites: Array<Record<string, unknown>> = [];
  const processor = new ProfileSyncProcessor(
    {
      profileSyncJob: {
        findUnique: async () => ({
          id: 'job-1',
          action: SyncAction.TRAFFIC_RESET,
          status: SyncJobStatus.PENDING,
          attempts: 0,
          supersededAt: null,
          cause: null,
          payload,
          createdAt: new Date(),
          subscription: {
            id: 'sub-1',
            userId: 'user-1',
            remnawaveId: String(FIRST_PROFILE),
            remnawavePanelId: FIRST_PROFILE,
            remnawavePanelUsername: 'rz_first',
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
      subscription: {
        findUnique: async () => ({
          secondRemnawaveId: options.secondRemnawaveId === undefined ? String(SECOND_PROFILE) : options.secondRemnawaveId,
        }),
      },
      $transaction: async (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          $executeRaw: async () => 1,
          $queryRaw: async () => [{ status: 'ACTIVE' }],
          profileSyncJob: { findMany: async () => [], create: async () => ({ id: 'unused' }) },
        }),
    } as never,
    {
      resetTraffic: async (userId: number) => {
        panelResets.push(userId);
        return { kind: 'ok' as const, data: { response: { id: userId, status: 'ACTIVE' } } };
      },
    } as never,
    {} as never,
    { error: () => undefined, info: () => undefined, warn: () => undefined } as never,
    { enqueue: async () => undefined } as never,
    undefined,
    undefined,
    // The second profile riding along with a job about the first (`runSecondProfile`).
    {
      resetTraffic: async () => {
        secondSteps.push('resetTraffic');
      },
    } as never,
  );
  const run = () => processor.process({ data: { syncJobId: 'job-1' } } as never);
  const completed = () => jobWrites.some((write) => write['status'] === SyncJobStatus.COMPLETED);
  return { run, panelResets, secondSteps, completed };
}

describe('the worker that performs a TRAFFIC_RESET job obeys its part', () => {
  it('a job that names no part resets both profiles, as every job did before the parts', async () => {
    const env = worker({ source: 'PAID_TRAFFIC_RESET' });

    await env.run();

    assert.deepEqual(env.panelResets, [FIRST_PROFILE]);
    assert.deepEqual(env.secondSteps, ['resetTraffic']);
    assert.equal(env.completed(), true);
  });

  it('`primary` resets the first profile and leaves the second alone', async () => {
    const env = worker({ part: 'primary' });

    await env.run();

    assert.deepEqual(env.panelResets, [FIRST_PROFILE]);
    assert.deepEqual(env.secondSteps, []);
    assert.equal(env.completed(), true);
  });

  it('`secondary` resets the second profile and leaves the first alone', async () => {
    const env = worker({ part: 'secondary' });

    await env.run();

    assert.deepEqual(env.panelResets, [SECOND_PROFILE]);
    assert.deepEqual(env.secondSteps, []);
    assert.equal(env.completed(), true);
  });

  it('`secondary` with no second profile fails the job — it is never completed without a reset, nor turned on the first', async () => {
    const env = worker({ part: 'secondary' }, { secondRemnawaveId: null });

    // Recorded as failed or thrown for the queue to retry: either way, not done.
    await env.run().catch(() => undefined);

    assert.deepEqual(env.panelResets, []);
    assert.equal(env.completed(), false);
  });
});
