/** The format values the server accepts, in the order the UI offers them. */
export const SUBSCRIPTION_INFO_FORMATS = ['full', 'compact', 'minimal'] as const
export type SubscriptionInfoFormat = (typeof SUBSCRIPTION_INFO_FORMATS)[number]

/**
 * The stored row read the way `internal-bot-config.service.ts` reads it: the
 * three known words, case-insensitive; anything else (an empty or hand-typed
 * row) is the server's own default, `full`.
 */
export function normaliseSubscriptionInfoFormat(raw: string | null | undefined): SubscriptionInfoFormat {
  const value = (raw ?? '').trim().toLowerCase()
  return (SUBSCRIPTION_INFO_FORMATS as readonly string[]).includes(value)
    ? (value as SubscriptionInfoFormat)
    : 'full'
}
