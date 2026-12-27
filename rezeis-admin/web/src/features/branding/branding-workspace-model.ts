import type { BrandingFormDraft, BrandingFormSchema } from './branding-form-schema'
import {
  DEFAULT_BRANDING_DRAFT,
  createInitialBrandingDraft,
  getBrandingChangedFields,
} from './branding-form-schema'
import { getCardEffectDef } from './card-effect-catalog'
import {
  resolveAppBackgroundPaintedSamples,
  resolveAppBackgroundReadability,
} from './app-background-contrast'

export const MAX_THEME_BYTES = 10 * 1024 * 1024
const format = 'reiwa.appearance'
const keys = Object.keys(DEFAULT_BRANDING_DRAFT) as (keyof BrandingFormDraft)[]

// API responses can also contain profile naming, admin logo and other private
// panel settings. Export, draft storage and undo must never carry them.
export function appearance(values: BrandingFormDraft): BrandingFormDraft {
  return Object.fromEntries(keys.map((key) => [key, values[key]])) as unknown as BrandingFormDraft
}

export function previewMode(draft: BrandingFormDraft, mode: 'dark' | 'light') {
  const variant = draft.themeVariants?.[mode]
  if (!variant) return draft
  const { primary, primaryFg, bgPrimary, bgSecondary, cardGradient, cardPattern } = draft
  return {
    ...draft,
    ...variant,
    ...(draft.brandPaletteSource === 'custom' && { primary, primaryFg, bgPrimary, bgSecondary }),
    ...(draft.cardGradientSource === 'custom' && { cardGradient, cardPattern }),
  }
}

export function createTimeline(initial: BrandingFormDraft) {
  type Step = { value: BrandingFormDraft; key: string; at: number; bytes: number }
  const step = (value: BrandingFormDraft, key: string, at: number): Step => {
    const data = JSON.stringify(appearance(value))
    return { value: JSON.parse(data), bytes: data.length * 2, key, at }
  }
  let steps = [step(initial, '', 0)]
  let index = 0
  return {
    status: () => ({ undo: index > 0, redo: index + 1 < steps.length }),
    record(value: BrandingFormDraft, at: number, separate = false) {
      const current = steps[index]
      const fields = Object.keys(getBrandingChangedFields(value, current.value))
      if (fields.length === 0) return false
      const key = fields.join('|')
      const coalesce = !separate && index === steps.length - 1 && key === current.key && at - current.at < 500
      steps = steps.slice(0, index + (coalesce ? 0 : 1))
      steps.push(step(value, key, at))
      let bytes = steps.reduce((total, item) => total + item.bytes, 0)
      while (steps.length > 2 && (steps.length > 41 || bytes > 16 * 1024 * 1024)) {
        bytes -= steps.shift()!.bytes
      }
      index = steps.length - 1
      return true
    },
    go(delta: -1 | 1) {
      const next = steps[index + delta]
      if (!next) return null
      index += delta
      next.key = ''
      return structuredClone(next.value)
    },
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function guard(value: unknown, depth = 0): void {
  if (depth > 20 || (typeof value === 'number' && !Number.isFinite(value))) throw Error('shape')
  if (value && typeof value === 'object') {
    for (const [k, item] of Object.entries(value)) {
      if (k === '__proto__' || k === 'prototype' || k === 'constructor') throw Error('shape')
      guard(item, depth + 1)
    }
  }
}

function checkAsset(url: string | null | undefined, hosts: Set<string>, allowInline = true) {
  if (!url || /^\/uploads\/branding\/(?!.*\.\.)[\w][\w.-]*$/.test(url)) return
  if (allowInline && /^data:image\/(?:png|jpeg|gif|webp|avif|svg\+xml);base64,[A-Za-z0-9+/=]+$/i.test(url))
    return
  const asset = new URL(url)
  if (asset.protocol !== 'https:' || asset.username || asset.password || /[\s"'\\()]/.test(url))
    throw Error('asset')
  hosts.add(asset.host)
}

function checkEffect(id: string | null | undefined, props?: Record<string, unknown>) {
  if (!props) return
  const def = getCardEffectDef(id ?? 'NONE')
  for (const [key, v] of Object.entries(props)) {
    const control = def?.controls.find((c) => c.prop === key)
    if (!control) throw Error('effect')
    const color = (s: unknown) =>
      typeof s === 'string' && /^(?:#[0-9a-f]{3,8}|(?:rgb|hsl)a?\([\d.,% /-]+\))$/i.test(s)
    switch (control.type) {
      case 'slider':
        if (typeof v !== 'number' || v < (control.min ?? 0) || v > (control.max ?? 100000))
          throw Error('range')
        break
      case 'toggle':
        if (typeof v !== 'boolean') throw Error('toggle')
        break
      case 'color':
        if (!color(v)) throw Error('color')
        break
      case 'colorArray':
        if (!Array.isArray(v) || !v.every(color) || v.length !== control.count) throw Error('palette')
        break
      case 'rgbColor':
        if (!Array.isArray(v) || v.length !== 3 || !v.every((c) => typeof c === 'number' && c >= 0 && c <= 1))
          throw Error('rgb')
        break
      case 'select':
        if (typeof v !== 'string' || !control.options?.includes(v)) throw Error('choice')
        break
      case 'text':
        if (typeof v !== 'string' || v.length > (control.maxLength ?? 256)) throw Error('text')
    }
  }
}

export function readAppearance(text: string, schema: BrandingFormSchema, current: BrandingFormDraft) {
  if (new TextEncoder().encode(text).length > MAX_THEME_BYTES) throw Error('size')
  const envelope: unknown = JSON.parse(text)
  guard(envelope)
  if (
    !record(envelope) ||
    envelope.format !== format ||
    envelope.version !== 1 ||
    !record(envelope.settings) ||
    Object.keys(envelope).some((key) => !['format', 'version', 'settings'].includes(key))
  )
    throw Error('format')
  const raw = envelope.settings
  if (
    Object.keys(raw).some((k) => !Object.hasOwn(DEFAULT_BRANDING_DRAFT, k)) ||
    keys.some((k) => k !== 'interfaceMotion' && !Object.hasOwn(raw, k))
  )
    throw Error('fields')
  const values = schema.parse({ ...appearance(current), ...raw })
  const hosts = new Set<string>()
  for (const field of [values.logoUrl, values.cardLogoUrl, values.pwaIconUrl]) checkAsset(field, hosts)
  checkAsset(values.authBackground.url, hosts, false)
  if ((values.authBackground.kind === 'none') !== (values.authBackground.url === null))
    throw Error('background')
  for (const item of [values, ...Object.values(values.themeVariants ?? {})]) {
    checkEffect(item.cardEffect, item.cardEffectProps)
    checkEffect(item.appBackground.effect, item.appBackground.props)
    for (const slot of item.cardEffectsByIndex) checkEffect(slot.cardEffect, slot.cardEffectProps)
  }
  for (const plan of Object.values(values.planCardStyles ?? {})) {
    checkAsset(plan.textureUrl, hosts)
    checkEffect(plan.cardEffect, plan.cardEffectProps)
    checkEffect(plan.subscriptionEffect?.cardEffect, plan.subscriptionEffect?.cardEffectProps)
  }
  return { values: appearance(createInitialBrandingDraft(values)), hosts: [...hosts] }
}

export function exportAppearance(values: BrandingFormDraft, schema: BrandingFormSchema) {
  const validated = schema.parse(appearance(values))
  const text = JSON.stringify({ format, version: 1, settings: validated })
  readAppearance(text, schema, values)
  return text
}

type Color = readonly [number, number, number]
function over(left: Color, right: Color, alpha: number): Color {
  return left.map((v, i) => v * alpha + right[i] * (1 - alpha)) as unknown as Color
}
function rgb(hex: string, behind: Color, opacity = 1): Color {
  const raw = hex.trim().slice(1)
  const full = raw.length < 5 ? [...raw].map((c) => c + c).join('') : raw
  const channel = (i: number) => parseInt(full.slice(i, i + 2), 16)
  return over(
    [channel(0), channel(2), channel(4)],
    behind,
    opacity * (full.length === 8 ? channel(6) / 255 : 1),
  )
}
function light(color: Color) {
  const [r, g, b] = color
    .map((v) => v / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
function ratio(a: Color, b: Color) {
  const x = light(a),
    y = light(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

export function measureContrast(draft: BrandingFormDraft) {
  const { surfaceTheme: surface, primary, primaryFg } = draft
  const veil = resolveAppBackgroundReadability(draft)
  const samples = resolveAppBackgroundPaintedSamples(draft)
  const backgrounds = samples.length ? samples : [rgb(draft.bgPrimary, [0, 0, 0])]
  let button = 21,
    body = 21,
    muted = 21
  for (const sample of backgrounds) {
    const bg = veil
      ? over(veil.veilRgb === '0 0 0' ? [0, 0, 0] : [255, 255, 255], sample, veil.veilOpacity)
      : sample
    const action = rgb(primary, bg)
    button = Math.min(button, ratio(rgb(primaryFg, action), action))
    body = Math.min(body, ratio(rgb(surface.foreground, bg), bg))
    muted = Math.min(muted, ratio(rgb(surface.mutedForeground, bg), bg))
  }
  return { button, body, muted }
}
