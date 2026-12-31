import { gatewayPolicy } from '../utils/gateway-checkout-policy.util';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  PaymentGatewayType,
  PointsLedgerSource,
  Prisma,
  PurchaseChannel,
  PurchaseType,
  SubscriptionStatus,
  SyncAction,
  SyncJobStatus,
  Transaction,
  TransactionStatus,
} from '@prisma/client';

import { PrismaService } from '../../../common/prisma/prisma.service';
import { SystemEventsService } from '../../../common/services/system-events.service';
import { announceCheckoutCreated } from '../utils/checkout-created-event.util';
import { PROFILE_SYNC_MAX_ATTEMPTS } from '../../profile-sync/profile-sync.constants';
import { ProfileSyncQueueService } from '../../profile-sync/profile-sync-queue.service';
import type { CabinetView } from '../../reiwa-peers/cabinet-capabilities';
import { AccessModeGate, AccessModeGuard } from '../../settings/services/access-mode-guard.service';
import { assertPurchaserNotBlocked } from '../utils/blocked-purchaser.util';
import { SettingsService } from '../../settings/services/settings.service';
import { InternalPaymentCheckoutDto } from '../dto/internal-payment-checkout.dto';
import {
  InternalPaymentCheckoutInterface,
  InternalPaymentStatusInterface,
  SubscriptionProvisioningFailureCode,
  SubscriptionProvisioningStatus,
} from '../interfaces/internal-payment-checkout.interface';
import { readShownDelay } from '../utils/antilopay-delay-policy.util';
import type { AntilopayDelay } from '../utils/antilopay-recurrent.util';
import { isAutopayApproved } from '../utils/gateway-autopay.util';
import { isGatewayConfigured, readGatewaySettings } from '../utils/payment-gateway-settings.util';
import { normalizePaymentProviderError } from '../utils/payment-provider-error.util';
import {
  autopayNotAvailable,
  PROVIDER_SUBSCRIPTION_GATEWAY_TYPES,
  readProviderSubscriptionTerms,
} from '../utils/provider-subscription-terms.util';
import {
  describePlanPurchase,
  type PayerFacingText,
  type PayerLocale,
  readPayerLocale,
} from '../utils/payer-facing-text.util';
import { PaymentProviderExecutionService } from './payment-provider-execution.service';
import { ProviderSubscriptionService } from './provider-subscription.service';
import {
  claimForImmediateFulfillment,
  enqueueSyncJobsDeferringFailure,
  releaseFulfillmentClaim,
} from './payment-fulfillment-claim.util';
import { PaymentSubscriptionMutationService } from './payment-subscription-mutation.service';
import { PaymentsTransactionsService } from './payments-transactions.service';
import { SavedPaymentMethodService } from './saved-payment-method.service';
import { PaymentReconciliationService } from './payment-reconciliation.service';
import { releasePaidTrialClaim } from '../../subscriptions/services/trial-claim-ledger.util';

const PROVIDER_CREATION_CLAIM_PREFIX = '__CHECKOUT_PROVIDER_CREATE__:';

/**
 * A `gatewayId` that is a placeholder rather than a real provider handle.
 *
 * While one of these is set, a create request is in flight and may already have
 * charged an off-session card. Nothing may cancel such a row on a local
 * decision — the expiry sweep refuses them for the same reason.
 */
const PROVIDER_CREATION_CLAIM_PREFIXES = [
  PROVIDER_CREATION_CLAIM_PREFIX,
  '__RENEWAL_PROVIDER_CREATE__:',
  'claim:',
] as const;

export function isProviderCreationClaim(gatewayId: string): boolean {
  return PROVIDER_CREATION_CLAIM_PREFIXES.some((prefix) => gatewayId.startsWith(prefix));
}

@Injectable()
export class PaymentsCheckoutService {
  private readonly logger = new Logger(PaymentsCheckoutService.name);

  public constructor(
    private readonly prismaService: PrismaService,
    private readonly paymentsTransactionsService: PaymentsTransactionsService,
    private readonly paymentProviderExecutionService: PaymentProviderExecutionService,
    private readonly paymentSubscriptionMutationService: PaymentSubscriptionMutationService,
    private readonly profileSyncQueueService: ProfileSyncQueueService,
    private readonly settingsService: SettingsService,
    private readonly accessModeGuard: AccessModeGuard,
    private readonly savedPaymentMethodService: SavedPaymentMethodService,
    private readonly paymentReconciliationService: PaymentReconciliationService,
    private readonly providerSubscriptionService: ProviderSubscriptionService,
    private readonly systemEvents: SystemEventsService,
  ) {}

  /**
   * Resolves the canonical `reiwa_id` from either `userId` (reiwa_id) or
   * `telegramId`. Mirrors the subscription-quote resolver so the
   * checkout path accepts the same identity inputs.
   */
  private async resolveUserId(input: {
    readonly userId?: string;
    readonly telegramId?: string;
  }): Promise<string> {
    if (typeof input.userId === 'string' && input.userId.length > 0) {
      return input.userId;
    }
    if (typeof input.telegramId === 'string' && input.telegramId.length > 0) {
      const user = await this.prismaService.user.findUnique({
        where: { telegramId: BigInt(input.telegramId) },
        select: { id: true },
      });
      if (user === null) {
        throw new NotFoundException('User not found');
      }
      return user.id;
    }
    throw new BadRequestException('A userId or telegramId is required');
  }

  /**
   * `audience` is the cabinet asking, from the headers of this very request
   * (`ReiwaPeerRegistry.viewOfRequest`): the delay of an SBP sign-up is given
   * only to one that can show it. Absent for a caller that is not a cabinet.
   */
  public async checkout(
    input: InternalPaymentCheckoutDto,
    audience?: CabinetView,
  ): Promise<InternalPaymentCheckoutInterface> {
    // Two-layer enforcement (Property 2): the reiwa edge runs the same
    // gate, but a direct internal API call would otherwise bypass the
    // platform access mode. Renewal is intentionally NOT gated here —
    // it flows through `PaymentsRenewalCheckoutService` and uses the
    // `purchase.renewal` gate (open under PURCHASE_BLOCKED).
    const policy = await this.settingsService.getInternalPlatformPolicy();
    const gate = mapPurchaseTypeToAccessGate(input.purchaseType);
    const rejection = this.accessModeGuard.evaluate({
      gate,
      mode: policy.accessMode,
    });
    if (rejection !== null) {
      throw rejection.status === 503
        ? new ServiceUnavailableException({ code: rejection.code, message: rejection.message })
        : new ForbiddenException({ code: rejection.code, message: rejection.message });
    }

    const userId = await this.resolveUserId(input);
    // Second layer, exactly like the access-mode gate above: the session
    // refusal already keeps a blocked person off the checkout screen, and
    // this keeps them off the endpoint behind it.
    await assertPurchaserNotBlocked(this.prismaService, { userId });
    const gateway = await this.prismaService.paymentGateway.findUnique({
      where: { type: input.gatewayType },
    });
    if (gateway === null || !gateway.isActive) {
      throw new BadRequestException('PAYMENT_GATEWAY_NOT_ACTIVE');
    }
    if (!isGatewayConfigured(gateway.type, gateway.settings)) {
      throw new BadRequestException('PAYMENT_GATEWAY_NOT_CONFIGURED');
    }
    const channel = input.channel ?? PurchaseChannel.WEB;
    if (gateway.type === PaymentGatewayType.TELEGRAM_STARS && channel === PurchaseChannel.WEB) {
      throw new BadRequestException('PAYMENT_GATEWAY_CHANNEL_UNSUPPORTED');
    }
    // On these gateways the consent the cabinet sends for «для автоматического
    // списания» is a provider subscription, not a saved card.
    const providerSubscription =
      input.savePaymentMethodConsent === true && PROVIDER_SUBSCRIPTION_GATEWAY_TYPES.has(gateway.type);
    // On Antilopay the approval is per method, so it is asked about the method
    // the buyer chose: a switch turned off since the list loaded is refused here.
    if (
      providerSubscription &&
      !isAutopayApproved(gateway.type, readGatewaySettings(gateway.settings), input.autopayMethod)
    ) {
      throw autopayNotAvailable('NOT_APPROVED');
    }
    // Antilopay SBP: the delay of the first charge, when the payer was shown one
    // and the panel still gives it (`DELAY_CHANGED` otherwise). A delay named on
    // anything but an Antilopay sign-up was shown by nobody the panel knows.
    const shownDelay = readShownDelay(input);
    let delay: AntilopayDelay | null = null;
    if (shownDelay.kind !== 'NONE') {
      if (!providerSubscription || gateway.type !== PaymentGatewayType.ANTILOPAY) {
        throw autopayNotAvailable('DELAY_CHANGED');
      }
      delay = await this.providerSubscriptionService.settleAntilopayDelay({
        userId,
        settings: readGatewaySettings(gateway.settings),
        method: input.autopayMethod,
        audience,
        shown: shownDelay,
      });
    }
    const { limits } = gatewayPolicy(gateway.settings);
    const createdDraft = await this.paymentsTransactionsService.createCheckoutDraft(
      {
        userId,
        purchaseType: input.purchaseType,
        planId: input.planId,
        durationDays: input.durationDays,
        gatewayType: input.gatewayType,
        sourceSubscriptionId: input.subscriptionId,
        channel,
        deviceType: input.deviceType,
      },
      {
        ...(limits ? { amountLimits: limits } : {}),
        ...(!providerSubscription && (input.savedPaymentMethodId || input.savePaymentMethod || input.savePaymentMethodConsent) && { storedMethod: true }),
        providerSubscription,
        autopayMethod: input.autopayMethod,
        ...(delay === null ? {} : { delay }),
      },
    );
    const transaction = await this.prismaService.transaction.findUnique({
      where: { paymentId: createdDraft.paymentId },
    });
    if (transaction === null) {
      throw new NotFoundException('Payment transaction not found');
    }
    // Checked against the subscription the draft resolved, not the request's
    // `subscriptionId`: a renewal that leaves it out renews the customer's
    // latest subscription, and a second live provider subscription on it would
    // charge twice a period. Before the stored link is handed back, too: a
    // link made earlier can still be confirmed.
    if (providerSubscription) {
      const terms = readProviderSubscriptionTerms(transaction.planSnapshot);
      await this.providerSubscriptionService.assertNoLiveSubscriptionFor(
        terms?.subscriptionId ?? null,
        // A plan changes once per payment (a trial converts once): while another
        // sign-up changing it waits for its payer, this one would change it a
        // second time. An autopay still renewing the OLD plan is not a second
        // one: the sweep stops it once this change lands.
        transaction.purchaseType === PurchaseType.UPGRADE
          ? { pendingOtherThan: transaction.id, ...(terms === null ? {} : { planChangeTo: terms.planId }) }
          : {},
      );
    }

    const existingCheckoutUrl = readCheckoutUrl(transaction);
    if (existingCheckoutUrl !== null) {
      return mapCheckoutResponse({
        transaction,
        checkoutUrl: existingCheckoutUrl,
        providerMode: readProviderMode(transaction) ?? 'REDIRECT',
      });
    }

    // Zero-total checkout (e.g. a 100% discount / fully-covered price): there
    // is no real payment to create, and a provider would reject a 0 amount.
    // Complete the transaction and provision the subscription directly,
    // mirroring the free-add-on path — the user gets their subscription
    // without a payment step instead of a "payment failed" error.
    if (Number(transaction.amount) <= 0) {
      const claimedAt = await claimForImmediateFulfillment(this.prismaService, transaction.id);
      if (claimedAt === null) {
        const current = await this.prismaService.transaction.findUnique({ where: { id: transaction.id } });
        if (current?.status === TransactionStatus.COMPLETED && current.fulfilledAt !== null) {
          return mapCheckoutResponse({ transaction: current, checkoutUrl: null, providerMode: 'NONE' });
        }
        throw new ConflictException('Zero-value checkout is already being fulfilled');
      }
      const completedTransaction = await this.prismaService.transaction.findUniqueOrThrow({
        where: { id: transaction.id },
      });
      let syncJobs;
      try {
        ({ syncJobs } =
          await this.paymentSubscriptionMutationService.applyCompletedTransaction(
            completedTransaction,
          ));
      } catch (provisionError: unknown) {
        await releaseFulfillmentClaim(this.prismaService, transaction.id, claimedAt).catch(
          () => undefined,
        );
        throw provisionError;
      }
      // Enqueue after provision commit — never release the claim on queue errors
      // (profile-sync sweep recovers PENDING jobs; reopening would double-provision).
      for (const syncJob of syncJobs) {
        await this.profileSyncQueueService.enqueue(syncJob.id);
      }
      const finalTransaction =
        (await this.prismaService.transaction.findUnique({ where: { id: transaction.id } })) ??
        completedTransaction;
      // Deliberately NO post-fulfilment hooks here: `amount <= 0` means no money
      // changed hands. Partner commission would be 0, МойНалог would register a
      // zero-rouble income, and — worst — `AdConversion.userId` is unique, so a
      // 0-value conversion would permanently consume this user's only conversion
      // slot and hide their later real purchase from the placement's revenue.
      return mapCheckoutResponse({
        transaction: finalTransaction,
        checkoutUrl: null,
        providerMode: 'NONE',
      });
    }

    const planSnapshot = readTransactionPlanSnapshot(transaction);
    const providerClaim = `${PROVIDER_CREATION_CLAIM_PREFIX}${transaction.paymentId}`;
    const providerCreationClaim = await this.prismaService.transaction.updateMany({
      where: {
        id: transaction.id,
        status: TransactionStatus.PENDING,
        gatewayId: null,
        checkoutUrl: null,
      },
      data: { gatewayId: providerClaim },
    });
    if (providerCreationClaim.count !== 1) {
      const current = await this.prismaService.transaction.findUnique({
        where: { id: transaction.id },
      });
      if (current !== null) {
        const checkoutUrl = readCheckoutUrl(current);
        if (checkoutUrl !== null) {
          return mapCheckoutResponse({
            transaction: current,
            checkoutUrl,
            providerMode: readProviderMode(current) ?? 'REDIRECT',
          });
        }
        if (
          current.status === TransactionStatus.COMPLETED ||
          (typeof current.gatewayId === 'string' &&
            current.gatewayId.length > 0 &&
            !current.gatewayId.startsWith(PROVIDER_CREATION_CLAIM_PREFIX))
        ) {
          return mapCheckoutResponse({
            transaction: current,
            checkoutUrl: null,
            providerMode: readProviderMode(current) ?? 'IMMEDIATE',
          });
        }
      }
      throw new ServiceUnavailableException({
        code: 'PROVIDER_CHECKOUT_CREATION_UNRESOLVED',
        message: 'Provider checkout creation is already claimed; awaiting reconciliation',
      });
    }

    // Read only now that a provider checkout is really being made (not on the
    // reuse paths above), and it never throws: see `readPayerLocale`.
    const payerText = describeCheckout({
      purchaseType: input.purchaseType,
      planSnapshot,
      locale: await readPayerLocale(this.prismaService, userId),
    });
    const createProviderCheckout = async (
      chargedMethod: { readonly id: string; readonly providerMethodId: string } | null,
      // A saved method's charge: the deadline its lock holds for (`withActiveForCharge`).
      signal?: AbortSignal,
    ) =>
      this.paymentProviderExecutionService.createCheckout({
        gateway,
        transaction,
        description: payerText.description,
        title: payerText.title,
        successUrl: input.successUrl ?? null,
        failUrl: input.failUrl ?? null,
        paymentMethodId: chargedMethod?.providerMethodId ?? null,
        savedPaymentMethodId: chargedMethod?.id ?? null,
        savePaymentMethod: input.savePaymentMethod,
        savePaymentMethodConsent: input.savePaymentMethodConsent,
        ...(signal === undefined ? {} : { signal }),
      });
    let providerCheckout: Awaited<ReturnType<PaymentProviderExecutionService['createCheckout']>>;
    try {
      providerCheckout =
        typeof input.savedPaymentMethodId === 'string' && input.savedPaymentMethodId.length > 0
          ? await this.savedPaymentMethodService.withActiveForCharge(
              {
                userId,
                savedPaymentMethodId: input.savedPaymentMethodId,
                gatewayType: input.gatewayType,
              },
              createProviderCheckout,
            )
          : await createProviderCheckout(null);
    } catch (error: unknown) {
      await this.failClaimedProviderCreation(transaction.id, providerClaim, error);
      throw error;
    }

    const updatedTransaction = await this.prismaService.transaction.update({
      where: { id: transaction.id },
      data: {
        gatewayId: providerCheckout.gatewayId,
        gatewayData: providerCheckout.gatewayData as Prisma.InputJsonValue,
        checkoutUrl: providerCheckout.checkoutUrl,
      },
    });
    await this.providerSubscriptionService.recordCheckout(updatedTransaction);

    if (isProviderCanceled(providerCheckout.providerStatus)) {
      // Terminal cancel first so a later autopay-disable failure cannot leave
      // the row stuck PENDING.
      const canceledTransaction = await this.prismaService.$transaction(async (tx) => {
        const canceled = await tx.transaction.update({
          where: { id: transaction.id },
          data: {
            status: TransactionStatus.CANCELED,
            gatewayData: providerCheckout.gatewayData as Prisma.InputJsonValue,
          },
        });
        await releasePaidTrialClaim(tx, transaction.id, 'PROVIDER_TERMINAL_CANCELED');
        return canceled;
      });
      await disablePermissionRevokedAutopay(
        this.savedPaymentMethodService,
        transaction.userId,
        input.gatewayType,
        providerCheckout.gatewayData,
      ).catch(() => undefined);
      return mapCheckoutResponse({ transaction: canceledTransaction, checkoutUrl: null, providerMode: providerCheckout.providerMode });
    }

    // Off-session YooKassa may return status=succeeded in the create response.
    // Fulfill immediately (same claim pattern as zero-total checkout); webhook
    // remains the path for PENDING / redirect / 3DS.
    if (isProviderSucceeded(providerCheckout.providerStatus)) {
      const claimedAt = await claimForImmediateFulfillment(this.prismaService, transaction.id);
      if (claimedAt !== null) {
        const completedTransaction = await this.prismaService.transaction.findUniqueOrThrow({
          where: { id: transaction.id },
        });
        // Best-effort: never block entitlement on method-upsert failures
        // (matches reconciler persistSavedPaymentMethodBestEffort).
        await persistImmediateYookassaMethod(
          this.savedPaymentMethodService,
          transaction,
          providerCheckout,
        ).catch(() => undefined);
        let syncJobs;
        try {
          ({ syncJobs } =
            await this.paymentSubscriptionMutationService.applyCompletedTransaction(
              completedTransaction,
            ));
        } catch (provisionError: unknown) {
          await releaseFulfillmentClaim(this.prismaService, transaction.id, claimedAt).catch(
            () => undefined,
          );
          throw provisionError;
        }
        // Deferred, not thrown: a Redis refusal must not skip the hooks below —
        // see `enqueueSyncJobsDeferringFailure`.
        const syncEnqueueFailure = await enqueueSyncJobsDeferringFailure(
          this.profileSyncQueueService,
          syncJobs,
        );
        const finalTransaction =
          (await this.prismaService.transaction.findUnique({ where: { id: transaction.id } })) ??
          completedTransaction;
        // Off-session charge on a saved card: the money is captured here, so the
        // post-fulfilment hooks are owed here too. No `rawPayload` — the saved
        // method was already persisted above.
        await this.paymentReconciliationService.runPostFulfillmentHooksBestEffort(finalTransaction);
        if (syncEnqueueFailure !== null) throw syncEnqueueFailure.error;
        return mapCheckoutResponse({
          transaction: finalTransaction,
          checkoutUrl: null,
          providerMode: providerCheckout.providerMode,
        });
      }
      const current = await this.prismaService.transaction.findUnique({ where: { id: transaction.id } });
      if (current?.status === TransactionStatus.COMPLETED && current.fulfilledAt !== null) {
        return mapCheckoutResponse({ transaction: current, checkoutUrl: null, providerMode: providerCheckout.providerMode });
      }
    }

    if (providerCheckout.checkoutUrl !== null && typeof input.savedPaymentMethodId === 'string' && input.savedPaymentMethodId.length > 0) {
      this.savedPaymentMethodService.notifyAutopayConfirmationRequired({ userId: transaction.userId, paymentId: transaction.paymentId, checkoutUrl: providerCheckout.checkoutUrl, planSnapshot: transaction.planSnapshot });
    }

    announceCheckoutCreated(this.systemEvents, {
      transaction: updatedTransaction,
      checkoutUrl: providerCheckout.checkoutUrl,
    });

    return mapCheckoutResponse({
      transaction: updatedTransaction,
      checkoutUrl: providerCheckout.checkoutUrl,
      providerMode: providerCheckout.providerMode,
    });
  }

  /**
   * «Выставить счёт» — the same invoice again, made from the panel, with a link
   * the operator can send to a customer who cannot get through the checkout
   * themselves.
   *
   * The panel had only a draft without a link (`POST transactions/draft`), and
   * the payable checkout existed on the internal API alone, which only the
   * cabinet and the bot can call. So support answered "pay in the cabinet".
   *
   * Everything that decides what is bought is the SOURCE payment's own: the
   * customer, the purchase type, the plan and the term (off `plan_snapshot`),
   * and the subscription a renewal or an upgrade acts on. Only the payment
   * system may be chosen, because the one that failed may be why it failed.
   * Everything after that is the ordinary checkout (`checkout`), so pricing,
   * eligibility, trial rules, blocked-purchaser refusal and delivery are exactly
   * the cabinet's — no second path to the provider.
   *
   * Refused, each for its own reason:
   *   - a payment that already went through: there is nothing to re-issue;
   *   - one on the manual-review queue: the payment system reported money
   *     against it, and a second invoice would ask for it again;
   *   - an add-on purchase: its basket (the chosen offer) is not on the row —
   *     `ADDITIONAL` drafts are built from an offer, see `AddOnPurchaseService`;
   *   - a row whose snapshot names no plan or term: a payment imported from
   *     another platform often does, and guessing one would charge for
   *     something nobody chose.
   *
   * The answer carries `checkoutUrl` — the field the admin payment interfaces
   * never had, because the panel never issued one.
   */
  public async adminCheckout(input: {
    readonly transactionId: string;
    readonly gatewayType?: PaymentGatewayType;
  }): Promise<InternalPaymentCheckoutInterface> {
    const source = await this.prismaService.transaction.findUnique({
      where: { id: input.transactionId },
    });
    if (source === null) {
      throw new NotFoundException({
        code: 'PAYMENT_CHECKOUT_SOURCE_NOT_FOUND',
        message: 'Payment not found.',
      });
    }
    if (source.status === TransactionStatus.COMPLETED) {
      throw new BadRequestException({
        code: 'PAYMENT_CHECKOUT_SOURCE_SETTLED',
        message: 'This payment already went through; there is nothing to re-issue.',
      });
    }
    if (readRecord(source.gatewayData)['paymentNeedsManualReview'] === true) {
      throw new BadRequestException({
        code: 'PAYMENT_CHECKOUT_SOURCE_NEEDS_REVIEW',
        message:
          'This payment is on the manual-review queue: the payment system reported money against it, so a second invoice must not be issued.',
      });
    }
    if (source.purchaseType === PurchaseType.ADDITIONAL) {
      throw new BadRequestException({
        code: 'PAYMENT_CHECKOUT_SOURCE_UNSUPPORTED_ADD_ON',
        message: 'An add-on purchase is built from its offer; it cannot be re-issued from a payment row.',
      });
    }
    const snapshot = readRecord(source.planSnapshot);
    const planId = readSnapshotFieldString(snapshot, 'id');
    const durationDays = readSnapshotFieldNumber(snapshot, 'selectedDurationDays');
    if (planId === null || durationDays === null) {
      throw new BadRequestException({
        code: 'PAYMENT_CHECKOUT_SOURCE_INCOMPLETE',
        message: 'This payment does not name the plan and term it was made for, so it cannot be re-issued.',
      });
    }
    const dto = Object.assign(new InternalPaymentCheckoutDto(), {
      userId: source.userId,
      purchaseType: source.purchaseType,
      planId,
      durationDays,
      gatewayType: input.gatewayType ?? source.gatewayType,
      ...(source.subscriptionId === null ? {} : { subscriptionId: source.subscriptionId }),
      // A link for a customer to open in a browser: the channel is the panel's,
      // not the one the failed attempt came from (a Telegram invoice link is
      // not something an operator can send through support).
      channel: PurchaseChannel.WEB,
    } satisfies InternalPaymentCheckoutDto);
    return this.checkout(dto);
  }


  /**
   * A checkout request can fail after the provider receives it. The local
   * draft is therefore terminal but still revivable by a late provider success;
   * its paid-trial reservation is released so that a provider error cannot
   * permanently exhaust the user's trial quota.
   */
  private async failClaimedProviderCreation(
    transactionId: string,
    providerClaim: string,
    error: unknown,
  ): Promise<void> {
    try {
      await this.prismaService.$transaction(async (tx) => {
        const failed = await tx.transaction.updateMany({
          where: {
            id: transactionId,
            status: TransactionStatus.PENDING,
            gatewayId: providerClaim,
          },
          data: {
            status: TransactionStatus.FAILED,
            gatewayId: null,
            gatewayData: {
              failureReason: normalizePaymentProviderError(error),
              providerCreateFailedAt: new Date().toISOString(),
            } as Prisma.InputJsonValue,
          },
        });
        if (failed.count === 1) {
          await releasePaidTrialClaim(tx, transactionId, 'PROVIDER_CHECKOUT_CREATION_FAILED');
        }
      });
    } catch {
      // Preserve the original provider error; reconciliation can still resolve
      // an ambiguous external outcome through the transaction payment id.
    }
  }

  /**
   * Abandons a pending checkout the buyer started and no longer wants.
   *
   * The escape hatch for the trial quota. A paid-trial draft holds a RESERVED
   * claim, and the quota counter treats RESERVED as spent, so an abandoned
   * attempt hides the trial plan from its own owner until the expiry sweep
   * catches up (up to 30 minutes). This lets the buyer — or an operator acting
   * for them — clear it at once instead of waiting or filing a ticket.
   *
   * Only PENDING rows of the calling user are touched, and the guard is in the
   * `updateMany` predicate, so a webhook that completes the payment between the
   * read and the write always wins. A late provider SUCCESS still fulfils:
   * reconciliation revives the transaction and `consumePaidTrialClaim` revives
   * the released claim with it, so cancelling here can never cost a buyer a
   * subscription they paid for.
   */
  public async abandonPendingCheckout(input: {
    readonly paymentId: string;
    readonly userId?: string;
    readonly telegramId?: string;
  }): Promise<{ readonly abandoned: boolean; readonly status: TransactionStatus }> {
    // Identity is REQUIRED here, unlike the read-only status sibling this was
    // modelled on. Treating "no identity supplied" as "skip the ownership
    // check" turns a cancel-any-payment-by-id primitive loose the moment a
    // caller forgets a parameter — and callers do: reiwa derives identity from
    // the session, which is empty for some session shapes.
    const ownerId = await this.resolveUserId(input);
    const transaction = await this.prismaService.transaction.findFirst({
      where: { paymentId: input.paymentId, userId: ownerId },
    });
    if (transaction === null) {
      // Deliberately indistinguishable from "no such payment": a caller must
      // not be able to probe for other users' payment ids.
      throw new NotFoundException('Payment transaction not found');
    }
    if (transaction.gatewayId !== null && isProviderCreationClaim(transaction.gatewayId)) {
      // A provider-create placeholder means a create request is in flight and
      // may already have charged an off-session card. The expiry sweep refuses
      // these for the same reason; cancelling one locally would hide a payment
      // that is still happening.
      throw new ConflictException({
        code: 'PAYMENT_PROVIDER_CREATE_IN_FLIGHT',
        message: 'A provider request is still in flight for this payment; retry shortly.',
      });
    }
    if (transaction.status !== TransactionStatus.PENDING) {
      // Already terminal — report the real state rather than pretending to act.
      return { abandoned: false, status: transaction.status };
    }
    if (transaction.gatewayId !== null) {
      // A real provider handle means an invoice exists and is still payable —
      // no gateway in this system exposes a cancel API, so we cannot kill it.
      // Freeing the quota while it lives would let one buyer stack N payable
      // trial invoices and pay them all: `consumePaidTrialClaim` revives a
      // RELEASED claim, so every one of them would fulfil.
      //
      // The buyer is not stuck: the draft stays PENDING, so quoting and the
      // catalog discount it (`findResumablePaidTrialClaim`) and they can finish
      // this very attempt. Abandoning is for the case before the gateway was
      // ever called — a closed page, a blocked redirect.
      throw new ConflictException({
        code: 'PAYMENT_ALREADY_AT_PROVIDER',
        message:
          'This checkout already exists at the payment provider; finish it or let it expire.',
      });
    }
    const outcome = await this.prismaService.$transaction(async (tx) => {
      const updated = await tx.transaction.updateMany({
        where: { id: transaction.id, status: TransactionStatus.PENDING },
        data: { status: TransactionStatus.CANCELED },
      });
      if (updated.count === 0) {
        // A webhook won the race and moved the row on. Report where it actually
        // landed: saying PENDING here would show a just-paid subscription as
        // still awaiting payment.
        const current = await tx.transaction.findUnique({
          where: { id: transaction.id },
          select: { status: true },
        });
        return { abandoned: false, status: current?.status ?? transaction.status };
      }
      await releasePaidTrialClaim(tx, transaction.id, 'ABANDONED_BY_USER');
      return { abandoned: true, status: TransactionStatus.CANCELED };
    });
    return outcome;
  }

  public async getPaymentStatus(input: {
    readonly paymentId: string;
    readonly userId?: string;
    readonly telegramId?: string;
  }): Promise<InternalPaymentStatusInterface> {
    const transaction = await this.prismaService.transaction.findUnique({
      where: { paymentId: input.paymentId },
    });
    if (transaction === null) {
      throw new NotFoundException('Payment transaction not found');
    }
    // Ownership check: resolve the caller's reiwa_id from either input
    // and verify it owns the transaction. When neither identifier is
    // supplied we skip the check (internal/admin reads).
    if (input.userId !== undefined || input.telegramId !== undefined) {
      const ownerId = await this.resolveUserId(input);
      if (transaction.userId !== ownerId) {
        throw new NotFoundException('Payment transaction not found');
      }
    }
    const gatewayData = readGatewayData(transaction);
    const rawFailureReason =
      readOptionalString(gatewayData, ['failureReason']) ??
      readOptionalString(gatewayData, ['lastError']) ??
      null;
    const failureReason =
      rawFailureReason === null ? null : normalizePaymentProviderError(rawFailureReason);
    // An SBP sign-up is delivered by its first charge (a sign-up with a delayed
    // first charge drafted before 18.10.2026, by the grant): the payer returning
    // from the bank and asking how it stands is what starts a look at the
    // subscription, which finds the charge even when its callback is late (at
    // most one look every 30 seconds, whatever the polling).
    if (transaction.status === TransactionStatus.PENDING && transaction.gatewayType === PaymentGatewayType.ANTILOPAY) {
      const terms = readProviderSubscriptionTerms(transaction.planSnapshot);
      if (terms !== null && (terms.delay !== undefined || terms.deliversOnCharge === true)) {
        void this.providerSubscriptionService.pokeDelayedSignUp(transaction).catch((error: unknown) => {
          this.logger.warn(
            `Could not queue the look at delayed sign-up ${transaction.paymentId}: ${error instanceof Error ? error.message : String(error)}`,
          );
        });
      }
    }
    const subscriptionProvisioning = await this.resolveSubscriptionProvisioning(transaction);
    return {
      paymentId: transaction.paymentId,
      cashbackPoints: await this.resolveCashbackPoints(transaction),
      // Asked of Antilopay payments only: no other gateway has a sign-up that waits for its first charge.
      autopaySignUp:
        transaction.gatewayType === PaymentGatewayType.ANTILOPAY
          ? await this.providerSubscriptionService.describeSignUpForPayer(transaction)
          : null,
      status: transaction.status,
      gatewayType: transaction.gatewayType,
      purchaseType: transaction.purchaseType,
      amount: transaction.amount.toString(),
      currency: transaction.currency,
      checkoutUrl: readOptionalString(gatewayData, ['checkoutUrl']),
      failureReason,
      subscriptionId: transaction.subscriptionId,
      subscriptionProvisioningStatus: subscriptionProvisioning.status,
      subscriptionProvisioningFailureCode: subscriptionProvisioning.failureCode,
      updatedAt: transaction.updatedAt.toISOString(),
    };
  }

  /**
   * The points this payment credited, read from the ledger row the cashback
   * hook writes keyed on the transaction. The cabinet polls this endpoint
   * right after the return from the provider, so `null` here is the ordinary
   * answer for the first poll or two — the hook runs after fulfilment — and
   * stays `null` for a payment that earned nothing.
   *
   * Only asked for a completed payment: nothing else can have earned.
   */
  private async resolveCashbackPoints(transaction: Transaction): Promise<number | null> {
    if (transaction.status !== TransactionStatus.COMPLETED) return null;
    const credited = await this.prismaService.pointsLedgerEntry.findUnique({
      where: {
        source_referenceKey: {
          source: PointsLedgerSource.CASHBACK,
          referenceKey: transaction.id,
        },
      },
      select: { delta: true },
    });
    if (credited === null || credited.delta <= 0) return null;
    return credited.delta;
  }

  private async resolveSubscriptionProvisioning(
    transaction: Transaction,
  ): Promise<SubscriptionProvisioningResult> {
    if (!isSubscriptionProvisioningPayment(transaction)) {
      return NOT_APPLICABLE_PROVISIONING;
    }
    if (transaction.subscriptionId === null) {
      return {
        status: 'FULFILLING',
        failureCode: null,
      };
    }

    const subscription = await this.prismaService.subscription.findUnique({
      where: { id: transaction.subscriptionId },
      select: {
        status: true,
        remnawaveId: true,
        configUrl: true,
        syncJobs: {
          where: {
            action: SyncAction.CREATE,
            supersededAt: null,
          },
          select: {
            status: true,
            attempts: true,
            recoveryData: true,
          },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
    });

    return mapSubscriptionProvisioningStatus(subscription);
  }
}

interface SubscriptionProvisioningResult {
  readonly status: SubscriptionProvisioningStatus;
  readonly failureCode: SubscriptionProvisioningFailureCode | null;
}

interface SubscriptionProvisioningSnapshot {
  readonly status: SubscriptionStatus;
  readonly remnawaveId: string | null;
  readonly configUrl: string | null;
  readonly syncJobs: readonly {
    readonly status: SyncJobStatus;
    readonly attempts: number;
    readonly recoveryData: unknown;
  }[];
}

const NOT_APPLICABLE_PROVISIONING: SubscriptionProvisioningResult = {
  status: 'NOT_APPLICABLE',
  failureCode: null,
};

function isSubscriptionProvisioningPayment(transaction: Transaction): boolean {
  const snapshotSource = readOptionalString(readTransactionPlanSnapshot(transaction), [
    'snapshotSource',
  ]);
  return (
    transaction.status === TransactionStatus.COMPLETED &&
    snapshotSource !== 'ADDON_PURCHASE' &&
    (transaction.purchaseType === PurchaseType.NEW ||
      transaction.purchaseType === PurchaseType.ADDITIONAL ||
      transaction.purchaseType === PurchaseType.UPGRADE)
  );
}

function mapSubscriptionProvisioningStatus(
  subscription: SubscriptionProvisioningSnapshot | null,
): SubscriptionProvisioningResult {
  if (subscription === null) {
    return {
      status: 'PROFILE_PENDING',
      failureCode: null,
    };
  }

  if (
    subscription.status !== SubscriptionStatus.DELETED &&
    isPopulatedString(subscription.remnawaveId) &&
    isPopulatedString(subscription.configUrl)
  ) {
    return {
      status: 'READY',
      failureCode: null,
    };
  }

  const latestCreateJob = subscription.syncJobs[0];
  const recoveryClassification =
    latestCreateJob === undefined
      ? null
      : readOptionalString(readRecord(latestCreateJob.recoveryData), ['classification']);
  if (
    latestCreateJob?.status === SyncJobStatus.FAILED &&
    latestCreateJob.attempts >= PROFILE_SYNC_MAX_ATTEMPTS &&
    recoveryClassification === 'TERMINAL'
  ) {
    return {
      status: 'FAILED',
      failureCode: 'PROFILE_SYNC_FAILED',
    };
  }

  return {
    status: 'PROFILE_PENDING',
    failureCode: null,
  };
}

function isPopulatedString(value: string | null): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * The payer's line for a plan checkout: the plan's name and the term bought, in
 * the payer's language — «Премиум, 30 дней». It was `NEW Премиум 30d`: the
 * purchase type and a unit only this code reads.
 */
function describeCheckout(input: {
  readonly purchaseType: PurchaseType;
  readonly planSnapshot: Record<string, unknown>;
  readonly locale: PayerLocale;
}): PayerFacingText {
  const durationDays = Number(readOptionalString(input.planSnapshot, ['selectedDurationDays']) ?? Number.NaN);
  return describePlanPurchase({
    purchaseType: input.purchaseType,
    planName: readOptionalString(input.planSnapshot, ['name']),
    durationDays: Number.isInteger(durationDays) ? durationDays : null,
    locale: input.locale,
  });
}


async function disablePermissionRevokedAutopay(
  savedPaymentMethodService: SavedPaymentMethodService,
  userId: string,
  gatewayType: PaymentGatewayType,
  gatewayData: Record<string, unknown>,
): Promise<void> {
  const details = gatewayData['cancellation_details'];
  const reason = typeof details === 'object' && details !== null ? (details as Record<string, unknown>)['reason'] : null;
  const providerMethodId = gatewayData['paymentMethodId'];
  if (gatewayType === PaymentGatewayType.YOOKASSA && typeof reason === 'string' && reason.toLowerCase().includes('permission_revoked') && typeof providerMethodId === 'string') {
    await savedPaymentMethodService.disableAutopayForProviderMethod({ userId, gatewayType, providerMethodId, reason });
  }
}

async function persistImmediateYookassaMethod(
  savedPaymentMethodService: SavedPaymentMethodService,
  transaction: Transaction,
  providerCheckout: { readonly gatewayId: string | null; readonly yookassaPaymentPayload?: unknown },
): Promise<void> {
  if (transaction.gatewayType !== PaymentGatewayType.YOOKASSA || providerCheckout.yookassaPaymentPayload === undefined) return;
  await savedPaymentMethodService.upsertFromYookassaPayment({ userId: transaction.userId, transactionId: transaction.id, gatewayId: providerCheckout.gatewayId, rawPayload: providerCheckout.yookassaPaymentPayload });
}
function isProviderSucceeded(providerStatus: string | null | undefined): boolean {
  return String(providerStatus ?? '').trim().toLowerCase() === 'succeeded';
}

function isProviderCanceled(providerStatus: string | null | undefined): boolean {
  const status = String(providerStatus ?? '').trim().toLowerCase();
  return status === 'canceled' || status === 'cancelled';
}

function mapCheckoutResponse(input: {
  readonly transaction: Transaction;
  readonly checkoutUrl: string | null;
  readonly providerMode: string;
}): InternalPaymentCheckoutInterface {
  return {
    paymentId: input.transaction.paymentId,
    transactionStatus: input.transaction.status,
    gatewayType: input.transaction.gatewayType,
    purchaseType: input.transaction.purchaseType,
    amount: input.transaction.amount.toString(),
    currency: input.transaction.currency,
    checkoutUrl: input.checkoutUrl,
    providerMode: input.providerMode,
    createdAt: input.transaction.createdAt.toISOString(),
  };
}

function readGatewayData(transaction: Transaction): Record<string, unknown> {
  return readRecord(transaction.gatewayData);
}

function readTransactionPlanSnapshot(transaction: Transaction): Record<string, unknown> {
  return readRecord(transaction.planSnapshot);
}

function readCheckoutUrl(transaction: Transaction): string | null {
  return readOptionalString(readGatewayData(transaction), ['checkoutUrl']);
}

function readProviderMode(transaction: Transaction): string | null {
  return readOptionalString(readGatewayData(transaction), ['providerMode']);
}

function readRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** A non-empty string field of a JSON snapshot (`plan_snapshot`), or null. */
function readSnapshotFieldString(snapshot: Record<string, unknown>, key: string): string | null {
  const value = snapshot[key];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/** A positive whole-number field of a JSON snapshot, or null. */
function readSnapshotFieldNumber(snapshot: Record<string, unknown>, key: string): number | null {
  const value = snapshot[key];
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

function readOptionalString(
  value: Record<string, unknown>,
  keys: readonly string[],
): string | null {
  for (const key of keys) {
    const candidate = value[key];
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate.trim();
    }
    if (typeof candidate === 'number' && Number.isFinite(candidate)) {
      return String(candidate);
    }
  }
  return null;
}
/**
 * Maps a {@link PurchaseType} onto the matching {@link AccessModeGate}.
 * RENEW lives in `PaymentsRenewalCheckoutService` and gates separately;
 * if it ever reaches `checkout()` (legacy callers) we treat it as a
 * renewal so PURCHASE_BLOCKED keeps allowing it.
 */
function mapPurchaseTypeToAccessGate(purchaseType: PurchaseType): AccessModeGate {
  switch (purchaseType) {
    case PurchaseType.UPGRADE:
      return 'purchase.upgrade';
    case PurchaseType.RENEW:
      return 'purchase.renewal';
    case PurchaseType.NEW:
    case PurchaseType.ADDITIONAL:
    default:
      return 'purchase.new';
  }
}
