import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

import { Logger } from '@nestjs/common';
import {
  PaymentGatewayType,
  PaymentWebhookLifecycleStatus,
  Prisma,
  TransactionStatus,
} from '@prisma/client';
import { of } from 'rxjs';

import { EVENT_TYPES } from '../src/common/services/system-events.service';
import { PAYMENT_RECONCILIATION_JOB } from '../src/modules/payments/constants/payment-reconciliation.constant';
import {
  isDeclinedRefundNotice,
  PaymentReconciliationService,
} from '../src/modules/payments/services/payment-reconciliation.service';
import { PlategaRefundStatusService } from '../src/modules/payments/services/platega-refund-status.service';
import { PlategaStatusService } from '../src/modules/payments/services/platega-status.service';
import { PaymentRefundService } from '../src/modules/payments/services/payment-refund.service';
import { PaymentWebhookPayloadRedactionService } from '../src/modules/payments/services/payment-webhook-payload-redaction.service';
import { executeGatewayDataWrites } from './helpers/gateway-data-write-double';

/**
 * The watchdog on the refunds the panel issues at Platega.
 *
 * A full Platega refund is booked as money back as soon as Platega takes it into
 * work: the refund counts, the purchase is undone, the autopay stops. Its end is
 * a `CHARGEBACKED` callback — and a DECLINE of a whole refund sends no callback
 * at all, so the panel believed a customer was paid back while the money stayed
 * with us (`docs/ai/audit-2026-12-05/payments.md`, finding 2). The owner's
 * decision (05.12.2026): keep the immediate rollback, add a watch.
 *
 * Platega has no read of a refund operation (`GET /transaction/{id}` answers the
 * payment only), so the watch asks the payment's status — the same call the
 * pending sweep and «Перепросить статус» use — and:
 *
 *  • `CHARGEBACKED`  → the money went back: answered, nothing else happens;
 *  • still `CONFIRMED` before the deadline → wait, ask again next pass;
 *  • still `CONFIRMED` after it → booked as declined: the notice a declined
 *    partial refund's callback would have been goes to the payment inbox, the
 *    reconciliation takes the refund off the ledger and raises the operator's
 *    card (`payment.refund_declined`); nothing is restored silently;
 *  • Platega not answering → nothing at all is written, the next pass asks again.
 *
 * The transport is a double: the HTTP layer itself is `PlategaStatusService`,
 * the real one, so the question carries the shape Platega answers with.
 */

const SETTINGS = { merchantId: 'merchant-1', secret: 'secret-1' };
const PROVIDER_PAYMENT_ID = 'platega-payment-1';
const PAYMENT_ID = 'payment-1';
const REFUND_ID = 'refund-op-1';
const NOW = new Date('2026-12-05T12:00:00.000Z');
/** 30 hours before {@link NOW}: past the watch's day-long deadline. */
const ASKED_LONG_AGO = '2026-12-04T06:00:00.000Z';
/** An hour before {@link NOW}: still inside it. */
const ASKED_RECENTLY = '2026-12-05T11:00:00.000Z';

function quiet(): void {
  mock.method(Logger.prototype, 'warn', () => undefined);
  mock.method(Logger.prototype, 'error', () => undefined);
  mock.method(Logger.prototype, 'log', () => undefined);
}

/** Platega's answer to `GET /transaction/{id}`, in the shape it answers with. */
function providerAnswer(status: string) {
  return {
    status: 200,
    data: {
      id: PROVIDER_PAYMENT_ID,
      status,
      payload: PAYMENT_ID,
      paymentDetails: { amount: 299, currency: 'RUB' },
      paymentMethod: 'SBP',
    },
  };
}

/** A payment row as both services read it. */
interface WatchRow {
  readonly id: string;
  readonly paymentId: string;
  readonly status: TransactionStatus;
  readonly gatewayType: PaymentGatewayType;
  readonly gatewayId: string | null;
  gatewayData: Record<string, unknown> | null;
  readonly amount: Prisma.Decimal;
  readonly planSnapshot: Record<string, unknown>;
  readonly fulfilledAt: Date;
  readonly currency: string;
  readonly purchaseType: string;
  readonly userId: string;
}

/** A payment carrying a full refund the panel issued, plus whatever else the row holds. */
function refundRow(gatewayData: Record<string, unknown> = {}): WatchRow {
  return {
    id: 'tx-1',
    paymentId: PAYMENT_ID,
    status: TransactionStatus.CANCELED,
    gatewayType: PaymentGatewayType.PLATEGA,
    gatewayId: PROVIDER_PAYMENT_ID,
    gatewayData: {
      refundRequestedAt: ASKED_LONG_AGO,
      refundId: REFUND_ID,
      refundProviderStatus: 'ACCEPTED',
      refunds: [{ refundId: REFUND_ID, amount: '299.00', at: ASKED_LONG_AGO }],
      refundedAmountTotal: '299.00',
      refundReversedAt: '2026-12-04T06:00:05.000Z',
      ...gatewayData,
    },
    amount: new Prisma.Decimal('299.00'),
    planSnapshot: { name: 'Pro' },
    fulfilledAt: new Date('2026-12-01T10:00:00.000Z'),
    currency: 'RUB',
    purchaseType: 'NEW',
    userId: 'user-1',
  };
}

/**
 * The watch with a double for Platega's transport. `answer` is what the next
 * question gets: an HTTP answer's status word, or `'outage'` for a 5xx, which
 * the real status service turns into a thrown error.
 */
function world(
  input: { readonly rows?: ReadonlyArray<WatchRow>; readonly answer?: string | 'outage' } = {},
) {
  const rows: WatchRow[] = input.rows === undefined ? [refundRow()] : [...input.rows];
  const state = { answer: (input.answer ?? 'CONFIRMED') as string, calls: [] as string[] };
  const envelopeLog: Array<{
    providerEventId: string;
    eventStatus: string | null;
    paymentId: string;
    rawPayload: Record<string, unknown>;
  }> = [];
  const jobs: string[] = [];
  const prisma = {
    paymentGateway: { findUnique: async () => ({ settings: SETTINGS }) },
    transaction: {
      findMany: async () => rows,
      findUnique: async (args: { where: { id: string } }) => rows.find((row) => row.id === args.where.id) ?? null,
    },
    $executeRaw: executeGatewayDataWrites({
      currentGatewayData: (transactionId) => rows.find((row) => row.id === transactionId)?.gatewayData ?? null,
      update: async (args) => {
        const row = rows.find((candidate) => candidate.id === args.where.id);
        if (row !== undefined) row.gatewayData = args.data.gatewayData;
        return null;
      },
    }),
  };
  const http = {
    get: (url: string) => {
      state.calls.push(url);
      if (state.answer === 'outage') return of({ status: 500, data: { code: 'Internal' } });
      return of(providerAnswer(state.answer));
    },
  };
  const statusService = new PlategaStatusService(
    prisma as never,
    http as never,
    {} as never,
    {} as never,
    {} as never,
  );
  const inbox = {
    recordReceived: async ({
      envelope,
    }: {
      envelope: {
        providerEventId: string;
        eventStatus: string | null;
        paymentId: string;
        rawPayload: Record<string, unknown>;
      };
    }) => {
      const duplicate = envelopeLog.some((event) => event.providerEventId === envelope.providerEventId);
      if (!duplicate) envelopeLog.push(envelope);
      return {
        duplicate,
        event: {
          id: `event:${envelope.providerEventId}`,
          paymentId: envelope.paymentId,
          gatewayType: PaymentGatewayType.PLATEGA,
        },
      };
    },
    markEnqueued: async () => undefined,
    markFailed: async () => undefined,
  };
  const queue = { add: async (name: string) => jobs.push(name) };
  const service = new PlategaRefundStatusService(prisma as never, statusService, inbox as never, queue as never);
  return { service, state, rows, envelopeLog, jobs };
}

describe('the Platega refund watch', () => {
  it('books a full refund Platega never confirmed as declined, and the reconciliation tells the operator', async () => {
    quiet();
    const w = world({ answer: 'CONFIRMED' });

    assert.equal(await w.service.checkOpenRefunds(NOW), 1);

    // The notice a declined partial refund's callback would have been: the one
    // branch the reconciliation books a refund off the ledger with.
    assert.equal(w.envelopeLog.length, 1);
    const notice = w.envelopeLog[0];
    assert.ok(notice !== undefined);
    assert.equal(notice.paymentId, PAYMENT_ID);
    assert.equal(notice.eventStatus, 'PARTIALLY_REFUNDED');
    assert.equal(notice.rawPayload['refundStatus'], 'Declined');
    assert.equal(notice.rawPayload['refundId'], REFUND_ID);
    assert.equal(isDeclinedRefundNotice(PaymentGatewayType.PLATEGA, notice.rawPayload), true);
    assert.deepEqual(w.jobs, [PAYMENT_RECONCILIATION_JOB]);
    assert.equal(w.rows[0]?.gatewayData?.['plategaRefundVerdict'], 'DECLINED');
    assert.equal(w.rows[0]?.gatewayData?.['plategaRefundStatus'], 'CONFIRMED');

    // …and the card that notice raises, run through the reconciliation itself.
    const card = await runDeclineNotice(notice.rawPayload);
    assert.equal(card.events.length, 1);
    const told = card.events[0];
    assert.ok(told !== undefined);
    assert.equal(told.type, EVENT_TYPES.PAYMENT_REFUND_DECLINED);
    assert.equal(told.category, 'PAYMENT');
    assert.equal(told.meta?.['paymentId'], PAYMENT_ID);
    assert.equal(told.meta?.['gatewayType'], PaymentGatewayType.PLATEGA);
    // The refund is off the ledger — the money did not go back — and the card
    // says the purchase is nevertheless undone.
    assert.equal(card.gatewayData['refundedAmountTotal'], '0.00');
    assert.deepEqual(card.gatewayData['refunds'], []);
    assert.equal(typeof card.gatewayData['refundDeclinedAt'], 'string');
    assert.match(String(told.meta?.['note']), /Сторож Platega: возврат ждал подтверждения 30 ч/);
    assert.match(String(told.meta?.['note']), /панель уже провела платёж как возвращённый полностью/);
  });

  it('asks once: a second pass finds the decline settled and leaves Platega alone', async () => {
    quiet();
    const w = world({ answer: 'CONFIRMED' });

    await w.service.checkOpenRefunds(NOW);
    const askedBefore = w.state.calls.length;
    await w.service.checkOpenRefunds(NOW);

    assert.equal(w.state.calls.length, askedBefore, 'the verdict keeps the refund out of the next pass');
    assert.equal(w.envelopeLog.length, 1);
    assert.deepEqual(w.jobs, [PAYMENT_RECONCILIATION_JOB]);
  });

  it('says nothing and books nothing when Platega confirms the money went back', async () => {
    quiet();
    const w = world({ answer: 'CHARGEBACKED' });

    assert.equal(await w.service.checkOpenRefunds(NOW), 1);

    assert.deepEqual(w.envelopeLog, [], 'no notice for a refund that went through');
    assert.deepEqual(w.jobs, []);
    assert.equal(w.rows[0]?.gatewayData?.['plategaRefundVerdict'], 'CONFIRMED');
    assert.equal(w.rows[0]?.gatewayData?.['plategaRefundStatus'], 'CHARGEBACKED');
    assert.equal(w.rows[0]?.gatewayData?.['refundedAmountTotal'], '299.00', 'the ledger is untouched');

    // Answered, so not asked again either.
    assert.equal(await w.service.checkOpenRefunds(NOW), 0);
    assert.equal(w.state.calls.length, 1);
  });

  it('waits while the deadline has not passed, writing only when it last asked', async () => {
    quiet();
    const w = world({ rows: [refundRow({ refundRequestedAt: ASKED_RECENTLY })], answer: 'CONFIRMED' });

    assert.equal(await w.service.checkOpenRefunds(NOW), 1);

    assert.deepEqual(w.envelopeLog, []);
    assert.deepEqual(w.jobs, []);
    assert.equal(w.rows[0]?.gatewayData?.['plategaRefundCheckedAt'], NOW.toISOString());
    assert.equal(w.rows[0]?.gatewayData?.['plategaRefundVerdict'], undefined);
    assert.equal(w.rows[0]?.gatewayData?.['refundedAmountTotal'], '299.00');

    // Asked within the last half hour: the next pass leaves it alone.
    assert.equal(await w.service.checkOpenRefunds(NOW), 0);
  });

  it('writes nothing and books no decline when Platega is not answering, and asks again next pass', async () => {
    quiet();
    const w = world({ answer: 'outage' });
    const before = { ...(w.rows[0]?.gatewayData ?? {}) };

    assert.equal(await w.service.checkOpenRefunds(NOW), 0);

    assert.deepEqual(w.envelopeLog, [], 'an outage is not a decline');
    assert.deepEqual(w.jobs, []);
    assert.deepEqual(w.rows[0]?.gatewayData, before, 'nothing on the payment was touched');

    // Platega answers again — and the very same refund is still asked about.
    w.state.answer = 'CONFIRMED';
    assert.equal(await w.service.checkOpenRefunds(NOW), 1);
    assert.equal(w.envelopeLog.length, 1);
  });

  it('follows full refunds only: a partial one is left to its own callback', async () => {
    quiet();
    const w = world({
      rows: [
        refundRow({
          refundedAmountTotal: '100.00',
          refunds: [{ refundId: REFUND_ID, amount: '100.00', at: ASKED_LONG_AGO }],
        }),
      ],
      answer: 'CONFIRMED',
    });

    assert.equal(await w.service.checkOpenRefunds(NOW), 0);
    assert.deepEqual(w.envelopeLog, []);
    assert.deepEqual(w.state.calls, []);
  });

  it('leaves alone a refund Platega reviewed by hand and one already settled', async () => {
    quiet();
    const w = world({
      rows: [
        refundRow({ refundId: 'refund-op-manual', refundProviderStatus: 'MANUAL_CONTROL' }),
        refundRow({ refundDeclinedAt: '2026-12-04T07:00:00.000Z' }),
        refundRow({ plategaRefundVerdict: 'CONFIRMED' }),
      ],
    });

    assert.equal(await w.service.checkOpenRefunds(NOW), 0);
    assert.deepEqual(w.state.calls, []);
  });
});

describe('«Re-ask the provider» for a Platega refund', () => {
  it('asks now and books the decline an operator would otherwise wait for', async () => {
    quiet();
    const w = world({ answer: 'CONFIRMED' });

    const result = await w.service.recheckRefund('tx-1');

    assert.equal(result.outcome, 'DECLINED');
    assert.equal(result.refundId, REFUND_ID);
    assert.equal(result.providerStatus, 'CONFIRMED');
    // The decline's own stamp comes from the reconciliation that settles the
    // notice, not from the question: the card is raised there.
    assert.equal(result.declinedAt, null);
    assert.equal(w.envelopeLog.length, 1);
    assert.equal(w.rows[0]?.gatewayData?.['plategaRefundVerdict'], 'DECLINED');
  });

  it('answers «unreachable» and changes nothing when Platega is down', async () => {
    quiet();
    const w = world({ answer: 'outage' });
    const before = { ...(w.rows[0]?.gatewayData ?? {}) };

    const result = await w.service.recheckRefund('tx-1');

    assert.equal(result.outcome, 'UNREACHABLE');
    assert.deepEqual(w.envelopeLog, []);
    assert.deepEqual(w.rows[0]?.gatewayData, before);
  });

  it('repeats the settled answer without asking Platega again', async () => {
    quiet();
    const w = world({
      rows: [
        refundRow({
          plategaRefundVerdict: 'DECLINED',
          plategaRefundStatus: 'CONFIRMED',
          plategaRefundCheckedAt: NOW.toISOString(),
          refundDeclinedAt: '2026-12-05T09:00:00.000Z',
        }),
      ],
    });

    const result = await w.service.recheckRefund('tx-1');

    assert.equal(result.outcome, 'DECLINED');
    assert.equal(result.declinedAt, '2026-12-05T09:00:00.000Z');
    assert.deepEqual(w.state.calls, []);
  });

  it('refuses a payment that is not a Platega one, and one with no refund to ask about', async () => {
    quiet();
    const other = world({
      rows: [{ ...refundRow(), gatewayType: PaymentGatewayType.YOOKASSA }],
    });
    await assert.deepEqual(await refusalCode(() => other.service.recheckRefund('tx-1')), 'PAYMENT_REFUND_RECHECK_UNSUPPORTED_GATEWAY');

    const noRefund = world({ rows: [refundRow({ refundId: undefined })] });
    await assert.deepEqual(await refusalCode(() => noRefund.service.recheckRefund('tx-1')), 'PAYMENT_REFUND_RECHECK_NO_REFUND');
    await assert.deepEqual(await refusalCode(() => noRefund.service.recheckRefund('missing')), 'PAYMENT_REFUND_RECHECK_NOT_FOUND');
  });
});

/** The panel's own code of a refused re-ask — what the SPA shows in the operator's words. */
async function refusalCode(ask: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await ask();
    return undefined;
  } catch (error: unknown) {
    return (error as { getResponse?: () => { code?: string } }).getResponse?.().code;
  }
}

describe('a refund sent after a decline', () => {
  it('is a new question for the watch: the decline behind it is taken off the payment', async () => {
    quiet();
    // The row a declined full refund left: the refund is off the ledger, the
    // purchase undone, and the watch has already answered the question.
    const row = refundRow({
      refunds: [],
      refundedAmountTotal: '0.00',
      refundDeclinedAt: '2026-12-04T09:00:00.000Z',
      refundDeclinedId: REFUND_ID,
      plategaRefundVerdict: 'DECLINED',
      plategaRefundStatus: 'CONFIRMED',
      plategaRefundCheckedAt: '2026-12-04T09:00:00.000Z',
    });
    const transaction = {
      ...row,
      status: TransactionStatus.COMPLETED,
      fulfilledAt: new Date('2026-12-01T10:00:00.000Z'),
    };
    const calls: string[] = [];
    const client = {
      $queryRaw: async () => [{ id: 'tx-1' }],
      transaction: {
        findUnique: async (args: { select?: Record<string, unknown> }) =>
          args.select === undefined ? transaction : { gatewayData: row.gatewayData },
      },
      $executeRaw: async (_statement: unknown): Promise<number> => 0,
    };
    client.$executeRaw = executeGatewayDataWrites({
      currentGatewayData: () => row.gatewayData,
      update: async (args) => {
        row.gatewayData = args.data.gatewayData;
        return null;
      },
    });
    const prisma = {
      ...client,
      $transaction: async <T>(callback: (tx: typeof client) => Promise<T>): Promise<T> => callback(client),
      paymentGateway: { findUnique: async () => ({ settings: SETTINGS }) },
      adminAuditLog: { create: async () => null },
    };
    const http = {
      get: (url: string) => {
        calls.push(`GET ${url}`);
        return of({ status: 200, data: { supported: true, partialSupported: true, penaltyNativeAmount: 0 } });
      },
      post: (url: string) => {
        calls.push(`POST ${url}`);
        return of({
          status: 201,
          data: { accepted: true, manualControlRequired: false, refundOperationId: 'refund-op-2' },
        });
      },
    };
    const service = new PaymentRefundService(prisma as never, http as never, new PaymentWebhookPayloadRedactionService(), {
      reverseFulfilledPayment: async () => undefined,
    } as never);

    const result = await service.refundTransaction({
      transactionId: 'tx-1',
      amount: null,
      reason: null,
      currentAdmin: { id: 'admin-1', role: 'ADMIN' } as never,
      requestMetadata: { requestId: 'req-1' } as never,
    });

    assert.equal(result.refundId, 'refund-op-2');
    assert.deepEqual(calls, [
      `GET https://app.platega.io/transaction/${PROVIDER_PAYMENT_ID}/cancel-supported`,
      `POST https://app.platega.io/transaction/${PROVIDER_PAYMENT_ID}/cancel`,
    ]);
    assert.equal(row.gatewayData?.['refundId'], 'refund-op-2');
    assert.equal(row.gatewayData?.['refundProviderStatus'], 'ACCEPTED');
    // Gone, so the watch follows this refund instead of the decline answered before it.
    assert.equal(row.gatewayData?.['refundDeclinedAt'], undefined);
    assert.equal(row.gatewayData?.['refundDeclinedId'], undefined);
    assert.equal(row.gatewayData?.['plategaRefundVerdict'], undefined);
    assert.equal(row.gatewayData?.['plategaRefundCheckedAt'], undefined);
    assert.equal(row.gatewayData?.['refundedAmountTotal'], '299.00');
  });
});

/**
 * Runs the notice the watch books through the real reconciliation, the way the
 * worker does, and reports the card and the refund ledger it left.
 */
async function runDeclineNotice(rawPayload: Record<string, unknown>): Promise<{
  readonly events: ReadonlyArray<{
    readonly type: string;
    readonly category: string;
    readonly meta: Record<string, unknown> | undefined;
  }>;
  readonly gatewayData: Record<string, unknown>;
}> {
  const row = refundRow();
  const events: Array<{ type: string; category: string; meta: Record<string, unknown> | undefined }> = [];
  const event = {
    id: 'event-1',
    gatewayType: PaymentGatewayType.PLATEGA,
    paymentId: PAYMENT_ID,
    providerEventId: `platega-refund-check:${PAYMENT_ID}:${REFUND_ID}`,
    eventStatus: 'PARTIALLY_REFUNDED',
    payloadHash: 'hash-1',
    status: PaymentWebhookLifecycleStatus.RECEIVED as PaymentWebhookLifecycleStatus,
    attempts: 0,
    reconciliationAttempts: 0,
    lastError: null as string | null,
    rawPayload: rawPayload as Prisma.JsonValue,
    receivedAt: NOW,
    replayCount: 0,
    lastTransitionAt: NOW,
    updatedAt: NOW,
  };
  const transaction = {
    id: 'tx-1',
    paymentId: PAYMENT_ID,
    userId: 'user-1',
    status: TransactionStatus.CANCELED,
    gatewayType: PaymentGatewayType.PLATEGA,
    gatewayId: PROVIDER_PAYMENT_ID,
    get gatewayData() {
      return row.gatewayData as Prisma.JsonValue;
    },
    planSnapshot: { name: 'Pro' } as Prisma.JsonValue,
    amount: new Prisma.Decimal('299.00'),
    currency: 'RUB',
    purchaseType: 'NEW',
    fulfilledAt: new Date('2026-12-01T10:00:00.000Z'),
  };
  const client = {
    $queryRaw: async () => [{ id: 'tx-1' }],
    transaction: {
      findUnique: async () => ({ gatewayData: row.gatewayData }),
      findFirst: async () => null,
    },
    // Replaced below with the double that applies `writeTransactionGatewayData`.
    $executeRaw: async (_statement: unknown): Promise<number> => 0,
  };
  client.$executeRaw = executeGatewayDataWrites({
    currentGatewayData: () => row.gatewayData,
    update: async (args) => {
      row.gatewayData = args.data.gatewayData;
      return null;
    },
  });
  const prisma = {
    paymentWebhookEvent: { findUnique: async () => ({ ...event }) },
    transaction: {
      findUnique: async (args: { select?: Record<string, unknown> }) =>
        args.select === undefined ? transaction : { gatewayData: row.gatewayData },
      findFirst: async () => null,
    },
    $queryRaw: client.$queryRaw,
    $executeRaw: client.$executeRaw,
    $transaction: async <T>(callback: (tx: typeof client) => Promise<T>): Promise<T> => callback(client),
  };
  const inbox = {
    incrementReconciliationAttempts: async () => {
      event.reconciliationAttempts += 1;
    },
    markProcessing: async () => {
      event.status = PaymentWebhookLifecycleStatus.PROCESSING;
    },
    markProcessed: async () => {
      event.status = PaymentWebhookLifecycleStatus.PROCESSED;
    },
    markFailed: async () => ({ ...event }),
  };
  const reconciliation = new PaymentReconciliationService(
    prisma as never,
    inbox as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {
      warn: (type: string, category: string, _title: string, meta?: Record<string, unknown>) =>
        events.push({ type, category, meta }),
    } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  await reconciliation.reconcileWebhookEvent(event.id);
  return { events, gatewayData: row.gatewayData ?? {} };
}
