import assert from 'node:assert/strict';
import { it } from 'node:test';

import { BusinessAnalyticsService } from '../src/modules/business-analytics/services/business-analytics.service';
import { PaymentAnalyticsService } from '../src/modules/payment-analytics/services/payment-analytics.service';
import { PlansStatsService } from '../src/modules/plans/services/plans-stats.service';
import { AddOnsStatsService } from '../src/modules/add-ons/services/add-ons-stats.service';

it('shares overlapping analytics reads only within one method and period, including retry after errors', async () => {
  let calls = 0;
  let fail = true;
  const settings = { getPlatformBranding: async () => {
    calls++;
    if (fail) throw new Error('test outage');
    return { timezone: 'UTC' };
  } };
  const db = {
    $queryRaw: async () => [],
    paymentGateway: { findMany: async () => [] },
    fxRate: { findMany: async () => [] },
    user: { count: async () => 0 },
  };
  const fx = { getBaseCurrency: () => 'RUB' };
  const payment = new PaymentAnalyticsService(db as never, fx as never, settings as never);
  const business = new BusinessAnalyticsService(db as never, fx as never, settings as never);
  const read = () => Promise.all(Array.from({ length: 10 }, () => Promise.all([
    payment.getProviderReport(30), business.getAdvancedReport(30), business.getRevenueReport(30),
    business.getRevenueReport(7),
  ])));
  await assert.rejects(read(), /test outage/);
  assert.equal(calls, 4);
  fail = false;
  await read();
  assert.equal(calls, 8);
  await read();
  assert.equal(calls, 12);
});

it('scopes stats by product, period and plan and releases a failed read', async () => {
  let calls = 0;
  const db = { $queryRaw: async () => {
    if (++calls === 1) throw new Error('transient');
    return [{ uniqueBuyers: 0, timeline: null, topBuyers: null }];
  } };
  const plans = new PlansStatsService(db as never);
  const extras = new AddOnsStatsService(db as never);
  await assert.rejects(Promise.all([plans.getStats({}), plans.getStats({})]), /transient/);
  assert.equal(calls, 1);
  const from = new Date('2026-01-01T00:00:00Z');
  const [empty] = await Promise.all([
    plans.getStats({}), plans.getStats({}), plans.getStats({ from }), plans.getStats({ to: from }),
    plans.getStats({ planId: 'A' }), plans.getStats({ planId: 'B' }),
    extras.getStats({}), extras.getStats({}), extras.getStats({ from }),
  ]);
  assert.equal(calls, 8);
  assert.deepEqual(empty.totals, { purchases: 0, uniqueBuyers: 0, revenueByCurrency: {} });
});
