import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  Currency,
  PaymentGatewayType,
  Prisma,
  ProviderSubscription,
  ProviderSubscriptionStatus,
  PurchaseType,
  TransactionStatus,
} from '@prisma/client';
import { of } from 'rxjs';

import { PAYMENT_RECONCILIATION_JOB } from '../src/modules/payments/constants/payment-reconciliation.constant';
import { InternalPaymentsController } from '../src/modules/payments/controllers/internal-payments.controller';
import { PaymentProviderExecutionService } from '../src/modules/payments/services/payment-provider-execution.service';
import { PaymentWebhookIngressService } from '../src/modules/payments/services/payment-webhook-ingress.service';
import { PaymentWebhookNormalizerService } from '../src/modules/payments/services/payment-webhook-normalizer.service';
import { PaymentWebhookPayloadRedactionService } from '../src/modules/payments/services/payment-webhook-payload-redaction.service';
import {
  ProviderSubscriptionService,
  readCasheraFirstChargeId,
} from '../src/modules/payments/services/provider-subscription.service';
import {
  CASHERA_FIRST_CHARGE_KEY,
  casheraChargeMatches,
  casheraIntervalFor,
  casheraKopecks,
  casheraSignature,
  casheraSignedHeaders,
  mapCasheraSubscriptionStatus,
  orderCasheraCharges,
  parseCasheraChargesPage,
  parseCasheraSubscription,
  readCasheraWebhookRoute,
} from '../src/modules/payments/utils/cashera-api.util';
import { isAutopayApproved } from '../src/modules/payments/utils/gateway-autopay.util';
import { normalizeGatewaySettingsForStorage } from '../src/modules/payments/utils/payment-gateway-settings.util';
import { casheraPeriodForDays } from '../src/modules/payments/utils/provider-subscription-period.util';
import {
  AUTOPAY_NOT_AVAILABLE_CODE,
  PROVIDER_SUBSCRIPTION_SNAPSHOT_KEY,
  resolveProviderSubscriptionTerms,
} from '../src/modules/payments/utils/provider-subscription-terms.util';
import { describeGatewayDataStatement } from '../src/modules/payments/utils/transaction-gateway-data.util';
import {
  CABINET_CAPABILITY,
  CABINET_CAPABILITY_REGISTRY,
  CabinetView,
} from '../src/modules/reiwa-peers/cabinet-capabilities';

const SETTINGS = { apiKey: 'pk_test_cashera', apiSecret: 'sk_test_cashera', savePaymentMethod: true };
const SUB = '31dc7faa-c380-4ec7-a258-3202a2211e76';
const CASHERA = 'https://api.cashera.cash/api/v1';

/**
 * Cashera's recurring SBP subscriptions (docs.cashera.cash «Рекуррентные
 * платежи», read 23.11.2026), against a mocked Cashera: nothing here talks to
 * the live API.
 */
describe('Cashera in the list of gateways a cabinet sees', () => {
  function entry(audience: CabinetView | undefined, settings: Record<string, unknown> = SETTINGS) {
    const controller = new InternalPaymentsController(
      {} as never,
      {} as never,
      {
        listGateways: async () => [
          { id: 'cashera', type: PaymentGatewayType.CASHERA, currency: Currency.RUB, isActive: true, isConfigured: true, orderIndex: 18, settings },
        ],
      } as never,
      {} as never,
      { getInternalPlatformPolicy: async () => ({ defaultCurrency: Currency.RUB }) } as never,
      {} as never,
      { viewOfRequest: async () => audience } as never,
      {} as never,
    );
    return controller.listEnabledGateways('WEB', 'user-1', {}).then((list) => list[0]);
  }
  const KNOWS = CabinetView.of([CABINET_CAPABILITY.casheraAutopay], 'a cabinet that knows Cashera runs the subscription');

  it('offers «для автоматического списания» only to a cabinet that declares it, and only with the switch on', async () => {
    assert.equal((await entry(KNOWS))?.autopay, true);
    // Reiwa 0.9.7.63 would offer it as a kept card and make a one-off payment.
    assert.equal((await entry(CabinetView.floor()))?.autopay, false);
    assert.equal((await entry(CabinetView.of([], 'declares nothing')))?.autopay, false);
    assert.equal((await entry(undefined))?.autopay, false);
    assert.equal((await entry(KNOWS, { ...SETTINGS, savePaymentMethod: false }))?.autopay, false);
    assert.equal((await entry(KNOWS, { apiKey: 'pk', apiSecret: 'sk' }))?.autopay, false, 'off until turned on');
  });

  it('is a gate from the next cabinet release, never implied for an older one', () => {
    const row = CABINET_CAPABILITY_REGISTRY.find((candidate) => candidate.id === 'web.cashera-autopay');
    assert.ok(row);
    assert.equal(row.kind, 'gate');
    assert.equal(row.since, '0.9.7.64');
    assert.deepEqual(row.gatedIn, ['src/modules/payments/controllers/internal-payments.controller.ts']);
    assert.equal(CabinetView.floor().can(CABINET_CAPABILITY.casheraAutopay), false);
  });
});

describe('Cashera subscription terms', () => {
  const base = {
    gatewayType: PaymentGatewayType.CASHERA as PaymentGatewayType,
    currency: 'RUB',
    amount: new Prisma.Decimal('299'),
    durationDays: 30,
    discountSource: 'NONE' as const,
    planId: 'plan-1',
    subscriptionId: null,
  };

  it('repeats every term up to 31 days exactly, whole weeks as weeks, and a year as a year', () => {
    assert.deepEqual(casheraPeriodForDays(30), { unit: 'day', count: 30 });
    assert.deepEqual(casheraPeriodForDays(31), { unit: 'day', count: 31 });
    assert.deepEqual(casheraPeriodForDays(1), { unit: 'day', count: 1 });
    assert.deepEqual(casheraPeriodForDays(7), { unit: 'week', count: 1 });
    assert.deepEqual(casheraPeriodForDays(28), { unit: 'week', count: 4 });
    assert.deepEqual(casheraPeriodForDays(365), { unit: 'year', count: 1 });
    assert.deepEqual(casheraPeriodForDays(1095), { unit: 'year', count: 3 });
    // Calendar months run past the plan's days: no automatic charging there.
    for (const days of [0, 32, 45, 60, 90, 180, 360, 1460, 2.5]) {
      assert.equal(casheraPeriodForDays(days), null, String(days));
    }
  });

  it("speaks Cashera's interval words within its limits", () => {
    assert.deepEqual(casheraIntervalFor({ unit: 'day', count: 30 }), { interval: 'daily', count: 30 });
    assert.deepEqual(casheraIntervalFor({ unit: 'week', count: 4 }), { interval: 'weekly', count: 4 });
    assert.deepEqual(casheraIntervalFor({ unit: 'month', count: 12 }), { interval: 'monthly', count: 12 });
    assert.deepEqual(casheraIntervalFor({ unit: 'year', count: 3 }), { interval: 'yearly', count: 3 });
    assert.equal(casheraIntervalFor({ unit: 'day', count: 32 }), null);
    assert.equal(casheraIntervalFor({ unit: 'week', count: 5 }), null);
    assert.equal(casheraIntervalFor({ unit: 'year', count: 4 }), null);
  });

  it('is a provider subscription in whole roubles, and refuses what Cashera would charge wrongly', () => {
    assert.deepEqual(resolveProviderSubscriptionTerms(base), {
      terms: { unit: 'day', count: 30, amount: 299, durationDays: 30, planId: 'plan-1', subscriptionId: null },
    });
    const refusal = (overrides: Partial<typeof base>) => {
      const result = resolveProviderSubscriptionTerms({ ...base, ...overrides });
      return 'refusal' in result ? result.refusal : null;
    };
    assert.equal(refusal({ durationDays: 90 }), 'DURATION');
    assert.equal(refusal({ amount: new Prisma.Decimal('299.50') }), 'AMOUNT');
    assert.equal(refusal({ currency: 'USDT' }), 'CURRENCY');
    assert.equal(refusal({ discountSource: 'PURCHASE' as never }), 'DISCOUNT');
  });

  it('is approved by «Автоплатежи одобрены провайдером», which the settings keep and which is off until set', () => {
    assert.equal(isAutopayApproved(PaymentGatewayType.CASHERA, { savePaymentMethod: true }), true);
    assert.equal(isAutopayApproved(PaymentGatewayType.CASHERA, { savePaymentMethod: false }), false);
    assert.equal(isAutopayApproved(PaymentGatewayType.CASHERA, {}), false);
    const stored = normalizeGatewaySettingsForStorage(PaymentGatewayType.CASHERA, {
      apiKey: 'pk_1',
      apiSecret: 'sk_1',
      savePaymentMethod: 'true',
    });
    assert.equal((stored as Record<string, unknown>)['savePaymentMethod'], true);
  });

  it('counts kopecks exactly', () => {
    assert.equal(casheraKopecks('299'), 29900);
    assert.equal(casheraKopecks(new Prisma.Decimal('19.99')), 1999);
    assert.equal(casheraKopecks('0.001'), null);
    assert.equal(casheraKopecks('0'), null);
    assert.equal(casheraChargeMatches({ amountMinor: 29900, currency: 'RUB' }, { amount: new Prisma.Decimal('299'), currency: 'RUB' }), true);
    assert.equal(casheraChargeMatches({ amountMinor: 29000, currency: 'RUB' }, { amount: new Prisma.Decimal('299'), currency: 'RUB' }), false);
    assert.equal(casheraChargeMatches({ amountMinor: 29900, currency: 'USDT' }, { amount: new Prisma.Decimal('299'), currency: 'RUB' }), false);
    assert.equal(casheraChargeMatches({ amountMinor: null, currency: 'RUB' }, { amount: new Prisma.Decimal('299'), currency: 'RUB' }), false);
  });
});

describe('Cashera signed requests', () => {
  // Pinned against the documentation's own Python (hashlib + hmac), run once
  // outside this code: timestamp, METHOD, the path with /api/v1, sha256(body).
  const path = '/api/v1/integration/transactions/9b1f2c4e-7a01-4b9d-8f1c-2eab57d90c11/refund';

  it('signs a refund request as the documentation does', () => {
    assert.equal(
      casheraSignature({ secret: 'sk_test_cashera', timestamp: '1764417600', method: 'POST', path, body: '' }),
      '5d5e7955facbd67c0dc932d99b4696d635f3abb72d5480263fde9cf5d741f92e',
    );
    assert.equal(
      casheraSignature({ secret: 'sk_test_cashera', timestamp: '1764417600', method: 'GET', path, body: '' }),
      '69bf785b828f11d4a132e4585a0a7239d88bd89e6cd83a745eb13f00c6cdb931',
    );
    assert.equal(
      casheraSignature({
        secret: 'sk_test_cashera',
        timestamp: '1764417600',
        method: 'POST',
        path: '/api/v1/integration/payouts',
        body: '{"amount":2500000}',
      }),
      'aa32b158c983f9a5e8b5b5db7df32bc7b717e5024d1de89145fb9f6ecc48885a',
    );
  });

  it('puts the unix second it signs at in X-Timestamp', () => {
    const headers = casheraSignedHeaders(SETTINGS, 'POST', path, '', 1_764_417_600_999);
    assert.deepEqual(headers, {
      'X-Api-Key': 'pk_test_cashera',
      'X-Timestamp': '1764417600',
      'X-Signature': '5d5e7955facbd67c0dc932d99b4696d635f3abb72d5480263fde9cf5d741f92e',
      Accept: 'application/json',
    });
  });
});

describe('Cashera subscription objects and callbacks', () => {
  const body = (value: unknown) => Buffer.from(JSON.stringify(value));

  it('reads the status in the panel words, and never an unknown word as an end', () => {
    for (const word of ['creating', 'creation_unknown', 'pending_agreement']) {
      assert.equal(mapCasheraSubscriptionStatus(word), ProviderSubscriptionStatus.PENDING, word);
    }
    assert.equal(mapCasheraSubscriptionStatus('active'), ProviderSubscriptionStatus.ACTIVE);
    assert.equal(mapCasheraSubscriptionStatus('past_due'), ProviderSubscriptionStatus.PAST_DUE);
    assert.equal(mapCasheraSubscriptionStatus('cancelled'), ProviderSubscriptionStatus.CANCELLED);
    assert.equal(mapCasheraSubscriptionStatus('failed'), ProviderSubscriptionStatus.FAILED);
    assert.equal(mapCasheraSubscriptionStatus('paused'), null);
    assert.equal(mapCasheraSubscriptionStatus(null), null);
    const state = parseCasheraSubscription({
      uuid: SUB,
      external_id: 'payment-1',
      status: 'active',
      amount: 29900,
      gross_amount: 29900,
      currency: 'RUB',
      confirmation_url: null,
      next_charge_at: '2026-11-06T09:00:00.000000Z',
    });
    assert.equal(state.status, ProviderSubscriptionStatus.ACTIVE);
    assert.equal(state.nextChargeAt?.toISOString(), '2026-11-06T09:00:00.000Z');
    assert.equal(state.amountMinor, 29900);
  });

  it('reads a page of charges and orders them oldest first, a charge without dates last', () => {
    const page = parseCasheraChargesPage({
      data: [
        { uuid: 'c-2', status: 'PAID', amount: 29900, currency: 'RUB', paid_at: '2026-12-24T13:02:00+00:00' },
        { uuid: 'c-1', status: 'paid', amount: 29900, currency: 'rub', paid_at: '2026-11-24T13:02:00+00:00' },
        { uuid: 'c-3', status: 'pending' },
        { status: 'paid' },
      ],
      meta: { total: 3, page: 1, per_page: 20 },
    });
    assert.equal(page.total, 3);
    assert.deepEqual(orderCasheraCharges(page.charges).map((charge) => [charge.uuid, charge.status, charge.currency]), [
      ['c-1', 'paid', 'RUB'],
      ['c-2', 'paid', 'RUB'],
      ['c-3', 'pending', null],
    ]);
  });

  it("tells a subscription's events and its charges from an ordinary payment, and answers the rest", () => {
    assert.deepEqual(
      readCasheraWebhookRoute(PaymentGatewayType.CASHERA, body({ event: 'subscription.status_updated', subscription: { uuid: SUB, status: 'active' } })),
      { kind: 'SUBSCRIPTION', subscriptionUuid: SUB, chargeUuid: null },
    );
    assert.deepEqual(
      readCasheraWebhookRoute(
        PaymentGatewayType.CASHERA,
        body({
          event: 'transaction.status_updated',
          transaction: { uuid: 'charge-1', external_id: `recurring.${SUB}.x`, status: 'paid', payment_method: 'sbp_recurring' },
          subscription: { uuid: SUB, external_id: 'payment-1' },
        }),
      ),
      { kind: 'SUBSCRIPTION', subscriptionUuid: SUB, chargeUuid: 'charge-1' },
    );
    // An ordinary payment goes down the pipeline by our payment id.
    assert.equal(
      readCasheraWebhookRoute(PaymentGatewayType.CASHERA, body({ event: 'transaction.status_updated', transaction: { uuid: 't-1', external_id: 'payment-9', status: 'paid' } })),
      null,
    );
    for (const event of ['webhook.test', 'payout.status_updated', 'something.new']) {
      assert.deepEqual(readCasheraWebhookRoute(PaymentGatewayType.CASHERA, body({ event })), { kind: 'IGNORED', event }, event);
    }
    assert.equal(readCasheraWebhookRoute(PaymentGatewayType.CASHERA, Buffer.from('not json')), null);
    assert.equal(readCasheraWebhookRoute(PaymentGatewayType.PLATEGA, body({ event: 'webhook.test' })), null);
  });
});

describe('Cashera subscription checkout', () => {
  const snapshot = {
    id: 'plan-1',
    [PROVIDER_SUBSCRIPTION_SNAPSHOT_KEY]: { unit: 'day', count: 30, amount: 299, durationDays: 30, planId: 'plan-1', subscriptionId: null },
  };
  const created = {
    uuid: SUB,
    external_id: 'payment-1',
    status: 'pending_agreement',
    amount: 29900,
    gross_amount: 29900,
    currency: 'RUB',
    agreement_mode: 'hosted',
    confirmation_url: 'https://provider.example/confirm/agreement',
  };

  function checkout(
    settings: Record<string, unknown>,
    reply: { status: number; data: unknown } = { status: 201, data: created },
    planSnapshot: Record<string, unknown> = snapshot,
  ) {
    const calls: Array<{ url: string; body: unknown; headers: Record<string, string> }> = [];
    const cards: unknown[] = [];
    const service = new PaymentProviderExecutionService(
      {
        post: (url: string, payload: unknown, options: { headers: Record<string, string> }) => {
          calls.push({ url, body: payload, headers: options.headers });
          return of(url.endsWith('/cancel') ? { status: 200, data: { ...created, status: 'cancelled' } } : reply);
        },
      } as never,
      { domain: 'https://panel.example', botToken: 'bot' } as never,
      new PaymentWebhookPayloadRedactionService(),
      undefined,
      undefined,
      undefined,
      { warn: (...args: unknown[]) => cards.push(args) } as never,
    );
    const result = service.createCheckout({
      gateway: { id: 'gateway-1', type: PaymentGatewayType.CASHERA, orderIndex: 18, currency: Currency.RUB, isActive: true, settings } as never,
      transaction: {
        id: 'tx-1',
        paymentId: 'payment-1',
        userId: 'user-1',
        gatewayType: PaymentGatewayType.CASHERA,
        currency: Currency.RUB,
        amount: new Prisma.Decimal('299'),
        purchaseType: PurchaseType.NEW,
        planSnapshot,
      } as never,
      description: 'VPN 30 days',
      successUrl: 'https://reiwa.example/success',
      failUrl: 'https://reiwa.example/fail',
    });
    return { calls, cards, result };
  }

  it('creates a hosted SBP subscription under our payment id and sends the payer to its confirmation', async () => {
    const { calls, result } = checkout(SETTINGS);
    const made = await result;
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.url, `${CASHERA}/integration/subscriptions`);
    assert.equal(calls[0]?.headers['X-Api-Key'], 'pk_test_cashera');
    assert.deepEqual(calls[0]?.body, {
      agreement_mode: 'hosted',
      amount: 29900,
      external_id: 'payment-1',
      interval: 'daily',
      interval_count: 30,
      description: 'VPN 30 days',
      callback_url: 'https://panel.example/api/v1/payments/webhooks/CASHERA',
    });
    assert.equal(made.gatewayId, SUB);
    assert.equal(made.checkoutUrl, 'https://provider.example/confirm/agreement');
    assert.equal((made.gatewayData as Record<string, unknown>)['providerSubscriptionId'], SUB);
  });

  it('signs nobody up once the operator has switched approval off', async () => {
    const { calls, result } = checkout({ ...SETTINGS, savePaymentMethod: false });
    await assert.rejects(result, (error: { getResponse?: () => unknown }) => {
      assert.equal((error.getResponse?.() as { code?: string }).code, AUTOPAY_NOT_AVAILABLE_CODE);
      return true;
    });
    assert.equal(calls.length, 0);
  });

  it("turns Cashera's refusal into the ordinary payment for the buyer and one card for the operator", async () => {
    for (const status of [403, 422]) {
      const refused = checkout(SETTINGS, { status, data: { message: 'Payment method is not configured.' } });
      await assert.rejects(refused.result, (error: { getResponse?: () => unknown }) => {
        const response = error.getResponse?.() as { code?: string; reason?: string; message?: string };
        assert.equal(response.code, AUTOPAY_NOT_AVAILABLE_CODE);
        assert.equal(response.reason, 'NOT_APPROVED');
        assert.equal(response.message, `CASHERA_SUBSCRIPTION_REFUSED_${status}`);
        return true;
      });
      assert.equal(refused.cards.length, 1, String(status));
    }
  });

  it('cancels, unconfirmed, a sign-up Cashera would charge more than the price for', async () => {
    const dearer = checkout(SETTINGS, { status: 201, data: { ...created, gross_amount: 31400 } });
    await assert.rejects(dearer.result, (error: { getResponse?: () => unknown }) => {
      assert.equal((error.getResponse?.() as { message?: string }).message, 'CASHERA_SUBSCRIPTION_SUM_DIFFERS');
      return true;
    });
    assert.deepEqual(dearer.calls.map((call) => call.url), [`${CASHERA}/integration/subscriptions`, `${CASHERA}/integration/subscriptions/${SUB}/cancel`]);
    assert.equal(dearer.cards.length, 1);
  });

  it('sends nobody to an empty link', async () => {
    const empty = checkout(SETTINGS, { status: 200, data: { ...created, confirmation_url: null, all_providers_unavailable: true } });
    await assert.rejects(empty.result, /no confirmation url|temporarily unavailable|unavailable/i);
  });

  it('keeps an ordinary Cashera payment on the common payment form', async () => {
    const { calls, result } = checkout(SETTINGS, { status: 201, data: { uuid: 't-1', status: 'pending', payment_url: 'https://pay.cashera.cash/t-1' } }, { id: 'plan-1' });
    const made = await result;
    assert.equal(calls[0]?.url, `${CASHERA}/integration/transactions`);
    assert.equal(made.gatewayId, 't-1');
  });
});

interface Harness {
  readonly service: ProviderSubscriptionService;
  readonly row: () => ProviderSubscription;
  readonly transactions: Array<Record<string, unknown>>;
  readonly items: Array<Record<string, unknown>>;
  readonly events: Array<{ providerEventId: string; paymentId: string; eventStatus: string }>;
  readonly jobs: Array<{ name: string; data: Record<string, unknown> }>;
  readonly cards: unknown[];
  readonly requests: string[];
  subscription(value: Record<string, unknown> | null): void;
  charges(value: ReadonlyArray<Record<string, unknown>>): void;
  deliverFirst(subscriptionId: string): void;
}

function harness(initial: Partial<ProviderSubscription> = {}): Harness {
  let row: ProviderSubscription = {
    id: 'ps-1',
    userId: 'user-1',
    gatewayType: PaymentGatewayType.CASHERA,
    providerSubscriptionId: SUB,
    status: ProviderSubscriptionStatus.PENDING,
    providerStatus: null,
    subscriptionId: null,
    planId: 'plan-1',
    durationDays: 30,
    amount: new Prisma.Decimal('299'),
    listAmount: new Prisma.Decimal('299'),
    currency: Currency.RUB,
    intervalUnit: 'day',
    intervalCount: 30,
    firstTransactionId: 'tx-first',
    appliedChargeCount: 0,
    nextChargeAt: null,
    lastChargeAt: null,
    lastSyncedAt: null,
    cancelledAt: null,
    cancelledBy: null,
    providerRecurrentId: null,
    endsAt: null,
    plannedChargeCount: null,
    method: null,
    delayDays: null,
    delayGrantedAt: null,
    consentVersion: 'provider-subscription-v1',
    createdAt: new Date(),
    updatedAt: new Date(),
    ...initial,
  };
  let subscription: Record<string, unknown> | null = { uuid: SUB, status: 'pending_agreement', next_charge_at: null };
  let history: ReadonlyArray<Record<string, unknown>> = [];
  const transactions: Array<Record<string, unknown>> = [
    {
      id: 'tx-first',
      paymentId: 'payment-first',
      userId: 'user-1',
      status: TransactionStatus.PENDING,
      subscriptionId: null,
      fulfilledAt: null,
      idempotencyKey: null,
      gatewayData: { provider: 'CASHERA' },
    },
  ];
  const items: Array<Record<string, unknown>> = [];
  const events: Array<{ providerEventId: string; paymentId: string; eventStatus: string; payloadHash: string }> = [];
  const jobs: Array<{ name: string; data: Record<string, unknown> }> = [];
  const cards: unknown[] = [];
  const requests: string[] = [];

  const findTransaction = (where: Record<string, unknown>) => {
    if (typeof where.id === 'string') return transactions.find((t) => t.id === where.id) ?? null;
    const key = where.userId_idempotencyKey as { userId: string; idempotencyKey: string } | undefined;
    return key === undefined
      ? null
      : (transactions.find((t) => t.userId === key.userId && t.idempotencyKey === key.idempotencyKey) ?? null);
  };
  const prisma = {
    paymentGateway: { findUnique: async () => ({ type: PaymentGatewayType.CASHERA, settings: SETTINGS }) },
    transaction: { findUnique: async ({ where }: { where: Record<string, unknown> }) => findTransaction(where) },
    subscription: { findUnique: async () => ({ expiresAt: new Date(Date.now() + 60_000) }) },
    $executeRaw: async (statement: unknown) => {
      const described = describeGatewayDataStatement(statement);
      assert.ok(described, 'gatewayData is written through writeTransactionGatewayData');
      const target = transactions.find((t) => t.id === described.transactionId);
      if (target === undefined) return 0;
      const held = (target.gatewayData ?? {}) as Record<string, unknown>;
      if (described.onlyIfAbsent !== undefined && held[described.onlyIfAbsent] !== undefined) return 0;
      target.gatewayData = { ...held, ...described.merge };
      return 1;
    },
    providerSubscription: {
      findUnique: async () => row,
      findMany: async () => [row].filter((candidate) =>
        candidate.status === ProviderSubscriptionStatus.PENDING ||
        candidate.status === ProviderSubscriptionStatus.ACTIVE ||
        candidate.status === ProviderSubscriptionStatus.PAST_DUE),
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        const ids = (where.id as { in?: string[] } | string | undefined);
        if (typeof ids === 'string' ? ids !== row.id : !(ids?.in ?? []).includes(row.id)) return { count: 0 };
        const applied = where.appliedChargeCount as { lt?: number } | undefined;
        if (applied?.lt !== undefined && !(row.appliedChargeCount < applied.lt)) return { count: 0 };
        row = { ...row, ...data } as ProviderSubscription;
        return { count: 1 };
      },
      update: async ({ data }: { data: Record<string, unknown> }) => {
        row = { ...row, ...data } as ProviderSubscription;
        return row;
      },
    },
    $transaction: async (callback: (tx: unknown) => Promise<unknown>) =>
      callback({
        transaction: {
          create: async ({ data }: { data: Record<string, unknown> }) => {
            const made = { id: `tx-${transactions.length + 1}`, paymentId: `payment-${transactions.length + 1}`, ...data };
            transactions.push(made);
            return made;
          },
        },
        transactionItem: {
          create: async ({ data }: { data: Record<string, unknown> }) => {
            items.push(data);
            return data;
          },
        },
      }),
  };
  const inbox = {
    recordReceived: async ({ envelope }: { envelope: { providerEventId: string; paymentId: string; payloadHash: string; eventStatus: string } }) => {
      const existing = events.find((event) => event.providerEventId === envelope.providerEventId);
      if (existing !== undefined) {
        assert.equal(existing.payloadHash, envelope.payloadHash, 'the same charge is queued under the same body');
        return { event: { id: existing.providerEventId, paymentId: existing.paymentId }, duplicate: true };
      }
      events.push({ ...envelope });
      return { event: { id: envelope.providerEventId, paymentId: envelope.paymentId, gatewayType: PaymentGatewayType.CASHERA }, duplicate: false };
    },
    markEnqueued: async () => undefined,
    markFailed: async () => undefined,
  };
  const queue = {
    add: async (name: string, data: Record<string, unknown>) => {
      jobs.push({ name, data });
    },
  };
  const http = {
    get: (url: string, options: { params?: { page?: number }; headers: Record<string, string> }) => {
      assert.equal(options.headers['X-Api-Key'], 'pk_test_cashera');
      requests.push(`GET ${url.replace(CASHERA, '')}${options.params?.page === undefined ? '' : `?page=${options.params.page}`}`);
      if (url === `${CASHERA}/integration/subscriptions/${SUB}`) {
        return of(subscription === null ? { status: 404, data: { message: 'Not found.' } } : { status: 200, data: subscription });
      }
      if (url === `${CASHERA}/integration/subscriptions/${SUB}/charges`) {
        const page = options.params?.page ?? 1;
        return of({ status: 200, data: { data: history.slice((page - 1) * 100, page * 100), meta: { total: history.length, page, per_page: 100 } } });
      }
      return of({ status: 404, data: {} });
    },
    post: (url: string) => {
      requests.push(`POST ${url.replace(CASHERA, '')}`);
      return of({ status: 200, data: { ...(subscription ?? {}), status: 'cancelled' } });
    },
  };
  const service = new ProviderSubscriptionService(
    prisma as never,
    http as never,
    inbox as never,
    queue as never,
    { warn: (...args: unknown[]) => cards.push(args) } as never,
  );
  return {
    service,
    row: () => row,
    transactions,
    items,
    events,
    jobs,
    cards,
    requests,
    subscription: (value) => {
      subscription = value;
    },
    charges: (value) => {
      history = value;
    },
    deliverFirst: (subscriptionId) => {
      const first = transactions[0] as Record<string, unknown>;
      first.status = TransactionStatus.COMPLETED;
      first.fulfilledAt = new Date();
      first.subscriptionId = subscriptionId;
    },
  };
}

const paid = (uuid: string, day: number, extra: Record<string, unknown> = {}) => ({
  uuid,
  status: 'paid',
  amount: 29900,
  gross_amount: 29900,
  currency: 'RUB',
  payment_method: 'sbp_recurring',
  external_id: `recurring.${SUB}.${uuid}`,
  paid_at: new Date(Date.UTC(2026, 10, day, 13, 2)).toISOString(),
  created_at: new Date(Date.UTC(2026, 10, day, 13, 2)).toISOString(),
  ...extra,
});

describe('ProviderSubscriptionService and Cashera', () => {
  const next = '2099-12-24T13:02:00+00:00';

  it('reads no history while the payer has not agreed, and completes the checkout with the first paid charge, once', async () => {
    const h = harness();
    await h.service.syncRow(h.row());
    assert.deepEqual(h.requests, [`GET /integration/subscriptions/${SUB}`]);
    assert.equal(h.events.length, 0);

    h.subscription({ uuid: SUB, status: 'active', next_charge_at: next, last_charge_at: next });
    h.charges([paid('charge-1', 24)]);
    await h.service.syncRow(h.row());
    await h.service.syncRow(h.row());

    assert.deepEqual(
      h.events.map((event) => [event.providerEventId, event.paymentId]),
      [[`subscription:${SUB}:payment:charge-1`, 'payment-first']],
    );
    assert.deepEqual(h.jobs.map((job) => job.name), [PAYMENT_RECONCILIATION_JOB]);
    assert.equal(readCasheraFirstChargeId(h.transactions[0] as never), 'charge-1');
    assert.equal((h.transactions[0]?.gatewayData as Record<string, unknown>)[CASHERA_FIRST_CHARGE_KEY], 'charge-1');
    assert.equal(h.row().appliedChargeCount, 1);
    assert.equal(h.row().status, ProviderSubscriptionStatus.ACTIVE);
    assert.equal(h.row().nextChargeAt?.toISOString(), '2099-12-24T13:02:00.000Z');
    assert.equal(h.row().lastChargeAt?.toISOString(), '2026-11-24T13:02:00.000Z', 'the last PAID charge, not the last attempt');
    assert.equal(h.transactions.length, 1);
  });

  it('never delivers on «active» alone', async () => {
    const h = harness();
    h.subscription({ uuid: SUB, status: 'active', next_charge_at: next });
    h.charges([{ ...paid('charge-1', 24), status: 'pending', paid_at: null }]);
    await h.service.syncRow(h.row());
    assert.equal(h.events.length, 0);
    assert.equal(h.row().status, ProviderSubscriptionStatus.ACTIVE);
  });

  it('renews once for each later paid charge, keyed by its uuid, and a late paid attempt takes no first place', async () => {
    const h = harness({ status: ProviderSubscriptionStatus.ACTIVE });
    h.subscription({ uuid: SUB, status: 'active', next_charge_at: next });
    // The first attempt failed; the second was paid and completed the checkout.
    h.charges([{ ...paid('attempt-1', 1), status: 'failed', paid_at: null }, paid('charge-2', 2)]);
    await h.service.syncRow(h.row());
    h.deliverFirst('vpn-1');

    // The failed attempt is paid after all, and the next period is charged.
    h.charges([paid('attempt-1', 1), paid('charge-2', 2), paid('charge-3', 30)]);
    await h.service.syncRow(h.row());
    await h.service.syncRow(h.row());

    assert.equal(readCasheraFirstChargeId(h.transactions[0] as never), 'charge-2');
    assert.deepEqual(
      h.events.map((event) => event.providerEventId),
      [`subscription:${SUB}:payment:charge-2`, `subscription:${SUB}:payment:attempt-1`, `subscription:${SUB}:payment:charge-3`],
    );
    const renewals = h.transactions.slice(1);
    assert.deepEqual(renewals.map((t) => t.idempotencyKey), [
      'provider-subscription:ps-1:payment:attempt-1',
      'provider-subscription:ps-1:payment:charge-3',
    ]);
    assert.ok(renewals.every((t) => t.purchaseType === PurchaseType.RENEW && String(t.amount) === '299'));
    assert.deepEqual(h.items.map((item) => item.subscriptionId), ['vpn-1', 'vpn-1']);
    assert.equal(h.row().appliedChargeCount, 3);
  });

  it('delivers nothing for a charge of another sum, and tells the operator once', async () => {
    const h = harness({ status: ProviderSubscriptionStatus.ACTIVE });
    h.subscription({ uuid: SUB, status: 'active', next_charge_at: next });
    h.charges([paid('charge-1', 24, { amount: 30900 })]);
    await h.service.syncRow(h.row());
    await h.service.syncRow(h.row());
    assert.equal(h.events.length, 0);
    assert.equal(h.cards.length, 1);
    assert.equal(readCasheraFirstChargeId(h.transactions[0] as never), null);
  });

  it('reads every page of a long history', async () => {
    const h = harness({ status: ProviderSubscriptionStatus.ACTIVE });
    h.subscription({ uuid: SUB, status: 'active', next_charge_at: next });
    h.charges(Array.from({ length: 101 }, (_, index) => ({ ...paid(`c-${String(index).padStart(3, '0')}`, 1), status: 'failed' })));
    await h.service.syncRow(h.row());
    assert.deepEqual(h.requests.filter((request) => request.includes('/charges')), [
      `GET /integration/subscriptions/${SUB}/charges?page=1`,
      `GET /integration/subscriptions/${SUB}/charges?page=2`,
    ]);
  });

  it('reflects past_due, and a cancel the panel did not make', async () => {
    const h = harness({ status: ProviderSubscriptionStatus.ACTIVE, appliedChargeCount: 1 });
    h.subscription({ uuid: SUB, status: 'past_due', next_charge_at: null });
    await h.service.syncRow(h.row());
    assert.equal(h.row().status, ProviderSubscriptionStatus.PAST_DUE);
    assert.equal(h.row().providerStatus, 'past_due');

    h.subscription({ uuid: SUB, status: 'cancelled', next_charge_at: next });
    await h.service.syncRow(h.row());
    assert.equal(h.row().status, ProviderSubscriptionStatus.CANCELLED);
    assert.ok(h.row().cancelledAt !== null);
  });

  it('reverses a delivered charge Cashera refunded, through its own payment', async () => {
    const h = harness({ status: ProviderSubscriptionStatus.ACTIVE });
    h.subscription({ uuid: SUB, status: 'active', next_charge_at: next });
    h.charges([paid('charge-1', 24)]);
    await h.service.syncRow(h.row());
    h.deliverFirst('vpn-1');

    h.charges([{ ...paid('charge-1', 24), status: 'refunded' }]);
    await h.service.syncRow(h.row());
    await h.service.syncRow(h.row());
    assert.deepEqual(
      h.events.map((event) => [event.providerEventId, event.paymentId, event.eventStatus]),
      [
        [`subscription:${SUB}:payment:charge-1`, 'payment-first', 'CONFIRMED'],
        [`subscription:${SUB}:dispute:charge-1`, 'payment-first', 'refunded'],
      ],
    );
  });

  it('ends the autopay for a charge given back before it was ever delivered', async () => {
    const h = harness({ status: ProviderSubscriptionStatus.ACTIVE });
    h.subscription({ uuid: SUB, status: 'active', next_charge_at: next });
    h.charges([{ ...paid('charge-1', 24), status: 'chargeback' }]);
    await h.service.syncRow(h.row());
    assert.equal(h.events.length, 0);
    assert.equal(h.row().status, ProviderSubscriptionStatus.CANCELLED);
    assert.equal(h.row().cancelledBy, 'REFUND');
    assert.ok(h.requests.includes(`POST /integration/subscriptions/${SUB}/cancel`));
  });

  it('cancels again a subscription the panel cancelled that Cashera still charges', async () => {
    const h = harness({ status: ProviderSubscriptionStatus.CANCELLED, cancelledBy: 'CUSTOMER', cancelledAt: new Date() });
    h.subscription({ uuid: SUB, status: 'active', next_charge_at: next });
    await h.service.syncRow(h.row());
    assert.ok(h.requests.includes(`POST /integration/subscriptions/${SUB}/cancel`));
    assert.equal(h.row().status, ProviderSubscriptionStatus.CANCELLED);
  });

  it('reads a subscription Cashera does not know as nothing, never as a cancellation', async () => {
    const h = harness({ status: ProviderSubscriptionStatus.ACTIVE });
    h.subscription(null);
    await h.service.syncRow(h.row());
    assert.equal(h.row().status, ProviderSubscriptionStatus.ACTIVE);
  });
});

describe('Cancelling a Cashera subscription', () => {
  /** The cancel at Cashera alone, against one answer to the cancel and one to the read after it. */
  function cancelWith(input: { cancelStatus: number; cancelBody?: unknown; after: Record<string, unknown> | null; createdAt?: Date }) {
    const calls: string[] = [];
    const service = new ProviderSubscriptionService(
      {} as never,
      {
        post: (url: string) => {
          calls.push(`POST ${url.replace(CASHERA, '')}`);
          return of({ status: input.cancelStatus, data: input.cancelBody ?? { message: 'Conflict.' } });
        },
        get: (url: string) => {
          calls.push(`GET ${url.replace(CASHERA, '')}`);
          return of(input.after === null ? { status: 404, data: {} } : { status: 200, data: input.after });
        },
      } as never,
      {} as never,
      {} as never,
    ) as unknown as {
      cancelCasheraAtProvider: (row: Pick<ProviderSubscription, 'providerSubscriptionId' | 'createdAt'>, settings: unknown) => Promise<void>;
    };
    const row = { providerSubscriptionId: SUB, createdAt: input.createdAt ?? new Date(Date.now() - 2 * 60 * 60 * 1000) };
    return { calls, cancel: () => service.cancelCasheraAtProvider(row, SETTINGS) };
  }

  it('counts only a confirmed «cancelled»', async () => {
    const ok = cancelWith({ cancelStatus: 200, cancelBody: { uuid: SUB, status: 'cancelled' }, after: null });
    await ok.cancel();
    assert.deepEqual(ok.calls, [`POST /integration/subscriptions/${SUB}/cancel`]);

    const still = cancelWith({ cancelStatus: 200, cancelBody: { uuid: SUB, status: 'active' }, after: null });
    await assert.rejects(still.cancel(), /did not cancel/);
  });

  it('reads a refused cancel through the subscription: ended, never confirmed, or still to try', async () => {
    const at = (cancelStatus: number, after: Record<string, unknown> | null, createdAt?: Date) =>
      cancelWith({ cancelStatus, after, ...(createdAt === undefined ? {} : { createdAt }) }).cancel();
    await at(409, { uuid: SUB, status: 'failed' });
    // Older than the checkout: nobody will confirm it now.
    await at(409, { uuid: SUB, status: 'pending_agreement' });
    await assert.rejects(at(409, { uuid: SUB, status: 'pending_agreement' }, new Date()), /did not cancel/);
    await assert.rejects(at(409, { uuid: SUB, status: 'active' }), /did not cancel/);
    await at(404, null);
    await assert.rejects(at(500, null), /HTTP 500/);
  });
});

describe('Cashera callbacks at the webhook ingress', () => {
  function ingress() {
    const calls: unknown[] = [];
    const service = new PaymentWebhookIngressService(
      { paymentGateway: { findUnique: async () => ({ type: PaymentGatewayType.CASHERA, settings: SETTINGS }) } } as never,
      new PaymentWebhookNormalizerService(),
      {} as never,
      {} as never,
      { add: async (name: string) => calls.push(['queue.add', name]) } as never,
      { enqueueSync: async (...args: unknown[]) => calls.push(['enqueueSync', ...args]) } as never,
      { info: () => undefined } as never,
    );
    return { calls, service };
  }
  const ingest = (service: PaymentWebhookIngressService, payload: unknown, secret = 'sk_test_cashera') =>
    service.ingestWebhook({
      gatewayType: PaymentGatewayType.CASHERA,
      rawBody: Buffer.from(JSON.stringify(payload)),
      headers: { 'x-api-key': 'pk_test_cashera', 'x-secret': secret },
      clientIp: null,
      verifySignature: true,
    });

  it("routes a subscription's event and a charge of it to a look at the subscription", async () => {
    const status = ingress();
    await ingest(status.service, { event: 'subscription.status_updated', subscription: { uuid: SUB, status: 'active' } });
    assert.deepEqual(status.calls, [['enqueueSync', PaymentGatewayType.CASHERA, SUB, 0, null]]);

    const charge = ingress();
    await ingest(charge.service, {
      event: 'transaction.status_updated',
      transaction: { uuid: 'charge-1', external_id: `recurring.${SUB}.x`, status: 'paid', amount: 29900, currency: 'RUB' },
      subscription: { uuid: SUB, external_id: 'payment-first' },
    });
    assert.deepEqual(charge.calls, [['enqueueSync', PaymentGatewayType.CASHERA, SUB, 0, 'charge-1']]);
  });

  it('answers the dashboard test and unknown events with nothing done, and refuses wrong keys first', async () => {
    const test = ingress();
    const answer = await ingest(test.service, { event: 'webhook.test', test: { sent_at: '2026-11-23T10:00:00+00:00' } });
    assert.equal(answer.accepted, true);
    assert.deepEqual(test.calls, []);

    const forged = ingress();
    await assert.rejects(ingest(forged.service, { event: 'subscription.status_updated', subscription: { uuid: SUB } }, 'sk_wrong'));
    assert.deepEqual(forged.calls, []);
  });
});
