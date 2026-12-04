import { SubscriptionStatus } from '@prisma/client';

import { readPlanSecondPart } from '../plans/utils/plan-second-part.util';

/**
 * WHICH PROFILE(S) OF A SUBSCRIPTION A SYNC JOB STARTS THE TRAFFIC OVER ON.
 *
 * A subscription of a plan of two parts is one row and two Remnawave profiles,
 * each with its own counter and its own allowance (`add-on-target-part.ts`).
 * A paid RENEWAL starts the new period for both — one period, one reset — and
 * says so with `resetTraffic: true`, the flag every job made before the parts
 * used, which therefore still means BOTH.
 *
 * A paid PLAN CHANGE starts the period over too (the customer bought an
 * allowance, not a remainder of the old one — owner, 04.12.2026), but only
 * where the new plan leaves something to count: an unlimited part has no
 * allowance a counter could be spent against, so zeroing it would be a no-op at
 * best and would erase a number the customer reads on their card. The flag
 * carries the parts themselves then — `'primary' | 'secondary' | 'both'` — and
 * a change onto a plan with an unlimited first part and a limited second one
 * asks for `'secondary'` alone. `true` keeps its meaning for the renewal jobs
 * already in the queue and minted by the renewal path.
 *
 * ONE OVERRIDE: the row's LIMITED status. It is Remnawave (or an operator)
 * saying the profile was CUT OFF, and a counter sitting above the old limit
 * keeps it cut off after the limit became unlimited — until Remnawave's own
 * next pass, which is a period the customer paid for but cannot use. A reset is
 * what lifts it, so a LIMITED row asks for both of its parts whatever the new
 * limits are.
 */
export const TRAFFIC_RESET_PARTS = ['primary', 'secondary', 'both'] as const;
export type TrafficResetParts = (typeof TRAFFIC_RESET_PARTS)[number];

/**
 * What a sync job's `payload.resetTraffic` says: `null` for a job that asks for
 * no reset (absent, `false`, or a value an older writer could not have meant).
 */
export function readResetTrafficParts(payload: unknown): TrafficResetParts | null {
  const value =
    typeof payload === 'object' && payload !== null
      ? (payload as Record<string, unknown>)['resetTraffic']
      : undefined;
  if (value === true) return 'both';
  return value === 'primary' || value === 'secondary' || value === 'both' ? value : null;
}

/**
 * Which counters a paid plan change asks the sync job to clear, read from the
 * subscription AS THE CHANGE LEFT IT.
 */
export function planChangeTrafficResetParts(input: {
  /** The profile the job addresses. None — the CREATE it becomes starts at zero anyway. */
  readonly remnawaveId: string | null;
  /** The row's status BEFORE the change wrote `ACTIVE` over it. */
  readonly status: SubscriptionStatus;
  /** The first part's effective limit after the change, GB; `null` = unlimited. */
  readonly trafficLimitGb: number | null;
  /** `Subscription.secondPart` after the change: `null` on a plan of one part. */
  readonly secondPart: unknown;
  /** The second part's effective limit after the change, GB; `null` = unlimited. */
  readonly secondTrafficLimitGb: number | null;
}): TrafficResetParts | null {
  if (input.remnawaveId === null) return null;
  const cutOff = input.status === SubscriptionStatus.LIMITED;
  const primary = input.trafficLimitGb !== null || cutOff;
  const secondary =
    readPlanSecondPart(input.secondPart) !== null && (input.secondTrafficLimitGb !== null || cutOff);
  if (primary && secondary) return 'both';
  if (primary) return 'primary';
  if (secondary) return 'secondary';
  return null;
}
