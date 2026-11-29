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
 *  - «ДО СБРОСА» ON A ROLLING PLAN IS NOT SOLD FOR THE SECOND PART. Such an
 *    add-on ends at Remnawave's reset, and a MONTH_ROLLING profile is reset on
 *    the day of month IT was created. The ledger counts that day from the first
 *    profile; the second one is created after it — on another day when a plan
 *    gained its second part later, or when Remnawave lost the profile and it
 *    was made again — and nothing records when. Sold anyway, the add-on would
 *    come off the second part on a day its counter was not reset. Calendar
 *    resets (day, week, month) happen to both profiles at once and are sold.
 *  - A RESET NEEDS A PROFILE TO RESET. Until the second profile is linked there
 *    is no counter to zero, and a paid reset of it could only be refunded.
 */
export function addressableParts(input: {
  readonly parts: SubscriptionPartsView;
  readonly type: AddOnType;
  /** The lifetime SOLD (`resolveEffectiveAddOnLifetime`), not the catalogue row's. */
  readonly lifetime: AddOnLifetime;
  readonly trafficResetStrategy: TrafficLimitStrategy;
  /** `Subscription.secondRemnawaveId !== null`. */
  readonly secondProfileLinked: boolean;
}): readonly AddOnTargetPart[] {
  if (!addressesPart(input.type)) return [];
  const targets: AddOnTargetPart[] = [];
  if (input.parts.primary.finite) targets.push('primary');
  if (input.parts.secondary.finite && secondPartCanTake(input)) targets.push('secondary');
  return targets;
}

function secondPartCanTake(input: {
  readonly type: AddOnType;
  readonly lifetime: AddOnLifetime;
  readonly trafficResetStrategy: TrafficLimitStrategy;
  readonly secondProfileLinked: boolean;
}): boolean {
  if (input.type === AddOnType.RESET_TRAFFIC) return input.secondProfileLinked;
  return !(
    input.lifetime === AddOnLifetime.UNTIL_NEXT_RESET &&
    input.trafficResetStrategy === TrafficLimitStrategy.MONTH_ROLLING
  );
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

/** What the refusal says beside its code. */
export function describeTargetPartRefusal(code: AddOnTargetPartRefusal): string {
  return code === ADD_ON_TARGET_PART_REFUSALS.required
    ? 'This subscription has two parts and both can take this add-on: say which one it is for (targetPart)'
    : 'This add-on cannot be applied to the requested part of this subscription';
}
