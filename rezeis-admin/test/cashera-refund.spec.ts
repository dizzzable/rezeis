import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { PaymentGatewayType, TransactionStatus, UserRole } from '@prisma/client';
import { of } from 'rxjs';

import type { CurrentAdminInterface } from '../src/modules/auth/interfaces/current-admin.interface';
import { PAYMENT_RECONCILIATION_JOB } from '../src/modules/payments/constants/payment-reconciliation.constant';
import { CasheraRefundStatusService } from '../src/modules/payments/services/cashera-refund-status.service';
import { PaymentRefundService } from '../src/modules/payments/services/payment-refund.service';
import { PaymentWebhookPayloadRedactionService } from '../src/modules/payments/services/payment-webhook-payload-redaction.service';
import {
  CASHERA_REFUND_KEY,
  casheraRefundPhase,
  casheraRefundTarget,
  readCasheraRefund,
  requestCasheraRefund,
} from '../src/modules/payments/utils/cashera-refund.util';
import { PROVIDER_SUBSCRIPTION_SNAPSHOT_KEY } from '../src/modules/payments/utils/provider-subscription-terms.util';
import { executeGatewayDataWrites } from './helpers/gateway-data-write-double';

/**
 * «Вернуть» for a Cashera payment (docs.cashera.cash «Возврат платежа»): a
 * signed request for the whole payment, which Cashera's administrator approves;
 * nothing counts until Cashera says the money went back. Cashera is mocked.
 */

const ADMIN = { id: 'admin-1', role: UserRole.ADMIN } as unknown as CurrentAdminInterface;
const META = { requestId: 'req-1', remoteAddress: '203.0.113.5', userAgent: 'panel' };
const SETTINGS = { apiKey: 'pk_test_cashera', apiSecret: 'sk_test_cashera' };
const UUID = '9b1f2c4e-7a01-4b9d-8f1c-2eab57d90c11';
const REFUND_URL = `https://api.cashera.cash/api/v1/integration/transactions/${UUID}/refund`;
const request = (status: string, extra: Record<string, unknown> = {}) => ({
  uuid: 'refund-1',
  transaction_uuid: UUID,
  status,
  decision_reason: null,
  created_at: '2026-11-23T10:00:00+00:00',
  updated_at: '2026-11-23T10:00:00+00:00',
  ...extra,
});

describe('Cashera refund requests', () => {
  it("reads a request's status in the operator's three words", () => {
    assert.equal(casheraRefundPhase('requested'), 'REQUESTED');
    for (const status of ['checking', 'check_failed', 'submitting', 'submitted', 'manual_review', 'ambiguous']) {
      assert.equal(casheraRefundPhase(status), 'APPROVED', status);
    }
    assert.equal(casheraRefundPhase('completed'), 'COMPLETED');
    assert.equal(casheraRefundPhase('rejected'), 'DECLINED');
    assert.equal(casheraRefundPhase('unsupported'), 'DECLINED');
    assert.equal(casheraRefundPhase('superseded'), 'SUPERSEDED');
    assert.equal(casheraRefundPhase('whatever'), 'UNKNOWN');
  });

  it('signs the request with no body, on the path with /api/v1, and the read with GET', async () => {
    const seen: Array<{ method: string; url: string; body: unknown; headers: Record<string, string> }> = [];
    const http = {
      post: (url: string, body: unknown, config: { headers: Record<string, string> }) => {
        seen.push({ method: 'POST', url, body, headers: config.headers });
        return of({ status: 201, data: request('requested') });
      },
      get: (url: string, config: { headers: Record<string, string> }) => {
        seen.push({ method: 'GET', url, body: undefined, headers: config.headers });
        return of({ status: 404, data: { message: 'Not found.' } });
      },
    };
    const made = await requestCasheraRefund(http as never, SETTINGS, UUID, 1_764_417_600_000);
    assert.equal(made.phase, 'REQUESTED');
    assert.equal(await readCasheraRefund(http as never, SETTINGS, UUID, 1_764_417_600_000), null);
    assert.deepEqual(seen.map((call) => [call.method, call.url, call.body]), [
      ['POST', REFUND_URL, undefined],
      ['GET', REFUND_URL, undefined],
    ]);
    // The vectors pinned in cashera-autopay.spec.ts, from the documentation's Python.
    assert.equal(seen[0]?.headers['X-Signature'], '5d5e7955facbd67c0dc932d99b4696d635f3abb72d5480263fde9cf5d741f92e');
    assert.equal(seen[1]?.headers['X-Signature'], '69bf785b828f11d4a132e4585a0a7239d88bd89e6cd83a745eb13f00c6cdb931');
    assert.equal(seen[0]?.headers['X-Timestamp'], '1764417600');
    assert.equal(seen[0]?.headers['X-Api-Key'], 'pk_test_cashera');
  });

  it('asks the Cashera transaction that paid: its own, the first charge of a sign-up, or a renewal\'s charge', () => {
    assert.equal(casheraRefundTarget({ gatewayId: UUID, gatewayData: null, planSnapshot: {} }, false), UUID);
    assert.equal(casheraRefundTarget({ gatewayId: '__CHECKOUT_PROVIDER_CREATE__:p', gatewayData: null, planSnapshot: {} }, false), null);
    assert.equal(
      casheraRefundTarget({ gatewayId: 'sub-uuid', gatewayData: { casheraFirstChargeId: 'charge-1' }, planSnapshot: {} }, true),
      'charge-1',
    );
    assert.equal(casheraRefundTarget({ gatewayId: 'sub-uuid', gatewayData: {}, planSnapshot: {} }, true), null);
    assert.equal(
      casheraRefundTarget(
        { gatewayId: null, gatewayData: { providerChargeId: 'charge-2' }, planSnapshot: { snapshotSource: 'PROVIDER_SUBSCRIPTION_CHARGE' } },
        false,
      ),
      'charge-2',
    );
  });
});

function harness(input: { readonly post?: { status: number; data: unknown }; readonly get?: { status: number; data: unknown }; readonly planSnapshot?: Record<string, unknown>; readonly gatewayData?: Record<string, unknown> }) {
  const row = { gatewayData: (input.gatewayData ?? null) as Record<string, unknown> | null };
  const calls: string[] = [];
  const reversals: string[] = [];
  const autopayEnds: string[] = [];
  const transaction = {
    id: 'tx-1',
    paymentId: 'payment-1',
    userId: 'user-1',
    status: TransactionStatus.COMPLETED,
    gatewayType: PaymentGatewayType.CASHERA,
    gatewayId: UUID,
    get gatewayData() {
      return row.gatewayData;
    },
    fulfilledAt: new Date('2026-11-20T19:00:00.000Z'),
    planSnapshot: input.planSnapshot ?? { id: 'plan-1' },
    currency: 'RUB',
    amount: { toString: () => '299.00' },
  };
  const client = {
    $queryRaw: async () => [{ id: 'tx-1' }],
    transaction: {
      findUnique: async (args: { select?: Record<string, unknown> }) =>
        args.select === undefined ? transaction : { gatewayData: row.gatewayData },
      update: async (args: { data: { gatewayData: Record<string, unknown> } }) => {
        row.gatewayData = args.data.gatewayData;
        return null;
      },
    },
  };
  Object.assign(client, {
    $executeRaw: executeGatewayDataWrites({
      currentGatewayData: () => row.gatewayData,
      update: (args) => client.transaction.update(args as never),
    }),
  });
  const prisma = {
    ...client,
    $transaction: async <T>(callback: (tx: typeof client) => Promise<T>): Promise<T> => callback(client),
    paymentGateway: { findUnique: async () => ({ type: PaymentGatewayType.CASHERA, isActive: true, settings: SETTINGS }) },
    adminAuditLog: { create: async () => null },
  };
  const http = {
    post: (url: string) => {
      calls.push(`POST ${url}`);
      return of(input.post ?? { status: 201, data: request('requested') });
    },
    get: (url: string) => {
      calls.push(`GET ${url}`);
      return of(input.get ?? { status: 404, data: {} });
    },
  };
  const service = new PaymentRefundService(prisma as never, http as never, new PaymentWebhookPayloadRedactionService(), {
    reverseFulfilledPayment: async (reversed: { id: string }) => {
      reversals.push(reversed.id);
    },
    endAutopayAfterResponse: async (ended: { id: string }) => {
      autopayEnds.push(ended.id);
    },
  } as never);
  const refund = (amount: string | null) =>
    service.refundTransaction({ transactionId: 'tx-1', amount, reason: null, currentAdmin: ADMIN, requestMetadata: META });
  return { service, row, calls, reversals, autopayEnds, refund };
}

describe('«Вернуть» for a Cashera payment', () => {
  it('offers the whole payment and never a part of it', async () => {
    const h = harness({});
    const eligibility = await h.service.getEligibility('tx-1');
    assert.equal(eligibility.refundable, true);
    assert.equal(eligibility.partialSupported, false);
    assert.deepEqual(h.calls, [`GET ${REFUND_URL}`]);
    await assert.rejects(h.refund('100'), /PAYMENT_REFUND_PARTIAL_UNSUPPORTED/);
  });

  it('sends a request, counts nothing, keeps it on the payment and stops the autopay', async () => {
    const h = harness({});
    const result = await h.refund(null);
    assert.equal(result.requestPending, true);
    assert.equal(result.refundId, 'refund-1');
    assert.equal(result.providerStatus, 'requested');
    assert.deepEqual(h.reversals, [], 'no reversal before Cashera says the money is back');
    assert.deepEqual(h.autopayEnds, ['tx-1']);
    const kept = h.row.gatewayData?.[CASHERA_REFUND_KEY] as Record<string, unknown>;
    assert.equal(kept.uuid, 'refund-1');
    assert.equal(kept.transactionUuid, UUID);
    assert.equal(kept.phase, 'REQUESTED');
    assert.equal(h.row.gatewayData?.['refundedAmountTotal'], '0.00');
    assert.deepEqual(h.row.gatewayData?.['refunds'], []);

    // The dialog now says the request is with Cashera.
    const after = await h.service.getEligibility('tx-1');
    assert.equal(after.refundable, false);
    assert.equal(after.reason, 'PAYMENT_REFUND_REQUEST_PENDING');
    assert.equal(after.refundRequest?.phase, 'REQUESTED');
  });

  it("shows Cashera's decision, read when the dialog opens", async () => {
    const h = harness({
      get: { status: 200, data: request('rejected', { decision_reason: 'Платёж старше 30 дней' }) },
      gatewayData: {
        [CASHERA_REFUND_KEY]: { uuid: 'refund-1', transactionUuid: UUID, status: 'requested', checkedAt: '2026-11-23T10:00:00.000Z' },
      },
    });
    const eligibility = await h.service.getEligibility('tx-1');
    assert.equal(eligibility.reason, 'PAYMENT_REFUND_REQUEST_DECLINED');
    assert.equal(eligibility.refundRequest?.decisionReason, 'Платёж старше 30 дней');

    const approved = harness({ get: { status: 200, data: request('submitted') } });
    assert.equal((await approved.service.getEligibility('tx-1')).reason, 'PAYMENT_REFUND_REQUEST_APPROVED');
  });

  it('refunds an autopay checkout through the charge that paid it', async () => {
    const h = harness({
      planSnapshot: { id: 'plan-1', [PROVIDER_SUBSCRIPTION_SNAPSHOT_KEY]: { unit: 'day', count: 30, amount: 299, durationDays: 30, planId: 'plan-1', subscriptionId: null } },
      gatewayData: { casheraFirstChargeId: 'charge-1' },
    });
    await h.refund(null);
    assert.deepEqual(h.calls.filter((call) => call.startsWith('POST')), [
      'POST https://api.cashera.cash/api/v1/integration/transactions/charge-1/refund',
    ]);
  });

  it("turns Cashera's refusal of the request into a clear answer", async () => {
    const blocked = harness({ post: { status: 422, data: { message: 'Unsupported provider.' } } });
    await assert.rejects(blocked.refund(null), /PAYMENT_REFUND_PROVIDER_BLOCKED/);
    const keys = harness({ post: { status: 401, data: { message: 'Invalid signature.' } } });
    await assert.rejects(keys.refund(null), /PAYMENT_REFUND_PROVIDER_REJECTED/);
  });
});

describe('CasheraRefundStatusService', () => {
  function follower(answer: unknown) {
    const row = {
      id: 'tx-1',
      paymentId: 'payment-1',
      userId: 'user-1',
      purchaseType: 'RENEW',
      amount: { toString: () => '299.00' },
      currency: 'RUB',
      planSnapshot: { id: 'plan-1' },
      gatewayData: {
        [CASHERA_REFUND_KEY]: {
          uuid: 'refund-1',
          transactionUuid: UUID,
          status: 'requested',
          requestedAt: '2026-11-23T10:00:00.000Z',
          checkedAt: '2026-11-23T10:00:00.000Z',
        },
      } as Record<string, unknown>,
    };
    const events: Array<{ providerEventId: string; eventStatus: string; paymentId: string }> = [];
    const jobs: string[] = [];
    const cards: unknown[] = [];
    const prisma = {
      paymentGateway: { findUnique: async () => ({ settings: SETTINGS }) },
      transaction: { findMany: async () => [row] },
      $executeRaw: executeGatewayDataWrites({
        currentGatewayData: () => row.gatewayData,
        update: async (args) => {
          row.gatewayData = (args as { data: { gatewayData: Record<string, unknown> } }).data.gatewayData;
          return null;
        },
      }),
    };
    const inbox = {
      recordReceived: async ({ envelope }: { envelope: { providerEventId: string; eventStatus: string; paymentId: string } }) => {
        const duplicate = events.some((event) => event.providerEventId === envelope.providerEventId);
        if (!duplicate) events.push(envelope);
        return { duplicate, event: { id: envelope.providerEventId, paymentId: envelope.paymentId, gatewayType: PaymentGatewayType.CASHERA } };
      },
      markEnqueued: async () => undefined,
      markFailed: async () => undefined,
    };
    const service = new CasheraRefundStatusService(
      prisma as never,
      { get: () => of({ status: 200, data: answer }) } as never,
      inbox as never,
      { add: async (name: string) => jobs.push(name) } as never,
      { warn: (...args: unknown[]) => cards.push(args) } as never,
    );
    return { service, row, events, jobs, cards };
  }
  const now = new Date('2026-11-23T11:00:00.000Z');

  it('keeps an approval on the payment and waits', async () => {
    const f = follower(request('submitting'));
    assert.equal(await f.service.checkOpenRequests(now), 1);
    assert.equal((f.row.gatewayData[CASHERA_REFUND_KEY] as Record<string, unknown>).phase, 'APPROVED');
    assert.equal((f.row.gatewayData[CASHERA_REFUND_KEY] as Record<string, unknown>).requestedAt, '2026-11-23T10:00:00.000Z');
    assert.deepEqual(f.events, []);
    assert.deepEqual(f.cards, []);
  });

  it('hands a completed refund to the reconciliation as a refunded notice, once', async () => {
    const f = follower(request('completed'));
    await f.service.checkOpenRequests(now);
    await f.service.checkOpenRequests(now);
    assert.deepEqual(
      f.events.map((event) => [event.providerEventId, event.eventStatus, event.paymentId]),
      [['cashera-refund:payment-1:refund-1', 'refunded', 'payment-1']],
    );
    assert.deepEqual(f.jobs, [PAYMENT_RECONCILIATION_JOB]);
  });

  it('tells the operator of a declined request once', async () => {
    const f = follower(request('rejected', { decision_reason: 'Нет оснований' }));
    await f.service.checkOpenRequests(now);
    await f.service.checkOpenRequests(now);
    assert.equal(f.cards.length, 1);
    assert.equal((f.row.gatewayData[CASHERA_REFUND_KEY] as Record<string, unknown>).toldPhase, 'DECLINED');
    assert.deepEqual(f.events, []);
  });
});
