import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { AddOnEntitlementState, Prisma } from '@prisma/client';

import { purchaseStatsDatabase } from './purchase-stats-database';
import { AddOnsStatsQueryInput, AddOnsStatsService } from '../src/modules/add-ons/services/add-ons-stats.service';

function txRow(id: string, overrides: { planSnapshot?: Prisma.InputJsonValue | null } = {}) {
  return {
    id,
    userId: `user-${id}`,
    amount: new Prisma.Decimal('2.50'),
    currency: 'USD',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    user: { name: `U${id}`, username: null, telegramId: null },
    ...overrides,
  };
}

const url = process.env.TEST_DATABASE_URL;
const run = url ? describe : describe.skip;
const withPurchases = purchaseStatsDatabase(url);

function build(
  rows: ReturnType<typeof txRow>[],
  entitlements: Array<{ sourceTransactionId: string; state: AddOnEntitlementState }>,
) {
  return {
    getStats: (input: AddOnsStatsQueryInput) => withPurchases(async tx => {
      for (const row of rows) {
        await tx.user.create({ data: { id: row.userId, name: row.user.name } });
        await tx.transaction.create({ data: {
          id: row.id, userId: row.userId, amount: row.amount, currency: 'USD', createdAt: row.createdAt,
          status: 'COMPLETED', gatewayType: 'YOOKASSA', purchaseType: 'ADDITIONAL',
          planSnapshot: row.planSnapshot === null ? Prisma.JsonNull : row.planSnapshot,
        } });
      }
      for (const [index, e] of entitlements.entries()) {
        const at = new Date('2026-01-01T00:00:00Z');
        const subscription = await tx.subscription.create({ data: { userId: 'user-' + e.sourceTransactionId } });
        const term = await tx.subscriptionTerm.create({ data: { subscriptionId: subscription.id, startsAt: at, generation: 1 } });
        await tx.addOnEntitlement.create({ data: {
          ...e, sourceLineKey: 'line-' + index, termId: term.id, subscriptionId: subscription.id,
          catalogRevision: 1, receiptName: 'Test', type: 'EXTRA_TRAFFIC', valuePerUnit: 1, totalValue: 1n,
          lifetime: 'UNTIL_SUBSCRIPTION_END', unitAmount: '2.50', totalAmount: '2.50', currency: 'USD',
          purchasedAt: at, scheduledActivationAt: at, createdAt: new Date(at.valueOf() + index),
        } });
      }
      return new AddOnsStatsService(tx as never).getStats(input);
    }),
  };
}

run('AddOnsStatsService deliveryBreakdown (T-012)', () => {
  it('classifies each purchase by its linked entitlement state', async () => {
    const rows = [txRow('t1'), txRow('t2'), txRow('t3'), txRow('t4'), txRow('t5'), txRow('t6')];
    const entitlements: Parameters<typeof build>[1] = [
      { sourceTransactionId: 't1', state: 'PENDING_ACTIVATION' },
      { sourceTransactionId: 't2', state: 'ACTIVE' },
      { sourceTransactionId: 't3', state: 'EXPIRED' },
      { sourceTransactionId: 't4', state: 'REVERSED' },
      { sourceTransactionId: 't5', state: 'REMEDIATION_REQUIRED' },
      // t6 has no entitlement → UNKNOWN_ADDITIONAL (legacy top-up)
    ];
    const service = build(rows, entitlements);
    const result = await service.getStats({});
    assert.deepEqual(result.deliveryBreakdown, {
      UNKNOWN_ADDITIONAL: 1,
      COMMITTED: 1,
      ACTIVE: 1,
      EXPIRED: 1,
      REVERSED: 1,
      REMEDIATION_REQUIRED: 1,
    });
  });

  it('counts a multi-line purchase once using its final line', async () => {
    const result = await build([txRow('tx')], [
      { sourceTransactionId: 'tx', state: 'ACTIVE' },
      { sourceTransactionId: 'tx', state: 'REVERSED' },
    ]).getStats({});
    assert.equal(result.deliveryBreakdown.REVERSED, 1);
    assert.equal(result.deliveryBreakdown.ACTIVE, 0);
    assert.equal(result.totals.purchases, 1);
  });

  it('maps EXPIRING to the EXPIRED bucket', async () => {
    const service = build([txRow('t1')], [{ sourceTransactionId: 't1', state: 'EXPIRING' }]);
    const result = await service.getStats({});
    assert.equal(result.deliveryBreakdown.EXPIRED, 1);
  });

  it('returns an all-zero breakdown when there are no purchases', async () => {
    const service = build([], []);
    const result = await service.getStats({});
    assert.deepEqual(result.deliveryBreakdown, {
      UNKNOWN_ADDITIONAL: 0,
      COMMITTED: 0,
      ACTIVE: 0,
      EXPIRED: 0,
      REVERSED: 0,
      REMEDIATION_REQUIRED: 0,
    });
  });
});

run('AddOnsStatsService partBreakdown (the owner, 29.11)', () => {
  it('splits purchases by the part the checkout was for, and counts the unparted ones apart', async () => {
    const rows = [
      // The part is the checkout's own record, in the payment's snapshot.
      txRow('t1', { planSnapshot: { targetPart: 'secondary' } }),
      txRow('t2', { planSnapshot: { targetPart: 'secondary' } }),
      txRow('t3', { planSnapshot: { targetPart: 'primary' } }),
      // A subscription of one part, a device add-on, and a sale before the
      // parts: no part in the snapshot.
      txRow('t4', { planSnapshot: { addOnId: 'addon-1' } }),
      txRow('t5'),
    ];
    const service = build(rows, []);
    const result = await service.getStats({});

    assert.deepEqual(result.partBreakdown, {
      UNPARTED: { purchases: 2, revenueByCurrency: { USD: '5.00' } },
      PRIMARY: { purchases: 1, revenueByCurrency: { USD: '2.50' } },
      SECONDARY: { purchases: 2, revenueByCurrency: { USD: '5.00' } },
    });
    // The totals still count every purchase once.
    assert.equal(result.totals.purchases, 5);
  });

  it('reads a malformed or absent snapshot as "no part" rather than guessing one', async () => {
    const service = build(
      [txRow('t1', { planSnapshot: null }), txRow('t2', { planSnapshot: ['secondary'] }), txRow('t3', { planSnapshot: { targetPart: 'both' } })],
      [],
    );
    const result = await service.getStats({});
    assert.deepEqual(result.partBreakdown.SECONDARY, { purchases: 0, revenueByCurrency: {} });
    assert.equal(result.partBreakdown.UNPARTED.purchases, 3);
  });
});
