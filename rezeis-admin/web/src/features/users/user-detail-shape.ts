/**
 * Lightweight typed surface for the user detail object returned by
 * `GET /admin/users/:telegramId`.
 *
 * This is intentionally a permissive interface (most fields are
 * optional) — the backend ships a wide bag of nested relations that we
 * surface in the right-hand panel. We do not zod-validate here yet, but
 * this beats the previous file-wide `eslint-disable @typescript-eslint/no-explicit-any`
 * because it forces us to declare which fields the UI consumes.
 *
 * If you need a new field in the panel, add it here; the compiler will
 * point you at every consumer.
 */

/** `describeAdminSecondPart` on the server (`subscription-traffic-add-ons.util.ts`). */
export interface UserSubscriptionSecondPart {
  /** The two labels of the plan's parts: the first part's, and the second's. */
  readonly primaryLabel: string
  readonly serverLabel: string
  readonly internalSquads: ReadonlyArray<string>
  /** What the plan issued for the part, GB; `null` = unlimited. */
  readonly issuedTrafficLimit: number | null
  /** The EFFECTIVE limit the second profile is given, GB; `null` = unlimited. What the operator edits. */
  readonly trafficLimit: number | null
  /** The second Remnawave profile; `null` until the sync has created it. */
  readonly remnawaveId: string | null
  /** The ACTIVE traffic add-ons inside `trafficLimit` — bought for the second part; `null` when there are none. */
  readonly trafficAddOns: import('./traffic-add-on-line').TrafficAddOnShare | null
  /**
   * The second profile's LIVE `username` in Remnawave (`rz_john_sub-part2`) —
   * read by `secondRemnawaveId`, like the first part's `remnawaveProfileName`.
   * `null` until the sync creates the profile, and `null` when the panel cannot
   * answer. Absent from an older panel.
   */
  readonly profileName?: string | null
  /** The second profile's live `description`; `null` when it was not read. */
  readonly profileDescription?: string | null
  /**
   * `Subscription.secondConfigUrl` — the second profile's OWN link, beside the
   * first part's `configUrl`. `null` until the sync records it.
   */
  readonly configUrl?: string | null
}

export interface UserSubscription {
  readonly id: string
  readonly status: string
  readonly isTrial?: boolean
  readonly trafficLimit?: number | null
  /**
   * The ACTIVE traffic add-ons inside `trafficLimit` — each with its own end —
   * or `null` when there are none. Absent from an older panel.
   */
  readonly trafficAddOns?: import('./traffic-add-on-line').TrafficAddOnShare | null
  /**
   * The second part of a subscription of a plan of two parts — its own
   * Remnawave profile and its own traffic limit. Absent for a subscription of
   * one part, and from an older panel.
   */
  readonly secondPartInfo?: UserSubscriptionSecondPart
  readonly deviceLimit?: number | null
  /**
   * Expiry, or UNLIMITED — and unlimited is spelled two different ways on the
   * wire, which is why this is both optional AND nullable.
   *
   *   • `GET /admin/users/:telegramId` maps `expireAt: s.expiresAt?.toISOString()`
   *     (`admin-user-management.controller.ts`). For an unlimited subscription
   *     that is `undefined`, and `JSON.stringify` DROPS the key — so the field
   *     arrives ABSENT, not null.
   *   • `GET /admin/subscriptions` maps `?.toISOString() ?? null`, so the same
   *     state arrives as an explicit `null`.
   *
   * One state, two spellings, and this file used to declare a third
   * (`?: string`) that admitted neither out loud. Absent and null both mean
   * "no expiry": `Subscription.expiresAt` is `DateTime?` and the backend reads
   * `expiresAt: null` as the unlimited bucket.
   *
   * Every consumer here already guards on truthiness, so nothing renders
   * `01.01.1970` off this shape the way the subscriptions list did. Two of
   * them (`user-detail-panel.tsx`, the profile summary and the subscription
   * card) still print an em dash for it, which says "we do not know" about a
   * state we do know — worth a follow-up, but it is not the confident wrong
   * date this type was widened to kill.
   */
  readonly expireAt?: string | null
  readonly createdAt?: string
  readonly configUrl?: string | null
  /**
   * The panel's identity for this profile, present once the subscription has
   * been provisioned: a UUID on 2.x, the numeric id in decimal on 3.x, which
   * has no uuid column at all. An identity string, not a UUID.
   */
  readonly remnawaveId?: string | null
  /** Live username from the Remnawave panel (`rz_<user>_sub_N` or operator-renamed). */
  readonly remnawaveProfileName?: string | null
  /** Raw description shown on the Remnawave profile (multi-line, includes our `reiwa_id:` marker). */
  readonly remnawaveProfileDescription?: string | null
  readonly remnawaveSyncState?: 'UNLINKED' | 'PENDING' | 'SYNCED' | 'MISSING' | 'UNAVAILABLE' | 'FAILED'
  readonly remnawaveSyncJob?: {
    readonly status: string
    readonly action: string
    readonly attempts: number
    readonly lastError: string | null
    readonly updatedAt: string
  } | null
  readonly planSnapshot?: {
    readonly planId?: string | null
    readonly name?: string | null
  } | null
  readonly plan?: {
    readonly id?: string
    readonly name?: string | null
    readonly type?: string | null
  } | null
  readonly devices?: ReadonlyArray<{ readonly hwid: string; readonly title?: string | null; readonly seenAt?: string | null }>
  /** Per-subscription card-appearance override (animated background, gradient, opacity). */
  readonly cardBranding?: {
    readonly cardEffect?: string | null
    readonly cardEffectProps?: Record<string, unknown> | null
    readonly cardEffectOpacity?: number | null
    readonly cardGradient?: string | null
  } | null
}

export interface UserTransaction {
  readonly id: string
  readonly paymentId?: string | null
  readonly status: string
  readonly amount: number | string
  readonly currency: string
  readonly gatewayType?: string | null
  readonly purchaseType?: string | null
  readonly createdAt: string
}

export interface UserReferralEntry {
  readonly id: string
  readonly level: number
  readonly qualifiedAt?: string | null
  readonly referred?: { readonly name?: string | null; readonly telegramId?: string | number | bigint | null } | null
  readonly referrer?: { readonly name?: string | null; readonly username?: string | null } | null
  readonly referral?: { readonly name?: string | null; readonly username?: string | null } | null
  readonly referralUserId?: string | null
}

export interface UserPartnerTransaction {
  readonly id: string
  readonly amount: number
  readonly note?: string | null
  readonly createdAt: string
  readonly level?: number | null
  readonly description?: string | null
  readonly earnedAmount?: number | null
}

export interface UserPartner {
  readonly id?: number
  readonly isActive?: boolean
  readonly balance?: number
  readonly totalEarned?: number
  readonly totalWithdrawn?: number
  readonly useGlobalSettings?: boolean
  readonly accrualStrategy?: string | null
  readonly rewardType?: string | null
  readonly level1Percent?: number | string | null
  readonly level2Percent?: number | string | null
  readonly level3Percent?: number | string | null
  readonly level1FixedAmount?: number | string | null
  readonly level2FixedAmount?: number | string | null
  readonly level3FixedAmount?: number | string | null
  readonly referrals?: ReadonlyArray<UserReferralEntry>
  readonly transactions?: ReadonlyArray<UserPartnerTransaction>
  readonly individualSettings?: {
    readonly level1Percent?: number | string | null
    readonly level2Percent?: number | string | null
    readonly level3Percent?: number | string | null
  } | null
}

export interface UserWebAccount {
  readonly login?: string | null
  readonly username?: string | null
  readonly email?: string | null
  readonly requiresPasswordChange?: boolean
  readonly temporaryPasswordExpiresAt?: string | null
}

export interface UserReferralBackref {
  readonly level: number
  readonly qualifiedAt?: string | null
  readonly referrer?: { readonly name?: string | null; readonly username?: string | null } | null
}

export interface InviteEffective {
  readonly linkTtlEnabled?: boolean
  readonly linkTtlSeconds?: number | null
  readonly slotsEnabled?: boolean
  readonly initialSlots?: number | null
  readonly refillThresholdQualified?: number | null
  readonly refillAmount?: number | null
}

export interface InviteOverride {
  readonly useGlobalSettings?: boolean
  readonly linkTtlEnabled?: boolean | null
  readonly linkTtlSeconds?: number | null
  readonly slotsEnabled?: boolean | null
  readonly initialSlots?: number | null
  readonly refillThresholdQualified?: number | null
  readonly refillAmount?: number | null
}

export interface UserDetail {
  readonly id: string
  readonly telegramId: string | number | bigint
  readonly username?: string | null
  readonly name?: string | null
  readonly email?: string | null
  readonly language?: string | null
  readonly role?: string | null
  readonly isBlocked: boolean
  readonly isBotBlocked?: boolean
  readonly isRulesAccepted?: boolean
  readonly isPartner?: boolean
  readonly identityKind?: string
  readonly points?: number | string | null
  readonly maxSubscriptions?: number | null
  readonly trafficLimit?: number | null
  readonly deviceLimit?: number | null
  readonly personalDiscount?: number | string | null
  readonly purchaseDiscount?: number | string | null
  readonly partnerBalanceCurrencyOverride?: string | null
  readonly attachReferrerReason?: string | null
  readonly referralCode?: string | null
  readonly createdAt: string
  readonly updatedAt?: string
  readonly lastSeenAt?: string | null
  readonly subscriptions?: ReadonlyArray<UserSubscription>
  /** The panel's «Часовой пояс» (IANA); `null` or absent = UTC. The add-on times are shown in it. */
  readonly displayTimeZone?: string | null
  readonly transactions?: ReadonlyArray<UserTransaction>
  readonly referral?: UserReferralBackref | null
  readonly referralsGiven?: ReadonlyArray<UserReferralEntry>
  readonly partner?: UserPartner | null
  readonly webAccount?: UserWebAccount | null
  readonly effectiveInviteSettings?: InviteEffective | null
  readonly userInviteSettingsOverride?: InviteOverride | null
  /** Present when admin has users:view_registration (otherwise null/stripped). */
  readonly canViewRegistration?: boolean
  readonly registrationIp?: string | null
  readonly registrationUserAgent?: string | null
  readonly registrationReferer?: string | null
  readonly registrationUtm?: Record<string, string> | null
  readonly registrationChannel?: string | null
  readonly acquisitionAt?: string | null
  readonly acquisitionPlacement?: {
    readonly id: string
    readonly platform: string
    readonly channel?: string | null
    readonly trackingCode: string
    readonly status: string
    readonly ownerType: string
    readonly campaignId: string
    readonly campaignName: string
  } | null
  /**
   * Quiet operator-facing marks on this account.
   *
   * Optional so the card renders against a panel build that predates them.
   * Never reaches the customer — the cabinet reads a different projection
   * entirely, and a mark the marked person can see is a mark that teaches
   * them what to change.
   */
  readonly reviewFlags?: ReadonlyArray<UserReviewFlag>
  /**
   * Addresses this account has been seen connecting from.
   *
   * Served only to roles holding `users:view_registration` — an address is
   * where a person WAS, which belongs with the registration block rather than
   * with the review flags above. Absent, not empty, for everyone else.
   */
  readonly ipObservations?: ReadonlyArray<{
    readonly address: string
    readonly hits: number
    readonly firstSeenAt: string
    readonly lastSeenAt: string
    /** Blocked accounts also seen from it. Empty for almost every address. */
    readonly sharedWithBlocked: readonly string[]
  }>
  readonly acquiredByPartner?: {
    readonly partnerId: string
    readonly level?: number | null
    readonly name?: string | null
    readonly username?: string | null
    readonly telegramId?: string | null
  } | null
}

/**
 * A mark asking an operator to look at an account.
 *
 * `DEVICE_MATCH` means a device signal this account reported also belongs to
 * a blocked one. It is never a verdict: households share computers and
 * offices deploy one image to hundreds of them, so the same machine is not
 * the same person.
 */
export interface UserReviewFlag {
  readonly id: string
  readonly kind: 'DEVICE_MATCH'
  /** The blocked account this one resembles, when it still exists. */
  readonly relatedUserId: string | null
  readonly detail: Record<string, unknown>
  readonly createdAt: string
  /** Set once an operator has judged it. The row stays either way. */
  readonly clearedAt: string | null
  readonly clearedById: string | null
}
