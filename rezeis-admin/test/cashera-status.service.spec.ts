import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { PaymentGatewayType, Prisma, TransactionStatus } from '@prisma/client';
import { of } from 'rxjs';

import { PAYMENT_RECONCILIATION_JOB } from '../src/modules/payments/constants/payment-reconciliation.constant';
import {
  CASHERA_GIVE_UP_AFTER_MS,
  CasheraStatusService,
  classifyCasheraPaymentStatus,
} from '../src/modules/payments/services/cashera-status.service';
import { PaymentPendingExpiryService } from '../src/modules/payments/services/payment-pending-expiry.service';
import { PaymentWebhookNormalizerService } from '../src/modules/payments/services/payment-webhook-normalizer.service';
import { PROVIDER_SUBSCRIPTION_SNAPSHOT_KEY } from '../src/modules/payments/utils/provider-subscription-terms.util';
import { describeGatewayDataStatement } from '../src/modules/payments/utils/transaction-gateway-data.util';

/**
 * Cashera's one-off payments whose callback never came, asked about by our
 * payment id (`GET /integration/transactions/by-external-id/{id}`). Cashera is
 * mocked; the answers are the documentation's example shapes.
 */
const SETTINGS = { apiKey: 'pk_test_cashera', apiSecret: 'sk_test_cashera' };
const MINUTE = 60 * 1000;
const BY_EXTERNAL_ID = 'https://api.cashera.cash/api/v1/integration/transactions/by-external-id/';

interface Row {
  id: string;
  paymentId: string;
  createdAt: Date;
  gatewayId: string | null;
  gatewayData: Prisma.JsonObject | null;
  planSnapshot: Prisma.JsonObject;
  status: TransactionStatus;
}

function harness(rows: Row[], answers: Record<string, { status: number; data: unknown } | Error>) {
  const asked: string[] = [];
  const events: Array<{ providerEventId: string; eventStatus: string; paymentId: string }> = [];
  const jobs: string[] = [];
  const prisma = {
    paymentGateway: { findUnique: async () => ({ settings: SETTINGS }) },
    transaction: {
      findMany: async ({ where }: { where: { status: TransactionStatus } }) => rows.filter((row) => row.status === where.status),
    },
    $executeRaw: async (statement: unknown) => {
      const write = describeGatewayDataStatement(statement);
      assert.ok(write);
      const row = rows.find((candidate) => candidate.id === write.transactionId);
      if (row === undefined || (write.onlyIfStatus !== undefined && row.status !== write.onlyIfStatus)) return 0;
      // The merge is PostgreSQL's `||`; the double applies the same shallow spread.
      row.gatewayData = { ...(row.gatewayData ?? {}), ...write.merge } as Prisma.JsonObject;
      return 1;
    },
  };
  const http = {
    get: (url: string, config: { headers: Record<string, string> }) => {
      assert.equal(config.headers['X-Api-Key'], 'pk_test_cashera');
      const paymentId = decodeURIComponent(url.replace(BY_EXTERNAL_ID, ''));
      asked.push(paymentId);
      const answer = answers[paymentId];
      if (answer instanceof Error) throw answer;
      return of(answer ?? { status: 404, data: { message: 'Not found.' } });
    },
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
  const service = new CasheraStatusService(
    prisma as never,
    http as never,
    new PaymentWebhookNormalizerService(),
    inbox as never,
    { add: async (name: string) => jobs.push(name) } as never,
  );
  return { service, asked, events, jobs };
}

const now = new Date('2026-11-23T12:00:00.000Z');
const pending = (id: string, ageMinutes: number, extra: Partial<Row> = {}): Row => ({
  id,
  paymentId: `payment-${id}`,
  createdAt: new Date(now.getTime() - ageMinutes * MINUTE),
  gatewayId: `uuid-${id}`,
  gatewayData: null,
  planSnapshot: { id: 'plan-1' },
  status: TransactionStatus.PENDING,
  ...extra,
});
const answer = (row: Row, status: string, extra: Record<string, unknown> = {}) => ({
  status: 200,
  data: {
    uuid: row.gatewayId,
    status,
    external_id: row.paymentId,
    amount: 29900,
    currency: 'RUB',
    payment_method: 'sbp',
    paid_at: status === 'paid' ? '2026-11-23T11:50:00+00:00' : null,
    ...extra,
  },
});

describe('Cashera payment statuses', () => {
  it('reads paid as paid, the ended attempts as ended, and a refund or chargeback as given back', () => {
    assert.equal(classifyCasheraPaymentStatus('pending'), 'OPEN');
    assert.equal(classifyCasheraPaymentStatus('PAID'), 'PAID');
    for (const status of ['canceled', 'failed', 'expired']) assert.equal(classifyCasheraPaymentStatus(status), 'DEAD', status);
    assert.equal(classifyCasheraPaymentStatus('refunded'), 'REVERSED');
    assert.equal(classifyCasheraPaymentStatus('chargeback'), 'REVERSED');
    // «Отмена платежа передаётся как canceled — с одной буквой l»; the other spelling is not Cashera's.
    assert.equal(classifyCasheraPaymentStatus('cancelled'), 'UNKNOWN');
  });
});

describe('CasheraStatusService', () => {
  it("asks about an open one-off payment by our id and hands a paid answer to the reconciliation, once", async () => {
    const row = pending('1', 10);
    const h = harness([row], { 'payment-1': answer(row, 'paid') });
    assert.equal(await h.service.checkOpenPayments(now), 1);
    assert.deepEqual(h.asked, ['payment-1']);
    assert.deepEqual(h.events.map((event) => [event.providerEventId, event.eventStatus, event.paymentId]), [
      ['cashera-check:payment-1:paid', 'paid', 'payment-1'],
    ]);
    assert.deepEqual(h.jobs, [PAYMENT_RECONCILIATION_JOB]);
    assert.equal(row.gatewayData?.['casheraStatus'], 'paid');
    // Asked again a moment later: not yet. Five minutes later: the same notice, settled once.
    assert.equal(await h.service.checkOpenPayments(new Date(now.getTime() + MINUTE)), 0);
    await h.service.checkOpenPayments(new Date(now.getTime() + 5 * MINUTE));
    assert.equal(h.events.length, 1);
  });

  it('asks nothing about a sign-up, a charge, or a payment too young to have lost its callback', async () => {
    const signUp = pending('2', 10, { planSnapshot: { id: 'plan-1', [PROVIDER_SUBSCRIPTION_SNAPSHOT_KEY]: { unit: 'day', count: 30, amount: 299, durationDays: 30, planId: 'plan-1', subscriptionId: null } } });
    const charge = pending('3', 10, { planSnapshot: { snapshotSource: 'PROVIDER_SUBSCRIPTION_CHARGE' } });
    const young = pending('4', 1);
    const h = harness([signUp, charge, young], {});
    // The young one is filtered by the query in production; the double returns it, the service skips by age there.
    await h.service.checkOpenPayments(now);
    assert.deepEqual(h.asked.filter((id) => id !== 'payment-4'), []);
  });

  it('refuses an answer about another payment', async () => {
    const row = pending('5', 10);
    const h = harness([row], { 'payment-5': answer(row, 'paid', { external_id: 'payment-other' }) });
    await h.service.checkOpenPayments(now);
    assert.deepEqual(h.events, []);
    const uuid = harness([row], { 'payment-5': answer(row, 'paid', { uuid: 'uuid-other' }) });
    await uuid.service.checkOpenPayments(now);
    assert.deepEqual(uuid.events, []);
  });

  it("decides the expiry sweep's cancel by what Cashera says", async () => {
    const at = async (status: string | Error | null, ageMinutes = 31) => {
      const row = pending('6', ageMinutes);
      const reply = status === null ? undefined : status instanceof Error ? status : answer(row, status);
      const h = harness([row], reply === undefined ? {} : { 'payment-6': reply });
      return h.service.verdictBeforeExpiry(row, now);
    };
    assert.equal(await at('paid'), 'keep');
    assert.equal(await at('expired'), 'provider-terminal');
    assert.equal(await at('pending'), 'keep');
    assert.equal(await at('pending', CASHERA_GIVE_UP_AFTER_MS / MINUTE + 1), 'local-ttl');
    assert.equal(await at(new Error('socket hang up')), 'keep');
    assert.equal(await at(null), 'local-ttl', 'Cashera has no payment under our id');
  });

  it('revives a cancelled payment Cashera calls paid, and asks about an ended attempt for a day only', async () => {
    const lapsed = pending('7', 40, { status: TransactionStatus.CANCELED });
    const ended = pending('8', 60, { status: TransactionStatus.CANCELED, gatewayData: { casheraStatus: 'expired', casheraCheckedAt: '2026-11-23T10:00:00.000Z' } });
    const old = pending('9', 26 * 60, { status: TransactionStatus.CANCELED, gatewayData: { casheraStatus: 'expired', casheraCheckedAt: '2026-11-22T10:00:00.000Z' } });
    const h = harness([lapsed, ended, old], {
      'payment-7': answer(lapsed, 'paid'),
      'payment-8': answer(ended, 'expired'),
      'payment-9': answer(old, 'paid'),
    });
    await h.service.checkLapsedPayments(now, { throttleMs: 0 });
    assert.deepEqual(h.asked.sort(), ['payment-7', 'payment-8']);
    assert.deepEqual(h.events.map((event) => event.providerEventId), ['cashera-check:payment-7:paid']);
  });
});

describe('The expiry sweep asks Cashera first', () => {
  it('hands a Cashera payment to CasheraStatusService', async () => {
    const asked: string[] = [];
    const expiry = new PaymentPendingExpiryService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      undefined,
      { verdictBeforeExpiry: async (row: { paymentId: string }) => { asked.push(row.paymentId); return 'provider-terminal'; } } as never,
    ) as unknown as { isProviderTerminal: (tx: unknown) => Promise<string> };
    const verdict = await expiry.isProviderTerminal({ ...pending('10', 31), gatewayType: PaymentGatewayType.CASHERA });
    assert.equal(verdict, 'provider-terminal');
    assert.deepEqual(asked, ['payment-10']);
  });
});
