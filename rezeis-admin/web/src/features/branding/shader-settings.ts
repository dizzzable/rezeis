import type { BrandingFormDraft, PlanCardStyleDraft } from './branding-form-schema'

export type Assignment = NonNullable<PlanCardStyleDraft['subscriptionEffect']>
export type Styles = Record<string, PlanCardStyleDraft>

export function assignShader(styles: Styles, id: string, next?: Assignment): Styles {
  const result = { ...styles }
  const style = { ...result[id] }
  if (next) style.subscriptionEffect = next
  else delete style.subscriptionEffect
  if (Object.keys(style).length) result[id] = style
  else delete result[id]
  return result
}

export function previewFor(values: BrandingFormDraft, override?: Assignment) {
  return override ? { ...values, ...override, cardEffectsByIndex: [] } : values
}
