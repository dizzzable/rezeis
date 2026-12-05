import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Prisma, TransactionStatus } from '@prisma/client';
import { PaymentGatewayType } from '@prisma/client';

import { PrismaService } from '../src/common/prisma/prisma.service';
import { PaymentPendingExpiryService } from '../src/modules/payments/services/payment-pending-expiry.service';

/**
 * «Перепросить статус» — `PaymentPendingExpiryService.recheckPendingPayment`.
 *
 * The sweep already asks the four gateways the panel can ask (Antilopay,
 * Platega, Cashera, ЮKassa), but only for rows older than the checkout's
 * lifetime and only on its own five-minute clock. This is the same question
 * asked on an operator's demand, and the same answer applied — with one
 * deliberate difference: a row whose provider could not be asked is NOT
 * cancelled here, because a direct question must not end in a cancellation made
 * on the panel's own authority.
 */

const TRANSACTION_ID = 'cmfk2x9pq0020abcd1234efgh';

interface Row {
  id: string;
  paymentId: string;
  userId: string;
  purchaseType: string;
  gatewayType: PaymentGatewayType;
  gatewayId: string | null;
  gatewayData: Prisma.JsonValue | null;
  planSnapshot: Prisma.JsonValue;
  amount: { toString(): string };
  currency: string;
  status: TransactionStatus;
  createdAt: Date;
}

function row(overrides: Partial<Row> = {}): Row {
  return {
    id: TRANSACTION_ID,
    paymentId: 'payment-1',
    userId: 'cmfk2x9pq0000abcd1234efgh',
    purchaseType: 'NEW',
    gatewayType: PaymentGatewayType.ANTILOPAY,
    gatewayId: 'antilopay-1',
    gatewayData: { providerStatus: 'OPEN' },
    planSnapshot: {},
    amount: { toString: (): string => '299.00' },
    currency: 'RUB',
    status: TransactionStatus.PENDING,
    createdAt: new Date('2026-12-05T10:00:00.000Z'),
    ...overrides,
  };
}

interface HarnessInput {
  readonly row?: Row | null;
  readonly verdict?: 'keep' | 'provider-terminal' | 'local-ttl' | 'awaiting-charge';
}

function harness(input: HarnessInput = {}) {
  const releases: Array<{ readonly transactionId: string; readonly reason: string }> = [];
  let current: Row | null = input.row === undefined ? row() : input.row;

  const prisma = {
    transaction: {
      findUnique: async (args: { readonly select?: Record<string, unknown> }): Promise<unknown> => {
        if (current === null) return null;
        if (args.select !== undefined) {
          return { status: current.status, gatewayData: current.gatewayData };
        }
        return current;
      },
    },
    $transaction: async <T>(
      run: (client: {
        readonly transaction: {
          readonly updateMany: (args: {
            readonly where: { readonly id: string; readonly status: TransactionStatus };
            readonly data: { readonly status: TransactionStatus };
          }) => Promise<{ readonly count: number }>;
        };
        readonly trialClaim: {
          readonly updateMany: (args: {
            readonly where: { readonly transactionId: string; readonly status: string };
            readonly data: { readonly status: string; readonly releaseReason: string };
          }) => Promise<{ readonly count: number }>;
        };
      }) => Promise<T>,
    ): Promise<T> =>
      run({
        transaction: {
          updateMany: async (args) => {
            if (current === null || current.status !== TransactionStatus.PENDING) return { count: 0 };
            current = { ...current, status: args.data.status };
            return { count: 1 };
          },
        },
        trialClaim: {
          updateMany: async (args) => {
            releases.push({ transactionId: args.where.transactionId, reason: args.data.releaseReason });
            return { count: 1 };
          },
        },
      }),
  };

  const systemEvents = { info: (): void => undefined, warn: (): void => undefined };
  const antilopayStatus = {
    verdictBeforeExpiry: async (): Promise<string> => input.verdict ?? 'keep',
  };
  const service = new PaymentPendingExpiryService(
    prisma as unknown as PrismaService,
    systemEvents as never,
    {} as never,
    {} as never,
    {} as never,
    // `paymentReconciliationService`, before the optional provider askers.
    {} as never,
    antilopayStatus as never,
  );
  return { service, releases, current: (): Row | null => current };
}

describe('PaymentPendingExpiryService.recheckPendingPayment', () => {
  it('asks the provider and leaves a payment it still calls open exactly as it was', async () => {
    const { service, releases, current } = harness({ verdict: 'keep' });

    const result = await service.recheckPendingPayment(TRANSACTION_ID);

    assert.equal(result.outcome, 'STILL_PENDING');
    assert.equal(result.status, TransactionStatus.PENDING);
    assert.equal(result.providerStatus, 'OPEN');
    assert.equal(current()?.status, TransactionStatus.PENDING);
    assert.deepStrictEqual(releases, []);
  });

  it('cancels what the provider calls dead, releasing its paid-trial reservation on the provider’s authority', async () => {
    const { service, releases, current } = harness({ verdict: 'provider-terminal' });

    const result = await service.recheckPendingPayment(TRANSACTION_ID);

    assert.equal(result.outcome, 'CANCELED');
    assert.equal(result.status, TransactionStatus.CANCELED);
    assert.equal(current()?.status, TransactionStatus.CANCELED);
    assert.deepStrictEqual(releases, [
      { transactionId: TRANSACTION_ID, reason: 'PROVIDER_TERMINAL_EXPIRED' },
    ]);
  });

  it('closes an SBP sign-up waiting for its first charge without calling it an abandoned cart', async () => {
    const { service, releases } = harness({ verdict: 'awaiting-charge' });

    const result = await service.recheckPendingPayment(TRANSACTION_ID);

    assert.equal(result.outcome, 'AWAITING_CHARGE');
    assert.equal(result.status, TransactionStatus.CANCELED);
    assert.deepStrictEqual(releases, [{ transactionId: TRANSACTION_ID, reason: 'LOCAL_TTL_EXPIRED' }]);
  });

  it('never cancels on the panel’s own clock: an unanswerable provider leaves the row pending', async () => {
    const { service, releases, current } = harness({ verdict: 'local-ttl' });

    const result = await service.recheckPendingPayment(TRANSACTION_ID);

    assert.equal(result.outcome, 'UNVERIFIED');
    assert.equal(current()?.status, TransactionStatus.PENDING);
    assert.deepStrictEqual(releases, []);
  });

  it('refuses a payment system the panel cannot ask, without touching the row', async () => {
    const { service, releases } = harness({ row: row({ gatewayType: PaymentGatewayType.WATA }) });

    await assert.rejects(
      () => service.recheckPendingPayment(TRANSACTION_ID),
      (error: unknown) =>
        typeof error === 'object' &&
        error !== null &&
        (error as { getResponse?: () => { code?: string } }).getResponse?.().code === 'PAYMENT_RECHECK_UNSUPPORTED_GATEWAY',
    );
    assert.deepStrictEqual(releases, []);
  });

  it('refuses a payment that is no longer waiting for money', async () => {
    const { service } = harness({ row: row({ status: TransactionStatus.COMPLETED }) });

    await assert.rejects(
      () => service.recheckPendingPayment(TRANSACTION_ID),
      (error: unknown) =>
        typeof error === 'object' &&
        error !== null &&
        (error as { getResponse?: () => { code?: string } }).getResponse?.().code === 'PAYMENT_RECHECK_NOT_PENDING',
    );
  });

  it('answers "not found" for a row that does not exist', async () => {
    const { service } = harness({ row: null });

    await assert.rejects(
      () => service.recheckPendingPayment(TRANSACTION_ID),
      (error: unknown) =>
        typeof error === 'object' &&
        error !== null &&
        (error as { getResponse?: () => { code?: string } }).getResponse?.().code === 'PAYMENT_RECHECK_NOT_FOUND',
    );
  });
});
