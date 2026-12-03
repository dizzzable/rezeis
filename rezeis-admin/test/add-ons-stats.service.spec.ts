import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Prisma } from '@prisma/client';

import { AddOnsStatsService } from '../src/modules/add-ons/services/add-ons-stats.service';

function txRow(id: string, overrides: Record<string, unknown> = {}) {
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

function build(rows: Array<Record<string, unknown>>, entitlements: Array<{ sourceTransactionId: string; state: string }>) {
  const prisma = {
    transaction: { findMany: async () => rows },
    addOnEntitlement: { findMany: async () => entitlements },
  };
  return new AddOnsStatsService(prisma as never);
}

describe('AddOnsStatsService deliveryBreakdown (T-012)', () => {
  it('classifies each purchase by its linked entitlement state', async () => {
    const rows = [txRow('t1'), txRow('t2'), txRow('t3'), txRow('t4'), txRow('t5'), txRow('t6')];
    const entitlements = [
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

describe('AddOnsStatsService partBreakdown (the owner, 29.11)', () => {
  it('splits purchases by the part the checkout was for, and counts the unpatted ones apart', async () => {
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
