import { describe, expect, it } from 'vitest'
import { createBrandingFormSchema, createInitialBrandingDraft } from './branding-form-schema'
import { CONCEPT_THEME_PRESETS, createConceptThemeModeVariants } from './theme-presets'
import { CARD_EFFECT_REGISTRY, getCardEffectDefaults } from './card-effect-catalog'
import {
  createTimeline,
  exportAppearance,
  readAppearance,
  previewMode,
  measureContrast,
} from './branding-workspace-model'

const schema = createBrandingFormSchema({
  imageUrlInvalid: 'image',
  hexInvalid: 'color',
  gradientInvalid: 'gradient',
  qrDarkTooLight: 'contrast',
  qrLogoInvalid: 'logo',
})
const initial = createInitialBrandingDraft()

describe('cabinet workspace', () => {
  it('coalesces slider changes, retains preset boundaries, and drops future edits on a branch', () => {
    const stack = createTimeline(initial)
    expect(stack.go(-1)).toBeNull()
    stack.record({ ...initial, navGap: 8 }, 10)
    stack.record({ ...initial, navGap: 11 }, 400)
    stack.record({ ...initial, navGap: 11, primary: '#abcdef', primaryFg: '#fff' }, 420)
    expect(stack.go(-1)?.navGap).toBe(11)
    expect(stack.go(-1)?.navGap).toBe(initial.navGap)
    const value = stack.go(1)!
    expect(value.navGap).toBe(11)
    stack.record({ ...value, navGap: 5 }, 430)
    expect(stack.go(1)).toBeNull()
    expect(stack.go(-1)?.navGap).toBe(11)
  })
  it('preserves both motion settings, excludes admin-only fields and flags external images for confirmation', () => {
    const draft = {
      ...initial,
      adminPanelName: 'private',
      adminLogoUrl: 'private',
      revision: 'secret',
      profileNaming: { prefix: 'private' },
      logoUrl: 'https://assets.example.org/pic.png',
    }
    draft.motionStudio = { ...initial.motionStudio!, quality: 'eco' }
    const text = exportAppearance(draft, schema)
    expect(text).not.toMatch(/private|secret/)
    const { values, hosts } = readAppearance(text, schema, initial)
    expect(values.motionStudio).toEqual(draft.motionStudio)
    expect(values.interfaceMotion).toEqual(draft.interfaceMotion)
    expect(hosts).toEqual(['assets.example.org'])
  })
  it('reads all stock visual presets in both modes', () => {
    const unusable = []
    for (const preset of CONCEPT_THEME_PRESETS) {
      const pair = createConceptThemeModeVariants(preset)
      const themeVariants = {
        light: { ...pair.light, cardEffectsByIndex: [] },
        dark: { ...pair.dark, cardEffectsByIndex: [] },
      }
      const values = createInitialBrandingDraft({
        ...themeVariants.dark,
        themePresetId: preset.id,
        themeVariants,
      })
      try {
        const roundtrip = readAppearance(exportAppearance(values, schema), schema, initial).values
        for (const mode of ['light', 'dark'] as const) {
          const sample = previewMode(roundtrip, mode)
          expect(sample.primary).toBe(themeVariants[mode].primary)
          expect(sample.cardGradient).toBe(themeVariants[mode].cardGradient)
        }
      } catch (e) {
        unusable.push(preset.id + ' ' + String(e).slice(0, 120))
      }
    }
    expect(unusable).toEqual([])
  })
  it('can exchange the catalogue defaults for every card effect', () => {
    const unusable = []
    for (const effect of CARD_EFFECT_REGISTRY) {
      const values = { ...initial, cardEffect: effect.id, cardEffectProps: getCardEffectDefaults(effect.id) }
      try {
        exportAppearance(values, schema)
      } catch (e) {
        unusable.push(effect.id + ' ' + String(e).slice(0, 120))
      }
    }
    expect(unusable).toEqual([])
  })
  it('rejects unknown settings, invalid motion, unbounded shader arguments, unsafe assets and prototype keys', () => {
    const original = JSON.parse(exportAppearance(initial, schema))
    for (const patch of [
      { adminPanelName: 'private' },
      { motionStudio: { code: 'run' } },
      { cardEffectProps: { speed: 1e90 } },
      { cardEffectProps: { dangerouslySetInnerHTML: { __html: 'x' } } },
      { authBackground: { kind: 'image', url: 'javascript:foo' } },
      { logoUrl: 'http://localhost/private' },
      { cardGradient: 'linear-gradient(#fff, url(x))' },
      { iconColors: JSON.parse('{"__proto__":"#ffffff"}') },
    ]) {
      const text = JSON.stringify({ ...original, settings: { ...original.settings, ...patch } })
      expect(() => readAppearance(text, schema, initial)).toThrow()
    }
    expect(() => readAppearance(JSON.stringify({ ...original, version: 2 }), schema, initial)).toThrow()
  })
  it('measures action text, muted text and body, compositing transparent color', () => {
    const dark = {
      ...initial,
      primary: '#000',
      primaryFg: '#fff',
      bgPrimary: '#000',
      surfaceTheme: { ...initial.surfaceTheme, foreground: '#000', mutedForeground: '#ffffff80' },
    }
    expect(measureContrast(dark).button).toBe(21)
    expect(measureContrast(dark).body).toBe(1)
    expect(measureContrast(dark).muted).toBeCloseTo(5.32, 1)
  })
})
