import { AddOnLifetime, AddOnType, TrafficLimitStrategy } from '@prisma/client';

import { readPlanSecondPart } from '../../plans/utils/plan-second-part.util';

/**
 * WHICH PART OF A SUBSCRIPTION A TRAFFIC ADD-ON IS FOR.
 *
 * A subscription of a plan of two parts is one row and two Remnawave profiles,
 * each with its own traffic limit and its own counter: the first part's are the
 * subscription's own columns, the second part's are `secondPart` /
 * `secondTrafficLimit`. Extra traffic and a traffic reset therefore have to say
 * which of the two they are for. Devices do not: both profiles share
 * `deviceLimit`, so a device add-on stays subscription-wide.
 *
 * The rule, asked ONCE here by the offer, the checkout and the free reset —
 * three copies of it is how a customer gets shown a part they cannot buy for:
 *
 *  - a part is FINITE when its effective limit is: the first by the traffic
 *    baseline the offer already judges (`isBaselineExtendable`), the second
 *    when `secondTrafficLimit` holds a limit. Extra traffic on an unlimited
 *    part adds nothing, and a reset of a counter nothing is measured against is
 *    a no-op nobody should pay for.
 *  - no finite part: the add-on is not offered. One: it is the target, and the
 *    customer is asked nothing. Two: the customer chooses.
 *
 * A subscription of ONE part has no parts at all (`null`), and nothing about
 * its offer, its checkout or its marker changes.
 */
export const ADD_ON_TARGET_PARTS = ['primary', 'secondary'] as const;
export type AddOnTargetPart = (typeof ADD_ON_TARGET_PARTS)[number];

/** The refusal codes the cabinet branches on (`SAFE_PRODUCT_CODES` lets them through). */
export const ADD_ON_TARGET_PART_REFUSALS = {
  /** Both parts can take the add-on and the request named neither. */
  required: 'ADDON_TARGET_PART_REQUIRED',
  /** The part named cannot take this add-on — or the subscription has one part. */
  unavailable: 'ADDON_TARGET_PART_UNAVAILABLE',
} as const;
export type AddOnTargetPartRefusal =
  (typeof ADD_ON_TARGET_PART_REFUSALS)[keyof typeof ADD_ON_TARGET_PART_REFUSALS];

/** The two parts as the cabinet is told about them: a label each, and whether it has a limit. */
export interface SubscriptionPartsView {
  readonly primary: { readonly label: string; readonly finite: boolean };
  readonly secondary: { readonly label: string; readonly finite: boolean };
}

export function readAddOnTargetPart(value: unknown): AddOnTargetPart | null {
  return value === 'primary' || value === 'secondary' ? value : null;
}

/** Extra traffic and a traffic reset address a part; devices never do. */
export function addressesPart(type: AddOnType): boolean {
  return type === AddOnType.EXTRA_TRAFFIC || type === AddOnType.RESET_TRAFFIC;
}

/**
 * Whether the second part's effective limit is a limit. `null` is unlimited;
 * a value below one gigabyte is one Remnawave cannot hold (it spells unlimited
 * as 0 bytes), so it is read as no limit rather than sold a top-up against.
 */
export function isSecondPartFinite(secondTrafficLimit: number | null): boolean {
  return secondTrafficLimit !== null && Number.isInteger(secondTrafficLimit) && secondTrafficLimit >= 1;
}

/**
 * The parts of this subscription, or `null` for a subscription of one part —
 * decided by its own `secondPart` snapshot, exactly as the profile sync decides
 * whether there is a second profile.
 */
export function describeSubscriptionParts(input: {
  readonly secondPart: unknown;
  readonly secondTrafficLimit: number | null;
  /** The first part's verdict: `isBaselineExtendable(EXTRA_TRAFFIC, baseline)`. */
  readonly primaryFinite: boolean;
}): SubscriptionPartsView | null {
  const part = readPlanSecondPart(input.secondPart);
  if (part === null) return null;
  return {
    primary: { label: part.primaryLabel, finite: input.primaryFinite },
    secondary: { label: part.serverLabel, finite: isSecondPartFinite(input.secondTrafficLimit) },
  };
}

/**
 * The parts ONE add-on can address, first part first: the finite ones, less
 * what cannot be delivered to the second part.
 *
 *  - «ДО СБРОСА» ON A ROLLING PLAN NEEDS BOTH PROFILES TO RESET ON ONE DAY.
 *    Such an add-on ends at Remnawave's reset, and a MONTH_ROLLING profile is
 *    reset on the UTC day IT was created — never in its first month
 *    (`reset-cycle-policy.ts`). The ledger counts the cycle from the first
 *    profile's anchor. The second profile is made seconds after the first, by
 *    the same sync job, so normally they share that day; but one made later —
 *    a plan that gained its second part, a profile Remnawave lost and the sync
 *    made again, a job that ran across midnight UTC — resets on another day.
 *    Sold anyway, the add-on would come off the second part on a day its
 *    counter was not zeroed, and the customer would be cut off with traffic
 *    still paid for. So it is sold for the second part only when both
 *    profiles' `createdAt` are known and fall on the same UTC date — the same
 *    day of month and the same first month. Calendar resets (day, week, month)
 *    happen to both profiles at once and are always sold.
 *  - A RESET NEEDS A PROFILE TO RESET. Until the second profile is linked there
 *    is no counter to zero, and a paid reset of it could only be refunded.
 */
export function addressableParts(input: {
  readonly parts: SubscriptionPartsView;
  readonly type: AddOnType;
  /** The lifetime SOLD (`resolveEffectiveAddOnLifetime`), not the catalogue row's. */
  readonly lifetime: AddOnLifetime;
  readonly trafficResetStrategy: TrafficLimitStrategy;
  /** The anchor the sale counts its reset cycle from: the baseline's `resetAnchorAt`. */
  readonly resetAnchorAt: Date | null;
  /** The second part's profile, as the subscription row holds it. */
  readonly second: SecondProfileFacts;
}): readonly AddOnTargetPart[] {
  if (!addressesPart(input.type)) return [];
  const targets: AddOnTargetPart[] = [];
  if (input.parts.primary.finite) targets.push('primary');
  if (input.parts.secondary.finite && secondPartCanTake(input)) targets.push('secondary');
  return targets;
}

/** `Subscription.secondRemnawaveId` and `secondRemnawaveProfileCreatedAt`. */
export interface SecondProfileFacts {
  readonly secondRemnawaveId: string | null;
  readonly secondRemnawaveProfileCreatedAt: Date | null;
}

function secondPartCanTake(input: {
  readonly type: AddOnType;
  readonly lifetime: AddOnLifetime;
  readonly trafficResetStrategy: TrafficLimitStrategy;
  readonly resetAnchorAt: Date | null;
  readonly second: SecondProfileFacts;
}): boolean {
  if (input.type === AddOnType.RESET_TRAFFIC) return input.second.secondRemnawaveId !== null;
  return input.lifetime !== AddOnLifetime.UNTIL_NEXT_RESET || secondPartSharesResetCycle(input);
}

/**
 * Whether Remnawave resets the second profile whenever it resets the first —
 * what a «до сброса» add-on of the second part stands on. Always, on a
 * calendar reset; on a rolling one, only when the second profile was created
 * on the UTC date the cycle is counted from. Asked at the sale
 * ({@link addressableParts}) and again at the capture, where the second
 * profile may have been made again in between.
 */
export function secondPartSharesResetCycle(input: {
  readonly trafficResetStrategy: TrafficLimitStrategy;
  readonly resetAnchorAt: Date | null;
  readonly second: Pick<SecondProfileFacts, 'secondRemnawaveProfileCreatedAt'>;
}): boolean {
  if (input.trafficResetStrategy !== TrafficLimitStrategy.MONTH_ROLLING) return true;
  return sameUtcDate(input.resetAnchorAt, input.second.secondRemnawaveProfileCreatedAt);
}

/** Both known, and the same calendar day in UTC — the clock Remnawave's rolling reset reads. */
function sameUtcDate(left: Date | null, right: Date | null): boolean {
  if (!(left instanceof Date) || !(right instanceof Date)) return false;
  if (Number.isNaN(left.getTime()) || Number.isNaN(right.getTime())) return false;
  return left.toISOString().slice(0, 10) === right.toISOString().slice(0, 10);
}

export type AddOnTargetPartResolution =
  /** Nothing to address: a subscription of one part, or a device add-on. */
  | { readonly kind: 'WHOLE' }
  | { readonly kind: 'PART'; readonly part: AddOnTargetPart }
  | { readonly kind: 'REFUSED'; readonly code: AddOnTargetPartRefusal };

/**
 * The part a request is for, or why it is refused.
 *
 *  - Nothing to choose from (`targetParts` absent — one part, or devices): the
 *    request may name nothing or the first part, which is the whole
 *    subscription; `secondary` is refused, never quietly read as the first.
 *  - Named: it must be one this add-on can address.
 *  - Not named: inferred when there is exactly one, required when there are two.
 *  - No part can take it (`targetParts` empty): refused whatever was named.
 */
export function resolveAddOnTargetPart(input: {
  /** `undefined` when the add-on addresses no part on this subscription. */
  readonly targetParts: readonly AddOnTargetPart[] | undefined;
  readonly requested: AddOnTargetPart | null;
}): AddOnTargetPartResolution {
  if (input.targetParts === undefined) {
    return input.requested === 'secondary'
      ? { kind: 'REFUSED', code: ADD_ON_TARGET_PART_REFUSALS.unavailable }
      : { kind: 'WHOLE' };
  }
  if (input.requested !== null) {
    return input.targetParts.includes(input.requested)
      ? { kind: 'PART', part: input.requested }
      : { kind: 'REFUSED', code: ADD_ON_TARGET_PART_REFUSALS.unavailable };
  }
  const only = input.targetParts[0];
  if (only === undefined) return { kind: 'REFUSED', code: ADD_ON_TARGET_PART_REFUSALS.unavailable };
  return input.targetParts.length === 1
    ? { kind: 'PART', part: only }
    : { kind: 'REFUSED', code: ADD_ON_TARGET_PART_REFUSALS.required };
}

/**
 * The entitlement line key of an add-on purchase: the add-on's id for the first
 * part and for a subscription of one part — what it always was, so a draft in
 * flight keeps its key — and the id with the part for the second.
 */
export function addOnSourceLineKey(addOnId: string, part: AddOnTargetPart | null): string {
  return part === 'secondary' ? `${addOnId}:secondary` : addOnId;
}

/**
 * The part a bought add-on counts for, as the customer's «Мои доп. услуги»
 * names it: only on a subscription of two parts, and only for traffic — the
 * one kind of entitlement that addresses a part. One bought before the parts
 * were told apart carries no part and counts for the first, which is what it
 * always raised. `undefined` leaves the key off the wire.
 */
export function entitlementTargetPart(
  row: { readonly type: AddOnType; readonly applicabilitySnapshot: unknown },
  /** `Subscription.secondPart` of the subscription the add-on is on. */
  secondPart: unknown,
): AddOnTargetPart | undefined {
  if (row.type !== AddOnType.EXTRA_TRAFFIC || readPlanSecondPart(secondPart) === null) return undefined;
  const snapshot = row.applicabilitySnapshot;
  const stored =
    typeof snapshot === 'object' && snapshot !== null && !Array.isArray(snapshot)
      ? readAddOnTargetPart((snapshot as Record<string, unknown>)['targetPart'])
      : null;
  return stored ?? 'primary';
}

/** What the refusal says beside its code. */
export function describeTargetPartRefusal(code: AddOnTargetPartRefusal): string {
  return code === ADD_ON_TARGET_PART_REFUSALS.required
    ? 'This subscription has two parts and both can take this add-on: say which one it is for (targetPart)'
    : 'This add-on cannot be applied to the requested part of this subscription';
}
