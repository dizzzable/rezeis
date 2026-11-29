import type { PlanSecondPart } from '../../plans/utils/plan-second-part.util';
import { GIB_BYTES } from './cutover-baseline';
import { addTrafficLimit } from './subscription-limit';

/**
 * THE SECOND PART'S LIMIT, AS THE LEDGER SEES IT.
 *
 * A subscription of two parts holds two traffic limits. The first is the
 * projection's `desiredTrafficLimitBytes`, mirrored into `trafficLimit`; this
 * is the same thing for the second part: `desiredSecondTrafficLimitBytes`,
 * mirrored into `Subscription.secondTrafficLimit`, which the second Remnawave
 * profile is given. The traffic add-ons addressed to the second part
 * (`applicabilitySnapshot.targetPart = 'secondary'`) are summed HERE and
 * nowhere else — never into the first part's contribution, where they would
 * raise a limit nobody bought and corrupt the first part's own share.
 *
 * ── The rule, which is the first part's rule ──────────────────────────────
 *
 * `desired = own share + ACTIVE add-ons of the second part`, where the OWN
 * SHARE is the column less the contribution the previous projection row
 * recorded — whoever wrote the column (`entitlement-baseline.ts` has the
 * reasoning): the plan's issued limit, an operator's edit, a legacy add-on's
 * increment, a refund's lowering all survive a recompute, and an add-on's end
 * takes off exactly what it added.
 *
 * Two readings differ from the first part's, because the second part has no
 * term base to fall back on — its base is `secondPart.trafficLimit`, what the
 * plan issued:
 *
 *  - A COLUMN EQUAL TO THE ISSUED LIMIT IS THE ISSUED LIMIT, whatever was
 *    recorded. Everything that moves a subscription onto a plan writes the
 *    pair through `secondPartColumns` — the plan's own number, with no add-on
 *    share in it. Read as "own share plus recorded", such a write on a
 *    subscription holding a live add-on would come out as the plan's limit
 *    LESS the add-on, and stay there: the customer who paid extra would lose
 *    base traffic at every plan change. The price is one corner: an operator
 *    who types exactly the issued limit while an add-on is live gets the limit
 *    plus the add-on until it ends.
 *  - A COLUMN BELOW THE RECORDED SHARE CANNOT BE SPLIT, and the issued limit
 *    stands in for the own share — or the column itself where the plan issued
 *    the part unlimited: never unlimited by accident.
 *
 * Unlimited (`null`) is absorbing, as everywhere: nothing is added to it. A
 * subscription of one part has no second limit at all, and records nothing.
 */
export interface SecondPartLimit {
  /** The ACTIVE add-ons of the second part, in bytes; what the next recompute subtracts. */
  readonly activeContributionBytes: bigint;
  /** `null`: unlimited, or no second part. */
  readonly desiredLimitBytes: bigint | null;
  /** The same in the column's unit — what `Subscription.secondTrafficLimit` mirrors. */
  readonly desiredLimitGb: number | null;
}

export const NO_SECOND_PART_LIMIT: SecondPartLimit = Object.freeze({
  activeContributionBytes: 0n,
  desiredLimitBytes: null,
  desiredLimitGb: null,
});

export function resolveSecondPartLimit(input: {
  /** `readPlanSecondPart(subscription.secondPart)`. */
  readonly part: PlanSecondPart | null;
  /** `Subscription.secondTrafficLimit`, GB; `null` = unlimited. */
  readonly secondTrafficLimit: number | null;
  /** The previous row's `activeSecondTrafficContributionBytes`; `0n` without a row. */
  readonly recordedContributionBytes: bigint;
  /** `totalValue` of every ACTIVE traffic entitlement addressed to the second part. */
  readonly contributions: readonly bigint[];
}): SecondPartLimit {
  if (input.part === null) return NO_SECOND_PART_LIMIT;
  // Checked sum (overflow / negative → `LimitArithmeticError`), as the first part's.
  const activeContributionBytes = addTrafficLimit(0n, input.contributions) as bigint;
  const column = input.secondTrafficLimit;
  if (column === null) {
    return { activeContributionBytes, desiredLimitBytes: null, desiredLimitGb: null };
  }
  const own = ownShareBytes(column, input.part.trafficLimit, input.recordedContributionBytes);
  const desiredLimitBytes = addTrafficLimit(own, input.contributions) as bigint;
  return {
    activeContributionBytes,
    desiredLimitBytes,
    desiredLimitGb: Number(desiredLimitBytes / GIB_BYTES),
  };
}

function ownShareBytes(column: number, issued: number | null, recorded: bigint): bigint {
  const held = BigInt(column) * GIB_BYTES;
  if (issued !== null && column === issued) return held;
  const remaining = held - recorded;
  if (recorded >= 0n && remaining >= 0n && remaining % GIB_BYTES === 0n) return remaining;
  return issued !== null ? BigInt(issued) * GIB_BYTES : held;
}

/**
 * The limit a move onto a plan gives the second part: the plan's own, with the
 * live add-ons of the second part the ledger recorded kept on top — what
 * `withRecordedTraffic` does for the first part's column. Unlimited absorbs.
 */
export function withRecordedSecondTraffic(issued: number | null, recordedContributionBytes: bigint): number | null {
  if (issued === null) return null;
  if (recordedContributionBytes <= 0n || recordedContributionBytes % GIB_BYTES !== 0n) return issued;
  return issued + Number(recordedContributionBytes / GIB_BYTES);
}
