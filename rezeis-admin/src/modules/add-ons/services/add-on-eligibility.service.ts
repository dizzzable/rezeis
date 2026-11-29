import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import {
  AddOnLifetime,
  AddOnType,
  SubscriptionStatus,
  SubscriptionTermStatus,
  TrafficLimitStrategy,
} from '@prisma/client';

import { TrafficResetService } from './traffic-reset.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { readJsonObject } from '../../../common/utils/read-json-object.util';
import {
  type AddOnRolloutFlags,
  readAddOnRolloutFlags,
  resolveIntakeResetCapabilities,
} from '../../add-on-entitlements/add-on-rollout.config';
import {
  type AddOnEndBound,
  resolveAddOnLifetimeGrant,
  resolveEffectiveAddOnLifetime,
} from '../../add-on-entitlements/domain/add-on-lifetime';
import { isAddOnPurchaseDated } from '../../add-on-entitlements/domain/add-on-purchase-dating';
import {
  addressableParts,
  addressesPart,
  describeSubscriptionParts,
  type AddOnTargetPart,
  type SubscriptionPartsView,
} from '../../add-on-entitlements/domain/add-on-target-part';
import { deriveCutoverBaseline } from '../../add-on-entitlements/domain/cutover-baseline';
import {
  getResetCapability,
  ResetCapabilityMap,
  saleResetRule,
} from '../../add-on-entitlements/domain/reset-cycle-policy';
import {
  isBaselineExtendable,
  resolveConfiguredEntitlementBaseline,
} from '../../add-on-entitlements/services/configured-baseline.util';
import { AddOnSwitchesService } from '../../add-on-entitlements/switches/add-on-switches.service';
import { CABINET_CAPABILITY, type CabinetView } from '../../reiwa-peers/cabinet-capabilities';
import { RemnawaveProfileFactsService } from '../../remnawave/services/remnawave-profile-facts.service';
import { SettingsService } from '../../settings/services/settings.service';

/** «Сброс скоро»: the reset an add-on ends at is less than this far away (the owner's 24 h). */
export const RESET_SOON_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Whether a catalogue add-on is sold for `planId` (no plans listed = every plan). */
function appliesToPlan(addOn: { readonly applicablePlanIds: readonly string[] }, planId: string): boolean {
  return addOn.applicablePlanIds.length === 0 || addOn.applicablePlanIds.includes(planId);
}

/**
 * Always `NOW`: an add-on bought here starts at once. `TERM_START` belonged to
 * the add-ons sold with a renewal (stage 5), deleted on 24.09.2026; the
 * cabinet's reader still accepts both, so the field stays on the wire.
 */
export type AddOnActivation = 'NOW';

export interface AddOnEligibilityInfo {
  readonly eligible: true;
  readonly activation: AddOnActivation;
  /**
   * When the grant stops applying — `null` for an add-on that grants nothing.
   *
   * Nullable because of `RESET_TRAFFIC`: it is delivered the instant it is
   * bought and holds nothing afterwards, so any date here would be a claim
   * about a lifetime it does not have. Stamping `now` instead would have kept
   * the type simpler and shown the customer an offer that had already expired.
   */
  readonly expiresAt: string | null;
  /**
   * Whether this purchase is recorded in the ledger as an entitlement that ENDS
   * — at `expiresAt` — rather than as the legacy increment, which is permanent
   * (`isAddOnPurchaseDated`, the fulfilment's own gates). `true` only then:
   * with stage 2 off, for a subscription the purchase cannot bring into the
   * model, for a lifetime subscription, for a traffic reset, it is `false`, and
   * `expiresAt` is then no promise. The cabinet says «Действует до …» only on
   * `true` — and a cabinet meeting a panel older than the field, which sends
   * none, says nothing.
   */
  readonly dated: boolean;
  readonly explanationCode: string;
  /**
   * Which bound `expiresAt` is: Remnawave's traffic reset, or the
   * subscription's end when that comes first (or the add-on lasts until it).
   * `null` for a traffic reset, which has no end.
   */
  readonly endsBound: AddOnEndBound | null;
  /**
   * Remnawave's reset instant a reset-scoped add-on runs up to — the moment the
   * customer is shown («до сброса трафика 01.10 в 03:20»); `expiresAt` is half
   * an hour later, when the panel takes it off. Set whenever the add-on is
   * sold until the next reset, even when the subscription's end cuts it
   * short; `null` otherwise.
   */
  readonly nextResetAt: string | null;
  /** The add-on ends at a reset less than 24 hours away: the cabinet warns before payment. */
  readonly resetSoon: boolean;
}

export interface EligibleAddOn {
  readonly id: string;
  readonly revision: number;
  readonly name: string;
  readonly description: string | null;
  readonly type: AddOnType;
  readonly icon: string | null;
  readonly value: number;
  /**
   * The lifetime SOLD — `resolveEffectiveAddOnLifetime`, not the catalogue
   * row: devices and a traffic reset always «до конца подписки», traffic «до
   * следующего сброса» on a plan that resets once stage 4 is on.
   */
  readonly lifetime: AddOnLifetime;
  readonly eligibility: AddOnEligibilityInfo;
  readonly prices: ReadonlyArray<{ readonly currency: string; readonly price: string }>;
  /**
   * `RESET_TRAFFIC` only, `null` on everything else.
   *
   * Present so the cabinet can render "free" instead of a price WITHOUT
   * deciding anything: the count is the server's, and the server re-checks it
   * again when the reset is actually claimed. A client that computed this
   * itself would let two open tabs each believe they held the last free use.
   */
  readonly freeAllowance: {
    readonly freeUsesPerTerm: number;
    readonly freeRemaining: number;
    readonly isFree: boolean;
  } | null;
  /**
   * Only on a subscription of TWO parts, and only on extra traffic and a
   * traffic reset: the parts this add-on can address, first part first
   * (`add-on-target-part.ts`). One entry — the purchase is for that part and
   * the customer is asked nothing; two — the cabinet asks, and the checkout
   * refuses a purchase that names neither. Absent on a subscription of one
   * part and on a device add-on, which is for the whole subscription.
   */
  readonly targetParts?: readonly AddOnTargetPart[];
}

export interface AddOnEligibilityResult {
  readonly contractVersion: 2;
  readonly availability: 'AVAILABLE' | 'EMPTY';
  readonly target: { readonly subscriptionId: string; readonly termId: string; readonly planId: string } | null;
  readonly addOns: readonly EligibleAddOn[];
  /**
   * The operator's «Часовой пояс» (Settings → «Платформа»), IANA, in which
   * every date here is to be shown, zone named; `null` when none is set, and
   * the dates are then UTC. The partner hold carries the same value.
   */
  readonly displayTimeZone: string | null;
  /**
   * The two parts of a subscription of a plan of two parts — the label of
   * each, and whether it has a traffic limit an add-on can address. Absent for
   * a subscription of one part: nothing on its wire changes.
   */
  readonly parts?: SubscriptionPartsView;
}

const EMPTY_RESULT = (): AddOnEligibilityResult => ({
  contractVersion: 2,
  availability: 'EMPTY',
  target: null,
  addOns: [],
  displayTimeZone: null,
});

/**
 * Subscription/term-specific add-on eligibility (contract v2).
 *
 * ── The term is not the whole baseline ────────────────────────────────────
 *
 * A `SubscriptionTerm` records what the customer BOUGHT, minted from the plan
 * and never mutated afterwards. It is NOT automatically what this ONE
 * subscription is entitled to: an operator can configure a single customer from
 * the admin Users page while that customer keeps being billed for the plan, and
 * that individually-configured value is deliberately preserved rather than
 * reset. Judging an OFFER against the term alone is therefore how a customer
 * gets sold an add-on that changes nothing — an operator-set unlimited
 * (`deviceLimit <= 0`, `trafficLimit === null`) is ABSORBING, so
 * `addDeviceLimit(null, …)` / `addTrafficLimit(null, …)` swallow the whole
 * contribution while the term's finite number still reads as extendable.
 *
 * So the offer is judged against the SAME baseline the fulfillment side builds:
 * {@link resolveConfiguredEntitlementBaseline}, the shared reader of the
 * override rule that `EffectiveProjectionService`, the direct-purchase checkout
 * and both capture paths also call. It is CALLED, never re-derived — a second
 * copy of that rule is a defect on the day the two disagree, and that day
 * already happened once between this file and checkout. The rule itself,
 * including why UNDECIDABLE stays separate from OVERRIDDEN, lives in
 * `../../add-on-entitlements/domain/entitlement-baseline.ts`.
 *
 * The no-term fallback needs no such correction: it derives the baseline from
 * the subscription's OWN columns, so the operator's value is already the
 * baseline there.
 *
 * ── Resource rules ────────────────────────────────────────────────────────
 *
 * Eligibility is computed against the subscription's authoritative baseline
 * (canonical `null` = unlimited), NOT the plan alone:
 *  - EXTRA_TRAFFIC is eligible only for a finite traffic baseline.
 *  - EXTRA_DEVICES is eligible only for a finite device baseline (this closes
 *    the legacy footgun where a device add-on turned an unlimited profile
 *    finite).
 *  - `UNTIL_SUBSCRIPTION_END` expires at the term end (requires a term end).
 *  - `UNTIL_NEXT_RESET` binds expiry to Remnawave's next traffic reset, capped
 *    by the subscription's end, and is for TRAFFIC only: device add-ons (and a
 *    traffic reset) always last until the end of the subscription — a device
 *    slot that ended at a traffic reset would be taken away at every reset.
 *    Which lifetime is sold is decided by the panel, not the catalogue row
 *    (`resolveEffectiveAddOnLifetime`): traffic on a plan that resets lasts
 *    until the reset while stage 4 («Докупка трафика до сброса») is on for the
 *    plan's strategy, and until the subscription's end on a plan that never
 *    resets.
 *
 * Only eligible add-ons are returned; ineligible ones are withheld. This
 * endpoint is authoritative for discovery but never for money — checkout
 * re-validates and prices server-side.
 *
 * ── Dated, or permanent ───────────────────────────────────────────────────
 *
 * `expiresAt` is when the grant WOULD end; `dated` says whether it will —
 * whether the purchase is recorded in the ledger with that end, or is the
 * legacy increment, which never ends (stage 2 off, a subscription the purchase
 * cannot bring into the model, a lifetime subscription). The rule is the
 * fulfilment's, in `isAddOnPurchaseDated`; the cabinet shows a date only when
 * `dated` is true.
 *
 * Baseline resolution prefers the subscription's ACTIVE durable term. When no
 * term exists yet (pre-cutover; rollout flags default OFF) it falls back to a
 * synthetic baseline derived server-side from the subscription's OWN columns +
 * planSnapshot via the same pure {@link deriveCutoverBaseline} the cutover uses
 * (with `resetAnchorAt = startsAt`). This keeps discovery authoritative and
 * drift-free: it matches the term the cutover WOULD create and keys off the
 * same `planSnapshot.id` that checkout validates against — never the client's
 * cached plan snapshot.
 */
@Injectable()
export class AddOnEligibilityService {
  public constructor(
    private readonly prismaService: PrismaService,
    private readonly trafficResetService: TrafficResetService,
    /** The stage switches; `@Optional()` only for the specs that build this by hand. */
    @Optional() private readonly addOnSwitches?: AddOnSwitchesService,
    /**
     * For the operator's «Часовой пояс» the dates are shown in; `@Optional()`
     * only for the specs that build this by hand — without it the zone is UTC.
     */
    @Optional() private readonly settingsService?: SettingsService,
    /**
     * The one read of a Remnawave profile's `createdAt` a MONTH_ROLLING sale
     * needs when nothing has told the panel yet (P2); `@Optional()` only for
     * the specs that build this by hand — without it such a sale is withheld.
     */
    @Optional() private readonly profileFacts?: RemnawaveProfileFactsService,
  ) {}

  /**
   * `audience` is the cabinet the offer is FOR — what it can show
   * (`ReiwaPeerRegistry`: the caller's own headers, or what the panel recorded
   * about the web). Required, with no default, so every caller says whose
   * screen this is; a spec passes `CabinetView.all()`.
   */
  public async listForSubscription(
    subscriptionId: string,
    owner: { readonly userId?: string; readonly telegramId?: string } | undefined,
    audience: CabinetView,
  ): Promise<AddOnEligibilityResult> {
    const subscription = await this.prismaService.subscription.findUnique({
      where: { id: subscriptionId },
      select: {
        id: true,
        userId: true,
        status: true,
        trafficLimit: true,
        deviceLimit: true,
        expiresAt: true,
        createdAt: true,
        planSnapshot: true,
        remnawaveProfileCreatedAt: true,
        // The second part of a subscription of two parts: what a traffic
        // add-on may be addressed to (`add-on-target-part.ts`).
        secondPart: true,
        secondTrafficLimit: true,
        secondRemnawaveId: true,
        secondRemnawaveProfileCreatedAt: true,
      },
    });
    if (subscription === null) {
      throw new NotFoundException('Subscription not found');
    }

    // Ownership scoping: when a caller identity is supplied (the reiwa cabinet
    // discovery path), the subscription MUST belong to that user — otherwise a
    // 404 (never leak another user's eligibility / plan / expiry). Trusted
    // in-process callers that have already resolved ownership (e.g. renewal
    // pricing) omit `owner` and skip this check. Mirrors the add-on checkout
    // ownership gate exactly.
    if (owner !== undefined) {
      const ownerUserId = await this.resolveOwnerUserId(owner);
      if (subscription.userId !== ownerUserId) {
        throw new NotFoundException('Subscription not found');
      }
    }
    if (
      subscription.status !== SubscriptionStatus.ACTIVE &&
      subscription.status !== SubscriptionStatus.LIMITED
    ) {
      return EMPTY_RESULT();
    }

    const term = await this.prismaService.subscriptionTerm.findFirst({
      where: { subscriptionId, status: SubscriptionTermStatus.ACTIVE },
      select: {
        id: true,
        planId: true,
        startsAt: true,
        endsAt: true,
        baseTrafficLimitBytes: true,
        baseDeviceLimit: true,
        trafficResetStrategy: true,
        resetAnchorAt: true,
      },
    });
    // The rule a sale counts by is the one the subscriber is moving to: a plan
    // edit whose follow has not reached it yet (review R4-02, `saleResetRule`).
    const saleRule =
      term === null
        ? null
        : saleResetRule({
            term,
            planSnapshot: subscription.planSnapshot,
            profileCreatedAt: subscription.remnawaveProfileCreatedAt ?? null,
          });

    // Prefer the ACTIVE durable term; otherwise derive a synthetic baseline
    // from the subscription's own columns (still server-side, no client drift).
    // On the term path the resource limits pass through
    // `resolveConfiguredBaseline` so an individually-configured limit is the
    // one the offer is judged against; the fallback already reads those
    // columns directly.
    const resolved =
      term === null || saleRule === null
        ? this.deriveFallbackBaseline(subscription)
        : {
            termId: term.id,
            planId: term.planId ?? '',
            baseline: {
              endsAt: term.endsAt,
              subscriptionEndsAt: subscription.expiresAt,
              ...(await this.resolveConfiguredBaseline(subscriptionId, term, subscription)),
              trafficResetStrategy: saleRule.strategy,
              resetAnchorAt: saleRule.anchorAt,
            },
          };

    const catalog = await this.prismaService.addOn.findMany({
      where: { isActive: true, archivedAt: null },
      include: { prices: true },
      orderBy: [{ orderIndex: 'asc' }],
    });

    // ONE read of the stage switches for the whole listing: the capability map,
    // the Remnawave zone and the dating all come from it, so a switch flipped
    // mid-listing cannot make them disagree about one add-on.
    const flags = await readAddOnRolloutFlags(this.addOnSwitches);
    const capabilities = this.getResetCapabilities(flags);
    const now = new Date();
    const dating = await this.readPurchaseDating(subscriptionId, term, subscription.expiresAt, now, flags);

    // P2: a MONTH_ROLLING term whose anchor the panel has not heard yet. The
    // Remnawave profile's `createdAt` is read ONCE — outside any transaction,
    // 3 s at most, stamped for the next time — and only when it decides
    // something: «до сброса» is sold for the strategy and traffic is on sale
    // for the plan. Still unknown, the traffic add-on is withheld.
    let baseline = resolved.baseline;
    if (
      term !== null &&
      baseline.resetAnchorAt === null &&
      baseline.trafficResetStrategy === TrafficLimitStrategy.MONTH_ROLLING &&
      getResetCapability('MONTH_ROLLING', capabilities) === 'ENABLED' &&
      this.profileFacts !== undefined &&
      catalog.some((addOn) => addOn.type === AddOnType.EXTRA_TRAFFIC && appliesToPlan(addOn, resolved.planId))
    ) {
      const createdAt = await this.profileFacts.readProfileCreatedAtOnce(subscriptionId, now);
      if (createdAt !== null) baseline = { ...baseline, resetAnchorAt: createdAt };
    }

    // The two parts of a subscription of two parts, `null` for one part. The
    // first part is finite by the very verdict the traffic offer has always
    // used; the second by its own effective limit.
    const parts = describeSubscriptionParts({
      secondPart: subscription.secondPart,
      secondTrafficLimit: subscription.secondTrafficLimit,
      primaryFinite: isBaselineExtendable(AddOnType.EXTRA_TRAFFIC, baseline),
    });

    const addOns: EligibleAddOn[] = [];
    for (const addOn of catalog) {
      if (!appliesToPlan(addOn, resolved.planId)) continue;

      // On two parts, traffic is on sale while EITHER part has a limit: an
      // unlimited first part no longer withholds a top-up of the second.
      const partAddressed = parts !== null && addressesPart(addOn.type);
      const evaluated = this.evaluate(
        addOn.type,
        addOn.lifetime,
        baseline,
        capabilities,
        now,
        flags.remnawaveTimeZone,
        partAddressed ? parts.primary.finite || parts.secondary.finite : undefined,
      );
      if (evaluated === null) continue;
      const { lifetime, ...offered } = evaluated;
      // Which of the parts THIS add-on can be bought for; none — it is not
      // offered, the same as an add-on with nothing finite to extend.
      const targetParts = partAddressed
        ? addressableParts({
            parts,
            type: addOn.type,
            lifetime,
            trafficResetStrategy: baseline.trafficResetStrategy,
            resetAnchorAt: baseline.resetAnchorAt,
            second: subscription,
          })
        : undefined;
      if (targetParts !== undefined && targetParts.length === 0) continue;
      // «ДО СБРОСА» ONLY TO A CABINET THAT CAN SHOW IT (pair reliability,
      // 26.09.2026). Reiwa 0.9.7.52 and older print such an add-on as
      // «Действует до 01.10.26» — no word of the reset, by the phone's clock,
      // and no warning of a reset less than a day away — so the customer pays
      // for traffic without being told it ends at the reset. Withheld from
      // that cabinet rather than sold under another lifetime: «до конца
      // подписки» would give away every month what stage 4 exists to stop, and
      // the checkout refuses it for the same audience. Devices, traffic on a
      // plan without a reset and «Сброс трафика» are «до конца подписки» and
      // are not touched.
      if (lifetime === AddOnLifetime.UNTIL_NEXT_RESET && !audience.can(CABINET_CAPABILITY.addonResetEnd)) continue;
      const eligibility: AddOnEligibilityInfo = {
        ...offered,
        dated:
          offered.expiresAt !== null &&
          isAddOnPurchaseDated({ type: addOn.type, lifetime, ...dating }),
      };

      addOns.push({
        id: addOn.id,
        revision: addOn.revision,
        name: addOn.name,
        description: addOn.description,
        type: addOn.type,
        icon: addOn.icon,
        value: addOn.value,
        lifetime,
        eligibility,
        freeAllowance:
          addOn.type === AddOnType.RESET_TRAFFIC
            ? await this.trafficResetService.describeAllowance({
                subscriptionId,
                termId: resolved.termId,
                addOnId: addOn.id,
                freeUsesPerTerm: addOn.freeUsesPerTerm,
              })
            : null,
        prices: addOn.prices.map((p) => ({ currency: p.currency, price: p.price.toString() })),
        ...(targetParts === undefined ? {} : { targetParts }),
      });
    }

    return {
      contractVersion: 2,
      availability: addOns.length > 0 ? 'AVAILABLE' : 'EMPTY',
      target: { subscriptionId, termId: resolved.termId, planId: resolved.planId },
      addOns,
      displayTimeZone: await this.readDisplayTimeZone(),
      ...(parts === null ? {} : { parts }),
    };
  }

  /** The operator's «Часовой пояс», or `null` (UTC) — never a reason to fail the listing. */
  private async readDisplayTimeZone(): Promise<string | null> {
    if (this.settingsService === undefined) return null;
    try {
      return (await this.settingsService.getPlatformBranding()).timezone;
    } catch {
      return null;
    }
  }

  /**
   * What `isAddOnPurchaseDated` needs about this subscription, read once per
   * listing: the flags, its terms, its expiry. With stage 2 off no purchase is
   * dated, and the term reads are skipped.
   */
  private async readPurchaseDating(
    subscriptionId: string,
    activeTerm: { readonly endsAt: Date | null } | null,
    subscriptionExpiresAt: Date | null,
    now: Date,
    flags: AddOnRolloutFlags,
  ): Promise<{
    readonly flags: { readonly directPurchase: boolean; readonly entitlementShadow: boolean };
    readonly activeTerm: { readonly endsAt: Date | null } | null;
    readonly hasAnyTerm: boolean;
    readonly subscriptionExpiresAt: Date | null;
    readonly now: Date;
  }> {
    const base = { flags, activeTerm, subscriptionExpiresAt, now };
    if (!flags.directPurchase) return { ...base, hasAnyTerm: activeTerm !== null };
    const hasAnyTerm =
      activeTerm !== null ||
      (await this.prismaService.subscriptionTerm.findFirst({ where: { subscriptionId }, select: { id: true } })) !==
        null;
    return { ...base, hasAnyTerm };
  }

  /**
   * Resolves the canonical owner userId from a reiwa_id or a Telegram id
   * (mirrors the add-on checkout resolution). Any failure to resolve maps to a
   * 404 on the caller side rather than leaking whether the id/subscription
   * exists.
   */
  private async resolveOwnerUserId(owner: {
    readonly userId?: string;
    readonly telegramId?: string;
  }): Promise<string> {
    if (typeof owner.userId === 'string' && owner.userId.length > 0) {
      return owner.userId;
    }
    if (typeof owner.telegramId === 'string' && owner.telegramId.length > 0) {
      // A non-numeric telegramId would make BigInt() throw a raw 500; treat any
      // unresolvable identity as a 404 (never leak, never crash).
      if (!/^\d+$/.test(owner.telegramId)) {
        throw new NotFoundException('Subscription not found');
      }
      const user = await this.prismaService.user.findFirst({
        where: { telegramId: BigInt(owner.telegramId) },
        select: { id: true },
      });
      if (user === null) {
        throw new NotFoundException('Subscription not found');
      }
      return user.id;
    }
    throw new NotFoundException('Subscription not found');
  }

  /**
   * No-term fallback: synthesize only the non-reset authoritative baseline from
   * the subscription's own columns + planSnapshot. `subscription.createdAt`
   * is local provenance, not a trustworthy panel reset anchor (especially for
   * MONTH_ROLLING), so reset-scoped add-ons remain fail-closed until a durable
   * ACTIVE term carries a panel-derived `resetAnchorAt`.
   *
   * `termId` is `''` (sentinel) — nothing reads it for logic and the v2 Zod
   * contract accepts an empty string.
   */
  private deriveFallbackBaseline(subscription: {
    readonly trafficLimit: number | null;
    readonly deviceLimit: number;
    readonly expiresAt: Date | null;
    readonly createdAt: Date;
    readonly planSnapshot: unknown;
  }): {
    readonly termId: string;
    readonly planId: string;
    readonly baseline: {
      readonly endsAt: Date | null;
      readonly subscriptionEndsAt: Date | null;
      readonly baseTrafficLimitBytes: bigint | null;
      readonly baseDeviceLimit: number | null;
      readonly trafficResetStrategy: TrafficLimitStrategy;
      readonly resetAnchorAt: Date | null;
    };
  } {
    const snapshot = readJsonObject(subscription.planSnapshot);
    const strategy =
      typeof snapshot['trafficLimitStrategy'] === 'string'
        ? (snapshot['trafficLimitStrategy'] as string)
        : null;
    const planId = typeof snapshot['id'] === 'string' ? (snapshot['id'] as string) : '';

    const baseline = deriveCutoverBaseline({
      trafficLimit: subscription.trafficLimit,
      deviceLimit: subscription.deviceLimit,
      trafficLimitStrategy: strategy,
      createdAt: subscription.createdAt,
      expiresAt: subscription.expiresAt,
    });

    return {
      termId: '',
      planId,
      baseline: {
        endsAt: baseline.endsAt,
        subscriptionEndsAt: subscription.expiresAt,
        baseTrafficLimitBytes: baseline.baseTrafficLimitBytes,
        baseDeviceLimit: baseline.baseDeviceLimit,
        trafficResetStrategy: baseline.trafficResetStrategy,
        resetAnchorAt: null,
      },
    };
  }

  /**
   * The ACTIVE term's resource baseline with the operator's individually
   * configured limits substituted in — the SAME baseline
   * `EffectiveProjectionService.recomputeInTransaction` builds when this
   * purchase is fulfilled, produced by the SAME
   * {@link resolveConfiguredEntitlementBaseline} call that the direct-purchase
   * checkout and both capture paths make. Offer, checkout, capture and
   * fulfillment therefore cannot disagree about whether a limit is finite.
   *
   * This is deliberately a two-field adapter and nothing more: the shared
   * reader owns the projection read, the `?? 0` fallback and the override rule
   * (INHERITED / OVERRIDDEN / UNDECIDABLE, and the deliberate separation of the
   * last two). None of them is restated here.
   */
  private async resolveConfiguredBaseline(
    subscriptionId: string,
    term: {
      readonly baseTrafficLimitBytes: bigint | null;
      readonly baseDeviceLimit: number | null;
    },
    subscription: {
      readonly trafficLimit: number | null;
      readonly deviceLimit: number;
      readonly planSnapshot: unknown;
    },
  ): Promise<{
    readonly baseTrafficLimitBytes: bigint | null;
    readonly baseDeviceLimit: number | null;
  }> {
    const baseline = await resolveConfiguredEntitlementBaseline(this.prismaService, {
      subscriptionId,
      term,
      subscription,
    });
    return {
      baseTrafficLimitBytes: baseline.baseTrafficLimitBytes,
      baseDeviceLimit: baseline.baseDeviceLimit,
    };
  }

  /**
   * `baseline` is the subscription's authoritative baseline, NOT the raw term:
   * on the term path it has already been through
   * {@link resolveConfiguredBaseline}. Reading `term.base*` here again would
   * re-open the offer↔fulfillment gap this method's first two checks close.
   */
  private evaluate(
    type: AddOnType,
    lifetime: AddOnLifetime,
    baseline: {
      readonly endsAt: Date | null;
      readonly subscriptionEndsAt: Date | null;
      readonly baseTrafficLimitBytes: bigint | null;
      readonly baseDeviceLimit: number | null;
      readonly trafficResetStrategy: TrafficLimitStrategy;
      readonly resetAnchorAt: Date | null;
    },
    capabilities: ResetCapabilityMap,
    now: Date,
    remnawaveTimeZone: string | undefined,
    /**
     * Whether there is a finite limit for this add-on to act on. Passed only
     * for a traffic add-on on a subscription of two parts, where either
     * part's limit will do (`add-on-target-part.ts`); otherwise the shared
     * predicate over `baseline`, as it has always been.
     */
    extendable: boolean = isBaselineExtendable(type, baseline),
  ): (Omit<AddOnEligibilityInfo, 'dated'> & { readonly lifetime: AddOnLifetime }) | null {
    // Resource-baseline eligibility: an add-on can only extend a FINITE limit.
    // The predicate is shared with the direct-purchase checkout and both
    // capture paths so the OFFER and the money paths cannot answer it
    // differently — an offer nobody can buy was exactly the defect that put
    // this call here. The two encodings, and why they are not "harmonised",
    // are documented on {@link isBaselineExtendable}.
    if (!extendable) {
      return null;
    }

    // The LIFETIME axis — "until when can this actually be delivered?" — is the
    // shared {@link resolveAddOnLifetimeGrant}, not a rule restated here. It is
    // the same function the direct-purchase CHECKOUT calls with the same
    // capability map, so an add-on this listing withholds for a lifetime reason
    // cannot be bought through a crafted or stale checkout either. Until that
    // call existed the checkout asked nothing about lifetime, drafted anyway,
    // and the intake fell through to the PERMANENT legacy increment.
    //
    // Both arms activate NOW: an offer is a direct purchase, which the capture
    // path activates at the transaction's creation instant.
    // ── A RESET HAS NO LIFETIME, AND THAT IS NOT AN OVERSIGHT ─────────────
    //
    // `resolveAddOnLifetimeGrant` answers "until when can this be delivered?".
    // For a grant that is the whole question. A reset is delivered the instant
    // it is bought — the counter is at zero and there is nothing left to hold,
    // expire or revoke — so asking would either withhold the offer (no term
    // end, `NO_RESET` strategy) or stamp an `expiresAt` on something that
    // cannot outlive its own delivery.
    //
    // It also must not bind to a reset EPOCH. Epochs carry the expiry of extra
    // gigabytes somebody paid for, and an out-of-cycle reset moving that
    // boundary would shorten goods already sold. Those live out their term; a
    // reset zeroes consumption and touches nothing else.
    if (type === AddOnType.RESET_TRAFFIC) {
      return {
        lifetime: resolveEffectiveAddOnLifetime({
          type,
          catalogLifetime: lifetime,
          trafficResetStrategy: baseline.trafficResetStrategy,
          capabilities,
        }),
        eligible: true,
        activation: 'NOW',
        expiresAt: null,
        explanationCode: 'RESET_TRAFFIC_IMMEDIATE',
        endsBound: null,
        nextResetAt: null,
        resetSoon: false,
      };
    }

    const grant = resolveAddOnLifetimeGrant({
      type,
      lifetime,
      baseline,
      capabilities,
      now,
      timeZone: remnawaveTimeZone,
    });
    if (grant === null) return null;
    return {
      lifetime: grant.lifetime,
      eligible: true,
      activation: 'NOW',
      expiresAt: grant.expiresAt.toISOString(),
      explanationCode: grant.explanationCode,
      endsBound: grant.endsBound,
      nextResetAt: grant.resetAt === null ? null : grant.resetAt.toISOString(),
      // The warning is about the reset ending the add-on, so only when the
      // reset is what ends it: an add-on the subscription's end cuts short ends
      // by that date, which the customer is shown instead.
      resetSoon:
        grant.endsBound === 'reset' &&
        grant.resetAt !== null &&
        grant.resetAt.getTime() - now.getTime() < RESET_SOON_WINDOW_MS,
    };
  }

  /**
   * OFFER-side reset-capability seam. The rule — a reset strategy is usable for
   * SELLING a `UNTIL_NEXT_RESET` add-on only when its `reset_expiry_<strategy>`
   * flag is on AND `directPurchase` is on — is
   * {@link resolveIntakeResetCapabilities} and is NOT restated here: the
   * direct-purchase checkout has to apply the identical gate, and the moment
   * there were two copies of it the offer and the checkout could disagree about
   * whether a lifetime can be honoured. That is the same class of defect the
   * resource axis already suffered between these two files.
   *
   * This stays a `protected` method rather than becoming a direct call at the
   * use site because it is the seam a test subclasses to fix a capability map
   * without touching the switches or `process.env`.
   */
  protected getResetCapabilities(flags: AddOnRolloutFlags): ResetCapabilityMap {
    return resolveIntakeResetCapabilities(flags);
  }
}
