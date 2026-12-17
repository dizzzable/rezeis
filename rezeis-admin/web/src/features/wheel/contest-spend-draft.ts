import type { SpendRules } from './contests-api'

export interface SpendDraft {
  mode: SpendRules['mode']
  entry: boolean
  factors: Partial<Record<SpendRules['purchases'][number], string>>
  purchases: SpendRules['purchases']
  tiers: { from: string; price: string }[]
}

export function spendDraft(value?: SpendRules | null): SpendDraft {
  return {
    mode: value?.mode ?? 'TOTAL',
    entry: value?.entry === 1,
    factors: Object.fromEntries(
      Object.entries(value?.weights ?? {}).map(([kind, value]) => [kind, String(value / 100)]),
    ),
    purchases: value?.purchases ?? ['NEW', 'RENEW', 'UPGRADE', 'ADDITIONAL'],
    tiers: value?.tiers.map((t) => ({ from: String(t.from), price: String(t.priceMinor / 100) })) ?? [
      { from: '1', price: '100' },
    ],
  }
}

export function parseSpendDraft(draft: SpendDraft): SpendRules | null {
  const tiers = draft.tiers.map((row) => ({
    from: /^\d{1,5}$/.test(row.from) ? Number(row.from) : 0,
    priceMinor: /^\d{1,11}([.,]\d{1,2})?$/.test(row.price) ? Math.round(Number(row.price.replace(',', '.')) * 100) : 0,
  }))
  if (
    !draft.purchases.length ||
    tiers.length > 10 ||
    tiers[0]?.from !== 1 ||
    tiers.some(
      (tier, i) =>
        tier.from > 10000 ||
        tier.from <= (tiers[i - 1]?.from ?? 0) ||
        tier.priceMinor > 1e12 ||
        tier.priceMinor <= (tiers[i - 1]?.priceMinor ?? 0),
    )
  )
    return null
  const weights: SpendRules['weights'] = {}
  for (const kind of draft.purchases) {
    const raw = draft.factors[kind] ?? '1'
    if (!/^\d{1,3}([.,]\d{1,2})?$/.test(raw)) return null
    const weight = Math.round(Number(raw.replace(',', '.')) * 100)
    if (weight < 1 || weight > 10000) return null
    if (weight !== 100) weights[kind] = weight
  }
  return {
    ...(Object.keys(weights).length ? { weights } : {}),
    mode: draft.mode,
    purchases: draft.purchases,
    entry: draft.entry ? 1 : 0,
    tiers,
  }
}

export function spendValid(spend: SpendDraft, cap: string, bonus: string): boolean {
  const rules = parseSpendDraft(spend)
  return (
    !!rules &&
    (cap === '' || (/^\d+$/.test(cap) && Number(cap) <= 10000)) &&
    Number(cap || Infinity) >= rules.tiers.at(-1)!.from + rules.entry &&
    (bonus === '' || (/^\d+$/.test(bonus) && Number(bonus) <= 100))
  )
}
