import type { TFunction } from 'i18next'

/**
 * The operator-facing name of an admin action, by its dotted audit code.
 *
 * Shared by the dashboard timeline and the audit list, so an action is named
 * the same way in both. The table lives in the dashboard bundle
 * (`dashboardPage.timelines.auditActions`); the audit route loads that bundle
 * too (`app/router.tsx`).
 *
 * Dots are i18next's own key separator, so the table is keyed by the code with
 * dots replaced by underscores — the same flattening `DashboardActivityFeed`
 * uses for Remnawave event types. A code with no entry keeps showing the code:
 * it is an English identifier, but it is the true one, and inventing Russian
 * for an action nobody has named would be worse than leaving it readable.
 */
export function auditActionLabel(t: TFunction, action: string): string {
  const flatKey = action.replace(/\./g, '_')
  return String(t(`dashboardPage.timelines.auditActions.${flatKey}`, { defaultValue: action }))
}
