import { setTimeout as sleep } from 'node:timers/promises';

import { HttpService } from '@nestjs/axios';
import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PaymentGatewayType, Prisma, TransactionStatus } from '@prisma/client';
import { Queue } from 'bullmq';
import { firstValueFrom } from 'rxjs';

import { PrismaService } from '../../../common/prisma/prisma.service';
import { shouldRunSchedules } from '../../../common/runtime/process-role.util';
import { CHECKOUT_LIFETIME_MS } from '../constants/checkout-lifetime.constant';
import {
  PAYMENT_RECONCILIATION_ENQUEUE_FAILED,
  PAYMENT_RECONCILIATION_JOB,
  PAYMENT_RECONCILIATION_QUEUE,
  runPaymentReconciliationEnqueueWithTimeout,
} from '../constants/payment-reconciliation.constant';
import { CASHERA_API, CASHERA_CALL_TIMEOUT_MS, casheraHeaders } from '../utils/cashera-api.util';
import { readGatewaySettings } from '../utils/payment-gateway-settings.util';
import { readProviderSubscriptionTerms } from '../utils/provider-subscription-terms.util';
import { PROVIDER_SUBSCRIPTION_CHARGE } from '../utils/refund-autopay.util';
import { writeTransactionGatewayData } from '../utils/transaction-gateway-data.util';
import { readOptionalString, readRecord } from './payment-provider-execution.helpers';
import { PaymentWebhookInboxService } from './payment-webhook-inbox.service';
import { PaymentWebhookNormalizerService } from './payment-webhook-normalizer.service';

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** A payment is asked about only once it is older than this: its callback, when it comes, comes within seconds. */
export const CASHERA_FIRST_CHECK_AFTER_MS = 3 * MINUTE_MS;
/** How old the last question about an open payment must be: under the five-minute tick. */
export const CASHERA_RECHECK_EVERY_MS = 4 * MINUTE_MS;
/** Open payments older than this are left to the expiry sweep, which asks once more itself. */
const CASHERA_SWEEP_WINDOW_MS = CHECKOUT_LIFETIME_MS + 60 * MINUTE_MS;
/** When Cashera cannot be asked, the expiry sweep waits for it — but not past this age. */
export const CASHERA_GIVE_UP_AFTER_MS = CHECKOUT_LIFETIME_MS + 30 * MINUTE_MS;
/** How far back a payment the panel cancelled is asked about again. */
export const CASHERA_LAPSED_WINDOW_MS = 7 * DAY_MS;
/**
 * How long a payment Cashera called canceled, failed or expired is still asked
 * about: «допускают поздний paid, если провайдер позднее подтвердит оплату».
 */
export const CASHERA_LATE_PAID_WINDOW_MS = DAY_MS;
/** How old the last question about a lapsed payment must be: under the hourly tick. */
const CASHERA_LAPSED_RECHECK_EVERY_MS = 55 * MINUTE_MS;

const PAGE = 200;
const MAX_READ = 2_000;
const MAX_ASKS = 200;
const LAPSED_THROTTLE_MS = 250;
const MAX_CONSECUTIVE_FAILURES = 3;
const EXPIRY_BREAKER_MS = 4 * MINUTE_MS;

/** `rawPayload.source` of a notice this service made from a status check. */
export const CASHERA_PAYMENT_CHECK_SOURCE = 'CASHERA_PAYMENT_CHECK';

/** What a Cashera status means for the panel. */
export type CasheraPaymentVerdict = 'OPEN' | 'PAID' | 'DEAD' | 'REVERSED' | 'UNKNOWN';

/**
 * Cashera's statuses of a payment («Статусы платежей»): `pending`; `paid`, the
 * only confirmation; `canceled` (one l), `failed` and `expired` end the
 * attempt but allow a late `paid`; `refunded` and `chargeback` follow a paid one.
 */
export function classifyCasheraPaymentStatus(status: string): CasheraPaymentVerdict {
  switch (status.trim().toLowerCase()) {
    case 'pending':
      return 'OPEN';
    case 'paid':
      return 'PAID';
    case 'canceled':
    case 'failed':
    case 'expired':
      return 'DEAD';
    case 'refunded':
    case 'chargeback':
      return 'REVERSED';
    default:
      return 'UNKNOWN';
  }
}

/** What `GET /integration/transactions/by-external-id/{paymentId}` answered. */
export type CasheraPaymentCheck =
  | {
      readonly kind: 'FOUND';
      /** Cashera's own word, lower-case. */
      readonly status: string;
      readonly verdict: CasheraPaymentVerdict;
      /** The answer in the shape of Cashera's callback, which the normalizer reads. */
      readonly payload: Record<string, unknown>;
    }
  | { readonly kind: 'NOT_FOUND' };

/** A payment row as this service reads it. */
export interface CasheraCheckedRow {
  readonly id: string;
  readonly paymentId: string;
  readonly createdAt: Date;
  readonly gatewayId: string | null;
  readonly gatewayData: Prisma.JsonValue | null;
  readonly planSnapshot: Prisma.JsonValue;
}

/** What the expiry sweep does with a row after the check: see `PaymentPendingExpiryService`. */
export type CasheraExpiryVerdict = 'keep' | 'provider-terminal' | 'local-ttl';

/**
 * Asks Cashera what became of a one-off payment whose callback never came,
 * as `PlategaStatusService` asks Platega. Cashera retries a callback three
 * times, five minutes apart, and «если доставка так и не удалась, состояние
 * всегда можно получить запросом»: by OUR payment id, the `external_id` every
 * checkout is created with, so a payment whose creation answer was lost is
 * found too.
 *
 *  1. Every open one-off Cashera payment is asked about from three minutes
 *     on, every five minutes, and once more when the expiry sweep would cancel
 *     it — which then cancels only what Cashera calls ended, or what Cashera
 *     could not be asked about for an hour.
 *  2. Every hour, payments of the last seven days the panel cancelled and never
 *     completed are asked about until Cashera names an end; an attempt Cashera
 *     called ended is asked about for a day more, because a late `paid` is
 *     possible. A paid one is revived and delivered like any late payment.
 *
 * A subscription sign-up and its charges are not asked about here:
 * `ProviderSubscriptionService` reads the subscription and its history.
 *
 * The answer is written into the payment inbox as the notice a callback would
 * have been and settled by the reconciliation worker, so the status map, a
 * revival and the operator's cards are the ones every other payment gets.
 */
@Injectable()
export class CasheraStatusService {
  private readonly logger = new Logger(CasheraStatusService.name);
  private pendingSweepRunning = false;
  private lapsedSweepRunning = false;
  private expiryFailures = 0;
  private expiryBreakerUntil = 0;

  public constructor(
    private readonly prismaService: PrismaService,
    private readonly httpService: HttpService,
    private readonly paymentWebhookNormalizerService: PaymentWebhookNormalizerService,
    private readonly paymentWebhookInboxService: PaymentWebhookInboxService,
    @InjectQueue(PAYMENT_RECONCILIATION_QUEUE)
    private readonly paymentReconciliationQueue: Queue,
  ) {}

  /**
   * Cashera's account of one payment, by our payment id. NOT_FOUND is a 404:
   * Cashera has no payment under it. Every other refusal, and a transport
   * failure, throws.
   */
  public async checkPayment(settingsJson: Prisma.JsonValue, row: Pick<CasheraCheckedRow, 'paymentId' | 'gatewayId'>): Promise<CasheraPaymentCheck> {
    const settings = readGatewaySettings(settingsJson);
    const response = await firstValueFrom(
      this.httpService.get(`${CASHERA_API}/integration/transactions/by-external-id/${encodeURIComponent(row.paymentId)}`, {
        headers: casheraHeaders(settings),
        timeout: CASHERA_CALL_TIMEOUT_MS,
        validateStatus: () => true,
      }),
    );
    if (response.status === 404) return { kind: 'NOT_FOUND' };
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Cashera GET transaction by external id answered HTTP ${response.status}`);
    }
    const data = readRecord(response.data);
    // The answer must be about the payment asked for: a status read off another
    // one would be applied to the wrong row.
    const externalId = readOptionalString(data, ['external_id']);
    if (externalId !== null && externalId !== row.paymentId) {
      throw new Error(`Cashera answered for ${externalId} when asked about ${row.paymentId}`);
    }
    const uuid = readOptionalString(data, ['uuid']);
    if (uuid !== null && isProviderId(row.gatewayId) && row.gatewayId !== uuid) {
      throw new Error(`Cashera answered transaction ${uuid} for payment ${row.paymentId}, whose transaction is ${row.gatewayId}`);
    }
    const status = readOptionalString(data, ['status'])?.toLowerCase() ?? null;
    if (status === null) throw new Error(`Cashera answered no status for payment ${row.paymentId}`);
    return {
      kind: 'FOUND',
      status,
      verdict: classifyCasheraPaymentStatus(status),
      payload: {
        event: 'transaction.status_updated',
        transaction: {
          uuid: uuid ?? row.gatewayId,
          external_id: row.paymentId,
          status,
          amount: data['amount'] ?? null,
          currency: data['currency'] ?? null,
          payment_method: data['payment_method'] ?? null,
          paid_at: data['paid_at'] ?? null,
        },
      },
    };
  }

  /** Every five minutes, at an offset from the other sweeps: the open payments. */
  @Cron('4-59/5 * * * *', { name: 'cashera-pending-check' })
  public async sweepPending(): Promise<void> {
    if (!shouldRunSchedules()) return;
    if (this.pendingSweepRunning) return;
    this.pendingSweepRunning = true;
    try {
      await this.checkOpenPayments(new Date());
    } catch (error: unknown) {
      this.logger.error(`Cashera pending check failed: ${errorText(error)}`);
    } finally {
      this.pendingSweepRunning = false;
    }
  }

  /** One pass of {@link sweepPending}; public for the specs. Returns how many payments it asked about. */
  public async checkOpenPayments(now: Date): Promise<number> {
    const gateway = await this.readGateway();
    if (gateway === null) return 0;
    const rows = await this.readRows({
      status: TransactionStatus.PENDING,
      createdAt: {
        lt: new Date(now.getTime() - CASHERA_FIRST_CHECK_AFTER_MS),
        gte: new Date(now.getTime() - CASHERA_SWEEP_WINDOW_MS),
      },
    });
    const due = rows
      .filter((row) => isAskable(row) && !wasCheckedWithin(row.gatewayData, CASHERA_RECHECK_EVERY_MS, now))
      .sort((left, right) => stampOf(left.gatewayData) - stampOf(right.gatewayData))
      .slice(0, MAX_ASKS);
    return this.askEach(due, (row) => this.settleOpenPayment(row, gateway.settings, now), 0);
  }

  /** Every hour: the payments the panel cancelled that Cashera may have taken since. */
  @Cron('43 * * * *', { name: 'cashera-lapsed-check' })
  public async sweepLapsed(): Promise<void> {
    if (!shouldRunSchedules()) return;
    if (this.lapsedSweepRunning) return;
    this.lapsedSweepRunning = true;
    try {
      await this.checkLapsedPayments(new Date());
    } catch (error: unknown) {
      this.logger.error(`Cashera lapsed check failed: ${errorText(error)}`);
    } finally {
      this.lapsedSweepRunning = false;
    }
  }

  /**
   * One pass of {@link sweepLapsed}; public for the specs. A cancelled payment
   * never completed is asked about until Cashera names an end; only a paid one
   * goes on, to be revived by the reconciliation.
   */
  public async checkLapsedPayments(now: Date, options: { readonly throttleMs?: number } = {}): Promise<number> {
    const gateway = await this.readGateway();
    if (gateway === null) return 0;
    const rows = await this.readRows(
      {
        status: TransactionStatus.CANCELED,
        fulfilledAt: null,
        createdAt: { gte: new Date(now.getTime() - CASHERA_LAPSED_WINDOW_MS) },
      },
      'desc',
    );
    const due = rows
      .filter(
        (row) =>
          isAskable(row) &&
          !hasSettledAnswer(row, now) &&
          !wasCheckedWithin(row.gatewayData, CASHERA_LAPSED_RECHECK_EVERY_MS, now),
      )
      .sort((left, right) => stampOf(left.gatewayData) - stampOf(right.gatewayData))
      .slice(0, MAX_ASKS);
    return this.askEach(
      due,
      async (row) => {
        const check = await this.checkPayment(gateway.settings, row);
        await this.stamp(row.id, check.kind === 'FOUND' ? check.status : 'NOT_FOUND', now, TransactionStatus.CANCELED);
        if (check.kind === 'FOUND' && check.verdict === 'PAID') {
          this.logger.warn(`Cashera confirms payment ${row.paymentId}, which the panel had cancelled; reviving it`);
          await this.handToReconciliation(row, gateway.settings, check);
        }
      },
      options.throttleMs ?? LAPSED_THROTTLE_MS,
    );
  }

  /**
   * The expiry sweep's question, asked when it would cancel an open Cashera
   * payment on our own clock: whatever Cashera says decides first.
   *
   *  - `keep`              paid (or given back since): the notice is queued
   *                        and the reconciliation settles the row. Also still
   *                        open at Cashera, or a check that failed, while the
   *                        row is younger than {@link CASHERA_GIVE_UP_AFTER_MS}.
   *  - `provider-terminal` Cashera calls the attempt ended.
   *  - `local-ttl`         a sign-up, unknown at Cashera, or a row past the
   *                        give-up age: cancel on our own clock.
   */
  public async verdictBeforeExpiry(row: CasheraCheckedRow, now: Date = new Date()): Promise<CasheraExpiryVerdict> {
    if (!isAskable(row)) return 'local-ttl';
    if (now.getTime() < this.expiryBreakerUntil) {
      return this.unverifiedVerdict(row, now, 'Cashera was not answering a moment ago');
    }
    try {
      const gateway = await this.readGateway();
      if (gateway === null) throw new Error('the Cashera gateway is not configured');
      const verdict = await this.settleOpenPayment(row, gateway.settings, now);
      this.expiryFailures = 0;
      switch (verdict) {
        case 'PAID':
        case 'REVERSED':
          return 'keep';
        case 'DEAD':
          return 'provider-terminal';
        case 'OPEN':
          return this.unverifiedVerdict(row, now, 'Cashera still calls it pending');
        default:
          return 'local-ttl';
      }
    } catch (error: unknown) {
      this.expiryFailures += 1;
      if (this.expiryFailures >= MAX_CONSECUTIVE_FAILURES) {
        this.expiryFailures = 0;
        this.expiryBreakerUntil = now.getTime() + EXPIRY_BREAKER_MS;
        this.logger.warn(
          `Cashera failed ${MAX_CONSECUTIVE_FAILURES} expiry checks in a row (${errorText(error)}); ` +
            `not asking for ${EXPIRY_BREAKER_MS / MINUTE_MS} minutes`,
        );
      }
      return this.unverifiedVerdict(row, now, errorText(error));
    }
  }

  private unverifiedVerdict(row: CasheraCheckedRow, now: Date, why: string): CasheraExpiryVerdict {
    const age = now.getTime() - row.createdAt.getTime();
    if (age >= CASHERA_GIVE_UP_AFTER_MS) {
      this.logger.warn(
        `Cashera payment ${row.paymentId} has no end from Cashera after ${Math.round(age / MINUTE_MS)} minutes ` +
          `(${why}); cancelled on our own clock, and asked about again hourly`,
      );
      return 'local-ttl';
    }
    this.logger.warn(`Keeping Cashera payment ${row.paymentId} pending: ${why}`);
    return 'keep';
  }

  /**
   * Asks about one open payment, stamps the answer and, for a status that
   * changes what the panel does, hands the notice to the reconciliation.
   * Throws when Cashera could not be asked.
   */
  private async settleOpenPayment(
    row: CasheraCheckedRow,
    settingsJson: Prisma.JsonValue,
    now: Date,
  ): Promise<CasheraPaymentVerdict | 'NOT_FOUND'> {
    const check = await this.checkPayment(settingsJson, row);
    if (check.kind === 'NOT_FOUND') {
      await this.stamp(row.id, 'NOT_FOUND', now, TransactionStatus.PENDING);
      return 'NOT_FOUND';
    }
    await this.stamp(row.id, check.status, now, TransactionStatus.PENDING);
    if (check.verdict === 'UNKNOWN') {
      this.logger.warn(`Cashera payment ${row.paymentId} has a status this build does not act on: ${check.status}`);
      return 'UNKNOWN';
    }
    if (check.verdict !== 'OPEN') await this.handToReconciliation(row, settingsJson, check);
    return check.verdict;
  }

  private async askEach(
    rows: readonly CasheraCheckedRow[],
    ask: (row: CasheraCheckedRow) => Promise<unknown>,
    throttleMs: number,
  ): Promise<number> {
    let asked = 0;
    let failures = 0;
    for (const row of rows) {
      if (asked > 0 && throttleMs > 0) await sleep(throttleMs);
      try {
        await ask(row);
        asked += 1;
        failures = 0;
      } catch (error: unknown) {
        failures += 1;
        this.logger.warn(`Cashera payment ${row.paymentId} could not be checked: ${errorText(error)}`);
        if (failures >= MAX_CONSECUTIVE_FAILURES) {
          this.logger.warn('Cashera is not answering; the rest wait for the next sweep');
          break;
        }
      }
    }
    return asked;
  }

  private async readGateway(): Promise<{ readonly settings: Prisma.JsonValue } | null> {
    return this.prismaService.paymentGateway.findUnique({
      where: { type: PaymentGatewayType.CASHERA },
      select: { settings: true },
    });
  }

  /** Cashera payments matching `where`, a page at a time. */
  private async readRows(where: Prisma.TransactionWhereInput, order: 'asc' | 'desc' = 'asc'): Promise<CasheraCheckedRow[]> {
    const rows: CasheraCheckedRow[] = [];
    let cursor: string | null = null;
    for (;;) {
      const page: CasheraCheckedRow[] = await this.prismaService.transaction.findMany({
        where: {
          ...where,
          gatewayType: PaymentGatewayType.CASHERA,
          ...(cursor === null ? {} : { id: order === 'asc' ? { gt: cursor } : { lt: cursor } }),
        },
        select: { id: true, paymentId: true, createdAt: true, gatewayId: true, gatewayData: true, planSnapshot: true },
        orderBy: { id: order },
        take: PAGE,
      });
      rows.push(...page);
      if (page.length < PAGE || rows.length >= MAX_READ) break;
      cursor = page[page.length - 1]?.id ?? null;
    }
    return rows;
  }

  private async stamp(transactionId: string, status: string, now: Date, onlyIfStatus: TransactionStatus): Promise<void> {
    await writeTransactionGatewayData(this.prismaService, transactionId, {
      onlyIfStatus,
      merge: { casheraCheckedAt: now.toISOString(), casheraStatus: status },
    });
  }

  /**
   * Writes the answer into the payment inbox as the notice a callback would
   * have been, and queues its reconciliation. Keyed by the payment and the
   * status: asking again for the same status settles nothing twice, and a
   * callback keeps its own row.
   */
  private async handToReconciliation(
    row: CasheraCheckedRow,
    settingsJson: Prisma.JsonValue,
    check: Extract<CasheraPaymentCheck, { readonly kind: 'FOUND' }>,
  ): Promise<void> {
    const rawBody = Buffer.from(JSON.stringify({ ...check.payload, source: CASHERA_PAYMENT_CHECK_SOURCE }), 'utf8');
    const envelope = {
      ...this.paymentWebhookNormalizerService.normalizeWebhook({
        gatewayType: PaymentGatewayType.CASHERA,
        rawBody,
        headers: {},
        clientIp: null,
        gatewaySettings: settingsJson,
        verifySignature: false,
      }),
      providerEventId: `cashera-check:${row.paymentId}:${check.status}`,
    };
    const received = await this.paymentWebhookInboxService.recordReceived({ envelope });
    if (received.duplicate) return;
    await this.paymentWebhookInboxService.markEnqueued(received.event.id);
    try {
      await runPaymentReconciliationEnqueueWithTimeout(() =>
        this.paymentReconciliationQueue.add(
          PAYMENT_RECONCILIATION_JOB,
          { eventId: received.event.id, paymentId: received.event.paymentId, gatewayType: received.event.gatewayType },
          { removeOnComplete: 100, removeOnFail: 100 },
        ),
      );
    } catch (error: unknown) {
      await this.paymentWebhookInboxService.markFailed(received.event.id, PAYMENT_RECONCILIATION_ENQUEUE_FAILED);
      throw error;
    }
  }
}

/**
 * A row Cashera can be asked about by our payment id: a one-off payment. A
 * sign-up's id is its subscription's, and an autopay charge's is Cashera's own.
 */
function isAskable(row: Pick<CasheraCheckedRow, 'planSnapshot' | 'gatewayData'>): boolean {
  return (
    readProviderSubscriptionTerms(row.planSnapshot) === null &&
    readRecord(row.gatewayData)['snapshotSource'] !== PROVIDER_SUBSCRIPTION_CHARGE &&
    readRecord(row.planSnapshot)['snapshotSource'] !== PROVIDER_SUBSCRIPTION_CHARGE
  );
}

/** A Cashera transaction uuid on the row, not a creation claim of ours. */
function isProviderId(gatewayId: string | null): gatewayId is string {
  return gatewayId !== null && gatewayId.length > 0 && !gatewayId.startsWith('__') && !gatewayId.startsWith('claim:');
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** When the row was last asked about, as a number to sort by; a row never asked sorts first. */
function stampOf(gatewayData: Prisma.JsonValue | null): number {
  const stamp = readRecord(gatewayData)['casheraCheckedAt'];
  const parsed = typeof stamp === 'string' ? Date.parse(stamp) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

function wasCheckedWithin(gatewayData: Prisma.JsonValue | null, windowMs: number, now: Date): boolean {
  const checkedAt = stampOf(gatewayData);
  return checkedAt > 0 && now.getTime() - checkedAt < windowMs;
}

/**
 * Whether Cashera already named an end for the row: paid, given back, or no
 * such payment at all; an attempt it called ended counts only once the day a
 * late `paid` may still come is over.
 */
function hasSettledAnswer(row: Pick<CasheraCheckedRow, 'gatewayData' | 'createdAt'>, now: Date): boolean {
  const status = readRecord(row.gatewayData)['casheraStatus'];
  if (typeof status !== 'string') return false;
  if (status === 'NOT_FOUND') return true;
  const verdict = classifyCasheraPaymentStatus(status);
  if (verdict === 'PAID' || verdict === 'REVERSED') return true;
  return verdict === 'DEAD' && now.getTime() - row.createdAt.getTime() > CASHERA_LATE_PAID_WINDOW_MS;
}
