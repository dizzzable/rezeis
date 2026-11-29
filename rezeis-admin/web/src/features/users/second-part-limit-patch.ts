/**
 * What «Вторая часть» sends for the second part's limit, or why it sends
 * nothing — the first part's own rule (`readOperatorTrafficLimitGb` on the
 * server): whole gigabytes from 1, `null` for unlimited, and no request for a
 * value that did not move.
 */
export type SecondPartLimitPatch =
  | { readonly kind: 'SAVE'; readonly limit: number | null }
  | { readonly kind: 'UNCHANGED' }
  | { readonly kind: 'NEEDS_VALUE' }

export function secondPartLimitPatch(input: {
  /** The limit the server holds, GB; `null` = unlimited. */
  readonly stored: number | null
  readonly typed: string
  readonly unlimited: boolean
}): SecondPartLimitPatch {
  if (input.unlimited) return input.stored === null ? { kind: 'UNCHANGED' } : { kind: 'SAVE', limit: null }
  const typed = input.typed.trim()
  const value = Number(typed)
  if (typed === '' || !Number.isInteger(value) || value < 1) return { kind: 'NEEDS_VALUE' }
  return value === input.stored ? { kind: 'UNCHANGED' } : { kind: 'SAVE', limit: value }
}
