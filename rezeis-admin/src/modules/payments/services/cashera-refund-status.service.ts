import { createHash } from 'node:crypto';

import { HttpService } from '@nestjs/axios';
import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PaymentGatewayType, Prisma, TransactionStatus } from '@prisma/client';
import { Queue } from 'bullmq';

import { PrismaService } from '../../../common/prisma/prisma.service';
import { shouldRunSchedules } from '../../../common/runtime/process-role.util';
import { EVENT_TYPES, SystemEventsService } from '../../../common/services/system-events.service';
import { planNamesFromTransactionSnapshot } from '../../../common/utils/plan-snapshot.util';
import {
  PAYMENT_RECONCILIATION_ENQUEUE_FAILED,
  PAYMENT_RECONCILIATION_JOB,
  PAYMENT_RECONCILIATION_QUEUE,
  runPaymentReconciliationEnqueueWithTimeout,
} from '../constants/payment-reconciliation.constant';
import { PaymentWebhookEnvelopeInterface } from '../interfaces/payment-webhook-envelope.interface';
import {
  CASHERA_REFUND_KEY,
  readCasheraRefund,
  readStoredCasheraRefund,
  type StoredCasheraRefund,
  storedCasheraRefund,
} from '../utils/cashera-refund.util';
import { readGatewaySettings } from '../utils/payment-gateway-settings.util';
import { writeTransactionGatewayData } from '../utils/transaction-gateway-data.util';
import { PaymentWebhookInboxService } from './payment-webhook-inbox.service';

/** `rawPayload.source` of the notice a finished Cashera refund request becomes. */
export const CASHERA_REFUND_CHECK_SOURCE = 'CASHERA_REFUND_CHECK';

/**
 * Cashera's statuses of a request that is not over yet, and `completed` while
 * the payment it refunded is not reversed here: those are asked about.
 */
const ASKED_STATUSES = [
  'requested',
  'checking',
  'check_failed',
  'submitting',
  'submitted',
  'manual_review',
  'ambiguous',
  'completed',
] as const;

/** Requests asked about in one pass, at most; the rest wait for the next. */
const MAX_ASKS = 100;
/** A pass stops after this many failed questions in a row: Cashera is not answering. */
const MAX_CONSECUTIVE_FAILURES = 3;

/** A payment as this service reads it. */
interface RefundedRow {
  readonly id: string;
  readonly paymentId: string;
  readonly userId: string;
  readonly purchaseType: string;
  readonly amount: Prisma.Decimal;
  readonly currency: string;
  readonly planSnapshot: Prisma.JsonValue;
  readonly gatewayData: Prisma.JsonValue | null;
}

/**
 * Follows the refund requests the panel sent to Cashera until Cashera names
 * an end. Cashera's administrator decides on each, and Cashera tells nothing of
 * the decision itself — only the payment's `refunded` callback once the money
 * is back («Отдельное уведомление о каждом промежуточном статусе заявки не
 * отправляется — используйте GET»). So every ten minutes each open request is
 * read (`GET …/refund`, signed) and kept on its payment, where the refund
 * dialog shows it: sent, approved, declined.
 *
 *  - `completed` is written into the payment inbox as the `refunded` notice a
 *    callback would have been, and the reconciliation runs the reversal every
 *    refund takes — the callback, when it comes as well, finds it done;
 *  - `rejected` / `unsupported` tell the operator once
 *    (`payment.refund_declined`): no money went back, and nothing was reversed;
 *  - every other status waits for the next pass.
 */
@Injectable()
export class CasheraRefundStatusService {
  private readonly logger = new Logger(CasheraRefundStatusService.name);
  private running = false;

  public constructor(
    private readonly prismaService: PrismaService,
    private readonly httpService: HttpService,
    private readonly paymentWebhookInboxService: PaymentWebhookInboxService,
    @InjectQueue(PAYMENT_RECONCILIATION_QUEUE)
    private readonly paymentReconciliationQueue: Queue,
    /** The operator's card for a declined request. Last and optional: specs build this positionally. */
    @Optional()
    private readonly systemEvents?: SystemEventsService,
  ) {}

  @Cron('7-57/10 * * * *', { name: 'cashera-refund-check' })
  public async sweep(): Promise<void> {
    if (!shouldRunSchedules()) return;
    if (this.running) return;
    this.running = true;
    try {
      await this.checkOpenRequests(new Date());
    } catch (error: unknown) {
      this.logger.error(`Cashera refund check failed: ${errorText(error)}`);
    } finally {
      this.running = false;
    }
  }

  /** One pass of {@link sweep}; public for the specs. Returns how many requests it read. */
  public async checkOpenRequests(now: Date): Promise<number> {
    const gateway = await this.prismaService.paymentGateway.findUnique({
      where: { type: PaymentGatewayType.CASHERA },
      select: { settings: true },
    });
    if (gateway === null) return 0;
    const settings = readGatewaySettings(gateway.settings);
    const rows: RefundedRow[] = await this.prismaService.transaction.findMany({
      where: {
        gatewayType: PaymentGatewayType.CASHERA,
        // A payment reversed by the refund is CANCELED: nothing is left to follow.
        status: TransactionStatus.COMPLETED,
        OR: ASKED_STATUSES.map((status) => ({ gatewayData: { path: [CASHERA_REFUND_KEY, 'status'], equals: status } })),
      },
      select: {
        id: true,
        paymentId: true,
        userId: true,
        purchaseType: true,
        amount: true,
        currency: true,
        planSnapshot: true,
        gatewayData: true,
      },
      orderBy: { updatedAt: 'asc' },
      take: MAX_ASKS,
    });
    let asked = 0;
    let failures = 0;
    for (const row of rows) {
      try {
        await this.followRequest(row, settings, now);
        asked += 1;
        failures = 0;
      } catch (error: unknown) {
        failures += 1;
        this.logger.warn(`Cashera refund request of payment ${row.paymentId} could not be read: ${errorText(error)}`);
        if (failures >= MAX_CONSECUTIVE_FAILURES) {
          this.logger.warn('Cashera is not answering; the other refund requests wait for the next pass');
          break;
        }
      }
    }
    return asked;
  }

  private async followRequest(row: RefundedRow, settings: Record<string, unknown>, now: Date): Promise<void> {
    const stored = readStoredCasheraRefund(row.gatewayData);
    if (stored === null) return;
    const request = await readCasheraRefund(this.httpService, settings, stored.transactionUuid, now.getTime());
    if (request === null) {
      // Cashera has none (404): it was never filed there, or not under this
      // payment. Kept as it was, for the operator's eyes in the dialog.
      this.logger.warn(`Cashera holds no refund request for payment ${row.paymentId} (${stored.transactionUuid})`);
      return;
    }
    let next = storedCasheraRefund(request, stored.transactionUuid, stored, now);
    if (next.phase === 'COMPLETED') {
      // Before the stamp: a notice that could not be queued is queued again on the next pass.
      await this.handToReconciliation(row, next, now);
    }
    if (next.phase === 'DECLINED' && stored.toldPhase !== 'DECLINED') {
      this.tellDeclined(row, next);
      next = { ...next, toldPhase: 'DECLINED' };
    }
    if (next.phase === 'SUPERSEDED' && stored.phase !== 'SUPERSEDED') {
      this.logger.warn(
        `Cashera's refund request for payment ${row.paymentId} no longer applies (superseded): the payment changed there, ` +
          'a chargeback most likely, which its own callback reverses',
      );
    }
    if (next.status !== stored.status || next.toldPhase !== stored.toldPhase || next.decisionReason !== stored.decisionReason) {
      this.logger.log(`Cashera refund request for payment ${row.paymentId}: ${stored.status} → ${next.status}`);
    }
    await writeTransactionGatewayData(this.prismaService, row.id, { merge: { [CASHERA_REFUND_KEY]: next } });
  }

  /**
   * Writes a finished request into the payment inbox as the `refunded` notice
   * a callback would have been, and queues its reconciliation. Keyed by the
   * request, so a second pass is the same notice and reverses nothing twice.
   */
  private async handToReconciliation(row: RefundedRow, request: StoredCasheraRefund, now: Date): Promise<void> {
    const rawPayload = {
      source: CASHERA_REFUND_CHECK_SOURCE,
      event: 'transaction.status_updated',
      transaction: { uuid: request.transactionUuid, status: 'refunded' },
      refund: { uuid: request.uuid, status: request.status },
    };
    const envelope: PaymentWebhookEnvelopeInterface = {
      gatewayType: PaymentGatewayType.CASHERA,
      paymentId: row.paymentId,
      providerEventId: `cashera-refund:${row.paymentId}:${request.uuid}`,
      eventStatus: 'refunded',
      receivedAt: now.toISOString(),
      payloadHash: createHash('sha256').update(JSON.stringify(rawPayload)).digest('hex'),
      rawPayload,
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

  /**
   * «Провайдер отклонил возврат», once per request: no money went back and the
   * panel reversed nothing. The autopay, if the payment had one, stopped when
   * the request was sent, and stays stopped.
   */
  private tellDeclined(row: RefundedRow, request: StoredCasheraRefund): void {
    this.logger.warn(
      `Cashera declined the refund request for payment ${row.paymentId} (${request.status}` +
        `${request.decisionReason === null ? '' : `: ${request.decisionReason}`})`,
    );
    this.systemEvents?.warn(EVENT_TYPES.PAYMENT_REFUND_DECLINED, 'PAYMENT', `Cashera отклонила заявку на возврат: ${row.purchaseType}`, {
      userId: row.userId,
      paymentId: row.paymentId,
      ...planNamesFromTransactionSnapshot(row.planSnapshot),
      gatewayType: PaymentGatewayType.CASHERA,
      amount: row.amount.toString(),
      currency: row.currency,
      refundId: request.uuid,
      refundAmount: row.amount.toString(),
      refundedAmountTotal: '0.00',
      purchaseCanceled: false,
      note:
        (request.status === 'unsupported'
          ? 'Провайдер Cashera не разрешил возврат этого платежа. '
          : 'Администратор Cashera отклонил заявку на возврат. ') +
        (request.decisionReason === null ? '' : `Причина: «${request.decisionReason}». `) +
        'Деньги клиенту не вернулись, покупка не отменена; если у платежа было автосписание, оно уже остановлено. ' +
        'Повторная заявка через панель невозможна: Cashera не открывает отклонённую заново. Если деньги нужно ' +
        'вернуть, сделайте это через поддержку Cashera, а затем у этого платежа нажмите «Отметить возврат».',
    });
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
