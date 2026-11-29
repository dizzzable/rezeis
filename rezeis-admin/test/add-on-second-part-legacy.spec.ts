import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { PaymentSubscriptionMutationService } from '../src/modules/payments/services/payment-subscription-mutation.service';
import { executeGatewayDataWrites } from './helpers/gateway-data-write-double';
import { pinAddOnStagesOffForThisFile } from './helpers/rollout-flags';

// «Новый учёт докупок» off: every capture here is the raw column increment.
pinAddOnStagesOffForThisFile();

/**
 * EXTRA TRAFFIC FOR THE SECOND PART, ON THE COLUMNS (23.11.2026).
 *
 * A subscription of two parts holds two limits: `trafficLimit` is the first
 * part's, `secondTrafficLimit` the second's — what its own Remnawave profile is
 * given. A purchase whose marker says `targetPart: 'secondary'` raises the
 * second and never the first, under the guards the first part's increment has
 * always had; one for a subscription that has since lost its second part is
 * recorded as not applied rather than given to the first.
 */

const PART = {
  internalSquads: ['squad-bypass'],
  trafficLimit: 50,
  primaryLabel: 'Обычные',
  serverLabel: 'Обход',
  shownInApp: 'secondary',
};

function capture(input: {
  readonly targetPart?: 'primary' | 'secondary';
  readonly secondPart?: typeof PART | null;
  readonly secondTrafficLimit?: number | null;
}) {
  const subUpdates: Array<Record<string, unknown>> = [];
  const jobs: Array<Record<string, unknown>> = [];
  const stamps: Array<Record<string, unknown>> = [];
  const events: Array<{ readonly level: string; readonly type: string; readonly metadata: Record<string, unknown> }> = [];
  const secondPart = input.secondPart === undefined ? PART : input.secondPart;
  const staged: Record<string, unknown> = {
    id: 'sub-1',
    userId: 'user-1',
    status: 'ACTIVE',
    remnawaveId: 'rw-1',
    planSnapshot: {},
    trafficLimit: 100,
    deviceLimit: 3,
    secondPart,
    secondTrafficLimit: secondPart === null ? null : input.secondTrafficLimit === undefined ? 50 : input.secondTrafficLimit,
    expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
  };
  const prismaService = {
    transactionItem: { findMany: async () => [] },
    $transaction: async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        subscription: {
          findUnique: async () => ({ ...staged }),
          update: async ({ data }: { data: Record<string, unknown> }) => {
            subUpdates.push(data);
            for (const [key, value] of Object.entries(data)) {
              const increment = (value as { increment?: number } | null)?.increment;
              staged[key] = increment === undefined ? value : (staged[key] as number) + increment;
            }
            return { ...staged };
          },
        },
        profileSyncJob: {
          create: async ({ data }: { data: Record<string, unknown> }) => {
            jobs.push(data);
            return { id: `job-${jobs.length}`, ...data };
          },
        },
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
  const record = (level: string) => (type: string, _source: string, _message: string, metadata: Record<string, unknown>) =>
    events.push({ level, type, metadata });
  const service = new PaymentSubscriptionMutationService(
    prismaService as never,
    { info: record('info'), warn: record('warn') } as never,
    {} as never,
    {} as never,
    {} as never,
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
  const stampedReason = (): unknown =>
    (stamps[0]?.['addOnNotApplied'] as Record<string, unknown> | undefined)?.['reason'];
  return { service, transaction, subUpdates, jobs, events, committed: staged, stampedReason };
}

describe('extra traffic bought for the second part of a subscription, on the columns', () => {
  it('raises the second part\'s limit and leaves the first part\'s alone', async () => {
    const env = capture({ targetPart: 'secondary' });

    await env.service.applyCompletedTransaction(env.transaction as never);

    assert.deepEqual(env.subUpdates, [{ secondTrafficLimit: { increment: 20 } }]);
    assert.equal(env.committed['secondTrafficLimit'], 70);
    assert.equal(env.committed['trafficLimit'], 100);
    assert.equal(env.stampedReason(), undefined, 'applied: its refund takes it back');
    // The push that carries it: the sync job of the subscription, whose second
    // profile step reads the column.
    assert.equal(env.jobs.length, 1);
    assert.equal(env.jobs[0]?.['action'], 'UPDATE');
    assert.equal((env.jobs[0]?.['payload'] as Record<string, unknown>)['targetPart'], 'secondary');
    assert.equal(env.events[0]?.type, 'payment.completed');
  });

  it('for the first part of two it is the subscription\'s own column, as it always was', async () => {
    const env = capture({ targetPart: 'primary' });

    await env.service.applyCompletedTransaction(env.transaction as never);

    assert.deepEqual(env.subUpdates, [{ trafficLimit: { increment: 20 } }]);
    assert.equal(env.committed['trafficLimit'], 120);
    assert.equal(env.committed['secondTrafficLimit'], 50);
  });

  it('adds nothing to a second part made unlimited since the checkout, and says so on the payment', async () => {
    const env = capture({ targetPart: 'secondary', secondTrafficLimit: null });

    await env.service.applyCompletedTransaction(env.transaction as never);

    assert.deepEqual(env.subUpdates, []);
    assert.equal(env.committed['secondTrafficLimit'], null, 'unlimited stays unlimited');
    assert.equal(env.committed['trafficLimit'], 100);
    assert.equal(env.stampedReason(), 'UNLIMITED_BASELINE');
  });

  it('is not given to the first part when the subscription has lost its second: not applied, and the operator is told', async () => {
    const env = capture({ targetPart: 'secondary', secondPart: null });

    await env.service.applyCompletedTransaction(env.transaction as never);

    assert.deepEqual(env.subUpdates, []);
    assert.equal(env.committed['trafficLimit'], 100, 'the first part was not what was sold');
    assert.equal(env.stampedReason(), 'TARGET_PART_GONE');
    const card = env.events.find((event) => event.type === 'payment.withheld');
    assert.equal(card?.level, 'warn');
    assert.equal(card?.metadata['addOnNotAppliedReason'], 'TARGET_PART_GONE');
    assert.match(String(card?.metadata['note']), /больше нет второй части/);
    assert.equal(env.events.some((event) => event.type === 'payment.completed'), false, 'not a sale');
  });
});
