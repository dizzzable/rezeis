/**
 * The payment an audit or system event is about, for the link to its card
 * (completeness payments B5).
 *
 * The payment writers put the reference into the event's metadata, flat:
 * `paymentId` — the stable id the Payments page opens by — on refunds, webhook
 * replays, withheld payments and add-on grants, and the record id
 * `transactionId` beside it on most. `paymentId` is preferred; a row that
 * carries only `transactionId` still opens, because the card's lookup matches
 * the record id too (`PaymentDetailsSheet`). Anything that is not a non-empty
 * string is no reference: a link to nothing is worse than no link.
 */
export function paymentReferenceOf(payload: Record<string, unknown> | null): string | null {
  if (payload === null) return null
  for (const key of ['paymentId', 'transactionId'] as const) {
    const value = payload[key]
    if (typeof value === 'string' && value.trim().length > 0) return value.trim()
  }
  return null
}
