/**
 * Catalog template types that NO code path sends (completeness B4).
 *
 * The «Создать шаблоны» catalog ships them, the operator can edit them, and
 * nothing ever renders one: there is no emitter for these types in the panel
 * (the operator's own event cards are built from `EVENT_PRESENTATION`, not from
 * templates), and the cabinet triggers none of them. Editing such a text
 * changed nothing a customer would ever see, and the list said nothing.
 *
 * A pinned list, because "which types does some code path emit" is not
 * something the running panel can ask itself: emitters pass the type as a
 * literal at the call site. `test/never-sent-template-types.spec.ts` keeps it
 * honest from the other side — it scans the source for each literal outside
 * the catalog and the few readers that only GROUP types, and fails the day an
 * emitter appears, so the badge cannot outlive the truth.
 */
export const NEVER_SENT_TEMPLATE_TYPES: readonly string[] = [
  'bot_lifetime',
  'bot_update',
  'user_registered',
  'web_user_registered',
  'web_account_linked',
  'access_policy',
  'subscription',
  'promocode_activated',
  'trial_getted',
  'node_status',
  'user_first_connected',
  'user_hwid',
  'partner_referral_registered',
  'partner_withdrawal_under_review',
];

/** Whether a template of this type is ever sent by anything. */
export function isNeverSentTemplateType(type: string): boolean {
  return NEVER_SENT_TEMPLATE_TYPES.includes(type);
}
