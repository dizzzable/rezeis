import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  Currency,
  PaymentGatewayType,
  PlanAvailability,
  PurchaseChannel,
  PurchaseType,
  TransactionStatus,
} from '@prisma/client';

import { PrismaService } from '../src/common/prisma/prisma.service';
import { PaymentsTransactionsService } from '../src/modules/payments/services/payments-transactions.service';
import { SubscriptionQuoteService } from '../src/modules/subscriptions/services/subscription-quote.service';

/**
 * The checkout draft is created under the buyer's row lock.
 *
 * `findExistingPendingDraft` followed by `transaction.create` used to be two
 * statements with nothing between them, and no unique index can catch the
 * second row: `@@unique([userId, idempotencyKey])` skips NULL keys, and the
 * checkout DTO carries no key at all. A double click produced two PENDING rows
 * for one purchase — two provider invoices, both payable
 * (`docs/ai/audit-2026-12-05/payments.md`, finding 1).
 *
 * The Prisma stand-in runs the interactive `$transaction` callback and records
 * what happens INSIDE it, so an unlocked create would be recorded on the root
 * client — where `create` throws — instead of inside the transaction.
 */

const USER_ID = 'cmfk2x9pq0000abcd1234efgh';

/** The draft fields every answer below carries, in the shape `mapAdminPaymentTransaction` reads. */
function draftRow(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    id: 'draft-existing',
    paymentId: 'payment-existing',
    userId: USER_ID,
    subscriptionId: null,
    status: TransactionStatus.PENDING,
    purchaseType: PurchaseType.RENEW,
    channel: PurchaseChannel.WEB,
    gatewayType: PaymentGatewayType.YOOKASSA,
    currency: Currency.RUB,
    amount: { toString: (): string => '299.00' },
    paymentAsset: null,
    gatewayId: null,
    planSnapshot: {
      id: 'plan-1',
      name: 'Pro',
      availability: PlanAvailability.ALL,
      tag: null,
      type: 'STANDARD',
      trafficLimit: null,
      deviceLimit: 3,
      trafficLimitStrategy: 'NO_RESET',
      selectedDurationDays: 30,
      purchaseType: PurchaseType.RENEW,
      snapshotSource: 'ADMIN_TRANSACTION_DRAFT',
    },
    deviceTypes: [],
    createdAt: new Date('2026-09-01T10:00:00.000Z'),
    updatedAt: new Date('2026-09-01T10:00:00.000Z'),
    ...overrides,
  };
}

function harness(input: { readonly insideFindMany?: readonly Record<string, unknown>[] } = {}) {
  const order: string[] = [];
  const insideTransactionCalls: string[] = [];

  const tx = {
    $queryRaw: async (): Promise<readonly { readonly id: string }[]> => {
      order.push('lock');
      return [{ id: USER_ID }];
    },
    transaction: {
      findMany: async (): Promise<readonly Record<string, unknown>[]> => {
        order.push('tx.findMany');
        insideTransactionCalls.push('findMany');
        return input.insideFindMany ?? [];
      },
      create: async (): Promise<Record<string, unknown>> => {
        order.push('tx.create');
        insideTransactionCalls.push('create');
        return draftRow({ id: 'draft-created', paymentId: 'payment-created' });
      },
    },
  };

  const prisma = {
    transaction: {
      // `findReusablePendingDraftByRequest` runs before the lock, on the pool.
      findMany: async (): Promise<readonly Record<string, unknown>[]> => {
        order.push('root.findMany');
        return [];
      },
      create: async (): Promise<never> => {
        throw new Error('a draft was created OUTSIDE the lock — two clicks can mint two invoices');
      },
    },
    $transaction: async <T>(run: (client: typeof tx) => Promise<T>): Promise<T> => {
      order.push('begin');
      const result = await run(tx);
      order.push('commit');
      return result;
    },
  };

  const quote = {
    getQuote: async (): Promise<unknown> => ({
      isEligible: true,
      price: { price: '299.00', currency: Currency.RUB, discountSource: null },
      selectedPlan: {
        id: 'plan-1',
        name: 'Pro',
        availability: PlanAvailability.ALL,
        tag: null,
        type: 'STANDARD',
        trafficLimit: null,
        deviceLimit: 3,
        trafficLimitStrategy: 'NO_RESET',
        trialSettings: undefined,
      },
      selectedDuration: { days: 30 },
      selectedSubscriptionId: null,
      warnings: [],
    }),
    getSubscriptionCapacity: async (): Promise<never> => {
      throw new Error('a RENEW draft must not read subscription capacity');
    },
  };

  const service = new PaymentsTransactionsService(
    prisma as unknown as PrismaService,
    quote as unknown as SubscriptionQuoteService,
  );
  return { service, order, insideTransactionCalls };
}

const RENEW_DRAFT = {
  userId: USER_ID,
  purchaseType: PurchaseType.RENEW,
  planId: 'plan-1',
  durationDays: 30,
  gatewayType: PaymentGatewayType.YOOKASSA,
  channel: PurchaseChannel.WEB,
} as Parameters<PaymentsTransactionsService['createDraft']>[0];

describe('PaymentsTransactionsService.createDraft locking', () => {
  it('takes the buyer row lock BEFORE looking a draft up or creating one', async () => {
    const { service, order } = harness();

    await service.createDraft(RENEW_DRAFT);

    assert.deepStrictEqual(order, ['root.findMany', 'begin', 'lock', 'tx.findMany', 'tx.create', 'commit']);
  });

  it('creates the draft INSIDE the transaction, so a racing request cannot slip in between', async () => {
    const { service, insideTransactionCalls } = harness();

    const created = await service.createDraft(RENEW_DRAFT);

    assert.equal(created.id, 'draft-created');
    assert.deepStrictEqual(insideTransactionCalls, ['findMany', 'create']);
  });

  it('hands back the draft the lock exposed, and creates nothing', async () => {
    const { service, insideTransactionCalls, order } = harness({ insideFindMany: [draftRow()] });

    const draft = await service.createDraft(RENEW_DRAFT);

    assert.equal(draft.id, 'draft-existing');
    // The amount and the snapshot match the request, so the row is reusable.
    assert.deepStrictEqual(insideTransactionCalls, ['findMany']);
    assert.equal(order.includes('tx.create'), false);
  });

  it('refuses a buyer that does not exist instead of failing on the insert', async () => {
    const tx = {
      $queryRaw: async (): Promise<readonly { readonly id: string }[]> => [],
      transaction: {
        findMany: async (): Promise<readonly Record<string, unknown>[]> => [],
        create: async (): Promise<Record<string, unknown>> => draftRow(),
      },
    };
    const prisma = {
      transaction: { findMany: async (): Promise<readonly Record<string, unknown>[]> => [] },
      $transaction: async <T>(run: (client: typeof tx) => Promise<T>): Promise<T> => run(tx),
    };
    const quote = {
      getQuote: async (): Promise<unknown> => ({
        isEligible: true,
        price: { price: '299.00', currency: Currency.RUB, discountSource: null },
        selectedPlan: {
          id: 'plan-1',
          name: 'Pro',
          availability: PlanAvailability.ALL,
          tag: null,
          type: 'STANDARD',
          trafficLimit: null,
          deviceLimit: 3,
          trafficLimitStrategy: 'NO_RESET',
        },
        selectedDuration: { days: 30 },
        selectedSubscriptionId: null,
        warnings: [],
      }),
      getSubscriptionCapacity: async (): Promise<never> => {
        throw new Error('unused');
      },
    };
    const service = new PaymentsTransactionsService(
      prisma as unknown as PrismaService,
      quote as unknown as SubscriptionQuoteService,
    );

    await assert.rejects(
      () => service.createDraft(RENEW_DRAFT),
      (error: unknown) =>
        typeof error === 'object' &&
        error !== null &&
        (error as { getResponse?: () => { code?: string } }).getResponse?.().code ===
          'PAYMENT_DRAFT_USER_NOT_FOUND',
    );
  });
});
