import { PlanType, SubscriptionStatus } from '@prisma/client';

interface InternalUserSubscriptionPlanInterface {
  readonly id: string | null;
  readonly name: string | null;
  readonly type: PlanType | null;
  /**
   * Plan icon identifier frozen in the subscription's `planSnapshot` (lucide
   * key, `custom:<id>`, or a `:emoji:` shortcode). The cabinet renders it beside
   * the plan name; `null` when the plan had no icon → the card falls back to a
   * status glyph. Frozen at snapshot time, so it does not track later plan edits.
   */
  readonly icon: string | null;
}

/**
 * One part of a subscription of two parts (`Plan.secondPart`): the first
 * Remnawave profile, or the second one with its own squads and traffic limit.
 * The cabinet draws one traffic row per part, the bot one traffic line.
 */
export interface InternalUserSubscriptionPartInterface {
  readonly key: 'primary' | 'secondary';
  /** The plan's `primaryLabel` for the first part, its `serverLabel` for the second. */
  readonly label: string;
  /** GB; `null` = unlimited. */
  readonly trafficLimit: number | null;
  /** GB (2 decimals); `null` = unknown (no panel read, a failed one, a profile not linked yet). */
  readonly trafficUsed: number | null;
  /** Remnawave reports this part's profile LIMITED. */
  readonly limited: boolean;
  /** This part's usage is the one the VPN app shows (`shownInApp` of the plan's second part). */
  readonly shownInApp: boolean;
}

/**
 * Describes the current read-only subscription payload exposed to internal user clients.
 *
 * Used by reiwa SPA to render the subscription card (bank-card style):
 *   - plan.name → card title
 *   - userRemnaId → profile ID displayed on card face
 *   - url → "Connect" button copies this URL
 *   - expiresAt → expiry date on card
 *   - trafficLimit → traffic progress bar
 *   - deviceLimit → device count
 */
export interface InternalUserSubscriptionInterface {
  readonly id: string;
  readonly status: SubscriptionStatus;
  readonly isTrial: boolean;
  /**
   * True only for a FREE trial (availability `TRIAL` + `trialSettings.free`).
   * This distinguishes a zero-cost grant from a paid trial checkout. All trial
   * subscriptions are non-renewable and must be upgraded.
   */
  readonly trialFree: boolean;
  readonly plan: InternalUserSubscriptionPlanInterface | null;
  readonly trafficLimit: number | null;
  /**
   * Traffic consumed so far, in GB (best-effort from the Remnawave
   * panel). `null` when the panel is unreachable, the subscription has
   * no upstream profile, or usage tracking is unavailable — the SPA
   * then hides the progress bar rather than showing a wrong value.
   */
  readonly trafficUsed: number | null;
  /**
   * The two parts of a subscription of two parts, the first one first; absent
   * for one part, so those payloads are unchanged. The first part repeats the
   * top-level `trafficLimit` / `trafficUsed`.
   */
  readonly parts?: readonly InternalUserSubscriptionPartInterface[];
  readonly deviceLimit: number;
  /** Remnawave profile UUID — the stable upstream identifier (not shown on the card). */
  readonly userRemnaId: string | null;
  /**
   * Human-readable Remnawave profile name (e.g. `rz_login_sub`) — this is
   * what the panels display and what the SPA shows on the card face instead
   * of the opaque UUID. `null` when the panel is unreachable or the
   * subscription has no upstream profile yet.
   */
  readonly profileName: string | null;
  /** Subscription/config URL from Remnawave — used by "Connect" button. */
  readonly url: string | null;
  /** Legacy alias for url (backwards compatibility with older SPA builds). */
  readonly configUrl: string | null;
  /** The merged link of a subscription of two parts (`/sub/m/<token>` on the cabinet); absent for one part. */
  readonly mergedLinkToken?: string;
  readonly startedAt: string | null;
  readonly expiresAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  /**
   * «Не получилось подключиться?» for this subscription, or `null` when no help
   * is pending on it.
   *
   *   pending — help was given (bot, push, e-mail, the banner or a broadcast),
   *             the subscription is ACTIVE or LIMITED, and its profile has
   *             still never connected — neither by the stored state nor by the
   *             panel read this same request made. What `/dashboard?connect=help`
   *             picks when it names no subscription.
   *   banner  — pending, the help reached the customer no other way (the ladder
   *             ended at the banner), not dismissed, and not switched off in the
   *             customer's notification settings.
   *
   * A panel without the feature sends no field; the cabinet reads that, `null`
   * and `pending: false` alike.
   */
  readonly connectHelp: { readonly pending: boolean; readonly banner: boolean } | null;
}
