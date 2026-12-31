import { assertOffers60, hasOffer60 } from '../../extensions/checkout60';
import { assertGatewayAmount, gatewayPolicy } from '../utils/gateway-checkout-policy.util';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  Currency,
  PaymentGatewayType,
  Prisma,
  PurchaseChannel,
  PurchaseType,
  Transaction,
  TransactionStatus,
} from '@prisma/client';

import { PrismaService } from '../../../common/prisma/prisma.service';
import { ProfileSyncQueueService } from '../../profile-sync/profile-sync-queue.service';
import type { CabinetView } from '../../reiwa-peers/cabinet-capabilities';
import { AccessModeGuard } from '../../settings/services/access-mode-guard.service';
import { SettingsService } from '../../settings/services/settings.service';
import { SubscriptionRenewalService } from '../../subscriptions/services/subscription-renewal.service';
import { PricedRenewalInterface } from '../../subscriptions/interfaces/subscription-renewal.interface';
import { SystemEventsService } from '../../../common/services/system-events.service';
import {
  COMBINED_RENEWAL_PLAN_NAMES_KEY,
  combinedRenewalPlanNames,
} from '../../../common/utils/plan-snapshot.util';
import { announceCheckoutCreated } from '../utils/checkout-created-event.util';
import { InternalPaymentCheckoutInterface } from '../interfaces/internal-payment-checkout.interface';
import { readShownDelay } from '../utils/antilopay-delay-policy.util';
import type { AntilopayDelay } from '../utils/antilopay-recurrent.util';
import { isAutopayApproved } from '../utils/gateway-autopay.util';
import { isGatewayConfigured, readGatewaySettings } from '../utils/payment-gateway-settings.util';
import { buildRenewalCheckoutFingerprint, fingerprint } from '../utils/checkout-fingerprint.util';
import { assertPurchaserNotBlocked } from '../utils/blocked-purchaser.util';
import {
  autopayNotAvailable,
  PROVIDER_SUBSCRIPTION_GATEWAY_TYPES,
  PROVIDER_SUBSCRIPTION_SNAPSHOT_KEY,
  ProviderSubscriptionTerms,
  renewsOntoAnotherPlan,
  resolveProviderSubscriptionTerms,
} from '../utils/provider-subscription-terms.util';
import { describeRenewal, readPayerLocale } from '../utils/payer-facing-text.util';
import { PaymentProviderExecutionService } from './payment-provider-execution.service';
import { ProviderSubscriptionService } from './provider-subscription.service';
import {
  claimForImmediateFulfillment,
  enqueueSyncJobsDeferringFailure,
  releaseFulfillmentClaim,
} from './payment-fulfillment-claim.util';
import { PaymentSubscriptionMutationService } from './payment-subscription-mutation.service';
import { SavedPaymentMethodService } from './saved-payment-method.service';
import { PaymentReconciliationService } from './payment-reconciliation.service';

const PROVIDER_CREATION_CLAIM_PREFIX = '__RENEWAL_PROVIDER_CREATE__:';

export interface RenewalCheckoutInput {
  readonly userId?: string;
  readonly telegramId?: string;
  readonly subscriptionIds: readonly string[];
  readonly gatewayType: PaymentGatewayType;
  readonly channel?: PurchaseChannel;
  readonly successUrl?: string | null;
  readonly failUrl?: string | null;
  /** Optional per-subscription chosen renewal duration (days). */
  readonly durations?: ReadonlyMap<string, number>;
  /** Optional per-subscription chosen plan id (for plan-less subscriptions). */
  readonly plans?: ReadonlyMap<string, string>;
  /** Optional client idempotency key for request-level dedup (T-007). */
  readonly idempotencyKey?: string;
  /** Contract version the client composed against (defaults to 1). */
  readonly contractVersion?: number;
  /** Quote confirmed by the client on the review screen. Both fields must be
   * present together; legacy internal callers may omit both. */
  readonly expectedAmount?: string;
  readonly expectedCurrency?: Currency;
  /** Local SavedPaymentMethod.id for off-session YooKassa charge. */
  readonly savedPaymentMethodId?: string;
  /** Per-request YooKassa bind-card intent (interactive only). */
  readonly savePaymentMethod?: boolean;
  /** Explicit consent to save method for autopay. */
  readonly savePaymentMethodConsent?: boolean;
  /** Antilopay: CARD or SBP, the payer's choice for the provider subscription. */
  readonly autopayMethod?: 'CARD' | 'SBP';
  /**
   * The delay of the first charge the payer was shown (Antilopay SBP), and the
   * cabinet that showed it. The checkout is made with exactly that delay, or
   * refused (`DELAY_CHANGED`): see `ProviderSubscriptionService.settleAntilopayDelay`.
   */
  readonly autopayDelayCount?: number;
  readonly autopayDelayUnit?: 'DAY' | 'WEEK' | 'MONTH' | 'QUARTER' | 'YEAR';
  readonly audience?: CabinetView;
}

/**
 * Creates a single combined provider checkout that renews several
 * subscriptions at once. Each renewal becomes a {@link Prisma.TransactionItem}
 * line on one PENDING Transaction whose `amount` is the summed total; the
 * existing reconciliation + fulfillment pipeline then renews every item
 * atomically once the provider confirms payment.
 */
@Injectable()
export class PaymentsRenewalCheckoutService {
  public constructor(
    private readonly prismaService: PrismaService,
    private readonly subscriptionRenewalService: SubscriptionRenewalService,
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

  public async renewalCheckout(
    input: RenewalCheckoutInput,
    origin: 'interactive' | 'scheduled' = 'interactive',
  ): Promise<InternalPaymentCheckoutInterface> {
    // BEFORE the keyed replay below, not after it. A replay hands back a
    // checkout URL that already exists, so a check placed further down would
    // let a blocked customer re-fetch a live payment link. This is the one
    // gate here that is about safety rather than about pricing, and the
    // replay path is explicitly not independent of that.
    await assertPurchaserNotBlocked(this.prismaService, {
      userId: input.userId,
      telegramId: input.telegramId,
    });

    const channel = input.channel ?? PurchaseChannel.WEB;

    const idempotencyKey =
      typeof input.idempotencyKey === 'string' && input.idempotencyKey.length > 0
        ? input.idempotencyKey
        : null;
    const resolvedUserId =
      idempotencyKey !== null ? await resolveRenewalUserId(this.prismaService, input) : null;
    const requestFingerprint =
      idempotencyKey !== null && resolvedUserId !== null
        ? buildRenewalRequestFingerprint({ input, userId: resolvedUserId, channel })
        : null;

    if (idempotencyKey !== null && resolvedUserId !== null && requestFingerprint !== null) {
      const existing = await this.findByIdempotencyKey(resolvedUserId, idempotencyKey);
      if (existing !== null) {
        const persistedRequestFingerprint = readRenewalRequestFingerprint(existing.planSnapshot);
        if (
          persistedRequestFingerprint === null ||
          persistedRequestFingerprint !== requestFingerprint
        ) {
          throw new ConflictException({
            code: 'IDEMPOTENCY_KEY_CONFLICT',
            message: 'Idempotency key was already used for a different renewal request',
          });
        }
        await this.assertPersistedRenewalPolicy(existing, resolvedUserId, input.subscriptionIds);
        const replay = this.replayOrConflict(existing, {
          checkoutFingerprint: existing.checkoutFingerprint,
          requestFingerprint,
        });
        this.assertExpectedQuote(input, replay.amount, replay.currency);
        if (replay.transactionStatus === TransactionStatus.PENDING && replay.checkoutUrl === null) {
          throw new ServiceUnavailableException({
            code: 'PROVIDER_CHECKOUT_CREATION_UNRESOLVED',
            message: 'Provider checkout creation is unresolved; awaiting reconciliation',
          });
        }
        return replay;
      }
    }

    // Persisted keyed replay remains independent of mutable catalog pricing and
    // gateway configuration, but it is never independent of source safety:
    // trial/disabled subscriptions and trial targets are re-checked above.
    // A new checkout still passes the purchase gate before any side effect.
    const policy = await this.settingsService.getInternalPlatformPolicy();
    const rejection = this.accessModeGuard.evaluate({
      gate: 'purchase.renewal',
      mode: policy.accessMode,
    });
    if (rejection !== null) {
      throw rejection.status === 503
        ? new ServiceUnavailableException({ code: rejection.code, message: rejection.message })
        : new ForbiddenException({ code: rejection.code, message: rejection.message });
    }

    const gateway = await this.prismaService.paymentGateway.findUnique({
      where: { type: input.gatewayType },
    });
    if (gateway === null || !gateway.isActive) {
      throw new BadRequestException('PAYMENT_GATEWAY_NOT_ACTIVE');
    }
    if (!isGatewayConfigured(gateway.type, gateway.settings)) {
      throw new BadRequestException('PAYMENT_GATEWAY_NOT_CONFIGURED');
    }
    if (gateway.type === PaymentGatewayType.TELEGRAM_STARS && channel === PurchaseChannel.WEB) {
      throw new BadRequestException('PAYMENT_GATEWAY_CHANNEL_UNSUPPORTED');
    }

    const priced = await this.subscriptionRenewalService.priceRenewalItems({
      identity: { userId: input.userId, telegramId: input.telegramId },
      subscriptionIds: input.subscriptionIds,
      gatewayType: input.gatewayType,
      channel,
      durations: input.durations,
      plans: input.plans,
      ...(origin === 'scheduled' && { suppressExtensionOffers: true }),
    });
    if (priced.items.some(hasOffer60) && (input.savePaymentMethodConsent || input.savedPaymentMethodId || input.savePaymentMethod)) {
      throw autopayNotAvailable('ITEMS');
    }
    // Antilopay SBP: the delay of the first charge, when the payer was shown one
    // and the panel still gives it (`DELAY_CHANGED` otherwise). A delay named on
    // anything but an Antilopay sign-up was shown by nobody the panel knows.
    const shownDelay = readShownDelay(input);
    let delay: AntilopayDelay | null = null;
    if (shownDelay.kind !== 'NONE') {
      if (input.savePaymentMethodConsent !== true || gateway.type !== PaymentGatewayType.ANTILOPAY) {
        throw autopayNotAvailable('DELAY_CHANGED');
      }
      delay = await this.providerSubscriptionService.settleAntilopayDelay({
        userId: priced.userId,
        settings: readGatewaySettings(gateway.settings),
        method: input.autopayMethod,
        audience: input.audience,
        shown: shownDelay,
      });
    }
    const providerSubscriptionTerms = resolveRenewalProviderSubscription(input, gateway, priced, delay);
    if (providerSubscriptionTerms !== null) {
      await this.assertRenewsCurrentPlan(providerSubscriptionTerms);
      await this.providerSubscriptionService.assertNoLiveSubscriptionFor(
        providerSubscriptionTerms.subscriptionId,
      );
    }

    // ── Request-level idempotency (T-007) ─────────────────────────────────
    // The canonical fingerprint covers the full renewal composition (each
    // line's plan/duration/term), NOT the total amount. A keyed request that
    // matches an existing draft replays it; the same key with a different
    // composition is an IDEMPOTENCY_KEY_CONFLICT. Keyless (legacy) requests
    // keep the heuristic amount+subscription-set draft reuse below.
    // Request-level key is resolved before pricing so a persisted keyed draft
    // can replay without consulting mutable catalog/gateway state.
    const checkoutFingerprint = buildRenewalCheckoutFingerprint({
      contractVersion: input.contractVersion ?? 1,
      userId: priced.userId,
      gatewayType: input.gatewayType,
      channel,
      currency: priced.currency,
      savedPaymentMethodId: input.savedPaymentMethodId ?? null,
      providerSubscription: providerSubscriptionTerms !== null,
      providerSubscriptionMethod: providerSubscriptionTerms?.method ?? null,
      providerSubscriptionDelay:
        providerSubscriptionTerms?.delay === undefined
          ? null
          : `${providerSubscriptionTerms.delay.count}:${providerSubscriptionTerms.delay.unit}`,
      lines: priced.items.map((item) => ({
        subscriptionId: item.subscriptionId,
        planId: item.planId,
        durationDays: item.durationDays,
        termId: null,
      })),
    });
    const existing =
      idempotencyKey !== null
        ? await this.findByIdempotencyKey(priced.userId, idempotencyKey)
        : null;
    if (existing !== null) {
      await this.assertPersistedRenewalPolicy(existing, priced.userId, input.subscriptionIds);
      const replay = this.replayOrConflict(existing, {
        checkoutFingerprint,
        requestFingerprint,
      });
      this.assertExpectedQuote(input, replay.amount, replay.currency);
      if (replay.transactionStatus === TransactionStatus.PENDING && replay.checkoutUrl === null) {
        throw new ServiceUnavailableException({
          code: 'PROVIDER_CHECKOUT_CREATION_UNRESOLVED',
          message: 'Provider checkout creation is unresolved; awaiting reconciliation',
        });
      }
      return replay;
    }

    assertGatewayAmount(gatewayPolicy(gateway.settings).limits, priced.total, priced.currency);
    this.assertExpectedQuote(input, priced.total, priced.currency);

    const draft =
      (await this.findExistingPendingDraft(
        priced,
        input.gatewayType,
        channel,
        checkoutFingerprint,
      )) ??
      (await this.createCombinedDraft(
        priced,
        input.gatewayType,
        channel,
        idempotencyKey,
        checkoutFingerprint,
        requestFingerprint,
        providerSubscriptionTerms,
      ));
    // A concurrent keyed request won the unique race — replay its draft.
    if ('replay' in draft) {
      this.assertExpectedQuote(input, draft.replay.amount, draft.replay.currency);
      if (
        draft.replay.transactionStatus === TransactionStatus.PENDING &&
        draft.replay.checkoutUrl === null
      ) {
        throw new ServiceUnavailableException({
          code: 'PROVIDER_CHECKOUT_CREATION_UNRESOLVED',
          message: 'Provider checkout creation is unresolved; awaiting reconciliation',
        });
      }
      return draft.replay;
    }
    const transaction = draft;

    // Reuse an already-created provider checkout (idempotent re-tap).
    const existingCheckoutUrl = readCheckoutUrl(transaction);
    if (existingCheckoutUrl !== null) {
      return mapCheckoutResponse({
        transaction,
        checkoutUrl: existingCheckoutUrl,
        providerMode: readProviderMode(transaction) ?? 'REDIRECT',
      });
    }

    // Zero-total renewal (e.g. a 100% discount fully covers the renewal):
    // there is no real payment to create and a provider would reject a 0
    // amount. Complete the combined-renewal draft and fulfill every item
    // directly, mirroring the zero-total path in PaymentsCheckoutService —
    // the user's subscriptions are renewed instead of a "payment failed".
    // Paid money (amount > 0) never fulfills here — only after webhook SUCCESS.
    if (Number(transaction.amount) <= 0) {
      const claimedAt = await claimForImmediateFulfillment(this.prismaService, transaction.id);
      if (claimedAt === null) {
        const current = await this.prismaService.transaction.findUnique({ where: { id: transaction.id } });
        if (current?.status === TransactionStatus.COMPLETED && current.fulfilledAt !== null) {
          return mapCheckoutResponse({ transaction: current, checkoutUrl: null, providerMode: 'NONE' });
        }
        throw new ConflictException('Zero-value renewal checkout is already being fulfilled');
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
      for (const syncJob of syncJobs) {
        await this.profileSyncQueueService.enqueue(syncJob.id);
      }
      const finalTransaction =
        (await this.prismaService.transaction.findUnique({ where: { id: transaction.id } })) ??
        completedTransaction;
      // No post-fulfilment hooks on a zero-total renewal — see the same decision
      // in PaymentsCheckoutService: no money moved, and a 0-value AdConversion
      // would burn the user's unique conversion slot.
      return mapCheckoutResponse({
        transaction: finalTransaction,
        checkoutUrl: null,
        providerMode: 'NONE',
      });
    }

    const providerClaim = `${PROVIDER_CREATION_CLAIM_PREFIX}${transaction.paymentId}`;
    const claim = await this.prismaService.transaction.updateMany({
      where: {
        id: transaction.id,
        status: TransactionStatus.PENDING,
        gatewayId: null,
        checkoutUrl: null,
      },
      data: { gatewayId: providerClaim },
    });
    if (claim.count !== 1) {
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
        // Off-session drafts can settle without checkoutUrl; replay once gatewayId is real.
        if (
          typeof current.gatewayId === 'string' &&
          current.gatewayId.length > 0 &&
          !current.gatewayId.startsWith(PROVIDER_CREATION_CLAIM_PREFIX)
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

    // «Продление: Премиум, 30 дней», or a count for several — it was
    // `RENEW x2`. Never throws (`readPayerLocale`), so it stays outside the
    // submission window below.
    const payerText = describeRenewal({
      items: priced.items,
      locale: await readPayerLocale(this.prismaService, priced.userId),
    });
    let providerCheckout: Awaited<
      ReturnType<PaymentProviderExecutionService['createCheckout']>
    >;
    let providerSubmissionStarted = false;
    try {
      const createProviderCheckout = async (
        chargedMethod: { readonly id: string; readonly providerMethodId: string } | null,
        // A saved method's charge: the deadline its lock holds for (`withActiveForCharge`).
        signal?: AbortSignal,
      ) => {
        providerSubmissionStarted = true;
        return this.paymentProviderExecutionService.createCheckout({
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
      };
      providerCheckout =
        typeof input.savedPaymentMethodId === 'string' && input.savedPaymentMethodId.length > 0
          ? await this.savedPaymentMethodService.withActiveForCharge(
              {
                userId: transaction.userId,
                savedPaymentMethodId: input.savedPaymentMethodId,
                gatewayType: input.gatewayType,
              },
              createProviderCheckout,
            )
          : await createProviderCheckout(null);
      if (
        providerCheckout === null ||
        typeof providerCheckout !== 'object' ||
        typeof providerCheckout.gatewayId !== 'string' ||
        providerCheckout.gatewayId.length === 0 ||
        // Off-session charges may complete without a hosted checkout URL.
        (typeof providerCheckout.checkoutUrl === 'string'
          ? providerCheckout.checkoutUrl.length === 0 &&
            providerCheckout.providerMode === 'REDIRECT'
          : providerCheckout.providerMode === 'REDIRECT')
      ) {
        throw new ServiceUnavailableException({
          code: 'PROVIDER_CHECKOUT_RESULT_INVALID',
          message: 'Payment provider returned an incomplete checkout result',
        });
      }
    } catch (error: unknown) {
      // Failures before provider submission are authoritative and can release
      // the attempt. Once submission starts, a timeout or malformed response
      // is ambiguous: the provider may have charged successfully. Preserve the
      // payment-id-bound claim so the same cycle cannot create attempt a2.
      if (!providerSubmissionStarted) {
        await this.failClaimedProviderCreation(transaction.id, providerClaim);
      }
      throw error;
    }

    // Persist provider ids. If YooKassa already returned succeeded (off-session
    // capture), fulfill immediately so autopay does not wait on webhook lag.
    // Webhook path remains the source of truth for PENDING / redirect / 3DS.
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
      const canceledTransaction = await this.prismaService.transaction.update({
        where: { id: transaction.id },
        data: { status: TransactionStatus.CANCELED, gatewayData: providerCheckout.gatewayData as Prisma.InputJsonValue },
      });
      await disablePermissionRevokedAutopay(
        this.savedPaymentMethodService,
        transaction.userId,
        input.gatewayType,
        providerCheckout.gatewayData,
      ).catch(() => undefined);
      return mapCheckoutResponse({ transaction: canceledTransaction, checkoutUrl: null, providerMode: providerCheckout.providerMode });
    }

    if (isProviderSucceeded(providerCheckout.providerStatus)) {
      const claimedAt = await claimForImmediateFulfillment(this.prismaService, transaction.id);
      if (claimedAt !== null) {
        const completedTransaction = await this.prismaService.transaction.findUniqueOrThrow({
          where: { id: transaction.id },
        });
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
          // Mirror reconciler: release only this claim so a webhook/retry can
          // re-provision instead of leaving paid-but-undelivered. Fenced so a
          // delayed former claimant cannot erase a newer lease.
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
        // Auto-renew charge on a saved card: money captured here, hooks owed here.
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
   * Releases a provider-create claim only when checkout fails before the
   * external submission begins. Ambiguous external outcomes remain PENDING
   * for reconciliation against the original payment id.
   */
  private async failClaimedProviderCreation(
    transactionId: string,
    providerClaim: string,
  ): Promise<void> {
    try {
      await this.prismaService.transaction.updateMany({
        where: {
          id: transactionId,
          status: TransactionStatus.PENDING,
          gatewayId: providerClaim,
        },
        data: {
          status: TransactionStatus.FAILED,
          gatewayId: null,
        },
      });
    } catch {
      // best-effort; original provider error is rethrown by caller
    }
  }

  /**
   * Persists the combined transaction + its line items in one DB
   * transaction. `subscriptionId` is intentionally left `null` (the
   * presence of items marks this as a combined renewal for fulfillment).
   */
  private async createCombinedDraft(
    priced: PricedRenewalInterface,
    gatewayType: PaymentGatewayType,
    channel: PurchaseChannel,
    idempotencyKey: string | null,
    checkoutFingerprint: string,
    requestFingerprint: string | null,
    providerSubscription: ProviderSubscriptionTerms | null = null,
  ): Promise<Transaction | { readonly replay: InternalPaymentCheckoutInterface }> {
    try {
      return await this.prismaService.$transaction(async (tx) => {
        await assertOffers60(tx, priced.userId, priced.items);
        const created = await tx.transaction.create({
          data: {
            userId: priced.userId,
            subscriptionId: null,
            status: TransactionStatus.PENDING,
            purchaseType: PurchaseType.RENEW,
            channel,
            gatewayType,
            currency: priced.currency,
            amount: new Prisma.Decimal(priced.total),
            planSnapshot: {
              combinedRenewal: true,
              snapshotVersion: 1,
              itemCount: priced.items.length,
              snapshotSource: 'RENEWAL_DRAFT',
              // The plans this invoice is for, written down once. The marker is
              // not a plan snapshot and carries no `name`, so every later card
              // about this payment — failed, expired, refunded — had nothing to
              // name it by, and «Платёж не прошёл» told an operator the amount
              // and nothing about what the customer was trying to renew.
              [COMBINED_RENEWAL_PLAN_NAMES_KEY]: combinedRenewalPlanNames(
                priced.items.map((item) => item.planSnapshot),
              ),
              ...(requestFingerprint === null
                ? {}
                : { renewalRequestFingerprint: requestFingerprint }),
              ...(providerSubscription === null
                ? {}
                : { [PROVIDER_SUBSCRIPTION_SNAPSHOT_KEY]: { ...providerSubscription } }),
            } as Prisma.InputJsonValue,
            deviceTypes: [],
            idempotencyKey,
            checkoutFingerprint,
          },
        });
        await tx.transactionItem.createMany({
          data: priced.items.map((item) => ({
            transactionId: created.id,
            subscriptionId: item.subscriptionId,
            planId: item.planId,
            planSnapshot: item.planSnapshot as Prisma.InputJsonValue,
            durationDays: item.durationDays,
            amount: new Prisma.Decimal(item.amount),
            currency: item.currency,
            discountPercent: item.discountPercent,
          })),
        });
        return created;
      });
    } catch (error: unknown) {
      // A concurrent keyed request created the draft first — replay the winner.
      if (
        idempotencyKey !== null &&
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const existing = await this.findByIdempotencyKey(priced.userId, idempotencyKey);
        if (existing !== null) {
          await this.assertPersistedRenewalPolicy(
            existing,
            priced.userId,
            priced.items.map((item) => item.subscriptionId),
          );
          return {
            replay: this.replayOrConflict(existing, {
              checkoutFingerprint,
              requestFingerprint,
            }),
          };
        }
      }
      throw error;
    }
  }

  private assertExpectedQuote(
    input: RenewalCheckoutInput,
    actualAmount: string,
    actualCurrency: Currency,
  ): void {
    if (input.expectedAmount === undefined && input.expectedCurrency === undefined) {
      return;
    }
    let amountMatches = false;
    try {
      amountMatches =
        input.expectedAmount !== undefined &&
        new Prisma.Decimal(input.expectedAmount).equals(new Prisma.Decimal(actualAmount));
    } catch {
      amountMatches = false;
    }
    if (!amountMatches || input.expectedCurrency !== actualCurrency) {
      throw new ConflictException({
        code: 'QUOTE_CHANGED',
        message: 'Renewal quote changed; refresh the review before paying',
        currentAmount: actualAmount,
        currentCurrency: actualCurrency,
      });
    }
  }

  private findByIdempotencyKey(
    userId: string,
    idempotencyKey: string,
  ): Promise<ExistingRenewalDraft | null> {
    return this.prismaService.transaction.findFirst({
      where: { userId, idempotencyKey },
      select: {
        paymentId: true,
        status: true,
        gatewayType: true,
        purchaseType: true,
        amount: true,
        currency: true,
        planSnapshot: true,
        gatewayData: true,
        checkoutUrl: true,
        createdAt: true,
        checkoutFingerprint: true,
        items: {
          select: { subscriptionId: true, planId: true },
        },
      },
    });
  }

  /**
   * Refuses a provider subscription on a renewal onto another plan — an
   * archived plan's replacement, a plan chosen at renewal — before anything is
   * created. See `renewsOntoAnotherPlan` for why the sweep would cancel it.
   */
  private async assertRenewsCurrentPlan(terms: ProviderSubscriptionTerms): Promise<void> {
    if (terms.subscriptionId === null) return;
    const subscription = await this.prismaService.subscription.findUnique({
      where: { id: terms.subscriptionId },
      select: { planSnapshot: true },
    });
    if (subscription !== null && renewsOntoAnotherPlan(subscription.planSnapshot, terms.planId)) {
      throw autopayNotAvailable('PLAN_CHANGE');
    }
  }

  private async assertPersistedRenewalPolicy(
    existing: ExistingRenewalDraft,
    userId: string,
    requestedSubscriptionIds: readonly string[],
  ): Promise<void> {
    const persistedItems = existing.items ?? [];
    await this.subscriptionRenewalService.assertRenewalPolicy({
      identity: { userId },
      subscriptionIds:
        persistedItems.length > 0
          ? persistedItems.map((item) => item.subscriptionId)
          : requestedSubscriptionIds,
      targetPlanIds: persistedItems.map((item) => item.planId),
    });
  }

  /** Same composition → replay the existing draft; different → conflict. */
  private replayOrConflict(
    existing: ExistingRenewalDraft,
    input: {
      readonly checkoutFingerprint: string | null;
      readonly requestFingerprint: string | null;
    },
  ): InternalPaymentCheckoutInterface {
    const persistedRequestFingerprint = readRenewalRequestFingerprint(existing.planSnapshot);
    const requestMatches =
      input.requestFingerprint !== null && persistedRequestFingerprint === input.requestFingerprint;
    const checkoutMatches =
      input.checkoutFingerprint !== null &&
      existing.checkoutFingerprint === input.checkoutFingerprint;
    if (!requestMatches && !checkoutMatches) {
      throw new ConflictException({
        code: 'IDEMPOTENCY_KEY_CONFLICT',
        message: 'Idempotency key was already used for a different renewal composition',
      });
    }
    const checkoutUrl = existing.checkoutUrl ?? readCheckoutUrlFromData(existing.gatewayData);
    return {
      paymentId: existing.paymentId,
      transactionStatus: existing.status,
      gatewayType: existing.gatewayType,
      purchaseType: existing.purchaseType,
      amount: existing.amount.toString(),
      currency: existing.currency,
      checkoutUrl,
      providerMode: checkoutUrl !== null ? 'REDIRECT' : 'NONE',
      createdAt: existing.createdAt.toISOString(),
    };
  }

  /**
   * Finds a reusable PENDING combined draft for the same full persisted
   * checkout composition. Amount + subscription set remain cheap candidate
   * filters, but the canonical fingerprint is the authoritative match.
   */
  private async findExistingPendingDraft(
    priced: PricedRenewalInterface,
    gatewayType: PaymentGatewayType,
    channel: PurchaseChannel,
    checkoutFingerprint: string,
  ): Promise<Transaction | null> {
    const wanted = new Map(priced.items.map(item => [item.subscriptionId, item.amount]));
    const candidates = await this.prismaService.transaction.findMany({
      where: {
        userId: priced.userId,
        status: TransactionStatus.PENDING,
        purchaseType: PurchaseType.RENEW,
        gatewayType,
        channel,
        currency: priced.currency,
        amount: new Prisma.Decimal(priced.total),
        subscriptionId: null,
      },
      include: { items: { select: { subscriptionId: true, amount: true } } },
      orderBy: { createdAt: 'desc' },
      take: 10,
    });
    for (const candidate of candidates) {
      if (candidate.checkoutFingerprint !== checkoutFingerprint) {
        continue;
      }
      if (candidate.items.length !== wanted.size) {
        continue;
      }
      // Equal totals do not guarantee the same distribution of discounts
      // between subscriptions. Refunds and receipts use the individual lines.
      if (new Set(candidate.items.map(item => item.subscriptionId)).size === wanted.size &&
        candidate.items.every(item => wanted.has(item.subscriptionId) && (wanted.size === 1 ||
          (item.amount != null && new Prisma.Decimal(item.amount).eq(wanted.get(item.subscriptionId)!))))) {
        const { items: _items, ...transaction } = candidate;
        return transaction as Transaction;
      }
    }
    return null;
  }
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

interface ExistingRenewalDraft {
  readonly paymentId: string;
  readonly status: TransactionStatus;
  readonly gatewayType: PaymentGatewayType;
  readonly purchaseType: PurchaseType;
  readonly amount: Prisma.Decimal;
  readonly currency: Currency;
  readonly planSnapshot: Prisma.JsonValue;
  readonly gatewayData: Prisma.JsonValue;
  readonly checkoutUrl: string | null;
  readonly createdAt: Date;
  readonly checkoutFingerprint: string | null;
  readonly items?: readonly {
    readonly subscriptionId: string;
    readonly planId: string;
  }[];
}

/**
 * Whether this renewal is a provider subscription, and on what terms. One line
 * only: the provider repeats one sum for one period.
 */
function resolveRenewalProviderSubscription(
  input: RenewalCheckoutInput,
  gateway: { readonly type: PaymentGatewayType; readonly settings: Prisma.JsonValue },
  priced: PricedRenewalInterface,
  delay: AntilopayDelay | null,
): ProviderSubscriptionTerms | null {
  if (input.savePaymentMethodConsent !== true || !PROVIDER_SUBSCRIPTION_GATEWAY_TYPES.has(gateway.type)) {
    return null;
  }
  if (!isAutopayApproved(gateway.type, readGatewaySettings(gateway.settings), input.autopayMethod)) {
    throw autopayNotAvailable('NOT_APPROVED');
  }
  const [item] = priced.items;
  if (priced.items.length !== 1 || item === undefined) {
    throw autopayNotAvailable('ITEMS');
  }
  const resolved = resolveProviderSubscriptionTerms({
    gatewayType: gateway.type,
    currency: priced.currency,
    amount: priced.total,
    durationDays: item.durationDays,
    discountSource: item.discountSource,
    planId: item.planId,
    subscriptionId: item.subscriptionId,
    method: input.autopayMethod,
    delay,
  });
  if ('refusal' in resolved) {
    throw autopayNotAvailable(resolved.refusal);
  }
  return resolved.terms;
}

function buildRenewalRequestFingerprint(input: {
  readonly input: RenewalCheckoutInput;
  readonly userId: string;
  readonly channel: PurchaseChannel;
}): string {
  return fingerprint({
    kind: 'RENEWAL_REQUEST',
    contractVersion: input.input.contractVersion ?? 1,
    userId: input.userId,
    gatewayType: input.input.gatewayType,
    channel: input.channel,
    savedPaymentMethodId: input.input.savedPaymentMethodId ?? null,
    // Hashed only when it can change what is created, so every other request
    // keeps the fingerprint its persisted drafts were stored under.
    ...(input.input.savePaymentMethodConsent === true &&
    PROVIDER_SUBSCRIPTION_GATEWAY_TYPES.has(input.input.gatewayType)
      ? { providerSubscription: true, ...(input.input.autopayMethod === undefined ? {} : { autopayMethod: input.input.autopayMethod }) }
      : {}),
    subscriptionIds: [...new Set(input.input.subscriptionIds)].sort(),
    durations: [...(input.input.durations?.entries() ?? [])]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([subscriptionId, days]) => ({ subscriptionId, days })),
    plans: [...(input.input.plans?.entries() ?? [])]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([subscriptionId, planId]) => ({ subscriptionId, planId })),
    // Always empty since renewal add-ons were deleted (24.09.2026), and still
    // hashed: a draft persisted before that keeps the fingerprint it was
    // stored under, so its keyed replay still finds it.
    addOns: [],
  });
}

function readRenewalRequestFingerprint(snapshot: Prisma.JsonValue): string | null {
  if (typeof snapshot !== 'object' || snapshot === null || Array.isArray(snapshot)) return null;
  const value = (snapshot as Record<string, unknown>)['renewalRequestFingerprint'];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function readCheckoutUrlFromData(gatewayData: Prisma.JsonValue): string | null {
  const record =
    typeof gatewayData === 'object' && gatewayData !== null && !Array.isArray(gatewayData)
      ? (gatewayData as Record<string, unknown>)
      : {};
  const value = record['checkoutUrl'];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function readGatewayRecord(transaction: Transaction): Record<string, unknown> {
  const value = transaction.gatewayData;
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readCheckoutUrl(transaction: Transaction): string | null {
  if (typeof transaction.checkoutUrl === 'string' && transaction.checkoutUrl.length > 0) {
    return transaction.checkoutUrl;
  }
  const value = readGatewayRecord(transaction)['checkoutUrl'];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function readProviderMode(transaction: Transaction): string | null {
  const value = readGatewayRecord(transaction)['providerMode'];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

async function resolveRenewalUserId(
  prisma: PrismaService,
  input: RenewalCheckoutInput,
): Promise<string> {
  const suppliedUserId =
    typeof input.userId === 'string' && input.userId.length > 0 ? input.userId : null;
  if (typeof input.telegramId === 'string' && input.telegramId.length > 0) {
    const user = await prisma.user.findUnique({
      where: { telegramId: BigInt(input.telegramId) },
      select: { id: true },
    });
    if (user !== null && (suppliedUserId === null || user.id === suppliedUserId)) return user.id;
    if (suppliedUserId !== null) {
      throw new BadRequestException('userId and telegramId refer to different users');
    }
    if (user !== null) return user.id;
  }
  if (suppliedUserId !== null) return suppliedUserId;
  throw new BadRequestException('A userId or telegramId is required');
}
