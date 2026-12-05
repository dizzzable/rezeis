import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Currency } from '@prisma/client';

import { PricingService } from '../src/modules/plans/services/pricing.service';

describe('PricingService', () => {
  it('prefers purchase discount over personal discount and rounds by currency rules', () => {
    const service = new PricingService();

    const actual = service.buildSnapshot({
      amount: '12.99',
      currency: Currency.USD,
      purchaseDiscount: 20,
      personalDiscount: 40,
    });

    assert.deepStrictEqual(actual, {
      originalPrice: '12.99',
      price: '10.39',
      discountPercent: 20,
      discountSource: 'PURCHASE',
    });
  });

  it('returns the base price when no effective discount is present', () => {
    const service = new PricingService();

    const actual = service.buildSnapshot({
      amount: '9.99',
      currency: Currency.USD,
      purchaseDiscount: 0,
      personalDiscount: 0,
    });

    assert.deepStrictEqual(actual, {
      originalPrice: '9.99',
      price: '9.99',
      discountPercent: 0,
      discountSource: 'NONE',
    });
  });

  // ── The float truncation, pinned (audit `plans.md` finding 1) ────────────
  //
  // Each of these amounts used to lose its last minor unit to binary floating
  // point: `2.01 * 100` is `200.99999999999997`, floored to `2.00`. The price
  // is the invoice amount further down the checkout, so the customer was
  // actually charged the truncated sum, not merely shown it.
  for (const amount of ['2.01', '1.15', '4.35', '8.28', '0.29']) {
    it(`keeps ${amount} USD at its exact value instead of flooring it through a float`, () => {
      const service = new PricingService();

      const actual = service.buildSnapshot({
        amount,
        currency: Currency.USD,
        purchaseDiscount: 0,
        personalDiscount: 0,
      });

      assert.strictEqual(actual.originalPrice, amount);
      assert.strictEqual(actual.price, amount);
      assert.strictEqual(actual.discountPercent, 0);
      assert.strictEqual(actual.discountSource, 'NONE');
    });
  }

  it('keeps a small TON amount instead of flooring it to the currency floor', () => {
    const service = new PricingService();

    const actual = service.buildSnapshot({
      amount: '1.000001',
      currency: Currency.TON,
      purchaseDiscount: 0,
      personalDiscount: 0,
    });

    // `1.000001 * 1e6` is `1000000.9999999999` in binary floating point, which
    // floored to `1` — both the price and the floor, so the smallest TON price
    // above the floor was silently sold at `1`.
    assert.strictEqual(actual.originalPrice, '1.000001');
    assert.strictEqual(actual.price, '1.000001');
  });

  it('truncates a discounted price by currency precision without binary error', () => {
    const service = new PricingService();

    const actual = service.buildSnapshot({
      amount: '2.01',
      currency: Currency.USD,
      purchaseDiscount: 20,
      personalDiscount: 0,
    });

    // 2.01 * 0.8 = 1.608, floored at two decimals = 1.60, printed as `1.6`
    // (the same trailing-zero trimming the previous formatter did).
    assert.deepStrictEqual(actual, {
      originalPrice: '2.01',
      price: '1.6',
      discountPercent: 20,
      discountSource: 'PURCHASE',
    });
  });

  it('rounds a RUB price down to whole roubles, exactly', () => {
    const service = new PricingService();

    const actual = service.buildSnapshot({
      amount: '1234.99',
      currency: Currency.RUB,
      purchaseDiscount: 0,
      personalDiscount: 0,
    });

    assert.strictEqual(actual.originalPrice, '1234');
    assert.strictEqual(actual.price, '1234');
  });
});
