import {
  BrandingSettingsInterface,
  BrandingThemeVariant,
  DEFAULT_BRANDING,
} from '../interfaces/branding-settings.interface';

/** Only an unconfigured cabinet starts here. Partial legacy themes still use their original fallbacks. */
export function standardReiwa(): BrandingSettingsInterface {
  const variant = (light: boolean): BrandingThemeVariant => ({
    primary: light ? '#0a0a0b' : '#fafafa',
    primaryFg: light ? '#fafafa' : '#09090b',
    bgPrimary: light ? '#f5f5f6' : '#050506',
    bgSecondary: light ? '#ffffff' : '#0d0d0f',
    cardGradient: light
      ? 'linear-gradient(135deg, #ffffff 0%, #e8e8ec 100%)'
      : 'linear-gradient(135deg, #1b1b1f 0%, #0d0d0f 100%)',
    cardPattern: null,
    subscriptionCardText: DEFAULT_BRANDING.subscriptionCardText,
    cardEffect: 'NONE',
    cardEffectProps: {},
    cardEffectOpacity: 1,
    cardEffectsByIndex: [],
    bgEffect: 'NONE',
    appBackground: { ...DEFAULT_BRANDING.appBackground, kind: 'plain' },
    borderRadius: 'rounded-lg',
    cornerRadii: { cardPx: 12, itemPx: 8, pillPx: 9999 },
    fontFamily: DEFAULT_BRANDING.fontFamily,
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
  });
  const dark = variant(false);
  return {
    ...DEFAULT_BRANDING,
    ...dark,
    themePresetId: 'reiwa',
    navMode: 'dynamic',
    themePresetVersion: 1,
    themeModePolicy: 'user-selectable',
    themeVariants: { dark, light: variant(true) },
    iconColorMode: 'theme',
  };
}
