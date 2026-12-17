import assert from 'node:assert/strict';
import { it } from 'node:test';
import {
  Currency,
  Prisma,
  PaymentGatewayType,
  PurchaseType,
  TransactionStatus,
} from '@prisma/client';
import { parseSpend, scorePayments } from '../src/modules/contests/contest-spend';

const rules = {
  ...parseSpend({
    mode: 'TOTAL',
    entry: 0,
    tiers: [
      { from: 1, priceMinor: 10000 },
      { from: 11, priceMinor: 20000 },
      { from: 21, priceMinor: 50000 },
    ],
  }),
  rates: { RUB: '1', USD: '96.25' },
  currency: 'RUB',
};
type Receipt = Parameters<typeof scorePayments>[1][number];
function pay(amount: string, patch: Partial<Receipt> = {}): Receipt {
  return {
    id: 'a',
    userId: 'u',
    fulfilledAt: new Date(),
    status: TransactionStatus.COMPLETED,
    gatewayData: {},
    amount: new Prisma.Decimal(amount),
    currency: Currency.RUB,
    gatewayType: PaymentGatewayType.PLATEGA,
    purchaseType: PurchaseType.RENEW,
    ...patch,
  };
}
it('charges progressive prices only on subsequent tickets, stops at ceiling', () => {
  for (const [amount, expected] of [
    ['99.99', 0],
    ['100', 1],
    ['1000', 10],
    ['3000', 20],
    ['5000', 24],
    ['10000', 34],
  ] as const) {
    assert.equal(scorePayments(rules, [pay(amount)], 0, null).count, expected);
  }
  assert.equal(scorePayments(rules, [pay('10000')], 5, 20).next, null);
  assert.equal(scorePayments({ ...rules, entry: 1 }, [pay('1000')], 4, 12).referrals, 1);
});
it('does not reset the tier when purchases are split, only carries remainders for TOTAL', () => {
  const split = [pay('150'), pay('50')];
  const each = { ...rules, mode: 'PAYMENT' as const };
  assert.equal(scorePayments(rules, split, 0, null).spend, 2);
  assert.equal(scorePayments(each, split, 0, null).spend, 1);
  assert.equal(scorePayments(each, [pay('1000'), pay('100'), pay('100')], 0, null).spend, 10);
  assert.equal(scorePayments(rules, [pay('1000'), pay('100'), pay('100')], 0, null).spend, 11);
});
it('replays the mockup after a refund and never double-subtracts the gateway ledger', () => {
  const partial = { refundedAmountTotal: '200.00', refunds: [{ amount: '200' }] };
  const initial = pay('950');
  assert.equal(scorePayments(rules, [initial], 0, null).count, 9);
  assert.equal(scorePayments(rules, [initial, pay('300')], 0, null).count, 11);
  const updated = scorePayments(
    rules,
    [initial, pay('300', { gatewayData: partial })],
    0,
    null,
    true,
  );
  assert.deepEqual(
    [updated.count, updated.progress, updated.next, updated.history[0]?.returned],
    [10, 25, 15000, '20000'],
  );
});
it('ignores unverifiable, disputed and fully refunded receipts and partner credit', () => {
  for (const patch of [
    { status: TransactionStatus.REFUNDED },
    { status: TransactionStatus.PENDING },
    { fulfilledAt: null },
    { gatewayType: PaymentGatewayType.PARTNER_BALANCE },
    { gatewayType: PaymentGatewayType.OPERATOR_GRANT },
    { currency: Currency.BTC },
    ...[
      { providerStatus: 'CHARGEBACKED' },
      { providerStatus: 'REVERSED' },
      { providerStatus: 'PARTIALLY_REFUNDED' },
      { providerStatus: 'REFUNDED' },
      { refundProviderStatus: 'MANUAL_CONTROL', refundedAmountTotal: '0.00' },
      { refundProviderStatus: 'pending', refundedAmountTotal: '0.00' },
      { manualRefundRecordedAt: 'date' },
      { refundReversedAt: 'date' },
      { paymentNeedsManualReview: true },
      { refundedAmountTotal: '-1' },
      { refundedAmountTotal: '1000' },
      { conversionWithheldAt: 'date' },
      { refundedAmountTotal: '999.99' },
    ].map((gatewayData) => ({ gatewayData })),
  ])
    assert.equal(scorePayments(rules, [pay('1000', patch)], 0, null).count, 0);
  assert.equal(scorePayments(rules, [pay('2', { currency: Currency.USD })], 0, null).next, 750);
});
it('resumes net scoring after the pending refund appears once in the ledger', () => {
  const gatewayData = {
    providerStatus: 'REFUNDED',
    partialRefundAt: '2026-12-17',
    refundProviderStatus: 'pending',
    refundId: 'ref',
    refundedAmountTotal: '200',
    refunds: [{ refundId: 'ref', amount: '200' }],
  };
  assert.equal(scorePayments(rules, [pay('400', { gatewayData })], 0, null).count, 2);
});
it('restores a declined request only for the matching refund and retains earlier deductions', () => {
  const request = { refundId:'current', refundedAmountTotal:'100.00', refundProviderStatus:'MANUAL_CONTROL' };
  const scored = (refundDeclinedId: string) => scorePayments(rules, [pay('400', { gatewayData:{ ...request, refundDeclinedId } })], 0, null);
  assert.equal(scored('unrelated').count,0);
  assert.equal(scored('current').count,3);
});

it('applies the operator filter to the amount, progress and private history', () => {
  const renewal = { ...rules, purchases: [PurchaseType.RENEW] };
  const receipts = [pay('950'), pay('300', { purchaseType: PurchaseType.ADDITIONAL })];
  const result = scorePayments(renewal, receipts, 0, null, true);
  assert.deepEqual(
    [result.count, result.total, result.next, result.history.length],
    [9, '95000', 5000, 1],
  );
});
it('weights net minor units per purchase before applying tiers and cap, with no implicit 10k ceiling', () => {
  const weighted = {
    ...rules, weights: { RENEW: 200, ADDITIONAL: 50 }, tiers: [{ from: 1, priceMinor: 10000 }],
  };
  const receipts = [pay('150', { gatewayData: { refundedAmountTotal: '25' } }),
    pay('100', { purchaseType: PurchaseType.ADDITIONAL })];
  const result = scorePayments(weighted, receipts, 0, null, true);
  assert.deepEqual([result.count, result.total, result.history[1]?.returned], [3, '30000', '2500']);
  assert.equal(scorePayments({ ...weighted, mode: 'PAYMENT' }, receipts, 0, null).count, 2);
  assert.equal(scorePayments(weighted, receipts, 0, 1).count, 1);
  assert.equal(scorePayments(weighted, [pay('550000')], 0, null).count, 11000);
  assert.equal(scorePayments(weighted, [pay('0.01', { purchaseType: PurchaseType.ADDITIONAL })], 0, null).total, '0');
  for (const weights of [{ RENEW: 0 }, { RENEW: 10001 }, { NEW: 1.5 }, { FOO: 100 }, [], null])
    assert.throws(() => parseSpend({ ...rules, weights }));
});

it('rejects invalid ladders, zero or fractional prices and entry bonuses above one', () => {
  for (const patch of [
    { tiers: [] },
    { tiers: [{ from: 2, priceMinor: 5 }] },
    {
      tiers: [
        { from: 1, priceMinor: 5 },
        { from: 2, priceMinor: 4 },
      ],
    },
    { tiers: [{ from: 1, priceMinor: 0 }] },
    { tiers: [{ from: 1, priceMinor: 1.5 }] },
    { purchases: [] },
    { purchases: ['NEW', 'NEW'] },
    { purchases: ['UNSUPPORTED'] },
    { entry: 2 },
    { mode: 'NOPE' },
  ])
    assert.throws(() => parseSpend({ ...rules, ...patch }));
});
