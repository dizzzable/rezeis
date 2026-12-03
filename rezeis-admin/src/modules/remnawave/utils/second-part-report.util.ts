import { SubscriptionStatus } from '@prisma/client';

import {
  EVENT_TYPES,
  type SystemEventCategory,
  type SystemEventSeverity,
} from '../../../common/services/system-events.service';
import type { PlanSecondPart } from '../../plans/utils/plan-second-part.util';

/**
 * WHAT THE SECOND PROFILE OF A SUBSCRIPTION OF TWO PARTS MAY SAY ABOUT ITS PART.
 *
 * Every state the second profile reports about itself stays its own — the
 * subscription's state is the first profile's (`RemnawaveWebhookService.
 * handleSecondProfileEvent`). Two reports are nonetheless the customer's
 * business and the operator's, because they are about what the part was sold
 * as — its traffic (the owner, 29.11):
 *
 *  - `user.limited`: the part's traffic is spent and its servers stopped. The
 *    customer is told «Трафик «<part>» закончился» (`second_part_limited`),
 *    the operator gets the card of `remnawave.user.second_part_limited`;
 *  - `user.bandwidth_usage_threshold_reached`: the part's traffic crossed one
 *    of the thresholds set in Remnawave. The operator gets the card of
 *    `remnawave.user.second_part_bandwidth_threshold` — where the first
 *    part's threshold goes, which tells the customer nothing by itself either.
 *
 * Their own types, never the subscription's: «Подписка ограничена», a pop-up
 * bound to «трафик закончился», an outbound webhook — every reader of the
 * first part's two types takes them for the whole subscription.
 */
export const SECOND_PART_EVENT_MAP: Readonly<
  Record<string, { readonly type: string; readonly category: SystemEventCategory; readonly severity: SystemEventSeverity }>
> = {
  'user.limited': { type: EVENT_TYPES.REMNAWAVE_USER_SECOND_PART_LIMITED, category: 'REMNAWAVE', severity: 'WARNING' },
  'user.bandwidth_usage_threshold_reached': {
    type: EVENT_TYPES.REMNAWAVE_SECOND_PART_BANDWIDTH_THRESHOLD,
    category: 'REMNAWAVE',
    severity: 'WARNING',
  },
};

const GIB = 1024 ** 3;

/** What one such report is, against the subscription as it is now. */
export type SecondPartReportVerdict =
  | 'ANNOUNCE'
  /** The subscription is not running: what one of its parts reports concerns nobody. */
  | 'NOT_LIVE'
  /** The subscription has no second part any more. */
  | 'NO_PART'
  /** The part's limit has been raised (or lifted) since the report was stamped. */
  | 'LIMIT_RAISED';

/**
 * Whether a traffic report about the second part is still true of the
 * subscription — read before anybody is told.
 *
 *  - only a RUNNING subscription (ACTIVE, or LIMITED by its first part): an
 *    expired or disabled one has no servers of either part to speak of;
 *  - only while it HAS a second part;
 *  - and only while the part's limit is not above the one the report was made
 *    against (`trafficLimitBytes` in the event): a top-up the customer bought
 *    for the part, an operator's raise or an unlimited part since make it a
 *    report about a limit that no longer stands — the one thing a customer who
 *    has just paid must not be told is that the traffic ran out. A report that
 *    states no limit is taken as it is.
 */
export function secondPartReportVerdict(input: {
  readonly status: SubscriptionStatus;
  readonly part: PlanSecondPart | null;
  /** `Subscription.secondTrafficLimit` now, GB; `null` = unlimited. */
  readonly secondTrafficLimit: number | null;
  /** The limit the event was stamped against, bytes; `null` when it states none. */
  readonly reportedLimitBytes: number | null;
}): SecondPartReportVerdict {
  if (input.status !== SubscriptionStatus.ACTIVE && input.status !== SubscriptionStatus.LIMITED) return 'NOT_LIVE';
  if (input.part === null) return 'NO_PART';
  if (input.secondTrafficLimit === null) return 'LIMIT_RAISED';
  if (input.reportedLimitBytes !== null && input.reportedLimitBytes > 0 && input.secondTrafficLimit * GIB > input.reportedLimitBytes) {
    return 'LIMIT_RAISED';
  }
  return 'ANNOUNCE';
}

/**
 * The part's traffic as the notice prints it (`{{partTraffic}}`): gigabytes,
 * two decimals, from the event's own numbers — the second profile's used
 * counter and its limit — with the subscription's `secondTrafficLimit` for a
 * limit the event does not state. A fact the event lacks is left out, and the
 * line says only what is known.
 */
export function secondPartTrafficFacts(input: {
  readonly reportedLimitBytes: number | null;
  readonly usedTrafficBytes: number | null;
  readonly secondTrafficLimit: number | null;
}): { readonly partTrafficLimitGb?: number; readonly partTrafficUsedGb?: number } {
  const limitGb =
    input.reportedLimitBytes !== null && input.reportedLimitBytes > 0
      ? toGb(input.reportedLimitBytes)
      : input.secondTrafficLimit;
  return {
    ...(limitGb === null ? {} : { partTrafficLimitGb: limitGb }),
    ...(input.usedTrafficBytes === null ? {} : { partTrafficUsedGb: toGb(input.usedTrafficBytes) }),
  };
}

function toGb(bytes: number): number {
  return Math.round((bytes / GIB) * 100) / 100;
}
