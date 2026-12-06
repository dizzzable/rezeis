import type { BroadcastInterface } from '../interfaces/broadcast.interface';

/**
 * The admin-audit codes a broadcast writes, one per mutation the panel can
 * make. Pause and resume came first (D4); the rest follow the same shape so
 * «Журнал аудита» answers «кто запустил / поправил / отозвал эту рассылку»
 * for every button on the broadcast screen, not for two of them.
 *
 * Every row carries `targetType: 'broadcast'` and `targetId` (the audit page's
 * «Цель» column and its target filter read those) plus small numbers and
 * statuses — never the text of the message: a broadcast is customer-facing
 * copy, and the audit log is not where a second copy of it should live.
 * The SPA names each code in `dashboardPage.timelines.auditActions`.
 */
export const BROADCAST_AUDIT_ACTIONS = {
  CREATED: 'broadcast.created',
  DRAFT_UPDATED: 'broadcast.draft_updated',
  SENT: 'broadcast.sent',
  SCHEDULED: 'broadcast.scheduled',
  TEST_SENT: 'broadcast.test_sent',
  CANCELED: 'broadcast.canceled',
  PAUSED: 'broadcast.paused',
  RESUMED: 'broadcast.resumed',
  EDITED: 'broadcast.edited',
  RECALLED: 'broadcast.recalled',
  RETRIED: 'broadcast.retried',
  DELETED: 'broadcast.deleted',
} as const;

export type BroadcastAuditAction =
  (typeof BROADCAST_AUDIT_ACTIONS)[keyof typeof BROADCAST_AUDIT_ACTIONS];

/** The `targetType` every broadcast audit row is filed under. */
export const BROADCAST_AUDIT_TARGET_TYPE = 'broadcast';

/** Canonical JSON: object keys sorted, so two reads of one jsonb compare equal. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner !== null && typeof inner === 'object' && !Array.isArray(inner)
      ? Object.fromEntries(
          Object.entries(inner as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)),
        )
      : inner,
  );
}

/**
 * Which parts of a draft an update really changed, by NAME only.
 *
 * Read off the stored rows before and after, not off the request: the panel
 * PATCHes the whole form on every «Сохранить», preview and test send, so the
 * request names fields that did not move. Payload keys are listed one by one
 * (`payload.text`, `payload.mediaFileId`, …) so the trail says «the text
 * changed» without carrying the text.
 */
export function changedBroadcastFields(
  before: Pick<BroadcastInterface, 'audience' | 'audiencePlanId' | 'audienceFilter' | 'promoCode' | 'payload'>,
  after: Pick<BroadcastInterface, 'audience' | 'audiencePlanId' | 'audienceFilter' | 'promoCode' | 'payload'>,
): string[] {
  const changed: string[] = [];
  for (const field of ['audience', 'audiencePlanId', 'audienceFilter', 'promoCode'] as const) {
    if (canonical(before[field] ?? null) !== canonical(after[field] ?? null)) changed.push(field);
  }
  const beforePayload = (before.payload ?? {}) as unknown as Record<string, unknown>;
  const afterPayload = (after.payload ?? {}) as unknown as Record<string, unknown>;
  const keys = [...new Set([...Object.keys(beforePayload), ...Object.keys(afterPayload)])].sort();
  for (const key of keys) {
    if (canonical(beforePayload[key] ?? null) !== canonical(afterPayload[key] ?? null)) {
      changed.push(`payload.${key}`);
    }
  }
  return changed;
}

/**
 * What an edit of a SENT broadcast changed: only `text` and `parseMode` can.
 * `parseMode` omitted leaves the stored one alone (see the edit handler), so
 * it counts as changed only when it was sent and differs.
 */
export function changedSentBroadcastFields(
  before: { readonly text?: string | null; readonly parseMode?: string | null },
  edit: { readonly text: string; readonly parseMode?: string | null },
): string[] {
  const changed: string[] = [];
  if ((before.text ?? '') !== edit.text) changed.push('text');
  if (edit.parseMode !== undefined && (before.parseMode ?? null) !== (edit.parseMode ?? null)) {
    changed.push('parseMode');
  }
  return changed;
}
