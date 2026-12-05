import { Prisma } from '@prisma/client';

/**
 * How many rows the «Транзакции без вебхука» drill-down can name at once.
 *
 * The counter behind it is a `COUNT(*)` over the whole ledger, so its list has
 * to be bounded: the payments page is an operational view, and an operator
 * chasing a reconciliation gap looks at the newest rows first. When the gap is
 * larger than this, the list says so by being capped rather than by hanging the
 * request.
 */
export const MISSING_WEBHOOK_DRILLDOWN_LIMIT = 5000;

/**
 * The transactions a provider owes this panel a callback about, and never
 * called it — the drill-down behind «Транзакции без вебхука».
 *
 * The rule is the counter's own (`PaymentAnalyticsService.queryReconciliationGap`),
 * written once here so the list and the number agree:
 *   - `gateway_id IS NOT NULL`: the checkout reached a payment system. A draft
 *     that never did has nothing to be called back about.
 *   - `plan_snapshot->>'importedFrom' IS NULL`: an imported payment is not one
 *     the provider owes US a call about — the donor's webhooks went to the donor.
 *   - `NOT EXISTS (…)`: no inbox row carries this `payment_id`. The two tables
 *     are joined by that string, not by a foreign key, which is why this cannot
 *     be a Prisma relation filter.
 *
 * Newest first, bounded by {@link MISSING_WEBHOOK_DRILLDOWN_LIMIT}.
 */
export function missingWebhookTransactionIdsSql(
  limit: number = MISSING_WEBHOOK_DRILLDOWN_LIMIT,
): Prisma.Sql {
  return Prisma.sql`
    SELECT t."id" AS "id"
      FROM "transactions" t
     WHERE t."gateway_id" IS NOT NULL
       AND (t."plan_snapshot"->>'importedFrom') IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM "payment_webhook_events" e
          WHERE e."payment_id" = t."payment_id"
       )
     ORDER BY t."created_at" DESC
     LIMIT ${limit}`;
}
