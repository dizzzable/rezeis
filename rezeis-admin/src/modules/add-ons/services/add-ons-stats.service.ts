import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { purchaseStatsSql, purchaseSummary, PurchaseSummaryRow } from '../../../common/prisma/purchase-stats';
import { ConcurrentReads } from '../../../common/utils/concurrent-reads';
import { PrismaService } from '../../../common/prisma/prisma.service';

export interface AddOnsStatsQueryInput {
  readonly from?: Date;
  readonly to?: Date;
}

export interface AddOnsStatsTotalsInterface {
  readonly purchases: number;
  readonly uniqueBuyers: number;
  readonly revenueByCurrency: Record<string, string>;
}

export interface AddOnsStatsTopBuyerInterface {
  readonly userId: string;
  readonly displayName: string;
  readonly username: string | null;
  readonly telegramId: string | null;
  readonly purchases: number;
  readonly revenueByCurrency: Record<string, string>;
}

export interface AddOnsStatsTimelinePointInterface {
  readonly bucket: string;
  readonly purchases: number;
  readonly revenueByCurrency: Record<string, string>;
}

/**
 * Which part of a subscription of two parts a completed purchase was for
 * (the owner, 29.11): `UNPARTED` — a subscription of one part, a device
 * add-on, and every sale made before the parts were told apart.
 */
export type AddOnsStatsPartClass = 'UNPARTED' | 'PRIMARY' | 'SECONDARY';

export interface AddOnsStatsPartLineInterface {
  readonly purchases: number;
  readonly revenueByCurrency: Record<string, string>;
}

export interface AddOnsStatsResultInterface {
  readonly totals: AddOnsStatsTotalsInterface;
  readonly topBuyers: readonly AddOnsStatsTopBuyerInterface[];
  readonly timeline: readonly AddOnsStatsTimelinePointInterface[];
  /**
   * The same purchases, split by the part they were bought for — so an
   * operator can see what the second part of a plan actually sells. Read from
   * the checkout's own snapshot (`AddOnPurchaseService` writes
   * `planSnapshot.targetPart` only on a two-part subscription), never guessed
   * from the add-on's kind.
   */
  readonly partBreakdown: Readonly<Record<AddOnsStatsPartClass, AddOnsStatsPartLineInterface>>;
  /**
   * Completed add-on purchases classified by their linked entitlement/source
   * line (T-012) rather than the generic `ADDITIONAL` type: legacy top-ups
   * with no ledger row are `UNKNOWN_ADDITIONAL`; ledgered lines are separated
   * into committed / active / expired / reversed / remediation.
   */
  readonly deliveryBreakdown: Readonly<Record<AddOnDeliveryClass, number>>;
}

export type AddOnDeliveryClass =
  | 'UNKNOWN_ADDITIONAL'
  | 'COMMITTED'
  | 'ACTIVE'
  | 'EXPIRED'
  | 'REVERSED'
  | 'REMEDIATION_REQUIRED';

function classifyDelivery(state: string | undefined): AddOnDeliveryClass {
  switch (state) {
    case 'PENDING_ACTIVATION':
      return 'COMMITTED';
    case 'ACTIVE':
      return 'ACTIVE';
    case 'EXPIRING':
    case 'EXPIRED':
      return 'EXPIRED';
    case 'REVERSED':
      return 'REVERSED';
    case 'REMEDIATION_REQUIRED':
      return 'REMEDIATION_REQUIRED';
    default:
      // No linked entitlement (legacy one-time top-up) → ambiguous.
      return 'UNKNOWN_ADDITIONAL';
  }
}

function emptyDeliveryBreakdown(): Record<AddOnDeliveryClass, number> {
  return {
    UNKNOWN_ADDITIONAL: 0,
    COMMITTED: 0,
    ACTIVE: 0,
    EXPIRED: 0,
    REVERSED: 0,
    REMEDIATION_REQUIRED: 0,
  };
}

function emptyPartBreakdown(): Record<AddOnsStatsPartClass, { purchases: number; revenueByCurrency: Record<string, string> }> {
  return {
    UNPARTED: { purchases: 0, revenueByCurrency: {} },
    PRIMARY: { purchases: 0, revenueByCurrency: {} },
    SECONDARY: { purchases: 0, revenueByCurrency: {} },
  };
}

interface AddOnsRow extends PurchaseSummaryRow {
  readonly parts: (AddOnsStatsPartLineInterface & { readonly part: AddOnsStatsPartClass })[] | null;
  readonly deliveries: { readonly state: string | null; readonly purchases: number }[] | null;
}

@Injectable()
export class AddOnsStatsService {
  private readonly reads = new ConcurrentReads<string, AddOnsStatsResultInterface>();

  public constructor(private readonly prismaService: PrismaService) {}

  public getStats(input: AddOnsStatsQueryInput): Promise<AddOnsStatsResultInterface> {
    return this.reads.run(JSON.stringify([input.from, input.to]), () => this.readStats(input));
  }

  private async readStats(input: AddOnsStatsQueryInput): Promise<AddOnsStatsResultInterface> {
    const dimensions = Prisma.sql`CASE t.plan_snapshot ->> 'targetPart'
      WHEN 'primary' THEN 'PRIMARY'
      WHEN 'secondary' THEN 'SECONDARY'
      ELSE 'UNPARTED' END AS part`;
    // Count each checkout once even when the ledger has several source lines.
    // Resolve ties deterministically, using the last created line for a purchase.
    const breakdown = Prisma.sql`
      (SELECT jsonb_agg(jsonb_build_object(
        'part', part, 'purchases', n, 'revenueByCurrency', amounts
      )) FROM (
        SELECT part, sum(n) AS n, jsonb_object_agg(currency, revenue) AS amounts
        FROM (SELECT part, currency, count(*) AS n, sum(amount)::text AS revenue
              FROM purchases GROUP BY part, currency) by_currency
        GROUP BY part
      ) by_part) AS parts,
      (SELECT jsonb_agg(jsonb_build_object('state', state, 'purchases', n))
       FROM (
         SELECT state, count(*) AS n
         FROM purchases p LEFT JOIN (
           SELECT DISTINCT ON (line.source_transaction_id) line.source_transaction_id, line.state
           FROM add_on_entitlements line
           JOIN purchases selected ON selected.id = line.source_transaction_id
           ORDER BY line.source_transaction_id, line.created_at DESC, line.id DESC
         ) e ON e.source_transaction_id = p.id
         GROUP BY state
       ) by_state) AS deliveries`;
    const [row] = await this.prismaService.$queryRaw<AddOnsRow[]>(
      purchaseStatsSql(input, Prisma.sql`t.purchase_type = 'ADDITIONAL'`, dimensions, breakdown),
    );
    const partBreakdown = emptyPartBreakdown();
    for (const { part, purchases, revenueByCurrency } of row.parts ?? []) {
      partBreakdown[part] = { purchases, revenueByCurrency };
    }
    const deliveryBreakdown = emptyDeliveryBreakdown();
    for (const { state, purchases } of row.deliveries ?? []) {
      deliveryBreakdown[classifyDelivery(state ?? undefined)] += purchases;
    }
    return { ...purchaseSummary(row), partBreakdown, deliveryBreakdown };
  }
}
