import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { PurchaseType, TransactionStatus } from '@prisma/client';

import { PartnerBalancePaymentService } from '../src/modules/payments/services/partner-balance-payment.service';
import { PaymentSubscriptionMutationService } from '../src/modules/payments/services/payment-subscription-mutation.service';

/**
 * `PartnerBalancePaymentService.payAddOn` without a database: the partner's
 * gates come before the add-on is even composed, a repeat of the same key is
 * answered by the state of the first press, and a purchase that cannot be paid
 * closes its draft. Debit-and-deliver atomicity and the double press on real
 * rows: `partner-balance-addon-postgres.spec.ts`.
 */

interface Calls {
  composed: number;
  drafted: number;
  applied: number;
  canceled: string[];
}

function build(options: {
  readonly allowBalancePayment?: boolean;
  readonly partner?: { id: string; isActive: boolean; balance: number } | null;
  readonly price?: string;
  readonly existingStatus?: TransactionStatus;
  readonly applyThrows?: Error;
} = {}) {
  const calls: Calls = { composed: 0, drafted: 0, applied: 0, canceled: [] };
  const draft = {
    id: 'tx-1',
    paymentId: 'pay-1',
    status: TransactionStatus.PENDING,
    gatewayType: 'PARTNER_BALANCE',
    purchaseType: PurchaseType.ADDITIONAL,
    amount: { toString: () => options.price ?? '99' },
    currency: 'RUB',
    createdAt: new Date('2026-12-07T00:00:00Z'),
    fulfilledAt: null,
  };
  const prisma = {
    user: {
      findUnique: async () => ({ id: 'u1', partnerBalanceCurrencyOverride: null }),
      findFirst: async () => ({ id: 'u1', partnerBalanceCurrencyOverride: null }),
    },
    partner: {
      findUnique: async () =>
        options.partner === undefined ? { id: 'p1', isActive: true, balance: 50_000 } : options.partner,
    },
    transaction: {
      findUnique: async () => draft,
      updateMany: async (args: { where: { id: string } }) => {
        calls.canceled.push(args.where.id);
        return { count: 1 };
      },
    },
    // The recovery hold: nobody here is under one.
    authChallenge: { findFirst: async () => null },
  };
  const settings = {
    getInternalPlatformPolicy: async () => ({ accessMode: 'PUBLIC', defaultCurrency: 'RUB' }),
    getPartnerSettings: async () => ({ allowBalancePayment: options.allowBalancePayment ?? true }),
  };
  const addOns = {
    composePartnerBalanceSale: async () => {
      calls.composed += 1;
      return { addOn: { id: 'a1' }, snapshot: { price: options.price ?? '99' }, currency: 'RUB', planSnapshot: {}, checkoutFingerprint: 'f', idempotencyKey: 'k' };
    },
    draftPartnerBalanceSale: async () => {
      calls.drafted += 1;
      if (options.existingStatus !== undefined) {
        return { kind: 'EXISTING', existing: { paymentId: 'pay-0', transactionStatus: options.existingStatus } };
      }
      return { kind: 'DRAFT', transaction: draft };
    },
  };
  const fulfilment = {
    applyCompletedTransaction: async () => {
      calls.applied += 1;
      if (options.applyThrows !== undefined) throw options.applyThrows;
      return { syncJobs: [] };
    },
  };
  const events = { info: () => undefined, warn: () => undefined, error: () => undefined };
  const service = new PartnerBalancePaymentService(
    prisma as never,
    settings as never,
    { evaluate: () => null } as never,
    {} as never,
    fulfilment as never,
    { enqueue: async () => undefined } as never,
    events as never,
    addOns as never,
  );
  const input = { userId: 'u1', addOnId: 'a1', subscriptionId: 's1', idempotencyKey: 'k', audience: {} as never };
  return { service, calls, input };
}

function codeOf(error: unknown): string | null {
  const body = (error as { getResponse?: () => unknown }).getResponse?.();
  return typeof body === 'object' && body !== null && 'code' in body ? String((body as Record<string, unknown>)['code']) : null;
}

describe('an add-on paid from the partner balance — the gates and the answers', () => {
  it('balance payments switched off: refused before the add-on is composed', async () => {
    const { service, calls, input } = build({ allowBalancePayment: false });
    await assert.rejects(() => service.payAddOn(input), (e: unknown) => codeOf(e) === 'PARTNER_BALANCE_DISABLED');
    assert.equal(calls.composed, 0);
  });

  it('not an active partner: refused before the add-on is composed', async () => {
    const { service, calls, input } = build({ partner: { id: 'p1', isActive: false, balance: 50_000 } });
    await assert.rejects(() => service.payAddOn(input), (e: unknown) => codeOf(e) === 'PARTNER_BALANCE_NOT_AVAILABLE');
    assert.equal(calls.composed, 0);
  });

  it('a free add-on is not paid from the balance, and no draft is made', async () => {
    const { service, calls, input } = build({ price: '0' });
    await assert.rejects(() => service.payAddOn(input), /PARTNER_BALANCE_INVALID_AMOUNT/);
    assert.equal(calls.drafted, 0);
  });

  it('a balance short of the price closes the draft and never reaches the capture', async () => {
    const { service, calls, input } = build({ partner: { id: 'p1', isActive: true, balance: 100 } });
    await assert.rejects(() => service.payAddOn(input), (e: unknown) => codeOf(e) === 'INSUFFICIENT_PARTNER_BALANCE');
    assert.equal(calls.applied, 0);
    assert.deepEqual(calls.canceled, ['tx-1']);
  });

  it('a capture that throws closes the draft and the error reaches the caller', async () => {
    const { service, calls, input } = build({ applyThrows: new Error('boom') });
    await assert.rejects(() => service.payAddOn(input), /boom/);
    assert.deepEqual(calls.canceled, ['tx-1']);
  });

  it('a repeat of a press already paid: the same payment, no second capture', async () => {
    const { service, calls, input } = build({ existingStatus: TransactionStatus.COMPLETED });
    const answer = await service.payAddOn(input);
    assert.equal(answer.paymentId, 'pay-0');
    assert.equal(calls.applied, 0);
  });

  it('a repeat while the first press is still being paid: refused as in progress, never a PENDING «success»', async () => {
    const { service, input } = build({ existingStatus: TransactionStatus.PENDING });
    await assert.rejects(() => service.payAddOn(input), (e: unknown) => codeOf(e) === 'PARTNER_BALANCE_PAYMENT_IN_PROGRESS');
  });

  it('a repeat of an attempt closed without payment: refused, the cabinet starts a new one', async () => {
    const { service, input } = build({ existingStatus: TransactionStatus.CANCELED });
    await assert.rejects(() => service.payAddOn(input), (e: unknown) => codeOf(e) === 'IDEMPOTENCY_KEY_CONFLICT');
  });
});

describe('a settlement inside the fulfilment transaction', () => {
  it('is refused for anything but an add-on, before anything is read', async () => {
    let read = false;
    const prisma = new Proxy({}, { get: () => { read = true; return () => undefined; } });
    const fulfilment = new PaymentSubscriptionMutationService(prisma as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never);
    const planPurchase = { id: 't', purchaseType: PurchaseType.NEW, planSnapshot: { id: 'plan' } } as never;
    await assert.rejects(
      () => fulfilment.applyCompletedTransaction(planPurchase, { settleInTransaction: async () => undefined }),
      /add-ons only/,
    );
    assert.equal(read, false);
  });
});
