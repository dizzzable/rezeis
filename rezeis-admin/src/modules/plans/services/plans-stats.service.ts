import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { purchaseStatsSql, purchaseSummary, PurchaseSummaryRow } from '../../../common/prisma/purchase-stats';
import { ConcurrentReads } from '../../../common/utils/concurrent-reads';
import { PrismaService } from '../../../common/prisma/prisma.service';

export interface PlansStatsQueryInput {
  readonly from?: Date;
  readonly to?: Date;
  readonly planId?: string;
}

export interface PlansStatsTotalsInterface {
  readonly purchases: number;
  readonly revenueByCurrency: Record<string, string>;
  readonly uniqueBuyers: number;
}

export interface PlansStatsBreakdownItemInterface {
  readonly planId: string | null;
  readonly planName: string;
  readonly purchases: number;
  readonly uniqueBuyers: number;
  readonly revenueByCurrency: Record<string, string>;
}

export interface PlansStatsTimelinePointInterface {
  readonly bucket: string;
  readonly purchases: number;
  readonly revenueByCurrency: Record<string, string>;
}

export interface PlansStatsTopBuyerInterface {
  readonly userId: string;
  readonly displayName: string;
  readonly username: string | null;
  readonly telegramId: string | null;
  readonly purchases: number;
  readonly revenueByCurrency: Record<string, string>;
}

export interface PlansStatsResultInterface {
  readonly totals: PlansStatsTotalsInterface;
  readonly byPlan: readonly PlansStatsBreakdownItemInterface[];
  readonly timeline: readonly PlansStatsTimelinePointInterface[];
  readonly topBuyers: readonly PlansStatsTopBuyerInterface[];
}

interface PlansRow extends PurchaseSummaryRow {
  readonly byPlan: PlansStatsBreakdownItemInterface[] | null;
}

@Injectable()
export class PlansStatsService {
  private readonly reads = new ConcurrentReads<string, PlansStatsResultInterface>();

  public constructor(private readonly prismaService: PrismaService) {}

  public getStats(input: PlansStatsQueryInput): Promise<PlansStatsResultInterface> {
    const key = JSON.stringify([input.from, input.to, input.planId]);
    return this.reads.run(key, () => this.readStats(input));
  }

  private async readStats(input: PlansStatsQueryInput): Promise<PlansStatsResultInterface> {
    // Preserve the name in the first purchase even when a plan was renamed.
    // Old snapshots lacking a string id are grouped by name.
    const filter = Prisma.sql`t.purchase_type IN ('NEW', 'RENEW', 'UPGRADE')
      ${input.planId ? Prisma.sql`AND t.plan_snapshot #> '{plan,id}' = to_jsonb(${input.planId}::text)` : Prisma.empty}`;
    const dimensions = Prisma.sql`
      CASE WHEN jsonb_typeof(t.plan_snapshot #> '{plan,id}') = 'string'
           THEN t.plan_snapshot #>> '{plan,id}' END AS plan_id,
      CASE WHEN jsonb_typeof(t.plan_snapshot #> '{plan,name}') = 'string'
           THEN t.plan_snapshot #>> '{plan,name}' ELSE 'Unknown' END AS plan_name`;
    const breakdown = Prisma.sql`(
      WITH named AS (
        SELECT *, coalesce(plan_id, '__name:' || plan_name) AS plan_key FROM purchases
      ), plans AS (
        SELECT plan_key, count(*) AS n, count(DISTINCT user_id) AS buyers,
               min(created_at) AS first_seen
        FROM named GROUP BY plan_key
      ), labels AS (
        SELECT DISTINCT ON (plan_key) plan_key, plan_id, plan_name
        FROM named ORDER BY plan_key, created_at, id
      ), amounts AS (
        SELECT plan_key, currency, sum(amount)::text AS revenue
        FROM named GROUP BY plan_key, currency
      )
      SELECT jsonb_agg(jsonb_build_object(
        'planId', plan_id, 'planName', plan_name, 'purchases', n,
        'uniqueBuyers', buyers, 'revenueByCurrency', amounts
      ) ORDER BY n DESC, first_seen, plan_key)
      FROM plans JOIN labels USING (plan_key)
      JOIN (SELECT plan_key, jsonb_object_agg(currency, revenue) AS amounts
            FROM amounts GROUP BY plan_key) totals USING (plan_key)
    ) AS "byPlan"`;
    const [row] = await this.prismaService.$queryRaw<PlansRow[]>(purchaseStatsSql(input, filter, dimensions, breakdown));
    return { ...purchaseSummary(row), byPlan: row.byPlan ?? [] };
  }
}
