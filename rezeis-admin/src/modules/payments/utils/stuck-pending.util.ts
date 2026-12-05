/**
 * When a PENDING checkout counts as stuck.
 *
 * ONE rule, two readers, so they can never drift apart:
 *   - the payments analytics counter (`stuckPendingSql`, «зависший платёж»);
 *   - the drill-down behind that counter (`GET admin/payments/transactions?
 *     stuckPending=true`), which is what the operator opens from the number.
 *
 * A checkout is stuck an hour after it STARTED, not "an hour without a write":
 * the pending sweep rewrites `updated_at` when it polls a provider
 * (`payment-pending-expiry.service.ts`), so a row polled every five minutes
 * would never look untouched — and every polled row is exactly the row that is
 * hanging.
 */
export const STUCK_PENDING_AFTER_MS = 60 * 60 * 1000;

/** The moment before which a started checkout is stuck, for the given "now". */
export function stuckPendingCutoff(now: Date): Date {
  return new Date(now.getTime() - STUCK_PENDING_AFTER_MS);
}
