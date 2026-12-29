import { createHash } from 'node:crypto';
import { HttpService } from '@nestjs/axios';
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PaymentGatewayType, Prisma, TransactionStatus } from '@prisma/client';
import { firstValueFrom } from 'rxjs';

import { PrismaService } from '../../../common/prisma/prisma.service';
import { EVENT_TYPES, SystemEventsService } from '../../../common/services/system-events.service';
import { planNamesFromTransactionSnapshot } from '../../../common/utils/plan-snapshot.util';
import { shouldRunSchedules } from '../../../common/runtime/process-role.util';
import { ProfileSyncQueueService } from '../../profile-sync/profile-sync-queue.service';
import { matchesInvoice, matchesAmount } from '../utils/invoice-state.util';
import { readGatewaySettings } from '../utils/payment-gateway-settings.util';
import { writeTransactionGatewayData } from '../utils/transaction-gateway-data.util';
import {
  claimForImmediateFulfillment,
  enqueueSyncJobsDeferringFailure,
  releaseFulfillmentClaim,
} from './payment-fulfillment-claim.util';
import { requireSetting, requireYookassaSecretKey } from './payment-provider-execution.helpers';
import { releasePaidTrialClaim } from '../../subscriptions/services/trial-claim-ledger.util';
import { CHECKOUT_LIFETIME_MS } from '../constants/checkout-lifetime.constant';
import { isProviderCreationClaim } from './payments-checkout.service';
import { AntilopayStatusService } from './antilopay-status.service';
import { PlategaStatusService } from './platega-status.service';
import { CasheraStatusService } from './cashera-status.service';
import { importedPaymentSource, PaymentReconciliationService } from './payment-reconciliation.service';
import { PaymentSubscriptionMutationService } from './payment-subscription-mutation.service';

/**
 * Time a checkout may sit in `PENDING` before it is auto-cancelled.
 *
 * This used to claim that "provider checkout links expire well within this
 * window". They did not: Wata defaulted to three days and Overpay to a day, and
 * we asked for no expiry at all on most gateways — so a row we cancelled here
 * could stay payable long afterwards. That gap is why releasing a paid-trial
 * reservation on cancel was unsafe.
 *
 * It is now *enforced* rather than assumed: `createCheckout` asks every gateway
 * that supports it for exactly this lifetime, so by the time this sweep fires
 * the invoice has already expired at the provider. Both clocks derive from one
 * constant — see `checkout-lifetime.constant.ts`.
 *
 * Hardcoded by product decision — not env-configurable.
 */
const PENDING_TTL_MS = CHECKOUT_LIFETIME_MS;

/** Max rows transitioned per tick — keeps the sweep bounded under backlog. */
const MAX_PER_TICK = 200;

/**
 * The release reason recorded on a paid-trial claim when an OPERATOR cancelled
 * the draft (the sweep's own reasons are beside the calls that pass them). The
 * claim ledger keeps it, so a reservation freed from the panel is told apart
 * from one freed by our 30-minute clock.
 */
const CANCELED_BY_OPERATOR = 'OPERATOR_CANCELED';

/**
 * The payment systems the panel can ASK about a payment. The sweep knows four
 * (`isProviderTerminal`); every other gateway has only our own clock, which is
 * why a manual recheck of one is refused instead of quietly cancelling.
 */
const POLLABLE_GATEWAYS: ReadonlySet<PaymentGatewayType> = new Set([
  PaymentGatewayType.ANTILOPAY,
  PaymentGatewayType.PLATEGA,
  PaymentGatewayType.CASHERA,
  PaymentGatewayType.YOOKASSA,
]);

/**
 * What a manual recheck found. `CANCELED` and `AWAITING_CHARGE` mean the row was
 * cancelled (the second: an Antilopay SBP sign-up whose first charge is still to
 * come); `COMPLETED` means the provider's word was "paid" and the delivery ran;
 * `STILL_PENDING` means it is still open there; `UNVERIFIED` means the provider
 * could not be asked, so nothing was changed either way.
 */
export type PaymentRecheckOutcome =
  | 'COMPLETED'
  | 'CANCELED'
  | 'AWAITING_CHARGE'
  | 'STILL_PENDING'
  | 'UNVERIFIED';

export interface PaymentRecheckResultInterface {
  readonly outcome: PaymentRecheckOutcome;
  /** The row's status now — what the panel should show. */
  readonly status: TransactionStatus;
  /** The provider's own last status word on the row, when one is recorded. */
  readonly providerStatus: string | null;
}

/**
 * What «Отменить счёт» did: whether this call is the one that moved the row,
 * and the status it now shows.
 */
export interface PaymentCancelResultInterface {
  readonly canceled: boolean;
  readonly status: TransactionStatus;
}

/**
 * PaymentPendingExpiryService
 * ───────────────────────────
 * Sweeps stale `PENDING` transactions and marks them `CANCELED` so they don't
 * hang "В ожидании" forever. Only `PENDING` rows are touched (fulfillment only
 * happens on `COMPLETED`, so cancelling a pending row has no side effects), and
 * the transition is guarded by `updateMany ... where status = PENDING` so a
 * concurrent webhook always wins the race.
 *
 * Late payments are NOT lost: if a provider webhook reporting SUCCESS arrives
 * after cancellation, `PaymentReconciliationService` revives the transaction
 * to `COMPLETED` and runs fulfillment (see its terminal guard).
 */
@Injectable()
export class PaymentPendingExpiryService {
  private readonly logger = new Logger(PaymentPendingExpiryService.name);

  public constructor(
    private readonly prismaService: PrismaService,
    private readonly systemEvents: SystemEventsService,
    private readonly httpService: HttpService,
    private readonly paymentSubscriptionMutationService: PaymentSubscriptionMutationService,
    private readonly profileSyncQueueService: ProfileSyncQueueService,
    private readonly paymentReconciliationService: PaymentReconciliationService,
    /**
     * Asks Antilopay what became of a payment before it is cancelled. Last and
     * optional: a dozen specs build this service positionally. The module
     * always provides it.
     */
    @Optional()
    private readonly antilopayStatusService?: AntilopayStatusService,
    /** Asks Platega the same, for its one-off payments. Optional for the same reason. */
    @Optional()
    private readonly plategaStatusService?: PlategaStatusService,
    /** Asks Cashera the same, for its one-off payments, by our payment id. Optional for the same reason. */
    @Optional()
    private readonly casheraStatusService?: CasheraStatusService,
  ) {}

  /** A sweep is running: see {@link expireStalePending}. */
  private expiring = false;
  private after: { id: string; createdAt: Date } | null = null;

  @Cron(CronExpression.EVERY_5_MINUTES, { name: 'payment-pending-expiry' })
  public async expireStalePending(): Promise<void> {
    if (!shouldRunSchedules()) return;
    // The sweep asks a provider about a row at a time, so a slow one can outlast
    // its five minutes: a second sweep on the same rows would ask about each
    // again, and race the first one's writes.
    if (this.expiring) return;
    this.expiring = true;
    try {
      await this.expireOnce();
    } finally {
      this.expiring = false;
    }
  }

  private async expireOnce(): Promise<void> {
    const cutoff = new Date(Date.now() - PENDING_TTL_MS);
    const stale = await this.prismaService.transaction.findMany({
      // Cycle over stale rows so an unresolved first batch never starves newer invoices.
      where: {
        status: TransactionStatus.PENDING,
        createdAt: { lt: cutoff },
        ...(this.after && { OR: [
          { createdAt: { gt: this.after.createdAt } },
          { createdAt: this.after.createdAt, id: { gt: this.after.id } },
        ] }),
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        paymentId: true,
        userId: true,
        purchaseType: true,
        gatewayType: true,
        gatewayId: true,
        gatewayData: true,
        planSnapshot: true,
        amount: true,
        currency: true,
        createdAt: true,
      },
      take: MAX_PER_TICK,
    });
    const last = stale[stale.length - 1];
    this.after = last && stale.length === MAX_PER_TICK ? { id: last.id, createdAt: last.createdAt } : null;
    if (stale.length === 0) return;

    let cancelled = 0;
    let heldForReview = 0;
    for (const tx of stale) {
      // Already on an operator's desk. `paymentNeedsManualReview` is stamped by
      // reconciliation when a provider reports that money ARRIVED but not in
      // the amount invoiced — Cryptomus/Heleket `wrong_amount`, Pally
      // `UNDERPAID` — or that it is frozen (`locked`). Cancelling such a row
      // here would empty the review queue behind the operator's back and file a
      // paid invoice as an abandoned cart: the INFO event below is explicitly
      // routine noise, so the alert raised for the mismatch would be the only
      // trace, contradicted by a CANCELED row.
      //
      // Trade-off, taken deliberately: skipping the sweep holds the row PENDING
      // indefinitely, so its paid-trial reservation stays RESERVED and the
      // buyer's quota is not returned — the exact harm this service's own
      // comments document. It is acceptable ONLY because reconciliation raised
      // `EVENT_TYPES.PAYMENT_AMOUNT_MISMATCH` at the moment it set the flag, so
      // a human resolves the row instead of it rotting. That alert is the
      // load-bearing half of the pair; this exemption without it would be a
      // regression.
      if (needsManualReview(tx.gatewayData)) {
        heldForReview += 1;
        continue;
      }
      const providerVerified = await this.isProviderTerminal(tx);
      if (providerVerified === 'keep' || providerVerified === 'unverified') continue;
      // Race guard: only cancel if still PENDING — a webhook that completed it
      // between the read and now must not be overwritten. The trial claim is
      // released in the SAME transaction: cancelling the row while leaving its
      // reservation RESERVED burned the user's trial quota permanently, for
      // every abandoned checkout — the quota counter treats RESERVED as spent
      // and nothing else ever released it.
      const cancelledNow = await this.cancelPendingRow(
        tx,
        providerVerified === 'provider-terminal'
          ? 'PROVIDER_TERMINAL_EXPIRED'
          : 'LOCAL_TTL_EXPIRED',
      );
      if (!cancelledNow) continue;
      cancelled += 1;
      if (providerVerified === 'awaiting-charge') {
        // The payer confirmed an SBP subscription whose first charge is still
        // to come (with a delay, days away): not an abandoned cart, so no
        // «Платёж истёк». The charge revives this row and delivers the plan.
        this.logger.log(
          `Antilopay sign-up ${tx.paymentId} is waiting for its first charge; its checkout is closed until then`,
        );
        continue;
      }
      // INFO (not WARNING) and intentionally NOT mapped to admin push — an
      // abandoned-cart expiry is routine and would be noisy. It still lands in
      // the audit log + realtime feed.
      this.systemEvents.info(
        EVENT_TYPES.PAYMENT_EXPIRED,
        'PAYMENT',
        `Платёж истёк по таймауту (${PENDING_TTL_MS / 60000} мин): ${tx.purchaseType}`,
        {
          userId: tx.userId,
          paymentId: tx.paymentId,
          ...planNamesFromTransactionSnapshot(tx.planSnapshot),
          gatewayType: tx.gatewayType,
          amount: tx.amount.toString(),
          currency: tx.currency,
        },
      );
    }

    if (cancelled > 0) {
      this.logger.log(`Payment expiry: cancelled ${cancelled} stale PENDING transaction(s)`);
    }
    if (heldForReview > 0) {
      // One line per tick, not per row: a rising count is the signal that
      // flagged payments are piling up unresolved and the alerts are being
      // ignored — the failure mode the exemption above depends on not happening.
      this.logger.warn(
        `Payment expiry: skipped ${heldForReview} stale PENDING transaction(s) awaiting manual review`,
      );
    }
  }

  /**
   * Cancels one PENDING row and releases its paid-trial reservation in the same
   * database transaction. Returns whether it was this call that moved the row.
   */
  private async cancelPendingRow(tx: StalePendingRow, releaseReason: string): Promise<boolean> {
    const result = await this.prismaService.$transaction(async (dbTx) => {
      const updated = await dbTx.transaction.updateMany({
        where: this.cancelGuard(tx, releaseReason === CANCELED_BY_OPERATOR),
        data: { status: TransactionStatus.CANCELED },
      });
      if (updated.count === 0) return updated;
      await releasePaidTrialClaim(dbTx, tx.id, releaseReason);
      return updated;
    });
    return result.count === 1;
  }

  /**
   * «Перепросить статус» of one payment (`POST admin/payments/transactions/:id/
   * recheck`): the same question the sweep asks, asked now and on an operator's
   * demand.
   *
   * The sweep runs every five minutes and only for rows past the checkout's
   * lifetime, so "the customer says they paid and we still show pending" waited
   * on a clock at best. This is that wait removed: the provider is asked the
   * same way (`isProviderTerminal`), its answer is applied the same way — a
   * payment it calls paid is fulfilled, one it calls dead is cancelled — and
   * nothing else is invented.
   *
   * One deliberate difference from the sweep: a row whose provider could not be
   * asked (a failure, or a gateway the sweep only knows a local clock for) is
   * NOT cancelled here. An operator asking a direct question must not get a
   * cancellation made on our own authority; the sweep keeps its own schedule.
   * That answer is `UNVERIFIED`.
   */
  public async recheckPendingPayment(transactionId: string): Promise<PaymentRecheckResultInterface> {
    const row = await this.prismaService.transaction.findUnique({ where: { id: transactionId } });
    if (row === null) {
      throw new NotFoundException({ code: 'PAYMENT_RECHECK_NOT_FOUND', message: 'Payment not found.' });
    }
    if (row.status !== TransactionStatus.PENDING) {
      throw new BadRequestException({
        code: 'PAYMENT_RECHECK_NOT_PENDING',
        message: 'Only a payment still waiting for money can be rechecked.',
      });
    }
    if (!POLLABLE_GATEWAYS.has(row.gatewayType)) {
      throw new BadRequestException({
        code: 'PAYMENT_RECHECK_UNSUPPORTED_GATEWAY',
        message: 'This payment system cannot be asked about a payment; only Antilopay, Platega, Cashera and ЮKassa can.',
      });
    }
    if (needsManualReview(row.gatewayData)) {
      throw new ConflictException({ code: 'PAYMENT_NEEDS_REVIEW', message: 'Resolve the flagged payment first.' });
    }
    const checked: StalePendingRow = {
      id: row.id,
      paymentId: row.paymentId,
      userId: row.userId,
      purchaseType: row.purchaseType,
      gatewayType: row.gatewayType,
      gatewayId: row.gatewayId,
      gatewayData: row.gatewayData,
      planSnapshot: row.planSnapshot,
      amount: row.amount,
      currency: row.currency,
      createdAt: row.createdAt,
    };
    const verdict = await this.isProviderTerminal(checked);
    if (verdict === 'provider-terminal') {
      const cancelledNow = await this.cancelPendingRow(checked, 'PROVIDER_TERMINAL_EXPIRED');
      return this.recheckResult(row.id, cancelledNow ? 'CANCELED' : 'STILL_PENDING');
    }
    if (verdict === 'awaiting-charge') {
      await this.cancelPendingRow(checked, 'LOCAL_TTL_EXPIRED');
      return this.recheckResult(row.id, 'AWAITING_CHARGE');
    }
    if (verdict === 'local-ttl' || verdict === 'unverified') {
      return this.recheckResult(row.id, 'UNVERIFIED');
    }
    // `keep`: the provider still calls it open — or it took the payment and the
    // fulfilment already ran, which the row's status now tells.
    return this.recheckResult(row.id, null);
  }

  /**
   * «Отменить счёт» — an unpaid checkout cancelled by an operator instead of by
   * the buyer (`POST admin/payments/transactions/:id/cancel`).
   *
   * The cabinet has had this since `abandonPendingCheckout`; the panel had no
   * button and no route, so the operator waited for the 30-minute sweep while a
   * paid-trial reservation stayed held — the harm the cabinet's own version
   * documents.
   *
   * What it may cancel, deliberately narrow:
   *   - ONLY a row with no provider invoice yet (`gatewayId === null`). Once a
   *     payment system holds the invoice, cancelling locally would hide an
   *     invoice a customer can still pay. The answer says to use «Перепросить
   *     статус», which cancels the row when the provider itself calls it dead.
   *   - NOT a row reconciliation handed to an operator
   *     (`paymentNeedsManualReview`): the provider reported money against it,
   *     and emptying that queue behind the operator's back is the failure the
   *     sweep's exemption exists to prevent.
   *   - NOT a row whose provider-create request is still in flight: a card can
   *     already have been charged.
   *
   * A late provider SUCCESS still fulfils: reconciliation revives the row and
   * `consumePaidTrialClaim` revives the released reservation with it, exactly as
   * for the cabinet's abandon.
   */
  public async cancelPendingPayment(transactionId: string): Promise<PaymentCancelResultInterface> {
    const row = await this.prismaService.transaction.findUnique({ where: { id: transactionId } });
    if (row === null) {
      throw new NotFoundException({ code: 'PAYMENT_CANCEL_NOT_FOUND', message: 'Payment not found.' });
    }
    if (row.status !== TransactionStatus.PENDING) {
      throw new BadRequestException({
        code: 'PAYMENT_CANCEL_NOT_PENDING',
        message: 'Only a payment still waiting for money can be cancelled.',
      });
    }
    if (needsManualReview(row.gatewayData)) {
      throw new BadRequestException({
        code: 'PAYMENT_CANCEL_NEEDS_REVIEW',
        message:
          'This payment is on the manual-review queue: the payment system reported money against it, so it cannot be cancelled from the panel.',
      });
    }
    if (row.gatewayId !== null && isProviderCreationClaim(row.gatewayId)) {
      throw new ConflictException({
        code: 'PAYMENT_PROVIDER_CREATE_IN_FLIGHT',
        message: 'A provider request is still in flight for this payment; retry shortly.',
      });
    }
    if (row.gatewayId !== null) {
      throw new BadRequestException({
        code: 'PAYMENT_CANCEL_PROVIDER_INVOICE_OPEN',
        message:
          'The invoice still exists at the payment system. Use «Перепросить статус»: it cancels the payment when the provider calls it dead.',
      });
    }
    const cancelled = await this.cancelPendingRow(
      {
        id: row.id,
        paymentId: row.paymentId,
        userId: row.userId,
        purchaseType: row.purchaseType,
        gatewayType: row.gatewayType,
        gatewayId: row.gatewayId,
        gatewayData: row.gatewayData,
        planSnapshot: row.planSnapshot,
        amount: row.amount,
        currency: row.currency,
        createdAt: row.createdAt,
      },
      CANCELED_BY_OPERATOR,
    );
    const after = await this.prismaService.transaction.findUnique({
      where: { id: transactionId },
      select: { status: true },
    });
    return { canceled: cancelled, status: after?.status ?? TransactionStatus.PENDING };
  }

  /** Operator actions only. The history exposed in the sheet never includes raw replies or credentials. */
  public async recordOperation<T extends PaymentRecheckResultInterface | PaymentCancelResultInterface>(
    transactionId: string,
    actorId: string,
    operation: 'recheck' | 'cancelDraft' | 'releaseHold',
    perform: () => Promise<T>,
  ): Promise<T> {
    const record = async (result: string) => {
      await this.prismaService.adminAuditLog.create({
        data: { action: 'payments.invoice', adminUserId: actorId, metadata: { transactionId, operation, result } },
      });
    };
    // Persist intent before allowing a remote mutation, including the uncertain response case.
    await record('REQUESTED');
    try {
      const result = await perform();
      await record('outcome' in result ? result.outcome : result.status);
      return result;
    } catch (error) {
      await record('CHECK_REQUIRED');
      throw error;
    }
  }

  public async invoiceHistory(transactionId: string) {
    const rows = await this.prismaService.adminAuditLog.findMany({
      where: { action: 'payments.invoice', metadata: { path: ['transactionId'], equals: transactionId } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { metadata: true, createdAt: true },
      take: 20,
    });
    return rows.map(({ metadata, createdAt }) => {
      const entry = asRecord(metadata);
      return { operation: entry?.['operation'], result: entry?.['result'], at: createdAt.toISOString() };
    });
  }

  private async yookassaPayment(tx: StalePendingRow) {
    const gateway = await this.prismaService.paymentGateway.findUnique({
      where: { type: PaymentGatewayType.YOOKASSA }, select: { settings: true },
    });
    if (!gateway || !tx.gatewayId || isProviderCreationClaim(tx.gatewayId)) throw new Error('Missing invoice');
    const settings = readGatewaySettings(gateway.settings);
    const auth = { username: requireSetting(settings, 'shopId'), password: requireYookassaSecretKey(settings) };
    const url = `https://api.yookassa.ru/v3/payments/${encodeURIComponent(tx.gatewayId)}`;
    const options = { auth, validateStatus: () => true, timeout: 8000, maxRedirects: 0 };
    const response = await firstValueFrom(this.httpService.get(url, options));
    const data = asRecord(response.data);
    // Legacy imports carry the donor's metadata, never our local order reference.
    // They are matched by the stored provider id and never automatically fulfilled.
    if (response.status !== 200 || !data || data['id'] !== tx.gatewayId ||
        (importedPaymentSource(tx) === null && !matchesInvoice(data, tx))) throw new Error('Unverified invoice');
    return { data, options, url };
  }

  /** YooKassa only accepts cancellation for two-stage payments before capture. */
  public async releaseAuthorization(transactionId: string): Promise<PaymentCancelResultInterface> {
    const row = await this.prismaService.transaction.findUnique({ where: { id: transactionId } });
    if (!row) throw new NotFoundException('Payment not found');
    if (row.gatewayType !== PaymentGatewayType.YOOKASSA || !row.gatewayId || isProviderCreationClaim(row.gatewayId) ||
        importedPaymentSource(row) !== null || needsManualReview(row.gatewayData)) throw new BadRequestException();
    if (row.status === TransactionStatus.CANCELED) return { canceled: false, status: row.status };
    if (row.status !== TransactionStatus.PENDING || readProviderStatus(row.gatewayData) !== 'waiting_for_capture') {
      throw new ConflictException();
    }

    try {
      const { data, options, url } = await this.yookassaPayment(row);
      if (!matchesAmount(data, row)) throw new ConflictException();
      if (data['status'] === 'waiting_for_capture' && data['paid'] === true) {
        // Fence a concurrent webhook, checkout replacement or newly flagged dispute before the provider call.
        const current = await this.prismaService.transaction.findFirst({
          where: { ...this.cancelGuard(row), updatedAt: row.updatedAt },
          select: { id: true },
        });
        if (!current) throw new ConflictException();
        const key = createHash('sha256').update('release-hold:' + row.id + ':' + row.gatewayId).digest('hex');
        const response = await firstValueFrom(this.httpService.post(url + '/cancel', {}, {
          ...options, headers: { 'Idempotence-Key': key },
        }));
        const confirmed = asRecord(response.data);
        if (response.status !== 200 || !confirmed || confirmed['status'] !== 'canceled' ||
            !matchesInvoice(confirmed, row) || !matchesAmount(confirmed, row)) throw new ConflictException();
      } else if (data['status'] !== 'canceled') {
        throw new ConflictException();
      }
    } catch {
      // A timeout may mask a successful release. Do not retry blindly or close a still-payable invoice.
      throw new ConflictException({ code: 'PAYMENT_HOLD_RECHECK', message: 'Recheck the payment before retrying.' });
    }
    const canceled = await this.cancelPendingRow(row, 'PROVIDER_TERMINAL_OPERATOR');
    const updated = await this.prismaService.transaction.findUniqueOrThrow({
      where: { id: transactionId }, select: { status: true },
    });
    if (updated.status !== TransactionStatus.CANCELED) throw new ConflictException();
    return { canceled, status: updated.status };
  }

  private cancelGuard(tx: StalePendingRow, draft = false): Prisma.TransactionWhereInput {
    const where = {
      id: tx.id, status: TransactionStatus.PENDING, gatewayType: tx.gatewayType, gatewayId: tx.gatewayId,
    };
    if (!draft && (tx.gatewayType === PaymentGatewayType.ANTILOPAY ||
        tx.gatewayType === PaymentGatewayType.PLATEGA || tx.gatewayType === PaymentGatewayType.CASHERA)) {
      // These clients stamp the poll themselves, including lookups by our own payment id.
      // Compare the review flag instead of comparing against the now-stale pre-poll JSON.
      return { ...where, OR: [
        { gatewayData: { path: ['paymentNeedsManualReview'], equals: Prisma.AnyNull } },
        { gatewayData: { path: ['paymentNeedsManualReview'], equals: false } },
      ] };
    }
    // A changed checkout or dispute cannot be cleared by a stale decision.
    return { ...where, gatewayData: { equals: tx.gatewayData ?? Prisma.AnyNull } };
  }

  /** The row as it stands after a recheck, with its provider's last word. */
  private async recheckResult(
    transactionId: string,
    outcome: Exclude<PaymentRecheckOutcome, 'COMPLETED'> | null,
  ): Promise<PaymentRecheckResultInterface> {
    const after = await this.prismaService.transaction.findUnique({
      where: { id: transactionId },
      select: { status: true, gatewayData: true },
    });
    const status = after?.status ?? TransactionStatus.PENDING;
    return {
      outcome: status === TransactionStatus.COMPLETED ? 'COMPLETED' :
        status === TransactionStatus.CANCELED ? (outcome === 'AWAITING_CHARGE' ? outcome : 'CANCELED') :
        status !== TransactionStatus.PENDING || outcome === 'UNVERIFIED' ? 'UNVERIFIED' : 'STILL_PENDING',
      status,
      providerStatus: readProviderStatus(after?.gatewayData ?? null),
    };
  }

  /**
   * Decides whether a stale row may be cancelled, and on whose authority.
   *
   * - `keep`              — leave PENDING (still open at the provider, already
   *                         paid, or the check itself failed).
   * - `provider-terminal` — the provider was polled and reports the payment
   *                         dead. Releasing its trial reservation is the
   *                         sanctioned provider-terminal release.
   * - `local-ttl`         — no provider verdict available (non-YooKassa, or no
   *                         provider id yet). The cancel rests on our own TTL.
   * - `awaiting-charge`   — Antilopay: a confirmed SBP sign-up whose first charge
   *                         is still to come. Cancelled like `local-ttl`, without
   *                         the «Платёж истёк» event; the charge revives it.
   *
   * The distinction is recorded in the release reason rather than used to skip
   * the release: leaving a reservation held forever is a certain harm (the
   * user's trial is gone for good), while a late payment on a locally-expired
   * row still fulfils — reconciliation revives the transaction and
   * `consumePaidTrialClaim` revives the released claim with it.
   */
  private async isProviderTerminal(
    tx: StalePendingRow,
  ): Promise<'keep' | 'unverified' | 'provider-terminal' | 'local-ttl' | 'awaiting-charge'> {
    // Antilopay is asked by OUR payment id, so a row with no provider id yet is
    // still asked: its invoice may exist, and its callback may be the one that
    // was lost. What it says decides; see `AntilopayStatusService`.
    if (tx.gatewayType === PaymentGatewayType.ANTILOPAY && this.antilopayStatusService !== undefined) {
      return this.antilopayStatusService.verdictBeforeExpiry(tx);
    }
    // Asked by Platega's own id; a sign-up, whose id is its subscription's, is
    // left to our clock as before. See `PlategaStatusService`.
    if (tx.gatewayType === PaymentGatewayType.PLATEGA && this.plategaStatusService !== undefined) {
      return this.plategaStatusService.verdictBeforeExpiry(tx);
    }
    // Asked by OUR payment id, as Antilopay is; a sign-up is left to our clock.
    // See `CasheraStatusService`.
    if (tx.gatewayType === PaymentGatewayType.CASHERA && this.casheraStatusService !== undefined) {
      return this.casheraStatusService.verdictBeforeExpiry(tx);
    }
    if (tx.gatewayType !== PaymentGatewayType.YOOKASSA || tx.gatewayId === null) {
      return 'local-ttl';
    }
    // Local claim placeholders (renewal provider-create locks) are NOT real
    // YooKassa payment ids, but they may sit on a row whose create request
    // already charged off-session (timeout / network drop). Never auto-cancel
    // them — keep PENDING so webhook (metadata.paymentId) or ops can resolve.
    if (isProviderCreationClaim(tx.gatewayId)) {
      this.logger.warn(
        `Keeping YooKassa payment ${tx.paymentId} pending: provider-create claim placeholder (not auto-expiring)`,
      );
      return 'unverified';
    }
    try {
      const { data } = await this.yookassaPayment(tx);
      const providerStatus = typeof data['status'] === 'string' ? data['status'].toLowerCase() : '';
      if (providerStatus === 'canceled') return 'provider-terminal';
      if (providerStatus === 'waiting_for_capture' && (!matchesAmount(data, tx) || data['paid'] !== true)) {
        throw new Error('Unconfirmed authorization');
      }
      if (providerStatus === 'succeeded' && importedPaymentSource(tx) === null &&
          (!matchesAmount(data, tx) || data['paid'] !== true)) {
        const at = new Date().toISOString();
        const marked = await writeTransactionGatewayData(this.prismaService, tx.id, {
          onlyIfStatus: TransactionStatus.PENDING, onlyIfAbsent: 'amountMismatchAt',
          merge: { providerStatus, polledAt: at, paymentNeedsManualReview: true, amountMismatchAt: at },
        });
        if (marked) this.systemEvents.warn(EVENT_TYPES.PAYMENT_AMOUNT_MISMATCH, 'PAYMENT',
          'Проверьте сумму платежа ЮKassa', {
            userId: tx.userId, paymentId: tx.paymentId, gatewayType: tx.gatewayType,
            amount: tx.amount.toString(), currency: tx.currency, needsManualReview: true,
          });
        return 'unverified';
      }
      // Still open at the provider — leave local PENDING for webhook/3DS, but
      // stamp the poll so ops can see we re-checked.
      if (providerStatus === 'pending' || providerStatus === 'waiting_for_capture') {
        // Merged in the statement: this row was read before the YooKassa call,
        // and whatever a notification wrote meanwhile — a manual-review hold
        // among it — was overwritten by that old copy.
        await writeTransactionGatewayData(this.prismaService, tx.id, {
          onlyIfStatus: TransactionStatus.PENDING,
          merge: { providerStatus, pollUnverified: false, polledAt: new Date().toISOString() },
        });
        this.logger.warn(
          `Keeping YooKassa payment ${tx.paymentId} pending after provider status ${providerStatus}`,
        );
        return 'keep';
      }
      // Paid at the provider but webhook was lost: stamp poll metadata, claim
      // fulfillment, and provision so the user is not left paid-but-undelivered.
      if (providerStatus === 'succeeded') {
        const importedFrom = importedPaymentSource(tx);
        if (importedFrom !== null) {
          await this.handImportedPaymentToOperator(tx, importedFrom);
          return 'keep';
        }
        await writeTransactionGatewayData(this.prismaService, tx.id, {
          onlyIfStatus: TransactionStatus.PENDING,
          merge: {
            providerStatus,
            polledAt: new Date().toISOString(),
            pollUnverified: false, polledSucceededWithoutWebhook: true,
          },
        });
        const claimedAt = await claimForImmediateFulfillment(this.prismaService, tx.id);
        if (claimedAt !== null) {
          const completed = await this.prismaService.transaction.findUnique({
            where: { id: tx.id },
          });
          if (completed !== null) {
            try {
              let syncJobs;
              try {
                ({ syncJobs } =
                  await this.paymentSubscriptionMutationService.applyCompletedTransaction(
                    completed,
                  ));
              } catch (provisionError: unknown) {
                await releaseFulfillmentClaim(this.prismaService, tx.id, claimedAt).catch(
                  () => undefined,
                );
                throw provisionError;
              }
              // Deferred, not thrown: a Redis refusal must not skip the hooks
              // below — see `enqueueSyncJobsDeferringFailure`.
              const syncEnqueueFailure = await enqueueSyncJobsDeferringFailure(
                this.profileSyncQueueService,
                syncJobs,
              );
              // Same post-completion hooks as webhook reconciliation (referrals,
              // partner, МойНалог, ads) + persist reusable method from poll body.
              // Best-effort: never reopen fulfillment if hooks fail.
              await this.paymentReconciliationService.runPostFulfillmentHooks(
                completed,
                data,
              );
              if (syncEnqueueFailure !== null) throw syncEnqueueFailure.error;
              this.logger.warn(
                `YooKassa payment ${tx.paymentId} polled succeeded and fulfilled without webhook`,
              );
            } catch (error: unknown) {
              this.logger.error(
                `Polled succeed fulfill failed for ${tx.paymentId}: ${
                  error instanceof Error ? error.message : String(error)
                }`,
              );
            }
          }
        }
        return 'keep';
      }
    } catch {
      this.logger.warn(`Skipping expiry for unverified YooKassa payment ${tx.paymentId}`);
    }
    // A provider outage or a new status is never evidence of cancellation.
    await writeTransactionGatewayData(this.prismaService, tx.id, {
      onlyIfStatus: TransactionStatus.PENDING,
      merge: { pollUnverified: true, polledAt: new Date().toISOString() },
    });
    return 'unverified';
  }

  /**
   * A checkout imported from another bot, still PENDING there, that YooKassa
   * now reports PAID.
   *
   * Only the STEALTHNET importer writes such a row — a donor payment still
   * pending, carrying the donor's YooKassa payment id, which is what this sweep
   * polls. The customer paid and nobody delivered: the donor recorded nothing,
   * and the panel cannot, because the donor's snapshot names no plan here.
   * Provisioning it used to fail, release its claim and log an error, leaving
   * the row COMPLETED with nothing on it for anyone to find.
   *
   * So the row is recorded as what it is and handed to a person:
   *   - COMPLETED, because the money arrived;
   *   - `fulfilledAt` left null, because nothing was delivered. Every automatic
   *     path already leaves such a row alone — the reconciler acknowledges any
   *     notification for an imported payment as settled, the add-on recovery
   *     reads only add-on purchases, and this sweep reads only PENDING rows —
   *     and the payment page shows "no record of delivery" for it rather than
   *     a delivery time nobody earned;
   *   - one operator notice naming the customer and the payment, raised by
   *     the sweep whose conditional update moved the row. Two sweeps racing,
   *     or the next tick, find nothing left to move and say nothing.
   *
   * Under `payment.amount_mismatch` — the type every "money a human must
   * settle" notice uses, bound to no automation, popup or outbound webhook —
   * and titled by its own `importedFrom` variant, not as an underpayment.
   */
  private async handImportedPaymentToOperator(tx: StalePendingRow, importedFrom: string): Promise<void> {
    const at = new Date().toISOString();
    // The claim and the merge are one statement: the row moves only while it is
    // still PENDING, and onto what it holds at that moment.
    const moved = await writeTransactionGatewayData(this.prismaService, tx.id, {
      status: TransactionStatus.COMPLETED,
      onlyIfStatus: TransactionStatus.PENDING,
      merge: {
        providerStatus: 'succeeded',
        polledAt: at,
        polledSucceededWithoutWebhook: true,
        paidAfterImportAt: at,
      },
    });
    if (moved !== 1) return;

    // Naming the customer is worth one read; the notice is not worth losing
    // to it, so a failed read only drops the Telegram id from the card.
    const customer = await this.prismaService.user
      .findUnique({ where: { id: tx.userId }, select: { telegramId: true } })
      .catch(() => null);
    this.logger.warn(
      `YooKassa reports imported payment ${tx.paymentId} (from ${importedFrom}) paid after the import — ` +
        'recorded COMPLETED, not delivered; handed to an operator',
    );
    this.systemEvents.warn(
      EVENT_TYPES.PAYMENT_AMOUNT_MISMATCH,
      'PAYMENT',
      // Operator-facing detail lives in the metadata, not the message: an
      // event type can be bound to a customer email template, whose subject
      // is the message itself.
      `Перенесённый платёж оплачен, выдачи не было: ${tx.purchaseType}`,
      {
        userId: tx.userId,
        ...(customer?.telegramId === null || customer?.telegramId === undefined
          ? {}
          : { telegramId: customer.telegramId.toString() }),
        paymentId: tx.paymentId,
        ...planNamesFromTransactionSnapshot(tx.planSnapshot),
        gatewayType: tx.gatewayType,
        amount: tx.amount.toString(),
        currency: tx.currency,
        purchaseType: tx.purchaseType,
        providerStatus: 'succeeded',
        importedFrom,
        needsManualReview: true,
      },
    );
  }
}

/** A stale PENDING row as the sweep reads it. */
interface StalePendingRow {
  readonly id: string;
  readonly paymentId: string;
  readonly userId: string;
  readonly purchaseType: string;
  readonly gatewayType: PaymentGatewayType;
  readonly gatewayId: string | null;
  readonly gatewayData: Prisma.JsonValue | null;
  readonly planSnapshot: Prisma.JsonValue;
  readonly amount: { toString(): string };
  readonly currency: string;
  readonly createdAt: Date;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** The provider's last word on a row, as the reconcilers stamp it. */
function readProviderStatus(gatewayData: Prisma.JsonValue | null): string | null {
  const value = asRecord(gatewayData)?.['providerStatus'];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Has reconciliation handed this row to an operator? Written as
 * `paymentNeedsManualReview` on `gatewayData` when a provider reported money
 * received against the wrong amount — see
 * `PaymentReconciliationService.flagAmountMismatchForReview`. Strict `=== true`
 * so a truthy leftover string can never suppress an ordinary expiry.
 */
function needsManualReview(gatewayData: Prisma.JsonValue | null): boolean {
  return asRecord(gatewayData)?.['paymentNeedsManualReview'] === true;
}