import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Currency, Prisma } from '@prisma/client';

import { purchaseStatsDatabase } from './purchase-stats-database';
import { PlansStatsQueryInput, PlansStatsService } from '../src/modules/plans/services/plans-stats.service';

/**
 * Golden-output coverage for PlansStatsService.getStats. Pins the exact
 * aggregation result for a fixed dataset so the DB-side planId pre-filter
 * optimization (and any future edit) provably does not change the numbers:
 * totals, per-plan breakdown, timeline buckets, per-currency revenue and
 * unique-buyer counts.
 */

interface Row {
  userId: string;
  amount: string;
  currency: Currency;
  planSnapshot: Prisma.InputJsonValue;
  createdAt: Date;
  user: { name: string; username: string | null; telegramId: bigint | null };
}

const DATASET: Row[] = [
  {
    userId: 'u1',
    amount: '100.00',
    currency: 'RUB',
    planSnapshot: { plan: { id: 'planA', name: 'Plan A' } },
    createdAt: new Date('2026-01-01T10:00:00.000Z'),
    user: { name: 'Alice', username: 'alice', telegramId: 111n },
  },
  {
    userId: 'u1',
    amount: '50.00',
    currency: 'RUB',
    planSnapshot: { plan: { id: 'planA', name: 'Plan A' } },
    createdAt: new Date('2026-01-01T12:00:00.000Z'),
    user: { name: 'Alice', username: 'alice', telegramId: 111n },
  },
  {
    userId: 'u2',
    amount: '9.99',
    currency: 'USD',
    planSnapshot: { plan: { id: 'planB', name: 'Plan B' } },
    createdAt: new Date('2026-01-02T09:00:00.000Z'),
    user: { name: 'Bob', username: null, telegramId: 222n },
  },
];

const url = process.env.TEST_DATABASE_URL;
const run = url ? describe : describe.skip;
const withPurchases = purchaseStatsDatabase(url);

function report(rows: Row[], input: PlansStatsQueryInput = {}) {
  return withPurchases(async tx => {
    for (const row of rows) {
      await tx.user.upsert({
        where: { id: row.userId }, create: { id: row.userId, ...row.user }, update: {},
      });
      await tx.transaction.create({ data: {
        userId: row.userId, createdAt: row.createdAt, amount: row.amount, currency: row.currency,
        planSnapshot: row.planSnapshot, purchaseType: 'NEW', status: 'COMPLETED', gatewayType: 'YOOKASSA',
      } });
    }
    return new PlansStatsService(tx as never).getStats(input);
  });
}

run('PlansStatsService.getStats (golden)', () => {
  it('produces the exact aggregation for the fixed dataset', async () => {
    const result = await report(DATASET);

    assert.equal(result.totals.purchases, 3);
    assert.equal(result.totals.uniqueBuyers, 2);
    assert.deepEqual(result.totals.revenueByCurrency, { RUB: '150.00', USD: '9.99' });

    // byPlan sorted by purchases desc → Plan A (2) then Plan B (1)
    assert.equal(result.byPlan.length, 2);
    assert.equal(result.byPlan[0].planId, 'planA');
    assert.equal(result.byPlan[0].purchases, 2);
    assert.equal(result.byPlan[0].uniqueBuyers, 1);
    assert.deepEqual(result.byPlan[0].revenueByCurrency, { RUB: '150.00' });
    assert.equal(result.byPlan[1].planId, 'planB');
    assert.deepEqual(result.byPlan[1].revenueByCurrency, { USD: '9.99' });

    // timeline: two UTC days ascending
    assert.deepEqual(
      result.timeline.map((t) => t.bucket),
      ['2026-01-01', '2026-01-02'],
    );
    assert.equal(result.timeline[0].purchases, 2);
    assert.deepEqual(result.timeline[0].revenueByCurrency, { RUB: '150.00' });

    // topBuyers sorted by purchases desc → u1 (2) then u2 (1)
    assert.equal(result.topBuyers[0].userId, 'u1');
    assert.equal(result.topBuyers[0].purchases, 2);
    assert.equal(result.topBuyers[0].displayName, 'Alice');
    assert.equal(result.topBuyers[1].userId, 'u2');
    assert.equal(result.topBuyers[1].telegramId, '222');
  });

  it('planId filter yields only the matching plan', async () => {
    const result = await report(DATASET, { planId: 'planA' });
    assert.equal(result.totals.purchases, 2);
    assert.equal(result.byPlan.length, 1);
    assert.equal(result.byPlan[0].planId, 'planA');
    assert.deepEqual(result.totals.revenueByCurrency, { RUB: '150.00' });
  });

  it('handles malformed snapshots, UTC boundaries, renamed plans and rounding per purchase', async () => {
    const time = new Date('2026-01-02T00:00:00.000Z');
    const base = { ...DATASET[0], amount: '0.005', createdAt: time };
    const rows = [
      DATASET[0], base,
      { ...base, createdAt: new Date(+time + 1), planSnapshot: { plan: { id: 'planA', name: 'Renamed' } } },
      { ...base, planSnapshot: { plan: { id: 17 } } },
      { ...base, planSnapshot: [] },
      { ...base, createdAt: new Date(+time + 2) },
    ];
    const result = await report(rows, { from: time, to: new Date(+time + 1) });
    assert.deepEqual(result.timeline, [{ bucket: '2026-01-02', purchases: 4, revenueByCurrency: { RUB: '0.04' } }]);
    assert.equal(result.byPlan.find(x => x.planId === 'planA')?.planName, 'Plan A');
    assert.equal(result.byPlan.find(x => x.planName === 'Unknown')?.purchases, 2);
    assert.equal(result.totals.uniqueBuyers, 1);
    assert.deepEqual((await report(rows, { planId: '17' })).byPlan, []);
  });
});
