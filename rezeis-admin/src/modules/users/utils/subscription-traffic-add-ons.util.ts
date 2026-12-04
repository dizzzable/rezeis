import { AddOnEntitlementState, AddOnLifetime, AddOnType } from '@prisma/client';

import type { PrismaService } from '../../../common/prisma/prisma.service';
import { entitlementEndBound } from '../../add-on-entitlements/domain/add-on-lifetime';
import { readAddOnTargetPart, type AddOnTargetPart } from '../../add-on-entitlements/domain/add-on-target-part';
import { readPlanSecondPart } from '../../plans/utils/plan-second-part.util';

/**
 * THE ADD-ON SHARE OF A SUBSCRIPTION'S TRAFFIC LIMIT, FOR THE OPERATOR.
 *
 * With the durable model on, the subscription's `trafficLimit` is its base
 * plus every ACTIVE traffic add-on (`EffectiveProjectionService`), and the
 * limit the operator edits on the user page is that total. Nothing said which
 * part of it was an add-on with an end of its own, so an operator could take
 * the whole number for the plan's and type a new total around it — and the
 * add-on's end then took its gigabytes out of what the operator meant to
 * give. The editor now says it next to the limit: «из них докупки: +50 ГБ до
 * 01.10 03:20 (по Москве)» (the owner, 25.09.2026).
 *
 * Read from the ACTIVE entitlements, as the projection counts them. Add-ons
 * bought before the durable model have no row: they are part of the base,
 * permanently (decided 24.09.2026), and are not an add-on share any more.
 *
 * ON A SUBSCRIPTION OF TWO PARTS there are two limits and two shares. An add-on
 * bought for the second part (`applicabilitySnapshot.targetPart`) is inside
 * `secondTrafficLimit`, not `trafficLimit`, and is said beside the second
 * part's limit — counted under the first it would name gigabytes the first
 * limit does not hold.
 */

const GIB = 1024 ** 3;

/** Add-ons of one subscription that end at the same moment, summed. */
export interface TrafficAddOnShareItem {
  /** Gigabytes they add, two decimals (the ledger keeps bytes). */
  readonly gb: number;
  /** When the panel takes them off (ISO); `null` for a row with no end. */
  readonly endsAt: string | null;
  /**
   * For add-ons that end with Remnawave's traffic reset: the reset itself —
   * the time to show, half an hour before `endsAt`. `null` otherwise.
   */
  readonly resetAt: string | null;
}

export interface TrafficAddOnShare {
  readonly totalGb: number;
  /** Soonest end first; one with no end last. */
  readonly items: readonly TrafficAddOnShareItem[];
}

/** The fields of an entitlement the share is made from. */
export interface TrafficAddOnRow {
  readonly subscriptionId: string;
  readonly totalValue: bigint;
  readonly lifetime: AddOnLifetime;
  readonly expiresAt: Date | null;
  readonly expiryEpoch: { readonly plannedEndsAt: Date } | null;
  /** Where the capture wrote the part it was bought for; absent or empty = the first part. */
  readonly applicabilitySnapshot?: unknown;
}

/** The part an entitlement counts for, as `EffectiveProjectionService` reads it. */
function partOf(row: TrafficAddOnRow): AddOnTargetPart {
  const snapshot = row.applicabilitySnapshot;
  const stored =
    typeof snapshot === 'object' && snapshot !== null && !Array.isArray(snapshot)
      ? readAddOnTargetPart((snapshot as Record<string, unknown>)['targetPart'])
      : null;
  return stored === 'secondary' ? 'secondary' : 'primary';
}

/**
 * The reset a traffic add-on ends with, by the one rule every reader of a
 * sold add-on uses (`entitlementEndBound`): one the subscription's earlier end
 * caps ends with the subscription, and names no reset.
 */
function resetOf(row: TrafficAddOnRow): Date | null {
  const bound = entitlementEndBound({
    lifetime: row.lifetime,
    expiresAt: row.expiresAt,
    epochPlannedEndsAt: row.expiryEpoch?.plannedEndsAt ?? null,
  });
  return bound === 'reset' && row.expiryEpoch !== null ? row.expiryEpoch.plannedEndsAt : null;
}

const round2 = (value: number): number => Math.round(value * 100) / 100;

/**
 * Each subscription's share, from its ACTIVE traffic entitlements; a
 * subscription with none is absent. `part` is whose limit the share is of: the
 * first part's `trafficLimit` — every add-on not bought for the second — or the
 * second part's `secondTrafficLimit`.
 */
export function summariseTrafficAddOns(
  rows: readonly TrafficAddOnRow[],
  part: AddOnTargetPart = 'primary',
): Map<string, TrafficAddOnShare> {
  const bySubscription = new Map<string, Map<string, { bytes: bigint; endsAt: Date | null; resetAt: Date | null }>>();
  for (const row of rows) {
    if (partOf(row) !== part) continue;
    const resetAt = resetOf(row);
    const key = `${row.expiresAt?.toISOString() ?? 'none'}|${resetAt?.toISOString() ?? ''}`;
    const groups = bySubscription.get(row.subscriptionId) ?? new Map();
    const group = groups.get(key) ?? { bytes: 0n, endsAt: row.expiresAt, resetAt };
    group.bytes += row.totalValue;
    groups.set(key, group);
    bySubscription.set(row.subscriptionId, groups);
  }
  const out = new Map<string, TrafficAddOnShare>();
  for (const [subscriptionId, groups] of bySubscription) {
    const items = [...groups.values()]
      .sort((left, right) => (left.endsAt?.getTime() ?? Infinity) - (right.endsAt?.getTime() ?? Infinity))
      .map((group) => ({
        gb: round2(Number(group.bytes) / GIB),
        endsAt: group.endsAt?.toISOString() ?? null,
        resetAt: group.resetAt?.toISOString() ?? null,
      }));
    const totalBytes = [...groups.values()].reduce((sum, group) => sum + group.bytes, 0n);
    out.set(subscriptionId, { totalGb: round2(Number(totalBytes) / GIB), items });
  }
  return out;
}

/** The two parts' shares of each subscription; the second is empty for a subscription of one part. */
export interface TrafficAddOnSharesByPart {
  readonly primary: Map<string, TrafficAddOnShare>;
  readonly secondary: Map<string, TrafficAddOnShare>;
}

/** Reads the ACTIVE traffic entitlements of these subscriptions and summarises them, per part. One query. */
export async function readTrafficAddOnShares(
  prisma: Pick<PrismaService, 'addOnEntitlement'>,
  subscriptionIds: readonly string[],
): Promise<TrafficAddOnSharesByPart> {
  if (subscriptionIds.length === 0) return { primary: new Map(), secondary: new Map() };
  const rows = await prisma.addOnEntitlement.findMany({
    where: {
      subscriptionId: { in: [...subscriptionIds] },
      state: AddOnEntitlementState.ACTIVE,
      type: AddOnType.EXTRA_TRAFFIC,
    },
    select: {
      subscriptionId: true,
      totalValue: true,
      lifetime: true,
      expiresAt: true,
      expiryEpoch: { select: { plannedEndsAt: true } },
      applicabilitySnapshot: true,
    },
  });
  return { primary: summariseTrafficAddOns(rows, 'primary'), secondary: summariseTrafficAddOns(rows, 'secondary') };
}

/**
 * The second part of a subscription of two parts, as the operator's card shows
 * it — or `null` for a subscription of one part, whose card says nothing new.
 */
export interface AdminSubscriptionSecondPart {
  /** The two labels of the plan's parts: the first part's, and the second's. */
  readonly primaryLabel: string;
  readonly serverLabel: string;
  readonly internalSquads: readonly string[];
  /** What the plan issued for the part, GB; `null` = unlimited. */
  readonly issuedTrafficLimit: number | null;
  /** The EFFECTIVE limit the second profile is given, GB; `null` = unlimited. What the operator edits. */
  readonly trafficLimit: number | null;
  /** The second Remnawave profile; `null` until the sync has created it. */
  readonly remnawaveId: string | null;
  /** The ACTIVE traffic add-ons inside `trafficLimit`; `null` when there are none. */
  readonly trafficAddOns: TrafficAddOnShare | null;
}

/**
 * The second part AS THE USER CARD RETURNS IT: the description above, plus the
 * three things only a LIVE read of the panel and the row itself can answer.
 *
 * Kept apart from {@link AdminSubscriptionSecondPart} on purpose. That one is
 * built by `describeAdminSecondPart`, which performs no I/O — a property its
 * callers and tests rely on — while these three fields cost a panel request and
 * belong to the controller that is already opening one per profile.
 *
 * The card names BOTH profiles an operator has to tell apart: the first is the
 * subscription's own (`remnawaveId`, `remnawaveProfileName`, `configUrl`), and
 * the second is this block. Without a name and a link here the operator followed
 * the card to the first profile only, and the second one read as a bare number
 * (the owner, 04.12.2026: «он уводит только на первую… надо, чтобы он обе
 * показывал как 2 в одной и с пометками»).
 */
export interface AdminSubscriptionSecondPartInfo extends AdminSubscriptionSecondPart {
  /**
   * The second profile's live `username` in Remnawave (`rz_john_sub-part2`),
   * read by `secondRemnawaveId`. `null` until the sync creates the profile, and
   * `null` — never an error — when the panel cannot answer, exactly as the first
   * part's name behaves.
   */
  readonly profileName: string | null;
  /** The second profile's live `description`; `null` when it was not read. */
  readonly profileDescription: string | null;
  /** `Subscription.secondConfigUrl` — the second profile's own link; `null` until the sync records it. */
  readonly configUrl: string | null;
}

export function describeAdminSecondPart(
  subscription: {
    readonly id: string;
    readonly secondPart: unknown;
    readonly secondTrafficLimit: number | null;
    readonly secondRemnawaveId: string | null;
  },
  secondPartAddOns: ReadonlyMap<string, TrafficAddOnShare>,
): AdminSubscriptionSecondPart | null {
  const part = readPlanSecondPart(subscription.secondPart);
  if (part === null) return null;
  return {
    primaryLabel: part.primaryLabel,
    serverLabel: part.serverLabel,
    internalSquads: [...part.internalSquads],
    issuedTrafficLimit: part.trafficLimit,
    trafficLimit: subscription.secondTrafficLimit,
    remnawaveId: subscription.secondRemnawaveId,
    trafficAddOns: secondPartAddOns.get(subscription.id) ?? null,
  };
}
