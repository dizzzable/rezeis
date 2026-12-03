import { createHash, createHmac } from 'node:crypto';

import { PaymentGatewayType, Prisma, ProviderSubscriptionStatus } from '@prisma/client';

import { readOptionalString, readRecord, requireSetting } from '../services/payment-provider-execution.helpers';
import type { ProviderIntervalUnit, ProviderPeriod } from './provider-subscription-period.util';

/**
 * Cashera's integration API (docs.cashera.cash, read 22–23.11.2026): one host,
 * every path under `/api/v1`, every call from the server with the merchant's
 * public key in `X-Api-Key`. Sums are whole kopecks («Все суммы API передаются
 * целыми числами в копейках»).
 */
export const CASHERA_API_ORIGIN = 'https://api.cashera.cash';
/** The prefix a signed request signs as part of its path («полный путь запроса включая префикс /api/v1»). */
export const CASHERA_API_PREFIX = '/api/v1';
export const CASHERA_API = `${CASHERA_API_ORIGIN}${CASHERA_API_PREFIX}`;

/**
 * A call to Cashera ends by this. «Отключить автосписание» waits for a cancel
 * inside the 30 s the panel gives a request, and a cancel is at most two calls.
 */
export const CASHERA_CALL_TIMEOUT_MS = 12_000;

/** Charges read per page of a subscription's history: Cashera's largest page. */
export const CASHERA_CHARGES_PER_PAGE = 100;

/**
 * Pages of history one look reads at most: 3 000 charges, eight years of a
 * daily subscription. Past it the look says so in the log and delivers what it read.
 */
export const CASHERA_CHARGE_PAGES_MAX = 30;

/**
 * On the checkout of a Cashera sign-up: the uuid of the charge that completed
 * it. Claimed once, by the first paid charge a look meets (`onlyIfAbsent`), and
 * never decided again: every other paid charge renews. It is also the Cashera
 * transaction a refund of the checkout is asked for (`casheraRefundTarget`).
 */
export const CASHERA_FIRST_CHARGE_KEY = 'casheraFirstChargeId';

/** The headers of an ordinary call: the merchant's public key. */
export function casheraHeaders(settings: Record<string, unknown>): Record<string, string> {
  return { 'X-Api-Key': requireSetting(settings, 'apiKey'), Accept: 'application/json' };
}

/**
 * The signature of a signed request (refunds, «Подписанные запросы»): hex
 * HMAC-SHA256, keyed by the merchant's secret `sk_…`, of four lines —
 * `timestamp`, the method in capitals, the path WITH `/api/v1` and without a
 * query, and the hex SHA-256 of the body exactly as sent (of the empty string
 * for an empty one).
 */
export function casheraSignature(input: {
  readonly secret: string;
  readonly timestamp: string;
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly body: string;
}): string {
  const bodyHash = createHash('sha256').update(input.body, 'utf8').digest('hex');
  return createHmac('sha256', input.secret)
    .update([input.timestamp, input.method, input.path, bodyHash].join('\n'), 'utf8')
    .digest('hex');
}

/**
 * The headers of a signed request at `nowMs`: the key, the unix second it is
 * signed at (Cashera takes ±300 s) and the signature.
 */
export function casheraSignedHeaders(
  settings: Record<string, unknown>,
  method: 'GET' | 'POST',
  path: string,
  body: string,
  nowMs: number = Date.now(),
): Record<string, string> {
  const timestamp = String(Math.floor(nowMs / 1000));
  return {
    'X-Api-Key': requireSetting(settings, 'apiKey'),
    'X-Timestamp': timestamp,
    'X-Signature': casheraSignature({ secret: requireSetting(settings, 'apiSecret'), timestamp, method, path, body }),
    Accept: 'application/json',
  };
}

/** Cashera's `interval` words. */
export type CasheraInterval = 'daily' | 'weekly' | 'monthly' | 'yearly';

/** Each unit's word and how many of it `interval_count` takes («daily 1–31, weekly 1–4, monthly 1–12, yearly 1–3»). */
const CASHERA_INTERVALS: Readonly<Record<ProviderIntervalUnit, { readonly interval: CasheraInterval; readonly max: number }>> = {
  day: { interval: 'daily', max: 31 },
  week: { interval: 'weekly', max: 4 },
  month: { interval: 'monthly', max: 12 },
  year: { interval: 'yearly', max: 3 },
};

/** `interval` and `interval_count` for a period, or null for one Cashera does not take. */
export function casheraIntervalFor(
  period: ProviderPeriod,
): { readonly interval: CasheraInterval; readonly count: number } | null {
  const limits = CASHERA_INTERVALS[period.unit];
  if (!Number.isSafeInteger(period.count) || period.count < 1 || period.count > limits.max) return null;
  return { interval: limits.interval, count: period.count };
}

/** A price in whole kopecks, exactly; null for a sum that is not a whole number of kopecks. */
export function casheraKopecks(amount: Prisma.Decimal | string | number): number | null {
  const decimal = new Prisma.Decimal(typeof amount === 'number' ? String(amount) : amount.toString());
  const kopecks = decimal.times(100);
  if (!kopecks.isInteger() || kopecks.lessThanOrEqualTo(0)) return null;
  const value = kopecks.toNumber();
  return Number.isSafeInteger(value) ? value : null;
}

/**
 * A subscription's status in the panel's words («Статусы подписок»). The ones
 * before the payer agreed — `creating`, `creation_unknown`,
 * `pending_agreement` — are PENDING; `past_due` is a failed charge, not an
 * end («может вернуться в active»); `cancelled` and `failed` are final. A word
 * the documentation does not name maps to null and is never read as an end.
 */
export function mapCasheraSubscriptionStatus(word: string | null): ProviderSubscriptionStatus | null {
  switch ((word ?? '').trim().toLowerCase()) {
    case 'creating':
    case 'creation_unknown':
    case 'pending_agreement':
      return ProviderSubscriptionStatus.PENDING;
    case 'active':
      return ProviderSubscriptionStatus.ACTIVE;
    case 'past_due':
      return ProviderSubscriptionStatus.PAST_DUE;
    case 'cancelled':
      return ProviderSubscriptionStatus.CANCELLED;
    case 'failed':
      return ProviderSubscriptionStatus.FAILED;
    default:
      return null;
  }
}

/** A Cashera subscription object (create, GET, cancel, update all answer one, without a `data` wrapper). */
export interface CasheraSubscriptionState {
  readonly uuid: string | null;
  readonly externalId: string | null;
  readonly status: ProviderSubscriptionStatus | null;
  /** Cashera's own word, lower-case. */
  readonly providerStatus: string | null;
  /** The base sum of one charge, in kopecks. */
  readonly amountMinor: number | null;
  /** What the payer is charged, the commission included, in kopecks. */
  readonly grossAmountMinor: number | null;
  readonly currency: string | null;
  readonly confirmationUrl: string | null;
  /** «null означает, что дата не указана; не подставляйте свою». */
  readonly nextChargeAt: Date | null;
}

export function parseCasheraSubscription(data: unknown): CasheraSubscriptionState {
  const outer = readRecord(data);
  const root = outer['uuid'] === undefined && outer['status'] === undefined ? readRecord(outer['data']) : outer;
  const providerStatus = readOptionalString(root, ['status'])?.toLowerCase() ?? null;
  return {
    uuid: readOptionalString(root, ['uuid']),
    externalId: readOptionalString(root, ['external_id']),
    status: mapCasheraSubscriptionStatus(providerStatus),
    providerStatus,
    amountMinor: readMinor(root['amount']),
    grossAmountMinor: readMinor(root['gross_amount']),
    currency: readOptionalString(root, ['currency'])?.toUpperCase() ?? null,
    confirmationUrl: readOptionalString(root, ['confirmation_url']),
    nextChargeAt: readCasheraDate(root['next_charge_at']),
  };
}

/** One charge of a subscription: an ordinary Cashera transaction («Списания по подписке»). */
export interface CasheraCharge {
  readonly uuid: string;
  /** Cashera's word, lower-case: pending, paid, canceled, failed, expired, refunded, chargeback. */
  readonly status: string;
  /** The base sum of the charge, in kopecks. */
  readonly amountMinor: number | null;
  readonly currency: string | null;
  readonly paidAt: Date | null;
  readonly createdAt: Date | null;
}

/** A charge given back after it was paid: it is no money of ours any more. */
export const CASHERA_REVERSED_CHARGE_STATUSES: ReadonlySet<string> = new Set(['refunded', 'chargeback']);

/** One page of `GET /integration/subscriptions/{uuid}/charges`: `data` and `meta.total`. */
export function parseCasheraChargesPage(data: unknown): {
  readonly charges: readonly CasheraCharge[];
  readonly total: number | null;
} {
  const root = readRecord(data);
  const list = Array.isArray(root['data']) ? (root['data'] as unknown[]) : [];
  const charges: CasheraCharge[] = [];
  for (const entry of list) {
    const record = readRecord(entry);
    const uuid = readOptionalString(record, ['uuid']);
    const status = readOptionalString(record, ['status'])?.toLowerCase() ?? null;
    if (uuid === null || status === null) continue;
    charges.push({
      uuid,
      status,
      amountMinor: readMinor(record['amount']),
      currency: readOptionalString(record, ['currency'])?.toUpperCase() ?? null,
      paidAt: readCasheraDate(record['paid_at']),
      createdAt: readCasheraDate(record['created_at']),
    });
  }
  const total = readMinor(readRecord(root['meta'])['total']);
  return { charges, total };
}

/**
 * The charges oldest first — by when each was paid, else made, then by uuid —
 * so two looks at the same history meet its charges in the same order, which
 * is the order the first paid one is found in.
 */
export function orderCasheraCharges(charges: readonly CasheraCharge[]): CasheraCharge[] {
  const at = (charge: CasheraCharge): number => (charge.paidAt ?? charge.createdAt)?.getTime() ?? Number.MAX_SAFE_INTEGER;
  return [...charges].sort((left, right) => at(left) - at(right) || left.uuid.localeCompare(right.uuid));
}

/**
 * Whether a paid charge is for exactly what the payer agreed to: the sum of
 * one charge in kopecks and roubles. «Сверьте amount, currency и связь с
 * подпиской» — the subscription is the one whose history lists it.
 */
export function casheraChargeMatches(
  charge: Pick<CasheraCharge, 'amountMinor' | 'currency'>,
  agreed: { readonly amount: Prisma.Decimal; readonly currency: string },
): boolean {
  const kopecks = casheraKopecks(agreed.amount);
  return kopecks !== null && charge.amountMinor === kopecks && charge.currency === agreed.currency && agreed.currency === 'RUB';
}

/** What a Cashera callback is, as far as the payment pipeline goes. */
export type CasheraWebhookRoute =
  /**
   * A subscription's own event (`subscription.status_updated`), or a charge of
   * one: an ordinary `transaction.status_updated` with the subscription at the
   * root of the body («Отличительный признак — объект subscription в корне»).
   * Neither names a payment of ours; both are a reason to read the
   * subscription with our own key.
   */
  | { readonly kind: 'SUBSCRIPTION'; readonly subscriptionUuid: string; readonly chargeUuid: string | null }
  /**
   * The dashboard's «тест вебхука», a payout's event, or an event this build
   * does not know: answered 2xx and nothing done («Допускайте неизвестные
   * события»). A 4xx is a configuration error to Cashera, which stops retrying.
   */
  | { readonly kind: 'IGNORED'; readonly event: string | null };

/**
 * The route of a Cashera callback, or null for an ordinary payment's event,
 * which the pipeline settles by our payment id (`transaction.external_id`).
 * Null too for a body that is not JSON: the pipeline refuses it as before.
 */
export function readCasheraWebhookRoute(gatewayType: PaymentGatewayType, rawBody: Buffer): CasheraWebhookRoute | null {
  if (gatewayType !== PaymentGatewayType.CASHERA) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return null;
  }
  const payload = readRecord(parsed);
  const event = readOptionalString(payload, ['event']);
  const subscriptionUuid = readOptionalString(readRecord(payload['subscription']), ['uuid']);
  if (event === 'subscription.status_updated') {
    return subscriptionUuid === null ? { kind: 'IGNORED', event } : { kind: 'SUBSCRIPTION', subscriptionUuid, chargeUuid: null };
  }
  if (event === null || event === 'transaction.status_updated') {
    if (subscriptionUuid !== null && typeof payload['transaction'] === 'object' && payload['transaction'] !== null) {
      return {
        kind: 'SUBSCRIPTION',
        subscriptionUuid,
        chargeUuid: readOptionalString(readRecord(payload['transaction']), ['uuid']),
      };
    }
    return null;
  }
  return { kind: 'IGNORED', event };
}

/** An ISO 8601 moment with its zone, as Cashera writes them (fractions of a second included). */
export function readCasheraDate(value: unknown): Date | null {
  if (typeof value !== 'string' || value.trim().length === 0) return null;
  const parsed = new Date(value.trim());
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** A whole non-negative number Cashera sent as a JSON number (or its digits); null otherwise. */
function readMinor(value: unknown): number | null {
  const parsed = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value.trim()) : value;
  return typeof parsed === 'number' && Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}
