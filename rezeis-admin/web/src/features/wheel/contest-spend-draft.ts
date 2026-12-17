import type { SpendRules } from './contests-api'

export interface SpendDraft {
  mode: SpendRules['mode']
  entry: boolean
  purchases: SpendRules['purchases']
  tiers: { from: string; price: string }[]
}

export function spendDraft(value?: SpendRules | null): SpendDraft {
  return {
    mode: value?.mode ?? 'TOTAL',
    entry: value?.entry === 1,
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
  return { mode: draft.mode, purchases: draft.purchases, entry: draft.entry ? 1 : 0, tiers }
}

export function spendValid(spend: SpendDraft, cap: string, bonus: string): boolean {
  const rules = parseSpendDraft(spend)
  return (
    !!rules &&
    (cap === '' || (/^\d+$/.test(cap) && Number(cap) <= 10000)) &&
    Number(cap || 10000) >= rules.tiers.at(-1)!.from + rules.entry &&
    (bonus === '' || (/^\d+$/.test(bonus) && Number(bonus) <= 100))
  )
}
