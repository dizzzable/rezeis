import { assertGatewayAmount, gatewayPolicy } from '../utils/gateway-checkout-policy.util';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  AddOnLifetime,
  AddOnType,
  Currency,
  PaymentGatewayType,
  Prisma,
  PurchaseChannel,
  PurchaseType,
  SubscriptionStatus,
  SubscriptionTermStatus,
  Transaction,
  TransactionStatus,
} from '@prisma/client';

import { PrismaService } from '../../../common/prisma/prisma.service';
import { SystemEventsService } from '../../../common/services/system-events.service';
import { announceCheckoutCreated } from '../utils/checkout-created-event.util';
import { readJsonObject } from '../../../common/utils/read-json-object.util';
import {
  readAddOnRolloutFlags,
  resolveIntakeResetCapabilities,
} from '../../add-on-entitlements/add-on-rollout.config';
import { AddOnSwitchesService } from '../../add-on-entitlements/switches/add-on-switches.service';
import {
  resolveAddOnLifetimeGrant,
  type AddOnLifetimeBaseline,
} from '../../add-on-entitlements/domain/add-on-lifetime';
import { addOnQuoteMarkerFields } from '../../add-on-entitlements/domain/add-on-quote';
import {
  addOnSourceLineKey,
  addressableParts,
  addressesPart,
  describeSubscriptionParts,
  describeTargetPartRefusal,
  resolveAddOnTargetPart,
  type AddOnTargetPart,
} from '../../add-on-entitlements/domain/add-on-target-part';
import { deriveCutoverBaseline } from '../../add-on-entitlements/domain/cutover-baseline';
import { saleResetRule } from '../../add-on-entitlements/domain/reset-cycle-policy';
import {
  isBaselineExtendable,
  resolveConfiguredEntitlementBaseline,
} from '../../add-on-entitlements/services/configured-baseline.util';
import { SubscriptionTermService } from '../../add-on-entitlements/services/subscription-term.service';
import { PricingService } from '../../plans/services/pricing.service';
import { ProfileSyncQueueService } from '../../profile-sync/profile-sync-queue.service';
import { CABINET_CAPABILITY, type CabinetView } from '../../reiwa-peers/cabinet-capabilities';
import { AccessModeGuard } from '../../settings/services/access-mode-guard.service';
import { assertPurchaserNotBlocked } from '../utils/blocked-purchaser.util';
import { SettingsService } from '../../settings/services/settings.service';
import { isGatewayConfigured } from '../utils/payment-gateway-settings.util';
import { buildAddOnCheckoutFingerprint } from '../utils/checkout-fingerprint.util';
import { describeAddOn, readPayerLocale } from '../utils/payer-facing-text.util';
import {
  InternalPaymentCheckoutInterface,
} from '../interfaces/internal-payment-checkout.interface';
import { PaymentProviderExecutionService } from './payment-provider-execution.service';
import { PaymentSubscriptionMutationService } from './payment-subscription-mutation.service';

export interface AddOnCheckoutInput {
  readonly userId?: string;
  readonly telegramId?: string;
  readonly addOnId: string;
  readonly subscriptionId: string;
  readonly gatewayType: PaymentGatewayType;
  readonly channel?: PurchaseChannel;
  readonly successUrl?: string | null;
  readonly failUrl?: string | null;
  readonly contractVersion?: number;
  readonly idempotencyKey?: string;
  readonly expectedAddOnRevision?: number;
  /**
   * The part of a subscription of two parts this purchase is for — extra
   * traffic and a traffic reset only (`add-on-target-part.ts`). Absent, it is
   * inferred when one part can take the add-on and refused when both can.
   */
  readonly targetPart?: AddOnTargetPart;
  /**
   * The cabinet asking — what it can show (`ReiwaPeerRegistry.viewOfRequest`,
   * from the headers of this request). Required, with no default: a checkout
   * sells only what the same cabinet's listing offered.
   */
  readonly audience: CabinetView;
}

/** What a sale asks for, whatever pays for it: the checkout input without the gateway and its return URLs. */
export type AddOnSaleRequest = Omit<AddOnCheckoutInput, 'gatewayType' | 'successUrl' | 'failUrl'>;

/** What the sale is paid with: the method on the draft and the currency its price is read in. */
interface AddOnSaleTerms {
  readonly gatewayType: PaymentGatewayType;
  readonly currency: Currency;
}

/** A sale every guard has passed: its price, its marker, its idempotency identity. */
export interface ComposedAddOnSale {
  readonly addOn: Prisma.AddOnGetPayload<{ include: { prices: true } }>;
  readonly snapshot: ReturnType<PricingService['buildSnapshot']>;
  readonly currency: Currency;
  readonly planSnapshot: Record<string, unknown>;
  readonly checkoutFingerprint: string;
  readonly idempotencyKey: string | null;
}

/** What an operator's «Выдать доп. услугу» asks for (`grantByOperator`). */
export interface OperatorAddOnGrantInput {
  readonly subscriptionId: string;
  readonly addOnId: string;
  /** As at the cabinet's checkout: required when both parts could take it. */
  readonly targetPart?: AddOnTargetPart;
  /**
   * Required — a grant is never keyless. The panel makes one per dialog and
   * sends it again on a retry, so a double click or a lost answer grants once.
   */
  readonly idempotencyKey: string;
  /** The operator granting it: on the marker and on the entitlement's events. */
  readonly adminId: string;
  /**
   * What the subscriber's cabinet can show (`ReiwaPeerRegistry.view('web')`):
   * a «до сброса» add-on is granted only where its end can be shown, exactly
   * as it is sold only there.
   */
  readonly audience: CabinetView;
}

export interface OperatorAddOnGrantResult extends InternalPaymentCheckoutInterface {
  /** The same key was granted before: nothing new was created. */
  readonly replayed: boolean;
  /** The fulfilment has run (limits raised, Remnawave sync queued). */
  readonly fulfilled: boolean;
  readonly subscriptionId: string;
  readonly addOnId: string;
  readonly targetPart: AddOnTargetPart | null;
}

/**
 * The prefix an operator grant's idempotency key is stored under. A grant and
 * the subscriber's own cabinet share `@@unique([userId, idempotencyKey])`, so
 * the operator's keys live in a namespace of their own and can never replay —
 * or conflict with — a checkout the customer started.
 */
export const OPERATOR_GRANT_KEY_PREFIX = 'operator-grant:';

/** The operator's key: what the panel sends (a UUID), bounded and printable. */
const OPERATOR_GRANT_KEY = /^[A-Za-z0-9_-]{8,128}$/;

/** The ledger contract a grant's marker is written in (lifetime + line key). */
const OPERATOR_GRANT_CONTRACT_VERSION = 2;

type GrantRow = { readonly id: string; readonly checkoutFingerprint: string | null };

/**
 * AddOnPurchaseService
 * ────────────────────
 * Sells "extra traffic (GB)" / "extra devices" top-ups for an EXISTING
 * subscription. The flow mirrors the plan checkout but prices off the
 * `AddOnPrice` table (per gateway currency, no plan/duration), and tags
 * the resulting `Transaction` as `ADDITIONAL` with an add-on marker in
 * `planSnapshot` so the fulfillment layer
 * (`PaymentSubscriptionMutationService`) raises the target
 * subscription's limit + enqueues a Remnawave sync instead of creating a
 * fresh subscription.
 *
 * `Transaction.subscriptionId` is left `null` at draft time (the target id
 * lives in `planSnapshot`); the fulfillment step stamps both it and
 * `transaction.fulfilledAt` atomically. The reconciliation guard fulfils only
 * when `fulfilledAt === null`, giving us idempotency against webhook retries.
 */
@Injectable()
export class AddOnPurchaseService {
  /** Aligns a drifted term before its window is read: see `checkout`. */
  private readonly subscriptionTermService: SubscriptionTermService;

  public constructor(
    private readonly prismaService: PrismaService,
    private readonly pricingService: PricingService,
    private readonly paymentProviderExecutionService: PaymentProviderExecutionService,
    private readonly paymentSubscriptionMutationService: PaymentSubscriptionMutationService,
    private readonly profileSyncQueueService: ProfileSyncQueueService,
    private readonly settingsService: SettingsService,
    private readonly accessModeGuard: AccessModeGuard,
    private readonly systemEvents: SystemEventsService,
    // Exported by `AddOnEntitlementsModule`, which `PaymentsModule` imports, so
    // Nest injects the shared instance; `@Optional()` only keeps the unit
    // specs' hand-built checkouts compiling. The service holds no state.
    @Optional() subscriptionTermService?: SubscriptionTermService,
    /** The stage switches; `@Optional()` only for the specs that build this by hand. */
    @Optional() private readonly addOnSwitches?: AddOnSwitchesService,
  ) {
    this.subscriptionTermService = subscriptionTermService ?? new SubscriptionTermService();
  }

  public async checkout(input: AddOnCheckoutInput): Promise<InternalPaymentCheckoutInterface> {
    // Two-layer enforcement (Property 2): add-on purchases are gated
    // exactly like NEW/UPGRADE — closed under PURCHASE_BLOCKED and
    // RESTRICTED.
    const policy = await this.settingsService.getInternalPlatformPolicy();
    const rejection = this.accessModeGuard.evaluate({
      gate: 'purchase.addon',
      mode: policy.accessMode,
    });
    if (rejection !== null) {
      throw rejection.status === 503
        ? new ServiceUnavailableException({ code: rejection.code, message: rejection.message })
        : new ForbiddenException({ code: rejection.code, message: rejection.message });
    }

    await assertPurchaserNotBlocked(this.prismaService, {
      userId: input.userId,
      telegramId: input.telegramId,
    });

    const channel = input.channel ?? PurchaseChannel.WEB;

    // Resolve the canonical user from either the reiwa_id (web / web-first
    // users) or the Telegram id (Telegram-only flows).
    let userId: string;
    if (typeof input.userId === 'string' && input.userId.length > 0) {
      userId = input.userId;
    } else if (typeof input.telegramId === 'string' && input.telegramId.length > 0) {
      // Guard BigInt() against a non-numeric telegramId (would throw a raw 500).
      if (!/^\d+$/.test(input.telegramId)) {
        throw new NotFoundException('User not found');
      }
      const user = await this.prismaService.user.findFirst({
        where: { telegramId: BigInt(input.telegramId) },
        select: { id: true },
      });
      if (user === null) {
        throw new NotFoundException('User not found');
      }
      userId = user.id;
    } else {
      throw new NotFoundException('A userId or telegramId is required');
    }

    // ── Gateway validation ────────────────────────────────────────────────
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

    const { addOn, snapshot, currency, planSnapshot, checkoutFingerprint, idempotencyKey } =
      await this.composeSale(input, userId, channel, {
        gatewayType: gateway.type,
        currency: gateway.currency,
      });

    // Same key + same composition → the existing draft; same key + different
    // composition → IDEMPOTENCY_KEY_CONFLICT (`composeSale`).
    if (idempotencyKey !== null) {
      const existing = await this.findByIdempotencyKey(userId, idempotencyKey);
      if (existing !== null) {
        return this.replayOrConflict(existing, checkoutFingerprint);
      }
    }

    assertGatewayAmount(gatewayPolicy(gateway.settings).limits, snapshot.price, currency);
    const transaction = await this.createDraftTransaction(
      {
        userId,
        // Left null so the reconciliation guard runs fulfillment; the
        // target subscription id lives in planSnapshot and is stamped
        // onto the transaction at fulfillment time.
        subscriptionId: null,
        status: TransactionStatus.PENDING,
        purchaseType: PurchaseType.ADDITIONAL,
        channel,
        gatewayType: gateway.type,
        currency,
        amount: snapshot.price,
        planSnapshot: planSnapshot as Prisma.InputJsonValue,
        deviceTypes: [],
        idempotencyKey,
        checkoutFingerprint: idempotencyKey !== null ? checkoutFingerprint : null,
      },
      userId,
      idempotencyKey,
      checkoutFingerprint,
    );
    // A concurrent request with the same key won the race — replay its draft.
    if ('replay' in transaction) {
      return transaction.replay;
    }

    // ── Free add-on (zero amount): apply immediately, skip the provider ───
    // A 0-price add-on (e.g. an operator-granted extra) has no real payment.
    // Mark the draft COMPLETED and run the standard add-on fulfillment so the
    // subscription limit is raised right away, then return a completed result
    // with no checkout URL.
    if (Number(snapshot.price) <= 0) {
      const claim = await this.prismaService.transaction.updateMany({
        where: { id: transaction.id, status: TransactionStatus.PENDING, fulfilledAt: null },
        data: { status: TransactionStatus.COMPLETED },
      });
      if (claim.count !== 1) {
        const current = await this.prismaService.transaction.findUnique({ where: { id: transaction.id } });
        // Only a row we actually read can be replayed as completed. A vanished
        // draft (swept / rolled back) is not a fulfilled purchase, so absence
        // must refuse exactly like a live race instead of reporting success —
        // same shape the plan and renewal zero-value paths use.
        if (current !== null && current.fulfilledAt !== null) {
          return { paymentId: current.paymentId, transactionStatus: current.status, gatewayType: current.gatewayType, purchaseType: current.purchaseType, amount: current.amount.toString(), currency: current.currency, checkoutUrl: null, providerMode: 'NONE', createdAt: current.createdAt.toISOString() };
        }
        throw new ConflictException('Zero-value add-on checkout is already being fulfilled');
      }
      const completedTransaction = await this.prismaService.transaction.findUniqueOrThrow({ where: { id: transaction.id } });
      // No post-fulfilment hooks: a free add-on moves no money, so partner
      // commission and МойНалог income do not apply, and a 0-value AdConversion
      // would consume this user's unique conversion slot.
      const { syncJobs } =
        await this.paymentSubscriptionMutationService.applyCompletedTransaction(
          completedTransaction,
        );
      for (const syncJob of syncJobs) {
        await this.profileSyncQueueService.enqueue(syncJob.id);
      }
      const finalTransaction = await this.prismaService.transaction.findUnique({
        where: { id: transaction.id },
      });
      const tx = finalTransaction ?? completedTransaction;
      return {
        paymentId: tx.paymentId,
        transactionStatus: tx.status,
        gatewayType: tx.gatewayType,
        purchaseType: tx.purchaseType,
        amount: tx.amount.toString(),
        currency: tx.currency,
        checkoutUrl: null,
        providerMode: 'NONE',
        createdAt: tx.createdAt.toISOString(),
      };
    }

    // ── Provider checkout ─────────────────────────────────────────────────
    // The draft's `paymentId` is already the stable merchant reference (passed
    // to every adapter as order_id / tracking_id / metadata / Idempotence-Key),
    // so the provider call is idempotent and a late webhook can always find
    // this draft. If the provider create fails non-deterministically (timeout /
    // 5xx / network — surfaced as ServiceUnavailableException by the execution
    // layer) we CANNOT know whether the provider created the payment: stamp the
    // draft as `PROVIDER_OUTCOME_UNKNOWN` (kept, not deleted) so a keyed retry
    // replays the same draft (no second checkout) and the webhook reconciler /
    // recovery sweeper resolve the money. Deterministic config errors
    // (BadRequest) mean the draft is unusable and propagate unchanged.
    //
    // The payer's line — «Доп. опция: +50 ГБ», in their language — is read
    // before the call and never throws (`readPayerLocale`), so it cannot land
    // in that catch.
    const payerText = describeAddOn({
      name: addOn.name,
      locale: await readPayerLocale(this.prismaService, userId),
    });
    let providerCheckout;
    try {
      providerCheckout = await this.paymentProviderExecutionService.createCheckout({
        gateway,
        transaction,
        description: payerText.description,
        title: payerText.title,
        successUrl: input.successUrl ?? null,
        failUrl: input.failUrl ?? null,
      });
    } catch (error: unknown) {
      if (error instanceof ServiceUnavailableException) {
        await this.prismaService.transaction
          .update({
            where: { id: transaction.id },
            data: {
              gatewayData: {
                providerOutcome: 'UNKNOWN',
                reason: 'PROVIDER_CREATE_UNAVAILABLE',
              } as Prisma.InputJsonValue,
            },
          })
          .catch(() => undefined);
        throw new ServiceUnavailableException({
          code: 'PROVIDER_OUTCOME_UNKNOWN',
          message: 'Payment provider outcome is unknown; awaiting reconciliation',
        });
      }
      throw error;
    }

    const updatedTransaction = await this.prismaService.transaction.update({
      where: { id: transaction.id },
      data: {
        gatewayId: providerCheckout.gatewayId,
        gatewayData: providerCheckout.gatewayData as Prisma.InputJsonValue,
        // Persist the payment link so an idempotent replay returns the same
        // checkout instead of creating a second invoice.
        checkoutUrl: providerCheckout.checkoutUrl,
      },
    });

    announceCheckoutCreated(this.systemEvents, {
      transaction: updatedTransaction,
      checkoutUrl: providerCheckout.checkoutUrl,
    });

    return {
      paymentId: updatedTransaction.paymentId,
      transactionStatus: updatedTransaction.status,
      gatewayType: updatedTransaction.gatewayType,
      purchaseType: updatedTransaction.purchaseType,
      amount: updatedTransaction.amount.toString(),
      currency: updatedTransaction.currency,
      checkoutUrl: providerCheckout.checkoutUrl,
      providerMode: providerCheckout.providerMode,
      createdAt: updatedTransaction.createdAt.toISOString(),
    };
  }

  /**
   * An add-on sale paid from the partner balance
   * (`PartnerBalancePaymentService.payAddOn`), composed by exactly the guards
   * the gateway checkout runs and priced in the balance's currency. No gateway
   * row is read: `PARTNER_BALANCE` is the panel's own synthetic method, as on
   * the subscription path. The caller has already run the access-mode gate,
   * the blocked-buyer check and the partner's own gates.
   */
  public async composePartnerBalanceSale(
    input: AddOnSaleRequest,
    userId: string,
    currency: Currency,
  ): Promise<ComposedAddOnSale> {
    return this.composeSale(input, userId, input.channel ?? PurchaseChannel.WEB, {
      gatewayType: PaymentGatewayType.PARTNER_BALANCE,
      currency,
    });
  }

  /**
   * The PENDING draft of a partner-balance add-on sale, or the payment an
   * earlier request with the same key already made.
   *
   * A key is REQUIRED here, unlike the gateway checkout's legacy keyless form:
   * the balance is spent synchronously, so a second press without a key would
   * be a second purchase. With one, two presses resolve to one draft — the
   * unique (user, key) index lets one request create it, and the other replays
   * it (`createDraftTransaction`) — so only one of them can ever debit.
   */
  public async draftPartnerBalanceSale(
    userId: string,
    channel: PurchaseChannel,
    sale: ComposedAddOnSale,
  ): Promise<
    | { readonly kind: 'DRAFT'; readonly transaction: Transaction }
    | { readonly kind: 'EXISTING'; readonly existing: InternalPaymentCheckoutInterface }
  > {
    if (sale.idempotencyKey === null) {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'A partner-balance add-on purchase needs an idempotency key',
      });
    }
    const existing = await this.findByIdempotencyKey(userId, sale.idempotencyKey);
    if (existing !== null) {
      return { kind: 'EXISTING', existing: this.replayOrConflict(existing, sale.checkoutFingerprint) };
    }
    const transaction = await this.createDraftTransaction(
      {
        userId,
        // As on the gateway checkout: the target lives in the marker and is
        // stamped onto the row by the fulfilment that delivers it.
        subscriptionId: null,
        status: TransactionStatus.PENDING,
        purchaseType: PurchaseType.ADDITIONAL,
        channel,
        gatewayType: PaymentGatewayType.PARTNER_BALANCE,
        currency: sale.currency,
        amount: sale.snapshot.price,
        planSnapshot: sale.planSnapshot as Prisma.InputJsonValue,
        deviceTypes: [],
        idempotencyKey: sale.idempotencyKey,
        checkoutFingerprint: sale.checkoutFingerprint,
      },
      userId,
      sale.idempotencyKey,
      sale.checkoutFingerprint,
    );
    if ('replay' in transaction) return { kind: 'EXISTING', existing: transaction.replay };
    return { kind: 'DRAFT', transaction };
  }

  /**
   * Everything an add-on sale is checked against and priced by, for the
   * payment it will be made with — no write but the term alignment the window
   * read needs. The gateway checkout and the partner-balance purchase
   * (`PartnerBalancePaymentService.payAddOn`) both come through here, on top
   * of `resolveSale` (the operator's grant's guard core too), so they cannot
   * drift into selling different things: the same subscription and add-on
   * guards, the same target-part refusals, the same quote on the marker, and
   * an idempotency fingerprint that names the part.
   */
  private async composeSale(
    input: AddOnSaleRequest,
    userId: string,
    channel: PurchaseChannel,
    terms: AddOnSaleTerms,
  ): Promise<ComposedAddOnSale> {
    const { subscription, addOn, lifetimeGrant, targetPart } = await this.resolveSale({
      userId,
      subscriptionId: input.subscriptionId,
      addOnId: input.addOnId,
      targetPart: input.targetPart,
      audience: input.audience,
    });
    // ── Pricing (per gateway currency) ────────────────────────────────────
    const currency = terms.currency;
    const priceRow = addOn.prices.find((p) => p.currency === currency);
    if (priceRow === undefined) {
      throw new BadRequestException('Add-on has no price for the selected payment method');
    }
    // Add-ons are sold at face value — no plan discounts apply. We still
    // run the amount through the pricing service to honour per-currency
    // rounding / minimum rules.
    const snapshot = this.pricingService.buildSnapshot({
      amount: priceRow.price.toString(),
      currency: currency as Currency,
      purchaseDiscount: 0,
      personalDiscount: 0,
    });

    // ── Optimistic catalog-revision guard ────────────────────────────────
    // If the client pinned the revision it saw, reject a stale composition
    // rather than silently selling the repriced/changed add-on.
    if (input.expectedAddOnRevision !== undefined && input.expectedAddOnRevision !== addOn.revision) {
      throw new ConflictException({
        code: 'ADDON_REVISION_CONFLICT',
        message: 'Add-on changed since it was shown; refresh and try again',
      });
    }

    // ── Request-level idempotency ────────────────────────────────────────
    // A logical checkout attempt is identified by its canonical composition.
    // Same key + same composition → return the existing draft; same key +
    // different composition → IDEMPOTENCY_KEY_CONFLICT. Keyless (legacy)
    // requests skip this and always create a fresh draft.
    const checkoutFingerprint = buildAddOnCheckoutFingerprint({
      contractVersion: input.contractVersion ?? 1,
      userId,
      subscriptionId: subscription.id,
      termId: null,
      addOnId: addOn.id,
      addOnRevision: addOn.revision,
      type: addOn.type,
      value: addOn.value,
      lifetime: addOn.lifetime,
      gatewayType: terms.gatewayType,
      channel,
      currency,
      amount: snapshot.price,
      // Named only on two parts, so a one-part checkout hashes as it always
      // did; the same key asked again for the OTHER part is a conflict.
      ...(targetPart === null ? {} : { targetPart }),
    });
    const idempotencyKey =
      typeof input.idempotencyKey === 'string' && input.idempotencyKey.length > 0
        ? input.idempotencyKey
        : null;

    const planSnapshot = addOnPurchaseMarker({
      addOn,
      subscriptionId: subscription.id,
      gatewayType: terms.gatewayType,
      amount: snapshot.price,
      currency,
      contractVersion: input.contractVersion ?? 1,
      lifetimeGrant,
      targetPart,
    });

    return { addOn, snapshot, currency, planSnapshot, checkoutFingerprint, idempotencyKey };
  }

  /**
   * «Выдать доп. услугу» — the operator gives a subscriber an add-on for free.
   *
   * THE SAME PATH AS A PURCHASE, AT PRICE 0. Every guard of the checkout that
   * is about the SUBSCRIPTION runs unchanged (`resolveSale`: active, the plan,
   * the resource it can extend, the lifetime, the audience, the part of two),
   * and the transaction it writes carries the purchase's own marker, so
   * `PaymentSubscriptionMutationService.applyCompletedTransaction` fulfils it
   * exactly as it fulfils a paid one — entitlement, projection, limit columns,
   * Remnawave sync. A part the cabinet would refuse to guess is refused here
   * with the cabinet's codes (`ADDON_TARGET_PART_REQUIRED`, …).
   *
   * What is different, and why:
   *   • no gateway and no price row — `gatewayType: OPERATOR_GRANT`, amount 0,
   *     the platform's default currency; the row is COMPLETED at once and is
   *     never routed to a provider;
   *   • the access mode is not asked: «Покупки закрыты» stops CUSTOMERS
   *     buying, and an operator granting is not a sale. A blocked subscriber
   *     is still refused (`USER_BLOCKED`) — fail closed, unblock first;
   *   • no post-payment hooks: no money moved, so no partner commission,
   *     cashback, МойНалог or ad conversion — as for a free add-on;
   *   • the marker says who granted it (`operatorGrant.adminId`), and the
   *     entitlement's activation event is the ADMIN's, not the SYSTEM's.
   *
   * Idempotent on the operator's key: the same key and the same grant replays
   * (`replayed: true`), the same key for a different grant is
   * `IDEMPOTENCY_KEY_CONFLICT`.
   */
  public async grantByOperator(input: OperatorAddOnGrantInput): Promise<OperatorAddOnGrantResult> {
    const key = typeof input.idempotencyKey === 'string' ? input.idempotencyKey.trim() : '';
    if (!OPERATOR_GRANT_KEY.test(key)) {
      throw new BadRequestException({
        code: 'OPERATOR_GRANT_KEY_REQUIRED',
        message: 'An idempotency key of 8 to 128 letters, digits, "-" or "_" is required',
      });
    }
    const owner = await this.prismaService.subscription.findUnique({
      where: { id: input.subscriptionId },
      select: { userId: true },
    });
    if (owner === null) {
      throw new NotFoundException('Subscription not found');
    }
    const userId = owner.userId;
    await assertPurchaserNotBlocked(this.prismaService, { userId });

    const { subscription, addOn, lifetimeGrant, targetPart } = await this.resolveSale({
      userId,
      subscriptionId: input.subscriptionId,
      addOnId: input.addOnId,
      targetPart: input.targetPart,
      audience: input.audience,
    });

    const { defaultCurrency: currency } = await this.settingsService.getInternalPlatformPolicy();
    const amount = this.pricingService.buildSnapshot({
      amount: '0',
      currency,
      purchaseDiscount: 0,
      personalDiscount: 0,
    }).price;
    const channel = PurchaseChannel.WEB;
    const checkoutFingerprint = buildAddOnCheckoutFingerprint({
      contractVersion: OPERATOR_GRANT_CONTRACT_VERSION,
      userId,
      subscriptionId: subscription.id,
      termId: null,
      addOnId: addOn.id,
      addOnRevision: addOn.revision,
      type: addOn.type,
      value: addOn.value,
      lifetime: addOn.lifetime,
      gatewayType: PaymentGatewayType.OPERATOR_GRANT,
      channel,
      currency,
      amount,
      ...(targetPart === null ? {} : { targetPart }),
    });
    const idempotencyKey = `${OPERATOR_GRANT_KEY_PREFIX}${key}`;
    const grant = { subscriptionId: subscription.id, addOnId: addOn.id, targetPart };

    const existing = await this.findGrantByKey(userId, idempotencyKey);
    if (existing !== null) {
      return this.completeOperatorGrant(existing, checkoutFingerprint, true, grant);
    }

    const planSnapshot = {
      ...addOnPurchaseMarker({
        addOn,
        subscriptionId: subscription.id,
        gatewayType: PaymentGatewayType.OPERATOR_GRANT,
        amount,
        currency,
        contractVersion: OPERATOR_GRANT_CONTRACT_VERSION,
        lifetimeGrant,
        targetPart,
      }),
      // Who gave it. Read by the fulfilment (`readAddOnMarker`), which records
      // the entitlement's activation as this operator's.
      operatorGrant: { adminId: input.adminId },
    };
    let created: GrantRow;
    try {
      created = await this.prismaService.transaction.create({
        data: {
          userId,
          // Stamped by the fulfilment, as for a purchase.
          subscriptionId: null,
          // Completed at once: nothing is owed by anyone. `fulfilledAt` stays
          // null until the claim below — the add-on recovery sweep finds the
          // row if this process dies between the two.
          status: TransactionStatus.COMPLETED,
          purchaseType: PurchaseType.ADDITIONAL,
          channel,
          gatewayType: PaymentGatewayType.OPERATOR_GRANT,
          currency,
          amount,
          planSnapshot: planSnapshot as Prisma.InputJsonValue,
          deviceTypes: [],
          idempotencyKey,
          checkoutFingerprint,
        },
        select: { id: true, checkoutFingerprint: true },
      });
    } catch (error: unknown) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const winner = await this.findGrantByKey(userId, idempotencyKey);
        if (winner !== null) {
          return this.completeOperatorGrant(winner, checkoutFingerprint, true, grant);
        }
      }
      throw error;
    }
    return this.completeOperatorGrant(created, checkoutFingerprint, false, grant);
  }

  private findGrantByKey(userId: string, idempotencyKey: string): Promise<GrantRow | null> {
    return this.prismaService.transaction.findFirst({
      where: { userId, idempotencyKey },
      select: { id: true, checkoutFingerprint: true },
    });
  }

  /**
   * Fulfils a grant's row once, under the claim the add-on recovery sweep
   * uses: `fulfilledAt` null → now, conditionally, so a replay racing the
   * first request (or the sweep) never applies it twice. A fulfilment that
   * throws before it commits releases the claim and marks the grant FAILED —
   * nothing was given, the sweep must not give it later behind the operator's
   * back, and the operator is told to try again.
   */
  private async completeOperatorGrant(
    row: GrantRow,
    checkoutFingerprint: string,
    replayed: boolean,
    grant: Pick<OperatorAddOnGrantResult, 'subscriptionId' | 'addOnId' | 'targetPart'>,
  ): Promise<OperatorAddOnGrantResult> {
    if (row.checkoutFingerprint !== checkoutFingerprint) {
      throw new ConflictException({
        code: 'IDEMPOTENCY_KEY_CONFLICT',
        message: 'Idempotency key was already used for a different grant',
      });
    }
    const claim = await this.prismaService.transaction.updateMany({
      where: { id: row.id, status: TransactionStatus.COMPLETED, fulfilledAt: null },
      data: { fulfilledAt: new Date() },
    });
    if (claim.count === 1) {
      const claimed = await this.prismaService.transaction.findUniqueOrThrow({ where: { id: row.id } });
      let syncJobs: readonly { readonly id: string }[];
      try {
        ({ syncJobs } = await this.paymentSubscriptionMutationService.applyCompletedTransaction(claimed));
      } catch (error: unknown) {
        await this.prismaService.transaction
          .updateMany({
            where: { id: row.id, status: TransactionStatus.COMPLETED },
            data: { status: TransactionStatus.FAILED, fulfilledAt: null },
          })
          .catch(() => undefined);
        throw error;
      }
      // Committed. A dropped enqueue self-heals: the profile-sync sweep
      // re-enqueues every PENDING job.
      for (const syncJob of syncJobs) {
        await this.profileSyncQueueService.enqueue(syncJob.id).catch(() => undefined);
      }
    }
    const current = await this.prismaService.transaction.findUniqueOrThrow({ where: { id: row.id } });
    if (current.status === TransactionStatus.FAILED) {
      throw new ConflictException({
        code: 'OPERATOR_GRANT_FAILED',
        message: 'This grant was not applied; open the dialog again to grant anew',
      });
    }
    return {
      paymentId: current.paymentId,
      transactionStatus: current.status,
      gatewayType: current.gatewayType,
      purchaseType: current.purchaseType,
      amount: current.amount.toString(),
      currency: current.currency,
      checkoutUrl: null,
      providerMode: 'NONE',
      createdAt: current.createdAt.toISOString(),
      replayed,
      fulfilled: current.fulfilledAt !== null,
      ...grant,
    };
  }

  /**
   * Everything a sale of this add-on onto this subscription must satisfy, and
   * what it resolves to: the subscription (owned by `userId`, active), the
   * add-on (active, applicable to the plan), the resource it can extend, the
   * lifetime it is delivered for, the audience that has to show it, and on a
   * subscription of two parts the part it is for. A paid checkout and an
   * operator's grant both go through it, so neither can deliver what the
   * other would refuse. Refuses before any transaction exists.
   */
  private async resolveSale(input: {
    readonly userId: string;
    readonly subscriptionId: string;
    readonly addOnId: string;
    readonly targetPart?: AddOnTargetPart;
    readonly audience: CabinetView;
  }) {
    const userId = input.userId;
    // ── Subscription validation ───────────────────────────────────────────
    const subscription = await this.prismaService.subscription.findUnique({
      where: { id: input.subscriptionId },
      select: {
        id: true,
        userId: true,
        status: true,
        trafficLimit: true,
        deviceLimit: true,
        planSnapshot: true,
        // `createdAt` / `expiresAt` are the no-term fallback's term window —
        // read here so the fallback below can call the SAME
        // `deriveCutoverBaseline` the offer's fallback calls, instead of a
        // hand-rolled stand-in for it.
        createdAt: true,
        expiresAt: true,
        // MONTH_ROLLING's anchor for a term minted before it was known (P2),
        // as the offer reads it (`saleResetRule`).
        remnawaveProfileCreatedAt: true,
        // The second part of a subscription of two parts, as the offer reads
        // it: which part this purchase may be addressed to.
        secondPart: true,
        secondTrafficLimit: true,
        secondRemnawaveId: true,
        secondRemnawaveProfileCreatedAt: true,
      },
    });
    if (subscription === null || subscription.userId !== userId) {
      throw new NotFoundException('Subscription not found');
    }
    if (
      subscription.status !== SubscriptionStatus.ACTIVE &&
      subscription.status !== SubscriptionStatus.LIMITED
    ) {
      throw new BadRequestException('Add-ons require an active subscription');
    }

    // ── Add-on validation ─────────────────────────────────────────────────
    const addOn = await this.prismaService.addOn.findUnique({
      where: { id: input.addOnId },
      include: { prices: true },
    });
    if (addOn === null || !addOn.isActive) {
      throw new NotFoundException('Add-on not found');
    }
    const subscriptionPlanId = readPlanId(subscription.planSnapshot);
    if (
      addOn.applicablePlanIds.length > 0 &&
      (subscriptionPlanId === null || !addOn.applicablePlanIds.includes(subscriptionPlanId))
    ) {
      throw new BadRequestException('Add-on is not available for this subscription plan');
    }
    // ── Resource guard: the SAME question the OFFER answered ──────────────
    //
    // An add-on can only extend a FINITE limit; layered onto an unlimited one
    // it changes nothing and the customer paid for nothing. This guard used to
    // test the RAW `Subscription` columns — `trafficLimit === null`,
    // `deviceLimit <= 0` — which is a fourth, independent derivation of "is
    // this already unlimited". It agreed with `AddOnEligibilityService` on an
    // OVERRIDDEN row and DISAGREED on an UNDECIDABLE one: an imported row whose
    // `planSnapshot` carries no limit keys and whose `deviceLimit` is 0 was
    // OFFERED the add-on (the rule then resolved UNDECIDABLE toward the term's
    // finite base), and this guard answered 400. The customer was shown a
    // product they could not buy.
    //
    // The rule has moved since (`entitlement-baseline.ts`): once the
    // row has a projection row, every field — UNDECIDABLE included — reads as
    // the row's own share of its columns, so that import reads 0 devices, i.e.
    // unlimited, and is neither offered nor sold device add-ons; only before
    // its first projection row does the term's base still stand. Which answer
    // is right is the shared reader's business. This guard's is to give the
    // same one as the offer.
    //
    // So it asks the shared reader with the same three inputs the offer uses —
    // the ACTIVE term's `base*`, the subscription's columns + `planSnapshot`,
    // and the contribution the PREVIOUS projection row recorded. Discovery is
    // still not authoritative for money: this re-reads everything server-side
    // and can legitimately refuse a stale offer. What it can no longer do is
    // refuse for a DIFFERENT reason than the offer would have.
    //
    // No ACTIVE term (pre-cutover) → the same `deriveCutoverBaseline` fallback
    // the offer uses, which derives the baseline from the subscription's own
    // columns. The operator's value IS the baseline there, so no override
    // resolution applies and no projection row is read.
    const readActiveTerm = () =>
      this.prismaService.subscriptionTerm.findFirst({
        where: { subscriptionId: subscription.id, status: SubscriptionTermStatus.ACTIVE },
        select: {
          baseTrafficLimitBytes: true,
          baseDeviceLimit: true,
          // The fields the LIFETIME guard below needs. They are selected here
          // rather than in a second query because they describe the same term
          // the resource baseline is resolved against: reading the window from
          // one row and the limits from another is how two guards start judging
          // two different terms. `planId` and `startsAt` tell the rule the
          // subscriber is moving to (`saleResetRule`).
          planId: true,
          startsAt: true,
          endsAt: true,
          trafficResetStrategy: true,
          resetAnchorAt: true,
        },
      });
    let activeTerm = await readActiveTerm();
    // ── A DRIFTED TERM IS ALIGNED BEFORE ITS WINDOW IS READ ──────────────
    //
    // Bonus days, an operator's edit or a pull from Remnawave move `expiresAt`
    // without the term, and the hourly drift sweep may not have reached it yet.
    // Read as it stood, the window was the stale one: a term whose end had
    // passed refused an add-on the subscription can still take for its real
    // remaining time (and the fulfilment of a draft already made fell back to
    // the permanent increment). So a term that does not end where the
    // subscription does is aligned first, under the row lock, and read again —
    // the same move the ledger makes at fulfilment. A term that already agrees
    // costs nothing; with a renewal queued the queued term is the one aligned,
    // and an add-on bought now «до конца подписки» ends with the subscription,
    // the queued period included (`resolveAddOnLifetimeGrant`, review R3a-05).
    if (activeTerm !== null && activeTerm.endsAt?.getTime() !== subscription.expiresAt?.getTime()) {
      const aligned = await this.prismaService.$transaction((tx) =>
        this.subscriptionTermService.alignTailToExpiryInTransaction(tx, subscription.id, {
          correlationId: `addon-checkout:${subscription.id}`,
        }),
      );
      if (aligned.outcome === 'ALIGNED') activeTerm = await readActiveTerm();
    }
    let baseline: {
      readonly baseTrafficLimitBytes: bigint | null;
      readonly baseDeviceLimit: number | null;
    };
    let lifetimeBaseline: AddOnLifetimeBaseline;
    if (activeTerm === null) {
      const fallback = deriveCutoverBaseline({
        trafficLimit: subscription.trafficLimit,
        deviceLimit: subscription.deviceLimit,
        trafficLimitStrategy: readStrategy(subscription.planSnapshot),
        createdAt: subscription.createdAt,
        expiresAt: subscription.expiresAt,
      });
      baseline = fallback;
      // `resetAnchorAt: null`, exactly as
      // `AddOnEligibilityService.deriveFallbackBaseline` sets it:
      // `subscription.createdAt` is local provenance, not a panel-derived reset
      // anchor, so a reset-scoped lifetime stays fail-closed until a durable
      // term carries a real one. Substituting `createdAt` here would make
      // checkout sell what the offer withholds.
      lifetimeBaseline = {
        endsAt: fallback.endsAt,
        subscriptionEndsAt: subscription.expiresAt,
        trafficResetStrategy: fallback.trafficResetStrategy,
        resetAnchorAt: null,
      };
    } else {
      baseline = await resolveConfiguredEntitlementBaseline(this.prismaService, {
        subscriptionId: subscription.id,
        term: activeTerm,
        subscription,
      });
      // By the rule the subscriber is moving to, as the offer quoted it: a plan
      // edit whose follow has not reached it yet (review R4-02). The capture
      // follows the subscriber first and binds under that rule.
      const saleRule = saleResetRule({
        term: activeTerm,
        planSnapshot: subscription.planSnapshot,
        profileCreatedAt: subscription.remnawaveProfileCreatedAt ?? null,
      });
      lifetimeBaseline = {
        endsAt: activeTerm.endsAt,
        subscriptionEndsAt: subscription.expiresAt,
        trafficResetStrategy: saleRule.strategy,
        resetAnchorAt: saleRule.anchorAt,
      };
    }
    // On a subscription of two parts a traffic add-on has a limit to act on
    // while EITHER part has one — the offer's own rule (`add-on-target-part.ts`);
    // which part it is for is settled below, once the lifetime sold is known.
    const parts = describeSubscriptionParts({
      secondPart: subscription.secondPart,
      secondTrafficLimit: subscription.secondTrafficLimit,
      primaryFinite: isBaselineExtendable(AddOnType.EXTRA_TRAFFIC, baseline),
    });
    const partAddressed = parts !== null && addressesPart(addOn.type);
    const extendable = partAddressed
      ? parts.primary.finite || parts.secondary.finite
      : isBaselineExtendable(addOn.type, baseline);
    if (!extendable) {
      // One message per resource, kept verbatim so an existing client parsing
      // them keeps working. `deviceLimit <= 0` is the product's canonical
      // unlimited (matching the panel) while `trafficLimit === null` is
      // unlimited and `0` is a real budget of zero gigabytes — two encodings,
      // deliberately not harmonised. See `isBaselineExtendable`.
      throw new BadRequestException(
        addOn.type === AddOnType.EXTRA_TRAFFIC
          ? 'Subscription has unlimited traffic — extra traffic cannot be applied'
          : 'Subscription has unlimited devices — extra devices cannot be applied',
      );
    }
    // ── Lifetime guard: the OTHER half of the same question ───────────────
    //
    // The guard above asks WHAT this add-on can add. This one asks UNTIL WHEN
    // it can be delivered — and until this call existed, checkout never asked.
    //
    // `AddOnEligibilityService` withholds a `UNTIL_NEXT_RESET` add-on whose
    // reset window the intake cannot honour, but withholding an OFFER is not a
    // gate. A crafted request — or an honest one replayed from a client that
    // cached the catalog before a rollout flag moved — still reached this
    // method, drafted, was paid, and landed in
    // `PaymentSubscriptionMutationService.applyAddOnTopUp`. Its ledger path
    // binds a reset-scoped entitlement to a reset EPOCH; when there is no epoch
    // to bind to (`NO_RESET`, the strategy's `reset_expiry_*` flag off,
    // `directPurchase` off so the ledger path is never entered at all, or a
    // term with no anchor) it falls through to the LEGACY increment, which
    // raises the raw column and expires never. The customer bought a top-up
    // until the next reset and received a permanent one.
    //
    // THE DECISION: REFUSE, rather than draft the lifetime we could honour.
    // There is no shorter honourable lifetime to fall back to — every
    // alternative available here (permanent, or "until the term ends") delivers
    // MORE than was sold at a price set for less, and a raw column increment
    // leaves no entitlement row that anything could ever take back. Refusing
    // destroys nothing: no draft exists yet, no provider invoice, no money. And
    // it makes checkout answer exactly what the offer answers, which is the
    // only property that keeps the two from drifting again.
    //
    // Nothing is paid yet, and a direct purchase activates at capture, so the
    // checkout-time answer IS the verdict.
    //
    // The capability map is `resolveIntakeResetCapabilities(flags)` — the same
    // function `AddOnEligibilityService.getResetCapabilities` returns, over the
    // same stage switches, not a second rule — and the zone comes from the same
    // one read.
    //
    // The ANSWER is what the customer buys: which lifetime (devices always
    // «до конца подписки», traffic «до сброса» once stage 4 is on), and until
    // when. It goes into the marker below, and the capture binds to it.
    //
    // A traffic reset is not asked: it is delivered the moment it is paid and
    // holds nothing afterwards, which is why the offer lists it without a
    // lifetime (`AddOnEligibilityService.evaluate`). Asked anyway, it was
    // refused here on a subscription without an end — listed, and refused at
    // the till.
    const flags = await readAddOnRolloutFlags(this.addOnSwitches);
    const isReset = addOn.type === AddOnType.RESET_TRAFFIC;
    const lifetimeGrant = isReset
      ? null
      : resolveAddOnLifetimeGrant({
          type: addOn.type,
          lifetime: addOn.lifetime,
          baseline: lifetimeBaseline,
          capabilities: resolveIntakeResetCapabilities(flags),
          now: new Date(),
          timeZone: flags.remnawaveTimeZone,
        });
    if (!isReset && lifetimeGrant === null) {
      throw new BadRequestException({
        code: 'ADDON_LIFETIME_UNAVAILABLE',
        message: 'This add-on cannot be delivered for its advertised period on this subscription',
      });
    }
    // ── Audience guard: «до сброса» only through a cabinet that shows it ──
    //
    // The listing withholds a «до сброса» add-on from a cabinet that cannot
    // show its reset end (`AddOnEligibilityService.listForSubscription`), but
    // a page opened before the panel was updated still holds the old listing,
    // and its «Оплатить» lands here. Refused with the lifetime guard's own
    // code, before any draft: no transaction, no provider invoice, no money.
    if (
      lifetimeGrant !== null &&
      lifetimeGrant.lifetime === AddOnLifetime.UNTIL_NEXT_RESET &&
      !input.audience.can(CABINET_CAPABILITY.addonResetEnd)
    ) {
      throw new BadRequestException({
        code: 'ADDON_LIFETIME_UNAVAILABLE',
        message: 'This add-on ends at the next traffic reset, which the calling cabinet cannot show; update Reiwa',
      });
    }
    // ── Which part it is for: the offer's `targetParts`, re-derived ──────
    //
    // The listing told the cabinet which parts this add-on can address; this
    // asks the same function with the same inputs, so a stale page or a
    // crafted request cannot buy traffic for a part the listing withheld
    // (an unlimited part, «до сброса» on a rolling second profile, a reset of
    // a profile that does not exist yet). Both parts possible and none named
    // is REFUSED rather than guessed: the customer would pay for gigabytes on
    // servers they did not mean. Refused before any draft, like the guards
    // above — no transaction, no provider invoice, no money. A subscription
    // of one part, and a device add-on, have nothing to address.
    const targetPartResolution = resolveAddOnTargetPart({
      targetParts: partAddressed
        ? addressableParts({
            parts,
            type: addOn.type,
            lifetime: lifetimeGrant === null ? AddOnLifetime.UNTIL_SUBSCRIPTION_END : lifetimeGrant.lifetime,
            trafficResetStrategy: lifetimeBaseline.trafficResetStrategy,
            resetAnchorAt: lifetimeBaseline.resetAnchorAt,
            second: subscription,
          })
        : undefined,
      requested: input.targetPart ?? null,
    });
    if (targetPartResolution.kind === 'REFUSED') {
      throw new BadRequestException({
        code: targetPartResolution.code,
        message: describeTargetPartRefusal(targetPartResolution.code),
      });
    }
    const targetPart = targetPartResolution.kind === 'PART' ? targetPartResolution.part : null;
    return { subscription, addOn, lifetimeGrant, targetPart };
  }

  /**
   * Create the draft, tolerating a concurrent duplicate under the same
   * idempotency key: on the unique-index race we replay the winner's draft
   * instead of surfacing a raw DB error.
   */
  private async createDraftTransaction(
    data: Prisma.TransactionUncheckedCreateInput,
    userId: string,
    idempotencyKey: string | null,
    checkoutFingerprint: string,
  ): Promise<Transaction | { readonly replay: InternalPaymentCheckoutInterface }> {
    try {
      return await this.prismaService.transaction.create({ data });
    } catch (error: unknown) {
      if (
        idempotencyKey !== null &&
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const existing = await this.findByIdempotencyKey(userId, idempotencyKey);
        if (existing !== null) {
          return { replay: this.replayOrConflict(existing, checkoutFingerprint) };
        }
      }
      throw error;
    }
  }

  private findByIdempotencyKey(
    userId: string,
    idempotencyKey: string,
  ): Promise<ExistingDraft | null> {
    return this.prismaService.transaction.findFirst({
      where: { userId, idempotencyKey },
      select: {
        paymentId: true,
        status: true,
        gatewayType: true,
        purchaseType: true,
        amount: true,
        currency: true,
        checkoutUrl: true,
        createdAt: true,
        checkoutFingerprint: true,
      },
    });
  }

  /** Same composition → replay the existing draft; different → conflict. */
  private replayOrConflict(
    existing: ExistingDraft,
    checkoutFingerprint: string,
  ): InternalPaymentCheckoutInterface {
    if (existing.checkoutFingerprint !== checkoutFingerprint) {
      throw new ConflictException({
        code: 'IDEMPOTENCY_KEY_CONFLICT',
        message: 'Idempotency key was already used for a different checkout',
      });
    }
    return {
      paymentId: existing.paymentId,
      transactionStatus: existing.status,
      gatewayType: existing.gatewayType,
      purchaseType: existing.purchaseType,
      amount: existing.amount.toString(),
      currency: existing.currency,
      checkoutUrl: existing.checkoutUrl,
      providerMode: existing.checkoutUrl !== null ? 'REDIRECT' : 'NONE',
      createdAt: existing.createdAt.toISOString(),
    };
  }
}

type AddOnLifetimeGrant = NonNullable<ReturnType<typeof resolveAddOnLifetimeGrant>>;

/**
 * The add-on marker on `Transaction.planSnapshot` — what the fulfilment
 * (`PaymentSubscriptionMutationService.applyAddOnTopUp`) reads to raise, or
 * reset, the target subscription. One builder for the paid checkout and the
 * operator's grant, so a grant is fulfilled by exactly the path a purchase is.
 */
function addOnPurchaseMarker(input: {
  readonly addOn: {
    readonly id: string;
    readonly type: AddOnType;
    readonly value: number;
    readonly name: string;
    readonly revision: number;
  };
  readonly subscriptionId: string;
  readonly gatewayType: PaymentGatewayType;
  readonly amount: string;
  readonly currency: Currency;
  readonly contractVersion: number;
  readonly lifetimeGrant: AddOnLifetimeGrant | null;
  readonly targetPart: AddOnTargetPart | null;
}): Record<string, unknown> {
  const { addOn, lifetimeGrant, targetPart } = input;
  return {
    snapshotSource: 'ADDON_PURCHASE',
    addOnId: addOn.id,
    addOnType: addOn.type,
    addOnValue: addOn.value,
    name: addOn.name,
    targetSubscriptionId: input.subscriptionId,
    purchaseType: PurchaseType.ADDITIONAL,
    gatewayType: input.gatewayType,
    amount: input.amount,
    currency: input.currency,
    // ── v2 entitlement-ledger marker (additive) ─────────────────────────
    // Consumed by the flag-gated ledger fulfillment (T-005c). The legacy
    // marker parser ignores these fields, so this is safe on the old path.
    contractVersion: input.contractVersion,
    addOnRevision: addOn.revision,
    // THE QUOTE: the lifetime sold (not the catalogue row's), its end, and
    // for «до сброса» the reset window it ends with (`add-on-quote.ts`). The
    // capture binds to these, whatever the switches say by then.
    ...(lifetimeGrant === null
      ? { lifetime: AddOnLifetime.UNTIL_SUBSCRIPTION_END }
      : addOnQuoteMarkerFields(lifetimeGrant)),
    // One add-on line per transaction → a stable per-line dedup key backing
    // the unique (sourceTransactionId, sourceLineKey) entitlement constraint.
    // The second part's line carries the part (`addOnSourceLineKey`).
    sourceLineKey: addOnSourceLineKey(addOn.id, targetPart),
    // The part of a subscription of two parts the purchase is for; absent on
    // a subscription of one part and on a device add-on. The fulfilment
    // raises — or resets — that part and no other.
    ...(targetPart === null ? {} : { targetPart }),
  };
}

interface ExistingDraft {
  readonly paymentId: string;
  readonly status: TransactionStatus;
  readonly gatewayType: PaymentGatewayType;
  readonly purchaseType: PurchaseType;
  readonly amount: Prisma.Decimal;
  readonly currency: Currency;
  readonly checkoutUrl: string | null;
  readonly createdAt: Date;
  readonly checkoutFingerprint: string | null;
}

function readPlanId(planSnapshot: unknown): string | null {
  if (typeof planSnapshot !== 'object' || planSnapshot === null || Array.isArray(planSnapshot)) {
    return null;
  }
  const id = (planSnapshot as Record<string, unknown>)['id'];
  return typeof id === 'string' && id.length > 0 ? id : null;
}

/**
 * The reset strategy the stored `planSnapshot` claims, read exactly as
 * `AddOnEligibilityService.deriveFallbackBaseline` reads it. It feeds
 * `deriveCutoverBaseline`'s `trafficResetStrategy`, which the no-term branch of
 * the lifetime guard then consults — so a fabricated value here would let
 * checkout sell a reset-scoped add-on the offer withheld, or refuse one the
 * offer listed. (It was load-bearing even while nothing read it: passing a
 * different input into a shared pure function is how two callers of "the same"
 * derivation stop being the same.)
 */
function readStrategy(planSnapshot: unknown): string | null {
  const snapshot = readJsonObject(planSnapshot);
  return typeof snapshot['trafficLimitStrategy'] === 'string'
    ? (snapshot['trafficLimitStrategy'] as string)
    : null;
}
