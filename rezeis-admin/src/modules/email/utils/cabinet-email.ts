/** The same public capability gates both the privacy form and new link quests. */
export function cabinetEmailEnabled(smtp: { enabled?: boolean; host?: string | null }): boolean {
  return smtp.enabled === true && typeof smtp.host === 'string' && smtp.host.trim().length > 0;
}
