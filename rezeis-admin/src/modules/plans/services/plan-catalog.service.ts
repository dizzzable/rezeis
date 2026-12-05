import { Injectable, NotFoundException } from '@nestjs/common';
import {
  Currency,
  PaymentGateway,
  PlanAvailability,
  PurchaseChannel,
  SubscriptionStatus,
  User,
} from '@prisma/client';

import { PrismaService } from '../../../common/prisma/prisma.service';
import {
  PlanCatalogPlanInterface,
  PlanCatalogPriceInterface,
  PlanCatalogQueryContextInterface,
  PlanCatalogSecondPartInterface,
} from '../interfaces/plan-catalog.interface';
import { isGatewayAvailableForChannel } from '../utils/purchase-gateway-policy.util';
import { PLAN_INCLUDE, PlanRecord } from '../utils/plan-record.util';
import { readPlanSecondPart } from '../utils/plan-second-part.util';
import { getSupportedPaymentAssets } from '../utils/supported-payment-assets.util';
import { readTrialSettings } from '../utils/trial-settings.util';
import {
  countCommittedTrialClaimUnits,
  findResumablePaidTrialClaim,
} from '../../subscriptions/services/trial-claim-ledger.util';
import {
  pickBestDiscount,
  type PendingDiscountGrant,
} from '../../../common/utils/pending-discount.util';
import { PricingService } from './pricing.service';
import {
  computeCashbackLine,
  type CashbackConfig,
} from '../../points/points-cashback.util';
import { PointsCashbackService } from '../../points/services/points-cashback.service';

interface CatalogUserContext {
  readonly user: Pick<User, 'id' | 'purchaseDiscount' | 'personalDiscount'>;
  /**
   * Unspent discount grants, loaded ONCE for the whole catalog.
   *
   * A grant may be restricted to certain plans, so the discount is no longer a
   * property of the user — it is a property of the pair (user, plan), and the
   * catalog prices every plan. Loading them per plan would be a query per row.
   */
  readonly pendingDiscounts: readonly PendingDiscountGrant[];
  readonly hasAnySubscription: boolean;
  readonly isInvitedUser: boolean;
  /** Earns money from the partner program, so earns no points from a purchase. */
  readonly isActivePartner: boolean;
  /** Trials the user has already claimed (free or paid), counted by their
   *  `isTrial` subscriptions including deleted ones. */
  readonly trialClaims: number;
}

@Injectable()
export class PlanCatalogService {
  public constructor(
    private readonly prismaService: PrismaService,
    private readonly pricingService: PricingService,
    /**
     * Read only for `loadConfig()` — the global cashback rule and the default
     * currency. The catalogue must not compute those itself: the badge it
     * shows and the points the post-payment hook credits have to come from
     * one source, or the card promises what the purchase does not pay.
     */
    private readonly pointsCashbackService: PointsCashbackService,
  ) {}

  public async getCatalogPlans(
    query: PlanCatalogQueryContextInterface,
  ): Promise<readonly PlanCatalogPlanInterface[]> {
    const channel = query.channel;
    const [userContext, cashback] = await Promise.all([
      query.userId === undefined ? Promise.resolve(null) : this.getCatalogUserContext(query.userId),
      this.pointsCashbackService.loadConfig(),
    ]);
    const gateways = (await this.prismaService.paymentGateway.findMany({
      where: {
        isActive: true,
      },
      orderBy: [{ orderIndex: 'asc' }, { type: 'asc' }],
    })).filter((gateway) => isGatewayAvailableForChannel(gateway.type, channel));
    const candidatePlans = await this.prismaService.plan.findMany({
      // `deletedAt: null` beside the flags, not instead of them. The delete
      // switches a plan off as it stamps it, so the flags alone already hide a
      // deleted plan — but a stamped row that is somehow still flagged on sale
      // must not be sold, and nothing else in the catalogue would stop it.
      where:
        userContext === null
          ? {
              isActive: true,
              isArchived: false,
              deletedAt: null,
              availability: PlanAvailability.ALL,
            }
          : {
              isActive: true,
              isArchived: false,
              deletedAt: null,
            },
      include: PLAN_INCLUDE,
      orderBy: [{ orderIndex: 'asc' }, { createdAt: 'asc' }],
    });
    return candidatePlans
      .filter((plan) => this.isPlanAvailableForContext({ plan, userContext }))
      .map((plan) => this.mapCatalogPlan({ plan, gateways, userContext, channel, cashback }));
  }

  private async getCatalogUserContext(userId: string): Promise<CatalogUserContext> {
    const user = await this.prismaService.user.findUnique({
      where: {
        id: userId,
      },
      select: {
        id: true,
        purchaseDiscount: true,
        personalDiscount: true,
      },
    });
    if (user === null) {
      throw new NotFoundException('User not found');
    }
    const pendingDiscounts = await this.prismaService.userPendingDiscount.findMany({
      where: { userId, consumedAt: null },
      select: {
        id: true,
        percent: true,
        allowedPlanIds: true,
        expiresAt: true,
        consumedAt: true,
      },
    });
    const [subscription, referral] = await Promise.all([
      this.prismaService.subscription.findFirst({
        where: {
          userId,
          status: {
            not: SubscriptionStatus.DELETED,
          },
        },
        select: {
          id: true,
        },
      }),
      this.prismaService.referral.findFirst({
        where: {
          referredId: userId,
        },
        select: {
          id: true,
        },
      }),
    ]);
    const [partner, partnerReferral, resumableTrialClaim] = await Promise.all([
      // An active partner earns money, not points — the same exclusion the
      // cashback hook applies at payment time. Read here so the card does not
      // advertise points this buyer will never be credited.
      this.prismaService.partner.findUnique({
        where: { userId },
        select: { isActive: true },
      }),
      // Partner-invited users count as "invited" for trial scoping too;
      // the partner program keeps its own edge table separate from referrals.
      referral === null
        ? this.prismaService.partnerReferral.findFirst({
            where: { referralUserId: userId },
            select: { id: true },
          })
        : Promise.resolve(null),
      findResumablePaidTrialClaim(this.prismaService, userId),
    ]);
    // Quoting already discounts the buyer's own unfinished attempt, but the
    // catalog gates one layer above it: counting that reservation here drops
    // the trial plan from the list entirely, so the buyer never reaches the
    // quote that would have let them back in. Both layers must agree, and
    // neither decides capacity — the reservation itself is taken under
    // `lockTrialClaimUser` with the plain, unfiltered count.
    const trialClaims = await countCommittedTrialClaimUnits(
      this.prismaService,
      userId,
      resumableTrialClaim?.transactionId,
    );
    return {
      user,
      pendingDiscounts,
      hasAnySubscription: subscription !== null,
      isInvitedUser: referral !== null || partnerReferral !== null,
      isActivePartner: partner?.isActive === true,
      trialClaims,
    };
  }

  private isPlanAvailableForContext(input: {
    readonly plan: PlanRecord;
    readonly userContext: CatalogUserContext | null;
  }): boolean {
    const { plan, userContext } = input;
    if (userContext === null) {
      return plan.availability === PlanAvailability.ALL;
    }
    switch (plan.availability) {
      case PlanAvailability.ALL:
        return true;
      case PlanAvailability.NEW:
        return !userContext.hasAnySubscription;
      case PlanAvailability.EXISTING:
        return userContext.hasAnySubscription;
      case PlanAvailability.INVITED:
        return userContext.isInvitedUser;
      case PlanAvailability.ALLOWED:
        return plan.allowedUserIds.includes(userContext.user.id);
      case PlanAvailability.TRIAL: {
        const trial = readTrialSettings(plan.trialSettings);
        // INVITED-scoped trials require a referral/partner invite edge.
        if (trial.availabilityScope === 'INVITED' && !userContext.isInvitedUser) {
          return false;
        }
        // The user must not have exhausted the per-plan claim limit.
        if (userContext.trialClaims >= trial.maxClaims) {
          return false;
        }
        // Free trials are a no-subscription "first taste". Paid trials are
        // purchasable like any plan, so they remain catalog-available even
        // for users who already hold a subscription (subject to the claim
        // limit checked above).
        return trial.free ? !userContext.hasAnySubscription : true;
      }
      default:
        return false;
    }
  }

  private mapCatalogPlan(input: {
    readonly plan: PlanRecord;
    readonly gateways: readonly PaymentGateway[];
    readonly userContext: CatalogUserContext | null;
    readonly channel: PurchaseChannel;
    readonly cashback: CashbackConfig;
  }): PlanCatalogPlanInterface {
    const { plan, gateways, userContext } = input;
    // A free trial is claimed (not bought), so it must carry NO price in the
    // catalog — otherwise a plan flipped from paid→free trial keeps its stale
    // duration prices and surfaces as a phantom priced slot in the cabinet.
    const isFreeTrial =
      plan.availability === PlanAvailability.TRIAL && readTrialSettings(plan.trialSettings).free;
    return {
      id: plan.id,
      orderIndex: plan.orderIndex,
      name: plan.name,
      description: plan.description,
      tag: plan.tag,
      icon: plan.icon,
      type: plan.type,
      availability: plan.availability,
      trafficLimit: plan.trafficLimit,
      deviceLimit: plan.deviceLimit,
      trafficLimitStrategy: plan.trafficLimitStrategy,
      // The second part's TRAFFIC AND CAPTIONS only — `readPlanSecondPart`
      // reads the stored part, and `mapCatalogSecondPart` drops its squads.
      secondPart: mapCatalogSecondPart(readPlanSecondPart(plan.secondPart)),
      // `plan.internalSquads` and `plan.externalSquad` are deliberately NOT
      // copied — see the note on `PlanCatalogPlanInterface`. The key set of
      // this object is pinned by a test, so adding a field here is a decision
      // someone has to make on purpose rather than by autocomplete.
      isTrial: plan.availability === PlanAvailability.TRIAL,
      trialFree: readTrialSettings(plan.trialSettings).free,
      // ── A RETIRED TERM IS NOT FOR SALE ──────────────────────────────────
      //
      // `PlanDuration.isActive` is written by the plan editor now, so it has to
      // mean something here: a term switched off leaves the card and the
      // cabinet's picker while its prices stay in the row — which is the whole
      // reason for a flag instead of a delete.
      durations: plan.durations
        .filter((duration) => duration.isActive)
        .map((duration) => {
          const prices = isFreeTrial
            ? []
            : gateways
                .map((gateway) =>
                  this.mapCatalogPrice({
                    gateway,
                    durationPrices: duration.prices,
                    userContext,
                    planId: plan.id,
                  }),
                )
                .filter((value): value is PlanCatalogPriceInterface => value !== null);
          return {
            id: duration.id,
            days: duration.days,
            prices,
            cashbackPoints: this.resolveCashbackPoints({
              plan,
              duration,
              prices,
              userContext,
              cashback: input.cashback,
            }),
          };
        }),
      // Gateway-independent display prices: every configured duration price,
      // so the catalog card shows "от X" even with no active gateway. Checkout
      // still relies on the gateway-aware `durations[].prices` above. Free
      // trials carry no price (claimed, not bought).
      displayPrices: isFreeTrial
        ? []
        : plan.durations
            .filter((duration) => duration.isActive)
            .flatMap((duration) =>
              duration.prices.map((price) => ({
                currency: price.currency,
                price: price.price.toString(),
                days: duration.days,
              })),
            ),
    };
  }

  /**
   * The points a purchase of this duration would earn, at the price the card
   * is showing.
   *
   * ── Why it is computed here and not guessed ──────────────────────────────
   *
   * `computeCashbackLine` is the same function the post-fulfilment hook
   * credits with, given the same rule (the plan's mode/percent and the
   * duration's fixed points), the same price list (the duration's own rows,
   * which is the exchange rate to the default currency) and the DISCOUNTED
   * amount — so the badge and the payment agree by construction rather than
   * by two implementations happening to match.
   *
   * `null` means "this buyer earns nothing whatever the rule says": an
   * active partner, who is paid in money. `0` means the rule yields nothing —
   * cashback off, the plan excluded, or no price in the default currency.
   * A free trial has no price, so it earns nothing either.
   */
  private resolveCashbackPoints(input: {
    readonly plan: PlanRecord;
    readonly duration: PlanRecord['durations'][number];
    readonly prices: readonly PlanCatalogPriceInterface[];
    readonly userContext: CatalogUserContext | null;
    readonly cashback: CashbackConfig;
  }): number | null {
    if (input.userContext?.isActivePartner === true) return null;
    if (input.prices.length === 0) return 0;
    // The price the buyer would actually pay. Prefer the default currency —
    // the percent is taken of that amount directly, with no conversion — and
    // fall back to the first gateway price, which `computeCashbackLine`
    // converts through the duration's own price list.
    const priced =
      input.prices.find((price) => price.currency === input.cashback.defaultCurrency) ??
      input.prices[0];
    if (priced === undefined) return 0;
    return computeCashbackLine(
      {
        kind: 'PLAN',
        id: input.plan.id,
        name: input.plan.name,
        durationDays: input.duration.days,
        amount: priced.price,
        currency: priced.currency,
        rule: {
          mode: input.plan.cashbackMode,
          percent: input.plan.cashbackPercent,
          fixedPoints: input.duration.cashbackPoints,
        },
        prices: input.duration.prices,
      },
      input.cashback,
    ).points;
  }

  private mapCatalogPrice(input: {
    readonly gateway: PaymentGateway;
    readonly durationPrices: PlanRecord['durations'][number]['prices'];
    readonly userContext: CatalogUserContext | null;
    /** Which plan is being priced — a discount grant may be restricted to some. */
    readonly planId: string;
  }): PlanCatalogPriceInterface | null {
    const matchingPrice = input.durationPrices.find(
      (price) => price.currency === input.gateway.currency,
    );
    if (matchingPrice === undefined) {
      return null;
    }
    const pricingSnapshot = this.pricingService.buildSnapshot({
      amount: matchingPrice.price.toString(),
      currency: matchingPrice.currency as Currency,
      // The discount for THIS plan. A grant may be restricted to certain
      // plans, so it is not a property of the user alone — and a catalog that
      // showed a restricted discount on every plan would quote a price the
      // checkout then refuses to honour.
      purchaseDiscount: pickBestDiscount({
        grants: input.userContext?.pendingDiscounts ?? [],
        planId: input.planId,
        legacyPercent: input.userContext?.user.purchaseDiscount ?? 0,
        now: new Date(),
      }).percent,
      personalDiscount: input.userContext?.user.personalDiscount ?? 0,
    });
    return {
      gatewayType: input.gateway.type,
      currency: matchingPrice.currency,
      originalPrice: pricingSnapshot.originalPrice,
      price: pricingSnapshot.price,
      discountPercent: pricingSnapshot.discountPercent,
      discountSource: pricingSnapshot.discountSource,
      supportedPaymentAssets: getSupportedPaymentAssets(input.gateway.type),
    };
  }
}

/**
 * A plan's second part, narrowed to what a customer may see.
 *
 * The stored part also carries `internalSquads` — the operator's own Remnawave
 * squad identifiers — and this shape goes out on the PUBLIC catalog. Copying
 * the part wholesale would put them back in the open, which is exactly what the
 * first part's note above forbids; so the projection is explicit and by field.
 */
function mapCatalogSecondPart(
  part: ReturnType<typeof readPlanSecondPart>,
): PlanCatalogSecondPartInterface | null {
  if (part === null) return null;
  return {
    trafficLimit: part.trafficLimit,
    primaryLabel: part.primaryLabel,
    serverLabel: part.serverLabel,
    shownInApp: part.shownInApp,
  };
}
