import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import { InjectQueue } from '@nestjs/bullmq';
import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PaymentGatewayType, Prisma } from '@prisma/client';
import { Queue } from 'bullmq';

import { PrismaService } from '../../../common/prisma/prisma.service';
import { shouldRunSchedules } from '../../../common/runtime/process-role.util';
import {
  PAYMENT_RECONCILIATION_ENQUEUE_FAILED,
  PAYMENT_RECONCILIATION_JOB,
  PAYMENT_RECONCILIATION_QUEUE,
  runPaymentReconciliationEnqueueWithTimeout,
} from '../constants/payment-reconciliation.constant';
import { PaymentWebhookEnvelopeInterface } from '../interfaces/payment-webhook-envelope.interface';
import { readRefundLedger, readRefundedTotal } from '../utils/payment-refund-ledger.util';
import { readProviderSubscriptionTerms } from '../utils/provider-subscription-terms.util';
import { writeTransactionGatewayData } from '../utils/transaction-gateway-data.util';
import { PaymentWebhookInboxService } from './payment-webhook-inbox.service';
import { PlategaStatusService } from './platega-status.service';
import { isProviderCreationClaim } from './payments-checkout.service';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** `rawPayload.source` of the notice this service makes when a refund did not go through. */
export const PLATEGA_REFUND_CHECK_SOURCE = 'PLATEGA_REFUND_CHECK';

/**
 * A refund ends at Platega within minutes — its answer to the request says it
 * took it into work — so the first question waits past that: a refund that
 * ended normally is never asked about at all.
 */
export const PLATEGA_REFUND_FIRST_CHECK_AFTER_MS = 15 * MINUTE_MS;

/** How old the last question about a waiting refund must be before it is asked again. */
export const PLATEGA_REFUND_RECHECK_EVERY_MS = 30 * MINUTE_MS;

/**
 * A full refund still unconfirmed this long after the operator asked for it is
 * taken as not gone through: Platega sends no callback at all when it declines
 * one (`payment-refund.service.ts`), so silence is all the panel gets, and the
 * alternative — waiting for ever — leaves a purchase undone for money the
 * customer kept. Generous on purpose: a day is far past Platega's own review,
 * and a refund its acquirer drags out for longer is a case for the operator,
 * whom this hour-long silence already puts on the card.
 */
export const PLATEGA_REFUND_GIVE_UP_AFTER_MS = 24 * HOUR_MS;

/** How far back a waiting refund is followed: older rows belong to an operator, not to a sweep. */
const PLATEGA_REFUND_WATCH_WINDOW_MS = 14 * DAY_MS;

/** `refundProviderStatus` values a refund the panel issued has while it waits: it counted, or it runs. */
const WATCHED_REFUND_STATUSES = ['ACCEPTED', 'ALREADY_RUNNING'] as const;

/** Refunds asked about in one pass, at most; the rest wait for the next one. */
const MAX_ASKS = 100;
/** A pass stops after this many failed questions in a row: Platega is not answering. */
const MAX_CONSECUTIVE_FAILURES = 3;
/** The pause between two questions: these rows are not urgent. */
const THROTTLE_MS = 250;

/** What became of the refund the panel asked Platega for. */
export type PlategaRefundWatchOutcome =
  /** Platega's payment is `CHARGEBACKED`: the money really went back. */
  | 'CONFIRMED'
  /** The payment is still `CONFIRMED` there and the deadline has not passed: wait. */
  | 'WAITING'
  /** The deadline passed with the money still not back: booked as a decline. */
  | 'DECLINED'
  /** Platega could not be asked: nothing was changed either way. */
  | 'UNREACHABLE'
  /** No full refund the panel issued is waiting on this payment. */
  | 'NOT_WATCHED';

export interface PlategaRefundRecheckResultInterface {
  readonly outcome: PlategaRefundWatchOutcome;
  /** The provider's refund id (`refundOperationId`) the panel booked, when there is one. */
  readonly refundId: string | null;
  /** Platega's own word on the payment at this question: `CONFIRMED`, `CHARGEBACKED`, … */
  readonly providerStatus: string | null;
  /** When the question was answered, or the row's last answer when it was not asked. */
  readonly checkedAt: string | null;
  /** When the refund was booked as declined, or null. */
  readonly declinedAt: string | null;
}

/** A payment row with a full refund waiting on Platega, as this service reads it. */
interface WatchedRefundRow {
  readonly id: string;
  readonly paymentId: string;
  /** Platega's id of the payment: what it is asked by. */
  readonly gatewayId: string;
  readonly gatewayData: Prisma.JsonValue | null;
  /** The refund the panel issued, by Platega's own id. */
  readonly refundId: string;
  /** The whole sum of the payment, as it was booked. */
  readonly amountValue: string;
  /** When the operator asked for the refund, in milliseconds. */
  readonly requestedAtMs: number;
}

/**
 * The watchdog on the refunds the panel issues at Platega.
 *
 * A full Platega refund is booked as money back the moment Platega takes it
 * into work: the refund counts against what is left, the purchase is undone,
 * the autopay ends (`PaymentRefundService`). Its end comes as a `CHARGEBACKED`
 * callback — and a DECLINE sends no callback at all: Platega documents
 * `refundStatus: Declined` for `cancel-partial` only, and a whole refund has no
 * such notice. So a declined full refund left the panel believing the customer
 * was paid back while the money stayed with us (`docs/ai/audit-2026-12-05/
 * payments.md`, finding 2).
 *
 * The owner's decision (05.12.2026) is this watcher rather than a refund that
 * waits for confirmation: the immediate rollback stays — an operator's word to
 * stop the autopay and undo the purchase should not wait on Platega — and the
 * panel asks instead whether the money actually went back.
 *
 * ── What is asked ─────────────────────────────────────────────────────────
 *
 * Platega has no read of a refund operation: `GET /transaction/{id}` answers the
 * payment only (`TransactionStatusResponse`: id, status, amount, method — no
 * refund fields), and the refund's own status exists only in the callback body
 * (`CallbackRefundStatus`: `Succeeded` | `Declined`). So the question is the
 * payment's status, asked through the very call the pending sweep uses
 * (`PlategaStatusService.checkPayment`, the read behind the operator's
 * «Перепросить статус» of a stuck payment):
 *
 *  - `CHARGEBACKED` — the money went back: the refund is settled and the row is
 *    not asked about again. Nothing else happens: the reversal ran when the
 *    refund was issued, or when the callback arrived.
 *  - `CONFIRMED` (or any status that is not a reversal) — the money is not
 *    back. Before {@link PLATEGA_REFUND_GIVE_UP_AFTER_MS} the row waits.
 *  - After it the refund is booked as declined: the notice a declined partial
 *    refund's callback would have been is put in the payment inbox, so the one
 *    writer of the refund ledger takes it off and the operator is told
 *    (`payment.refund_declined` — «провайдер отклонил возврат», with the
 *    purchase already undone). Nothing is rolled back silently and nothing is
 *    restored silently: the card says what became of the money and what to do.
 *  - Platega not answering — a failed question, a 5xx, a timeout — changes
 *    NOTHING: the row waits for the next pass. A false decline would tell an
 *    operator that money stayed with us when it did not.
 *
 * Only FULL refunds are watched. A partial one ends as `PARTIALLY_REFUNDED` and
 * its decline comes with `refundStatus` in that callback, so a payment still
 * `CONFIRMED` says nothing about it — the deadline would turn every slowly
 * settled partial refund into a false decline. A refund Platega reviews by hand
 * (`MANUAL_CONTROL`, never counted) is not watched either: nothing was booked,
 * so nothing has to be corrected; its decision comes as that callback.
 */
@Injectable()
export class PlategaRefundStatusService {
  private readonly logger = new Logger(PlategaRefundStatusService.name);
  private running = false;

  public constructor(
    private readonly prismaService: PrismaService,
    /** The provider's own answer about a payment: the same read the pending sweep and «Перепросить статус» use. */
    private readonly plategaStatusService: PlategaStatusService,
    private readonly paymentWebhookInboxService: PaymentWebhookInboxService,
    @InjectQueue(PAYMENT_RECONCILIATION_QUEUE)
    private readonly paymentReconciliationQueue: Queue,
  ) {}

  /** Twice an hour, off the other Platega sweeps' minutes: the refunds still waiting on Platega. */
  @Cron('19,49 * * * *', { name: 'platega-refund-check' })
  public async sweep(): Promise<void> {
    if (!shouldRunSchedules()) return;
    if (this.running) return;
    this.running = true;
    try {
      await this.checkOpenRefunds(new Date());
    } catch (error: unknown) {
      this.logger.error(`Platega refund check failed: ${errorText(error)}`);
    } finally {
      this.running = false;
    }
  }

  /**
   * One pass of {@link sweep}; public for the specs. Returns how many refunds it
   * asked Platega about.
   */
  public async checkOpenRefunds(now: Date): Promise<number> {
    const gateway = await this.prismaService.paymentGateway.findUnique({
      where: { type: PaymentGatewayType.PLATEGA },
      select: { settings: true },
    });
    if (gateway === null) return 0;
    const rows = await this.readWatchedRows();
    const due = rows
      .filter((row) => isDue(row, now))
      .sort((left, right) => left.requestedAtMs - right.requestedAtMs)
      .slice(0, MAX_ASKS);
    let asked = 0;
    let failures = 0;
    for (const row of due) {
      if (asked > 0) await sleep(THROTTLE_MS);
      try {
        await this.askAbout(row, gateway.settings, now);
        asked += 1;
        failures = 0;
      } catch (error: unknown) {
        failures += 1;
        this.logger.warn(
          `Platega refund ${row.refundId} of payment ${row.paymentId} could not be checked: ${errorText(error)}`,
        );
        if (failures >= MAX_CONSECUTIVE_FAILURES) {
          this.logger.warn('Platega is not answering; the other refunds wait for the next pass');
          break;
        }
      }
    }
    return asked;
  }

  /**
   * «Перепросить у провайдера» from the payment's card: the same question the
   * watch asks, asked now and on an operator's demand — the button is offered
   * exactly where the watch booked a decline, and this is how the operator
   * learns whether Platega has changed its mind (a refund its bank completed
   * late, a payment the watch's own question made Platega look at again).
   */
  public async recheckRefund(transactionId: string): Promise<PlategaRefundRecheckResultInterface> {
    const transaction = await this.prismaService.transaction.findUnique({ where: { id: transactionId } });
    if (transaction === null) {
      throw new NotFoundException({
        code: 'PAYMENT_REFUND_RECHECK_NOT_FOUND',
        message: 'Payment not found.',
      });
    }
    if (transaction.gatewayType !== PaymentGatewayType.PLATEGA) {
      throw new BadRequestException({
        code: 'PAYMENT_REFUND_RECHECK_UNSUPPORTED_GATEWAY',
        message: 'Only a Platega refund is followed by asking the provider; the panel asks no other gateway about a refund.',
      });
    }
    const data = asRecord(transaction.gatewayData) ?? {};
    const refundId = readText(data, 'refundId');
    if (refundId === null) {
      throw new BadRequestException({
        code: 'PAYMENT_REFUND_RECHECK_NO_REFUND',
        message: 'This payment has no refund the panel issued.',
      });
    }
    const settled = settledOutcome(transaction.gatewayData);
    if (settled !== null) {
      // Already answered by an earlier ask, the callback, or the watch: the
      // answer is repeated, and nothing is asked or written again.
      return {
        outcome: settled.verdict,
        refundId,
        providerStatus: readText(data, 'plategaRefundStatus'),
        checkedAt: readText(data, 'plategaRefundCheckedAt'),
        declinedAt: readText(data, 'refundDeclinedAt'),
      };
    }
    const watched = this.toWatchedRow(transaction);
    if (watched === null) {
      throw new BadRequestException({
        code: 'PAYMENT_REFUND_RECHECK_NOT_WATCHED',
        message:
          'Only a refund the panel issued for the whole payment, counted as money back, and not yet confirmed by Platega can be re-asked.',
      });
    }
    const gateway = await this.prismaService.paymentGateway.findUnique({
      where: { type: PaymentGatewayType.PLATEGA },
      select: { settings: true },
    });
    if (gateway === null) {
      throw new BadRequestException({
        code: 'PAYMENT_REFUND_RECHECK_GATEWAY_NOT_CONFIGURED',
        message: 'The Platega gateway is not configured.',
      });
    }
    let outcome: PlategaRefundWatchOutcome;
    try {
      outcome = await this.askAbout(watched, gateway.settings, new Date());
    } catch (error: unknown) {
      this.logger.warn(`Platega refund ${refundId} of payment ${watched.paymentId} could not be checked: ${errorText(error)}`);
      return {
        outcome: 'UNREACHABLE',
        refundId,
        providerStatus: readText(data, 'plategaRefundStatus'),
        checkedAt: readText(data, 'plategaRefundCheckedAt'),
        declinedAt: readText(data, 'refundDeclinedAt'),
      };
    }
    const after = asRecord(
      (
        await this.prismaService.transaction.findUnique({
          where: { id: transactionId },
          select: { gatewayData: true },
        })
      )?.gatewayData ?? null,
    );
    return {
      outcome,
      refundId,
      providerStatus: after === null ? null : readText(after, 'plategaRefundStatus'),
      checkedAt: after === null ? null : readText(after, 'plategaRefundCheckedAt'),
      declinedAt: after === null ? null : readText(after, 'refundDeclinedAt'),
    };
  }

  /**
   * Asks Platega about one waiting refund and does what its answer says. Throws
   * when Platega could not be asked — nothing is written then.
   */
  private async askAbout(
    row: WatchedRefundRow,
    settingsJson: Prisma.JsonValue,
    now: Date,
  ): Promise<PlategaRefundWatchOutcome> {
    const check = await this.plategaStatusService.checkPayment(settingsJson, row.gatewayId, row.paymentId);
    const providerStatus = check.kind === 'FOUND' ? check.status : 'NOT_FOUND';
    if (check.kind === 'FOUND' && check.verdict === 'REVERSED') {
      await this.stampConfirmed(row, providerStatus, now);
      return 'CONFIRMED';
    }
    if (check.kind !== 'FOUND') {
      this.logger.warn(`Platega holds no payment ${row.gatewayId} for refund ${row.refundId} of ${row.paymentId}`);
    } else if (check.verdict !== 'PAID') {
      // Neither a reversal nor a plain confirmation: the payment moved somewhere
      // this build does not read as money back. Nothing is decided on it.
      this.logger.warn(
        `Platega answers ${check.status} for payment ${row.paymentId} (refund ${row.refundId}): ` +
          'neither the refund nor a word this build acts on, so it keeps waiting',
      );
    }
    if (now.getTime() - row.requestedAtMs < PLATEGA_REFUND_GIVE_UP_AFTER_MS) {
      await this.stampChecked(row, providerStatus, now);
      return 'WAITING';
    }
    await this.declareNotGoneThrough(row, providerStatus, now);
    return 'DECLINED';
  }

  /**
   * The refund did not go through: the notice a declined partial refund's
   * callback would have been, put in the payment inbox and settled by the
   * reconciliation — which takes it off the refund ledger, records the decline
   * on the payment and raises the operator's card (`handleRefundDeclined`).
   * Booking it through that door, rather than writing the ledger here, keeps
   * the one writer of the ledger and gives the operator the same words a
   * provider's own decline gets.
   *
   * The verdict is stamped only once the notice is on its way: a failed enqueue
   * leaves the row as it was, and the next pass asks and books again.
   */
  private async declareNotGoneThrough(
    row: WatchedRefundRow,
    providerStatus: string,
    now: Date,
  ): Promise<void> {
    const waitedHours = Math.max(1, Math.round((now.getTime() - row.requestedAtMs) / HOUR_MS));
    const rawPayload = {
      source: PLATEGA_REFUND_CHECK_SOURCE,
      event: 'PARTIALLY_REFUNDED',
      /**
       * The field the decline detector reads (`isDeclinedRefundNotice`): the
       * notice a partial refund's decline carries, which is the one branch the
       * reconciliation books a refund off the ledger with.
       */
      refundStatus: 'Declined',
      refundId: row.refundId,
      refundAmount: row.amountValue,
      paymentId: row.paymentId,
      gatewayPaymentId: row.gatewayId,
      providerStatus,
      refundCheckSource: PLATEGA_REFUND_CHECK_SOURCE,
      refundCheckedHours: waitedHours,
      checkedAt: now.toISOString(),
    };
    const envelope: PaymentWebhookEnvelopeInterface = {
      gatewayType: PaymentGatewayType.PLATEGA,
      paymentId: row.paymentId,
      // The refund names it: asking again about the same refund is the same
      // notice, so the decline is booked once however many passes see it.
      providerEventId: `platega-refund-check:${row.paymentId}:${row.refundId}`,
      eventStatus: 'PARTIALLY_REFUNDED',
      receivedAt: now.toISOString(),
      payloadHash: createHash('sha256').update(JSON.stringify(rawPayload)).digest('hex'),
      rawPayload,
    };
    this.logger.warn(
      `Platega has not confirmed refund ${row.refundId} of payment ${row.paymentId} in ${waitedHours} h ` +
        `(status ${providerStatus}): booking it as declined and telling the operator`,
    );
    const received = await this.paymentWebhookInboxService.recordReceived({ envelope });
    if (!received.duplicate) {
      await this.paymentWebhookInboxService.markEnqueued(received.event.id);
      try {
        await runPaymentReconciliationEnqueueWithTimeout(() =>
          this.paymentReconciliationQueue.add(
            PAYMENT_RECONCILIATION_JOB,
            {
              eventId: received.event.id,
              paymentId: received.event.paymentId,
              gatewayType: received.event.gatewayType,
            },
            { removeOnComplete: 100, removeOnFail: 100 },
          ),
        );
      } catch (error: unknown) {
        await this.paymentWebhookInboxService.markFailed(received.event.id, PAYMENT_RECONCILIATION_ENQUEUE_FAILED);
        throw error;
      }
    }
    await writeTransactionGatewayData(this.prismaService, row.id, {
      merge: {
        plategaRefundCheckedAt: now.toISOString(),
        plategaRefundStatus: providerStatus,
        plategaRefundVerdict: 'DECLINED',
      },
    });
  }

  private async stampChecked(row: WatchedRefundRow, providerStatus: string, now: Date): Promise<void> {
    await writeTransactionGatewayData(this.prismaService, row.id, {
      merge: { plategaRefundCheckedAt: now.toISOString(), plategaRefundStatus: providerStatus },
    });
  }

  private async stampConfirmed(row: WatchedRefundRow, providerStatus: string, now: Date): Promise<void> {
    this.logger.log(
      `Platega confirms refund ${row.refundId} of payment ${row.paymentId}: the money went back`,
    );
    await writeTransactionGatewayData(this.prismaService, row.id, {
      merge: {
        plategaRefundCheckedAt: now.toISOString(),
        plategaRefundStatus: providerStatus,
        plategaRefundVerdict: 'CONFIRMED',
        plategaRefundConfirmedAt: now.toISOString(),
      },
    });
  }

  /** The rows that carry a full refund the panel issued and Platega has not answered about yet. */
  private async readWatchedRows(): Promise<WatchedRefundRow[]> {
    const rows = await this.prismaService.transaction.findMany({
      where: {
        gatewayType: PaymentGatewayType.PLATEGA,
        gatewayId: { not: null },
        // One filter per status: `in` does not reach into a JSON object.
        OR: WATCHED_REFUND_STATUSES.map((status) => ({
          gatewayData: { path: ['refundProviderStatus'], equals: status },
        })),
      },
      select: { id: true, paymentId: true, gatewayId: true, gatewayData: true, amount: true, planSnapshot: true },
      orderBy: { updatedAt: 'asc' },
      take: MAX_ASKS * 2,
    });
    const watched: WatchedRefundRow[] = [];
    for (const row of rows) {
      const read = this.toWatchedRow(row);
      if (read !== null) watched.push(read);
    }
    return watched;
  }

  /** A row as a waiting full refund, or null when it is not one. */
  private toWatchedRow(row: {
    readonly id: string;
    readonly paymentId: string;
    readonly gatewayId: string | null;
    readonly gatewayData: Prisma.JsonValue | null;
    readonly amount: Prisma.Decimal;
    readonly planSnapshot: Prisma.JsonValue;
  }): WatchedRefundRow | null {
    const data = asRecord(row.gatewayData);
    if (data === null) return null;
    // Answered already: by the watch, or by a decline the reconciliation booked.
    if (typeof data['plategaRefundVerdict'] === 'string') return null;
    if (typeof data['refundDeclinedAt'] === 'string') return null;
    const status = readText(data, 'refundProviderStatus');
    if (status === null || !(WATCHED_REFUND_STATUSES as readonly string[]).includes(status)) return null;
    const refundId = readText(data, 'refundId');
    if (refundId === null) return null;
    const gatewayId = row.gatewayId;
    // A sign-up's id is the subscription's, and a creation claim's is a
    // placeholder of ours: Platega is asked by its own payment id only.
    if (gatewayId === null || gatewayId.length === 0 || isProviderCreationClaim(gatewayId)) return null;
    if (
      readProviderSubscriptionTerms(row.planSnapshot) !== null ||
      asRecord(row.planSnapshot)?.['snapshotSource'] === 'PROVIDER_SUBSCRIPTION_CHARGE'
    ) {
      return null;
    }
    const amount = Number(row.amount.toString());
    if (!Number.isFinite(amount) || amount <= 0) return null;
    // FULL refunds only: this is the branch whose end is a `CHARGEBACKED` of the
    // whole payment. See the class comment.
    if (readRefundedTotal(row.gatewayData) < amount - 0.000001) return null;
    const requestedAtMs = requestedAtOf(data);
    if (!Number.isFinite(requestedAtMs)) return null;
    return {
      id: row.id,
      paymentId: row.paymentId,
      gatewayId,
      gatewayData: row.gatewayData,
      refundId,
      amountValue: amount.toFixed(2),
      requestedAtMs,
    };
  }
}

/** When the operator asked for the refund: the stamp, or the ledger entry when an older row has none. */
function requestedAtOf(data: Record<string, unknown>): number {
  const stamped = readText(data, 'refundRequestedAt');
  const fromStamp = stamped === null ? Number.NaN : Date.parse(stamped);
  if (Number.isFinite(fromStamp)) return fromStamp;
  let latest = Number.NaN;
  for (const entry of readRefundLedger(data)) {
    const parsed = Date.parse(entry.at);
    if (Number.isFinite(parsed) && (!Number.isFinite(latest) || parsed > latest)) latest = parsed;
  }
  return latest;
}

/** Whether a waiting refund is to be asked about in this pass. */
function isDue(row: WatchedRefundRow, now: Date): boolean {
  if (now.getTime() - row.requestedAtMs < PLATEGA_REFUND_FIRST_CHECK_AFTER_MS) return false;
  if (row.requestedAtMs < now.getTime() - PLATEGA_REFUND_WATCH_WINDOW_MS) return false;
  return !wasCheckedWithin(row.gatewayData, PLATEGA_REFUND_RECHECK_EVERY_MS, now);
}

function wasCheckedWithin(gatewayData: Prisma.JsonValue | null, windowMs: number, now: Date): boolean {
  const checkedAt = readText(asRecord(gatewayData) ?? {}, 'plategaRefundCheckedAt');
  const parsed = checkedAt === null ? Number.NaN : Date.parse(checkedAt);
  return Number.isFinite(parsed) && now.getTime() - parsed < windowMs;
}

/** The answer an earlier ask or the reconciliation already settled, or null while the refund waits. */
function settledOutcome(
  gatewayData: Prisma.JsonValue | null,
): { readonly verdict: 'CONFIRMED' | 'DECLINED' } | null {
  const data = asRecord(gatewayData);
  if (data === null) return null;
  if (typeof data['refundDeclinedAt'] === 'string') return { verdict: 'DECLINED' };
  const verdict = data['plategaRefundVerdict'];
  if (verdict === 'CONFIRMED' || verdict === 'DECLINED') return { verdict };
  return null;
}

function readText(data: Record<string, unknown>, key: string): string | null {
  const value = data[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
