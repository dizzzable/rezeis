export const BRANDING_TABS = [
  'brand',
  'colors',
  'card',
  'motion',
  'appbg',
  'icons',
  'planCards',
  'nav',
  'servers',
  'qr',
] as const;
export type BrandingTab = (typeof BRANDING_TABS)[number];
export const BRANDING_FALLBACK_TAB: BrandingTab = 'brand';

/**
 * Which tab to open when a field fails validation.
 *
 * The fallback is load-bearing and quietly wrong for anything it catches by
 * accident: the page jumps to that tab and sets the error at a path like
 * `serversGlobe.props.speed`, which react-hook-form cannot attach to any
 * rendered input — so no field is marked and the operator sees a Save button
 * that appears to do nothing. `branding-tab-routing.test.ts` next door pins
 * every field to a tab for that reason.
 */
export function tabForBrandingField(field: string): BrandingTab {
  if (['brandName', 'tagline', 'logoUrl', 'pwaIconUrl', 'brandLogo', 'themePresetId', 'themePresetVersion', 'themeModePolicy', 'themeDefaultMode', 'themeVariants'].includes(field)) {
    return 'brand';
  }
  if (['primary', 'primaryFg', 'bgPrimary', 'bgSecondary', 'brandPaletteSource', 'borderRadius', 'cornerRadii', 'fontFamily', 'surfaceTheme'].includes(field)) {
    return 'colors';
  }
  if (field.startsWith('card') || field === 'subscriptionCardText' || field === 'subscriptionCardGlass') return 'card';
  if (field === 'bgEffect' || field === 'appBackground' || field === 'authBackground') return 'appbg';
  if (field.startsWith('icon')) return 'icons';
  if (field === 'motionStudio') return 'motion';
  if (field === 'interfaceMotion') return 'motion';
  if (field === 'planCardStyles') return 'planCards';
  if (field === 'activityHub' || field === 'headerActions' || field.startsWith('nav') || field.startsWith('avatar')) return 'nav';
  if (field === 'serversGlobe') return 'servers';
  if (field === 'qrStyle') return 'qr';
  return 'brand';
}
