import { Prisma } from '@prisma/client';

interface StatsPeriod {
  readonly from?: Date;
  readonly to?: Date;
}

interface Revenue {
  readonly purchases: number;
  readonly revenueByCurrency: Record<string, string>;
}

interface PurchaseSummary {
  readonly totals: Revenue & { readonly uniqueBuyers: number };
  readonly timeline: (Revenue & { readonly bucket: string })[];
  readonly topBuyers: (Revenue & {
    readonly userId: string;
    readonly displayName: string;
    readonly username: string | null;
    readonly telegramId: string | null;
  })[];
}

/**
 * One statement keeps all sections on the same ledger snapshot. Round each
 * payment before summing, as the previous per-payment Decimal.toFixed(2) did.
 * Keep numeric values and Telegram identifiers as strings across the JSON boundary.
 * PrismaPg binds and reads a Date as UTC wall time in the session zone. Bind
 * Date bounds the same way, and group by that same wall date (as in the
 * former Date.toISOString().slice(0, 10)), even on non-UTC databases.
 */
export function purchaseStatsSql(
  input: StatsPeriod,
  filter: Prisma.Sql,
  dimensions: Prisma.Sql,
  breakdown: Prisma.Sql,
): Prisma.Sql {
  return Prisma.sql`
    WITH purchases AS MATERIALIZED (
      SELECT t.id, t.user_id, t.created_at, t.currency, round(t.amount, 2) AS amount,
             ${dimensions}
      FROM transactions t
      WHERE t.status = 'COMPLETED' AND ${filter}
        ${input.from ? Prisma.sql`AND t.created_at >= ${input.from}` : Prisma.empty}
        ${input.to ? Prisma.sql`AND t.created_at <= ${input.to}` : Prisma.empty}
    ), days AS (
      SELECT created_at::date AS day, currency,
             count(*) AS n, sum(amount) AS revenue
      FROM purchases GROUP BY 1, 2
    ), buyers AS MATERIALIZED (
      SELECT user_id, count(*) AS n, min(created_at) AS first_seen
      FROM purchases GROUP BY user_id
    ), leaders AS (
      SELECT * FROM buyers ORDER BY n DESC, first_seen, user_id LIMIT 10
    ), leader_revenue AS (
      SELECT p.user_id, p.currency, sum(p.amount)::text AS revenue
      FROM purchases p JOIN leaders USING (user_id)
      GROUP BY p.user_id, p.currency
    )
    SELECT
      (SELECT count(*)::int FROM buyers) AS "uniqueBuyers",
      (SELECT jsonb_agg(jsonb_build_object(
        'bucket', to_char(day, 'YYYY-MM-DD'), 'purchases', n,
        'revenueByCurrency', amounts
      ) ORDER BY day) FROM (
        SELECT day, sum(n) AS n, jsonb_object_agg(currency, revenue::text) AS amounts
        FROM days GROUP BY day
      ) timeline) AS timeline,
      (SELECT jsonb_agg(jsonb_build_object(
        'userId', u.id, 'username', u.username, 'telegramId', nullif(u.telegram_id, 0)::text,
        'displayName', coalesce(nullif(u.name, ''), u.username, 'tg:' || nullif(u.telegram_id, 0)::text, u.id),
        'purchases', l.n, 'revenueByCurrency', r.amounts
      ) ORDER BY l.n DESC, l.first_seen, l.user_id)
      FROM leaders l JOIN users u ON u.id = l.user_id
      JOIN (SELECT user_id, jsonb_object_agg(currency, revenue) AS amounts
            FROM leader_revenue GROUP BY user_id) r ON r.user_id = l.user_id
      ) AS "topBuyers",
      ${breakdown}
  `;
}

export interface PurchaseSummaryRow {
  readonly uniqueBuyers: number;
  readonly timeline: PurchaseSummary['timeline'] | null;
  readonly topBuyers: PurchaseSummary['topBuyers'] | null;
}

export function purchaseSummary(row: PurchaseSummaryRow): PurchaseSummary {
  const timeline = row.timeline ?? [];
  const revenueByCurrency: Record<string, string> = {};
  let purchases = 0;
  for (const day of timeline) {
    purchases += day.purchases;
    for (const [currency, amount] of Object.entries(day.revenueByCurrency)) {
      revenueByCurrency[currency] = new Prisma.Decimal(revenueByCurrency[currency] ?? 0).add(amount).toFixed(2);
    }
  }
  return {
    totals: { purchases, uniqueBuyers: row.uniqueBuyers, revenueByCurrency },
    timeline,
    topBuyers: row.topBuyers ?? [],
  };
}
