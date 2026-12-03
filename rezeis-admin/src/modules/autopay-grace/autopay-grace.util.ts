import { ProviderSubscriptionStatus, SubscriptionStatus } from '@prisma/client';

import { DUE_CHARGE_EAGER_FOR_MS } from '../payments/constants/provider-subscription-sweep.constant';

/**
 * «ОТСРОЧКА ОТКЛЮЧЕНИЯ ПРИ АВТОПЛАТЕЖЕ» — the short grace a customer's VPN gets
 * while a provider-managed autopay charge is on its way (the owner, 29.11.2026:
 * «Это можно закрыть короткой отсрочкой, если у клиента включён автоплатёж»).
 *
 * ── Why ────────────────────────────────────────────────────────────────────
 *
 * Platega, AuraPay, RollyPay and Antilopay charge on their own schedule —
 * minutes to an hour after the date they gave — and their callback does not
 * always reach the panel; then the provider-subscription sweep learns of the
 * charge (`provider-subscription-sweep.constant.ts`). Remnawave meanwhile
 * switched the profile off at the `expireAt` the panel had pushed, so a paying
 * customer lost the VPN until the renewal landed, and some paid again by hand.
 *
 * ── The rule ───────────────────────────────────────────────────────────────
 *
 * A push sends the row's own end, except while an autopay of the subscription
 * is ACTIVE — no failed charge (PAST_DUE), no cancel made or asked for — and its
 * next charge is due at or before that end, is still being looked for at the
 * end, and has not been given up on. Then every Remnawave profile of the
 * subscription is told the moment the sweep gives up on that charge: its due
 * date plus the sweep's own eager window, never more than
 * {@link AUTOPAY_GRACE_MS} past the end. A charge due earlier than one window
 * before the end is given up on before the end; a grace could keep nothing on
 * for it, and none is pushed.
 *
 *  - paid: the charge is delivered, the renewal moves the end, and the push it
 *    queues carries the new one — the ordinary renewal;
 *  - the sweep gives up: the profile's date passes at that very moment;
 *  - the charge fails, the autopay is cancelled, or the operator switches the
 *    grace off: the grace sweep (`AutopayGraceService.sweep`) queues a push
 *    that goes back to the true end — or, once that end has passed and
 *    Remnawave refuses a date in the past, that ends the access in
 *    {@link AUTOPAY_GRACE_CUT_LEAD_MS}.
 *
 * ── Not an extension ───────────────────────────────────────────────────────
 *
 * Nothing in the panel moves: the row keeps its end and is marked EXPIRED at
 * it, the expiry notices and automations run on it, and the customer and the
 * operator see it. Every Remnawave read-back takes a date at most the grace
 * past the row's own end for that end ({@link withAutopayGraceKept}).
 */

/** The longest a grace may run past the paid end, whatever the sweep's window grows to: short, never a free day. */
export const AUTOPAY_GRACE_CAP_MS = 3 * 60 * 60 * 1000;

/** The sweep's eager window: the grace ends where the sweep stops asking about the charge. */
export const AUTOPAY_GRACE_WINDOW_MS = DUE_CHARGE_EAGER_FOR_MS;

/** The most a pushed date ever lies past the row's own end — and so what every read-back reads as that end. */
export const AUTOPAY_GRACE_MS = Math.min(AUTOPAY_GRACE_WINDOW_MS, AUTOPAY_GRACE_CAP_MS);

/**
 * How far ahead an early end is set once the row's own end has passed.
 * Remnawave refuses an `expireAt` in the past on `PATCH /api/users`
 * (`UpdateUserCommand` in `panel-commands.ts`), so this is the earliest date it
 * takes, with room for the two clocks to differ.
 */
export const AUTOPAY_GRACE_CUT_LEAD_MS = 2 * 60 * 1000;

/**
 * `cause` and `payload.source` of the push the grace sweep queues when a grace
 * holds and the profile does not have it (it began after the last push).
 */
export const AUTOPAY_GRACE_SOURCE = 'AUTOPAY_GRACE';

/**
 * `cause` and `payload.source` of the push the grace sweep queues when a grace
 * the profile holds no longer does: back to the true end, or the early end.
 */
export const AUTOPAY_GRACE_ENDED_SOURCE = 'AUTOPAY_GRACE_ENDED';

/**
 * `payload` key of a sync job whose push sent a date past the row's own end —
 * the grace or its early end — as an ISO string. Written by the processor once
 * that push succeeded; the grace sweep reads it as what the profile holds.
 */
export const AUTOPAY_GRACE_SENT_KEY = 'autopayGraceSentAt';

/** A provider subscription as the rule reads it. */
export interface AutopayGraceRow {
  readonly status: ProviderSubscriptionStatus;
  readonly nextChargeAt: Date | null;
  readonly cancelledAt: Date | null;
  /** Set on a live row too, by a cancel asked for and not yet taken (an operator's, a refund's). */
  readonly cancelledBy: string | null;
  /** When the provider's plan of charges ends (Antilopay); `null` when it does not say. */
  readonly endsAt: Date | null;
}

/**
 * The moment the grace of a subscription runs to — the latest give-up of a
 * charge that keeps one (see the file comment) — or `null` for no grace.
 */
export function autopayGraceUntil(input: {
  readonly expiresAt: Date | null;
  readonly autopays: readonly AutopayGraceRow[];
  readonly now: Date;
}): Date | null {
  if (input.expiresAt === null) return null;
  const endMs = input.expiresAt.getTime();
  const nowMs = input.now.getTime();
  let givesUpMs: number | null = null;
  for (const row of input.autopays) {
    const at = chargeGivesUpAt(row, endMs, nowMs);
    if (at !== null && (givesUpMs === null || at > givesUpMs)) givesUpMs = at;
  }
  if (givesUpMs === null) return null;
  const untilMs = Math.min(givesUpMs, endMs + AUTOPAY_GRACE_MS);
  return untilMs > nowMs ? new Date(untilMs) : null;
}

/** When the sweep gives up on this row's charge, if the charge keeps a grace for an end at `endMs`. */
function chargeGivesUpAt(row: AutopayGraceRow, endMs: number, nowMs: number): number | null {
  if (row.status !== ProviderSubscriptionStatus.ACTIVE) return null;
  if (row.cancelledAt !== null || row.cancelledBy !== null || row.nextChargeAt === null) return null;
  const dueMs = row.nextChargeAt.getTime();
  // A plan of charges that ends before this one makes no charge.
  if (row.endsAt !== null && row.endsAt.getTime() < dueMs) return null;
  const givesUpMs = dueMs + AUTOPAY_GRACE_WINDOW_MS;
  return dueMs <= endMs && endMs < givesUpMs && nowMs < givesUpMs ? givesUpMs : null;
}

/** What a push sends for a subscription's expiry, the grace considered. */
export type AutopayGraceDecision =
  /** The row's own end, or "no end": no grace. */
  | { readonly kind: 'END' }
  /** The grace: the moment the sweep gives up on the charge. */
  | { readonly kind: 'GRACE'; readonly until: Date }
  /** A grace that ended after the row's own end: the access ends at `at`. */
  | { readonly kind: 'CUT'; readonly at: Date }
  /** A grace that ended after the row's own end and has run out by itself already: the date is left alone. */
  | { readonly kind: 'LEAVE' };

/**
 * THE RULE, for one push. `endsGrace` is a push the grace sweep queued because
 * a grace the profile holds ended ({@link AUTOPAY_GRACE_ENDED_SOURCE}): when
 * the row's own end is too close or already past for Remnawave to take it,
 * the access is ended in {@link AUTOPAY_GRACE_CUT_LEAD_MS} instead — and not at
 * all when even the longest grace is over by then. Every other push sends the
 * row's own end, as it always did.
 */
export function decideAutopayGrace(input: {
  readonly expiresAt: Date | null;
  readonly autopays: readonly AutopayGraceRow[];
  /** The operator's «Отсрочка отключения при автоплатеже». */
  readonly enabled: boolean;
  readonly now: Date;
  readonly endsGrace: boolean;
}): AutopayGraceDecision {
  const until = input.enabled ? autopayGraceUntil(input) : null;
  if (until !== null) return { kind: 'GRACE', until };
  const end = input.expiresAt;
  const nowMs = input.now.getTime();
  if (!input.endsGrace || end === null || end.getTime() - nowMs >= AUTOPAY_GRACE_CUT_LEAD_MS) return { kind: 'END' };
  const atMs = nowMs + AUTOPAY_GRACE_CUT_LEAD_MS;
  return atMs <= end.getTime() + AUTOPAY_GRACE_MS ? { kind: 'CUT', at: new Date(atMs) } : { kind: 'LEAVE' };
}

/**
 * Whether a date Remnawave states for a profile is the grace of the row it
 * belongs to, or the grace's early end: past the row's own end by no more than
 * {@link AUTOPAY_GRACE_MS}. The panel pushes nothing else into that window, and
 * nothing it pushed is news to it.
 */
export function isAutopayGraceDate(stated: Date, localExpiresAt: Date | null | undefined): boolean {
  if (!(localExpiresAt instanceof Date)) return false;
  const pastEndMs = stated.getTime() - localExpiresAt.getTime();
  return pastEndMs > 0 && pastEndMs <= AUTOPAY_GRACE_MS;
}

/**
 * The row ends for which `stated` is a grace date ({@link isAutopayGraceDate}),
 * as a Prisma range on `expiresAt` — for a writer that names its rows in a
 * `where` rather than reading them.
 */
export function autopayGraceEndRange(stated: Date): { readonly gte: Date; readonly lt: Date } {
  return { gte: new Date(stated.getTime() - AUTOPAY_GRACE_MS), lt: stated };
}

/** What Remnawave derives from a date that the grace may be keeping in the future. */
const DATE_DERIVED_LIVE: ReadonlySet<unknown> = new Set<unknown>([SubscriptionStatus.ACTIVE, SubscriptionStatus.LIMITED]);

/**
 * THE GRACE IS NOT AN EXTENSION — the guard a Remnawave read-back applies
 * before it writes, or shows, a profile's state for a row that has an end. A
 * stated date that is the grace ({@link isAutopayGraceDate}) is not taken, and
 * once the row's own end has passed by `at` (when the profile was read) neither
 * is the ACTIVE or LIMITED Remnawave derived from that date: the profile runs
 * on the grace, the subscription has ended. DISABLED and EXPIRED, and every
 * other field, go out as the writer built them. A row with no end, and a date
 * outside the window, change nothing here.
 */
export function withAutopayGraceKept<T extends object>(data: T, localExpiresAt: Date | null | undefined, at: Date): T {
  const { expiresAt, status, ...rest } = data as T & { readonly expiresAt?: unknown; readonly status?: unknown };
  if (!(expiresAt instanceof Date) || !isAutopayGraceDate(expiresAt, localExpiresAt)) return data;
  const ended = (localExpiresAt as Date).getTime() <= at.getTime();
  const keepsStatus = status !== undefined && !(ended && DATE_DERIVED_LIVE.has(status));
  return { ...rest, ...(keepsStatus ? { status } : {}) } as T;
}

/** The date a sync job's push sent past the row's own end ({@link AUTOPAY_GRACE_SENT_KEY}), or `null`. */
export function readAutopayGraceSent(payload: unknown): Date | null {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return null;
  const raw = (payload as Record<string, unknown>)[AUTOPAY_GRACE_SENT_KEY];
  if (typeof raw !== 'string') return null;
  const at = new Date(raw);
  return Number.isNaN(at.getTime()) ? null : at;
}
