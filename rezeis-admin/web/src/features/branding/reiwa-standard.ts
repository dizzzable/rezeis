import { DEFAULT_APP_BACKGROUND_DRAFT, DEFAULT_BRANDING_DRAFT, type BrandingThemeVariantDraft } from './branding-form-schema'
import type { LegacyThemePreset } from './theme-presets'

// The web image builds without the Nest sources. Keep the two definitions
// aligned with the server's fresh-install preset through the parity test.
export function reiwaVariant(light: boolean): BrandingThemeVariantDraft {
  return {
    primary: light ? '#0a0a0b' : '#fafafa',
    primaryFg: light ? '#fafafa' : '#09090b',
    bgPrimary: light ? '#f5f5f6' : '#050506',
    bgSecondary: light ? '#ffffff' : '#0d0d0f',
    cardGradient: light
      ? 'linear-gradient(135deg, #ffffff 0%, #e8e8ec 100%)'
      : 'linear-gradient(135deg, #1b1b1f 0%, #0d0d0f 100%)',
    cardPattern: null,
    subscriptionCardText: DEFAULT_BRANDING_DRAFT.subscriptionCardText,
    cardEffect: 'NONE',
    cardEffectProps: {},
    cardEffectOpacity: 1,
    cardEffectsByIndex: [],
    bgEffect: 'NONE',
    appBackground: { ...DEFAULT_APP_BACKGROUND_DRAFT, kind: 'plain' },
    borderRadius: 'rounded-lg',
    cornerRadii: { cardPx: 12, itemPx: 8, pillPx: 9999 },
    fontFamily: DEFAULT_BRANDING_DRAFT.fontFamily,
    surfaceTheme: {
      foreground: light ? '#0a0a0b' : '#f4f4f5',
      mutedForeground: light ? '#62626d' : '#9999a4',
      surface: light ? '#ffffff' : '#0d0d0f',
      surfaceHigh: light ? '#ededf0' : '#1b1b1f',
      borderSoft: light ? '#0a0a0b' : '#ffffff',
      borderStrong: light ? '#0a0a0b' : '#ffffff',
      surfaceOpacity: 1,
      surfaceHighOpacity: 1,
      borderSoftOpacity: 0.09,
      borderStrongOpacity: 0.15,
      glassBlurPx: 0,
    },
  }
}

export const REIWA_PRESET: LegacyThemePreset = {
  ...reiwaVariant(false),
  kind: 'legacy',
  id: 'reiwa',
  version: 1,
  primary: '#fafafa',
  primaryFg: '#09090b',
  bgPrimary: '#050506',
  bgSecondary: '#0d0d0f',
}
