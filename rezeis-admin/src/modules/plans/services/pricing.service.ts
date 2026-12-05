import { Injectable } from '@nestjs/common';
import { Currency, Prisma } from '@prisma/client';

import { clampDiscountPercent } from '../../../common/utils/discount.util';
import { CatalogDiscountSource } from '../interfaces/plan-catalog.interface';

interface PricingInput {
  readonly amount: string;
  readonly currency: Currency;
  readonly purchaseDiscount: number;
  readonly personalDiscount: number;
}

interface PricingSnapshot {
  readonly originalPrice: string;
  readonly price: string;
  readonly discountPercent: number;
  readonly discountSource: CatalogDiscountSource;
}

/** Currency-precision floors, as exact decimals rather than powers of ten. */
const PRECISION_BY_CURRENCY: Readonly<Record<Currency, number>> = {
  USD: 2,
  RUB: 0,
  USDT: 2,
  USDC: 2,
  XTR: 0,
  TON: 6,
  BTC: 8,
  ETH: 6,
  LTC: 5,
  BNB: 4,
  DASH: 4,
  SOL: 5,
  XMR: 6,
  TRX: 6,
};

const MINIMUM_BY_CURRENCY: Readonly<Record<Currency, Prisma.Decimal>> = {
  USD: new Prisma.Decimal('0.01'),
  RUB: new Prisma.Decimal('1'),
  USDT: new Prisma.Decimal('0.01'),
  USDC: new Prisma.Decimal('0.01'),
  XTR: new Prisma.Decimal('1'),
  TON: new Prisma.Decimal('0.000001'),
  BTC: new Prisma.Decimal('0.00000001'),
  ETH: new Prisma.Decimal('0.000001'),
  LTC: new Prisma.Decimal('0.00001'),
  BNB: new Prisma.Decimal('0.0001'),
  DASH: new Prisma.Decimal('0.0001'),
  SOL: new Prisma.Decimal('0.00001'),
  XMR: new Prisma.Decimal('0.000001'),
  TRX: new Prisma.Decimal('0.000001'),
};

/** Powers of ten as exact decimals: `10 ** 2` in binary is not always 100. */
const POWER_OF_TEN: readonly Prisma.Decimal[] = Array.from({ length: 9 }, (_, exponent) =>
  new Prisma.Decimal(`1${'0'.repeat(exponent)}`),
);

@Injectable()
export class PricingService {
  public buildSnapshot(input: PricingInput): PricingSnapshot {
    const originalAmount = this.applyCurrencyRules(this.parseAmount(input.amount), input.currency);
    if (originalAmount.isZero()) {
      return {
        originalPrice: this.formatAmount(originalAmount),
        price: this.formatAmount(originalAmount),
        discountPercent: 0,
        discountSource: 'NONE',
      };
    }
    // Bounded HERE as well as where the grant was written: a row that predates
    // the ceiling, or one a donor import wrote, must not be able to spend more
    // than the ceiling either.
    const purchaseDiscount = clampDiscountPercent(input.purchaseDiscount);
    const personalDiscount = clampDiscountPercent(input.personalDiscount);
    let discountPercent = 0;
    let discountSource: CatalogDiscountSource = 'NONE';
    if (purchaseDiscount > 0) {
      discountPercent = purchaseDiscount;
      discountSource = 'PURCHASE';
    } else if (personalDiscount > 0) {
      discountPercent = personalDiscount;
      discountSource = 'PERSONAL';
    }
    const discountedAmount =
      discountPercent >= 100
        ? new Prisma.Decimal(0)
        : this.applyCurrencyRules(
            originalAmount.mul(100 - discountPercent).div(100),
            input.currency,
          );
    const discountApplied = !discountedAmount.equals(originalAmount);
    return {
      originalPrice: this.formatAmount(originalAmount),
      price: this.formatAmount(discountedAmount),
      discountPercent: discountApplied ? discountPercent : 0,
      discountSource: discountApplied ? discountSource : 'NONE',
    };
  }

  /**
   * ── MONEY IS NOT A FLOAT ──────────────────────────────────────────────────
   *
   * `Math.floor(amount * 10 ** precision) / 10 ** precision` truncated a
   * decimal string through binary floating point, and a price of `2.01` USD
   * became `2.00`: `2.01 * 100` is `200.99999999999997`, which floors to 200.
   * The same defect charged `1.14` for `1.15`, `4.34` for `4.35`, `8.27` for
   * `8.28` and `0.28` for `0.29`, and the CURRENCY FLOOR did not save a small
   * TON price (`1.000001 * 1e6` is `1000000.9999999999`, floored to `1`).
   *
   * The sum travels onward as the invoice amount (`payments-transactions`), so
   * it is the customer's actual charge. Truncation now happens on a decimal
   * value, in decimal arithmetic: every input is a decimal STRING that arrived
   * through `@Matches(/^\d+(?:\.\d{1,8})?$/)`, so nothing is approximated on
   * the way in.
   */
  private applyCurrencyRules(amount: Prisma.Decimal, currency: Currency): Prisma.Decimal {
    const precision = PRECISION_BY_CURRENCY[currency];
    const scale = POWER_OF_TEN[precision];
    // Truncate, do not round: the currency's smallest unit is the floor, same
    // window the old code floored in — only now without the binary error.
    const roundedAmount = amount.mul(scale).floor().div(scale);
    if (roundedAmount.isZero()) {
      return new Prisma.Decimal(0);
    }
    const minimum = MINIMUM_BY_CURRENCY[currency];
    return roundedAmount.lessThan(minimum) ? minimum : roundedAmount;
  }

  /**
   * A decimal string that has already been validated by the DTO. Anything this
   * cannot parse is treated as zero rather than throwing out of pricing: the
   * alternative is a catalogue page that 500s on one bad legacy row.
   */
  private parseAmount(amount: string): Prisma.Decimal {
    try {
      const parsed = new Prisma.Decimal(amount);
      return parsed.isFinite() ? parsed : new Prisma.Decimal(0);
    } catch {
      return new Prisma.Decimal(0);
    }
  }

  /**
   * The string the API hands out. `Prisma.Decimal#toFixed(8)` is exact and
   * never in exponent notation; trailing zeros are dropped so `10.39` stays
   * `10.39` and `2` stays `2`, which is what the old `toLocaleString` did.
   */
  private formatAmount(amount: Prisma.Decimal): string {
    const fixed = amount.toFixed(8);
    if (!fixed.includes('.')) return fixed;
    const trimmed = fixed.replace(/\.?0+$/, '');
    return trimmed.length === 0 || trimmed === '-' ? '0' : trimmed;
  }
}
