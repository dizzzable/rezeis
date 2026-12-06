/**
 * Reads and merges the `Settings.platformBranding` JSON column into a typed
 * {@link PlatformBrandingInterface}, supplying safe defaults for missing
 * fields. The persisted JSON is merged on top of
 * {@link DEFAULT_PLATFORM_BRANDING}, so partial patches never drop unrelated
 * keys.
 */
import {
  DEFAULT_PLATFORM_BRANDING,
  DEFAULT_PRICING_DISPLAY,
  type PricingDisplaySettings,
  DEFAULT_PLATFORM_ENTRY,
  ENTRY_DENSITIES,
  ENTRY_FORMATS,
  ENTRY_ROUTE_SPEEDS,
  ENTRY_PANEL_WIDTHS,
  ENTRY_SHEETS,
  ENTRY_SIDES,
  ENTRY_VISUALS,
  PlatformBrandingInterface,
  type EntryDensity,
  type EntryFormat,
  type EntryRouteSpeed,
  type EntryPanelWidth,
  type EntryPlace,
  type EntrySheet,
  type EntrySide,
  type EntryVisual,
  type PlatformEntrySettings,
} from '../interfaces/platform-branding.interface';

function readRecord(value: unknown): Record<string, unknown> {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function readNullableString(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  return null;
}

export function readPlatformBranding(value: unknown): PlatformBrandingInterface {
  const record = readRecord(value);
  return {
    projectName: readNullableString(record['projectName']),
    timezone: readNullableString(record['timezone']),
    webTitle: readNullableString(record['webTitle']),
    channelUsername: readNullableString(record['channelUsername']),
    channelRecheck:
      typeof record['channelRecheck'] === 'boolean'
        ? (record['channelRecheck'] as boolean)
        : DEFAULT_PLATFORM_BRANDING.channelRecheck,
    requireTelegramWebCredentials:
      typeof record['requireTelegramWebCredentials'] === 'boolean'
        ? (record['requireTelegramWebCredentials'] as boolean)
        : DEFAULT_PLATFORM_BRANDING.requireTelegramWebCredentials,
    // Absent — every install from before the switch existed — reads as the
    // default, ON: the path has worked since it shipped, and a save of any
    // other branding field must not switch it off by omission.
    subscriptionLinkRecovery:
      typeof record['subscriptionLinkRecovery'] === 'boolean'
        ? (record['subscriptionLinkRecovery'] as boolean)
        : DEFAULT_PLATFORM_BRANDING.subscriptionLinkRecovery,
    // Absent — every install from before the switch existed — reads as the
    // default, OFF: a save of any other branding field must not switch e-mail
    // sign-up on by omission.
    emailRegistration:
      typeof record['emailRegistration'] === 'boolean'
        ? (record['emailRegistration'] as boolean)
        : DEFAULT_PLATFORM_BRANDING.emailRegistration,
    // Absent — every install from before the section existed — reads as the
    // shipped entry screen: every block on, the sheet as glass.
    entry: readPlatformEntry(record['entry']),
    // Absent reads as the shipped price display: the period total, no monthly
    // equivalent — what every install that predates the switch already prints.
    pricingDisplay: readPricingDisplay(record['pricingDisplay']),
  };
}

/**
 * The price-display switches, normalised field by field. Stored in the same
 * shared column as the branding texts and the entry screen.
 */
export function readPricingDisplay(value: unknown): PricingDisplaySettings {
  const record = readRecord(value);
  return {
    emr: readBooleanOr(record['emr'], DEFAULT_PRICING_DISPLAY.emr),
    showPeriodTotal: readBooleanOr(
      record['showPeriodTotal'],
      DEFAULT_PRICING_DISPLAY.showPeriodTotal,
    ),
  };
}

/** Same key-by-key rule as the rest of the column: an unnamed switch keeps its value. */
export function mergePricingDisplay(
  current: PricingDisplaySettings,
  patch: PricingDisplayPatch | undefined,
): PricingDisplaySettings {
  if (patch === undefined) return current;
  return {
    emr: patch.emr !== undefined ? patch.emr : current.emr,
    showPeriodTotal:
      patch.showPeriodTotal !== undefined ? patch.showPeriodTotal : current.showPeriodTotal,
  };
}

export interface PricingDisplayPatch {
  readonly emr?: boolean;
  readonly showPeriodTotal?: boolean;
}

/**
 * The entry-screen section, normalised field by field.
 *
 * Every field falls back to {@link DEFAULT_PLATFORM_ENTRY} on its own, so a
 * column written by an older build — or by a hand edit — can lose one key
 * without losing the rest, and an unknown enum value lands on the shipped one
 * rather than reaching the cabinet as something it cannot render.
 */
export function readPlatformEntry(value: unknown): PlatformEntrySettings {
  const record = readRecord(value);
  return {
    showLogo: readBooleanOr(record['showLogo'], DEFAULT_PLATFORM_ENTRY.showLogo),
    showSubtitle: readBooleanOr(record['showSubtitle'], DEFAULT_PLATFORM_ENTRY.showSubtitle),
    title: readNullableString(record['title']),
    subtitle: readNullableString(record['subtitle']),
    showCreateAccount: readBooleanOr(
      record['showCreateAccount'],
      DEFAULT_PLATFORM_ENTRY.showCreateAccount,
    ),
    showProviders: readBooleanOr(record['showProviders'], DEFAULT_PLATFORM_ENTRY.showProviders),
    showSupport: readBooleanOr(record['showSupport'], DEFAULT_PLATFORM_ENTRY.showSupport),
    showTariffs: readBooleanOr(record['showTariffs'], DEFAULT_PLATFORM_ENTRY.showTariffs),
    sheet: readOneOf(record['sheet'], ENTRY_SHEETS, DEFAULT_PLATFORM_ENTRY.sheet),
    width: readOneOf(record['width'], ENTRY_PANEL_WIDTHS, DEFAULT_PLATFORM_ENTRY.width),
    density: readOneOf(record['density'], ENTRY_DENSITIES, DEFAULT_PLATFORM_ENTRY.density),
    format: readOneOf(record['format'], ENTRY_FORMATS, DEFAULT_PLATFORM_ENTRY.format),
    side: readOneOf(record['side'], ENTRY_SIDES, DEFAULT_PLATFORM_ENTRY.side),
    visual: readOneOf(record['visual'], ENTRY_VISUALS, DEFAULT_PLATFORM_ENTRY.visual),
    mediaUrl: readMediaUrl(record['mediaUrl']),
    // Whole percent inside the range the DTO allows; anything else is the
    // shipped value rather than a scrim of 300 % that hides the whole pane.
    mediaScrim: readIntInRange(record['mediaScrim'], 0, 80, DEFAULT_PLATFORM_ENTRY.mediaScrim),
    showMarkers: readBooleanOr(record['showMarkers'], DEFAULT_PLATFORM_ENTRY.showMarkers),
    planetSize: readIntInRange(record['planetSize'], 60, 140, DEFAULT_PLATFORM_ENTRY.planetSize),
    placeStrip: readBooleanOr(record['placeStrip'], DEFAULT_PLATFORM_ENTRY.placeStrip),
    showRoutes: readBooleanOr(record['showRoutes'], DEFAULT_PLATFORM_ENTRY.showRoutes),
    labelColor: readHexColor(record['labelColor']),
    routeColor: readHexColor(record['routeColor']),
    places: readEntryPlaces(record['places']),
    routeSpeed: readOneOf(record['routeSpeed'], ENTRY_ROUTE_SPEEDS, DEFAULT_PLATFORM_ENTRY.routeSpeed),
  };
}

function readBooleanOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function readOneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

/**
 * Merges a partial platform-branding patch over the existing value. Only keys
 * present on the patch override.
 *
 * The column is not branding's alone: `platformPolicy.externalAuth` is the
 * External auth email policy (`ExternalProviderConfigService.updatePolicy`).
 * The result used to hold the branding keys only, so every Branding save
 * wrote that policy away and the policy page fell back to its defaults. Every
 * key this function does not own is carried over from `existing` as it is —
 * `verification` among them, the retired Telegram templates an install may
 * have stored, which no save writes any more.
 */
export function mergePlatformBranding(input: {
  readonly existing: unknown;
  readonly patch: PlatformBrandingPatch;
}): Record<string, unknown> {
  const current = readPlatformBranding(input.existing);
  const { patch } = input;

  return {
    ...readRecord(input.existing),
    projectName:
      patch.projectName !== undefined
        ? readNullableString(patch.projectName)
        : current.projectName,
    timezone:
      patch.timezone !== undefined ? readNullableString(patch.timezone) : current.timezone,
    webTitle:
      patch.webTitle !== undefined ? readNullableString(patch.webTitle) : current.webTitle,
    channelUsername:
      patch.channelUsername !== undefined
        ? readNullableString(patch.channelUsername)
        : current.channelUsername,
    channelRecheck:
      patch.channelRecheck !== undefined ? patch.channelRecheck : current.channelRecheck,
    requireTelegramWebCredentials:
      patch.requireTelegramWebCredentials !== undefined
        ? patch.requireTelegramWebCredentials
        : current.requireTelegramWebCredentials,
    subscriptionLinkRecovery:
      patch.subscriptionLinkRecovery !== undefined
        ? patch.subscriptionLinkRecovery
        : current.subscriptionLinkRecovery,
    emailRegistration:
      patch.emailRegistration !== undefined
        ? patch.emailRegistration
        : current.emailRegistration,
    // A PATCH merges KEY BY KEY into the section, so a form that edits only
    // «Создать аккаунт» cannot switch the logo or the sheet back to defaults on
    // somebody else's save. Absent from the patch, a key keeps the stored value.
    entry: mergePlatformEntry(current.entry, patch.entry),
    pricingDisplay: mergePricingDisplay(current.pricingDisplay, patch.pricingDisplay),
  };
}

/**
 * The entry section of a merge: every key the patch names overrides, the rest
 * stays as stored. `null` for a text field is a VALUE here (it means "use the
 * cabinet's own text"), which is why the check is `!== undefined` and not
 * truthiness.
 */
function mergePlatformEntry(
  current: PlatformEntrySettings,
  patch: PlatformEntryPatch | undefined,
): PlatformEntrySettings {
  if (patch === undefined) return current;
  return {
    showLogo: patch.showLogo !== undefined ? patch.showLogo : current.showLogo,
    showSubtitle: patch.showSubtitle !== undefined ? patch.showSubtitle : current.showSubtitle,
    title: patch.title !== undefined ? readNullableString(patch.title) : current.title,
    subtitle:
      patch.subtitle !== undefined ? readNullableString(patch.subtitle) : current.subtitle,
    showCreateAccount:
      patch.showCreateAccount !== undefined ? patch.showCreateAccount : current.showCreateAccount,
    showProviders:
      patch.showProviders !== undefined ? patch.showProviders : current.showProviders,
    showSupport: patch.showSupport !== undefined ? patch.showSupport : current.showSupport,
    showTariffs: patch.showTariffs !== undefined ? patch.showTariffs : current.showTariffs,
    sheet: patch.sheet !== undefined ? patch.sheet : current.sheet,
    format: patch.format !== undefined ? patch.format : current.format,
    side: patch.side !== undefined ? patch.side : current.side,
    visual: patch.visual !== undefined ? patch.visual : current.visual,
    mediaUrl: patch.mediaUrl !== undefined ? readMediaUrl(patch.mediaUrl) : current.mediaUrl,
    mediaScrim:
      patch.mediaScrim !== undefined
        ? readIntInRange(patch.mediaScrim, 0, 80, current.mediaScrim)
        : current.mediaScrim,
    showMarkers: patch.showMarkers !== undefined ? patch.showMarkers : current.showMarkers,
    planetSize:
      patch.planetSize !== undefined
        ? readIntInRange(patch.planetSize, 60, 140, current.planetSize)
        : current.planetSize,
    placeStrip: patch.placeStrip !== undefined ? patch.placeStrip : current.placeStrip,
    showRoutes: patch.showRoutes !== undefined ? patch.showRoutes : current.showRoutes,
    labelColor: patch.labelColor !== undefined ? readHexColor(patch.labelColor) : current.labelColor,
    routeColor: patch.routeColor !== undefined ? readHexColor(patch.routeColor) : current.routeColor,
    places: patch.places !== undefined ? readEntryPlaces(patch.places) : current.places,
    routeSpeed: patch.routeSpeed !== undefined ? patch.routeSpeed : current.routeSpeed,
    width: patch.width !== undefined ? patch.width : current.width,
    density: patch.density !== undefined ? patch.density : current.density,
  };
}

/**
 * No `verification`: the retired Telegram templates an older admin SPA still
 * sends are accepted by the DTO (`VerificationTemplatesDto`) and never reach
 * this merge.
 */
export interface PlatformBrandingPatch {
  readonly projectName?: string | null;
  readonly timezone?: string | null;
  readonly webTitle?: string | null;
  readonly channelUsername?: string | null;
  readonly channelRecheck?: boolean;
  readonly requireTelegramWebCredentials?: boolean;
  readonly subscriptionLinkRecovery?: boolean;
  /** «Регистрация и вход по e-mail» — see `PlatformBrandingInterface`. */
  readonly emailRegistration?: boolean;
  /** «Экран входа» — merged key by key, see `mergePlatformEntry`. */
  readonly entry?: PlatformEntryPatch;
  /** How the cabinet prints prices — merged key by key too. */
  readonly pricingDisplay?: PricingDisplayPatch;
}

/** The entry section as a patch: every key optional. */
export interface PlatformEntryPatch {
  readonly showLogo?: boolean;
  readonly showSubtitle?: boolean;
  readonly title?: string | null;
  readonly subtitle?: string | null;
  readonly showCreateAccount?: boolean;
  readonly showProviders?: boolean;
  readonly showSupport?: boolean;
  readonly showTariffs?: boolean;
  readonly sheet?: EntrySheet;
  readonly width?: EntryPanelWidth;
  readonly density?: EntryDensity;
  readonly format?: EntryFormat;
  readonly side?: EntrySide;
  readonly visual?: EntryVisual;
  readonly mediaUrl?: string | null;
  readonly mediaScrim?: number;
  readonly showMarkers?: boolean;
  readonly planetSize?: number;
  readonly placeStrip?: boolean;
  readonly showRoutes?: boolean;
  readonly labelColor?: string | null;
  readonly routeColor?: string | null;
  /** Structural: the DTO's optional fields are normalised by eadEntryPlaces. */
  readonly places?: readonly {
    readonly code: string;
    readonly city?: string | null;
    readonly pingMs?: number | null;
  }[];
  readonly routeSpeed?: EntryRouteSpeed;
}

/**
 * Where the entry screen's media may come from.
 *
 * Three shapes and no more: an absolute https URL, an inline `data:` payload,
 * or a file the panel itself stored (`/uploads/branding/<random>.<ext>`). The
 * third is what an operator gets from «Загрузить файл» — the cabinet relays
 * those same paths from its own origin (video included, with Range support), so
 * a 100 MB clip uploaded here is served from the cabinet's host.
 */
export const ENTRY_MEDIA_URL_PATTERN =
  /^(?:https:\/\/\S+|data:(?:image|video)\/[^\s]+|\/uploads\/branding\/[A-Za-z0-9][A-Za-z0-9_-]*\.(?:png|jpe?g|webp|mp4|webm))$/i;

/** https:, a data:image|video payload, or an uploaded branding file; else null. */
function readMediaUrl(value: unknown): string | null {
  const url = readNullableString(value);
  return url !== null && ENTRY_MEDIA_URL_PATTERN.test(url) ? url : null;
}

/** A whole number inside [min, max]; anything else falls back — a scrim has no meaning at 300 %. */
function readIntInRange(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

/** `#rrggbb`, or null — a colour a WebGL material can actually be given. */
function readHexColor(value: unknown): string | null {
  const text = readNullableString(value);
  return text !== null && /^#[0-9a-fA-F]{6}$/.test(text) ? text.toLowerCase() : null;
}

/**
 * The operator's places: an ISO alpha-2 code, an optional city and an optional
 * latency. Codes are upper-cased and de-duplicated, at most 12 — anything else
 * is dropped rather than repaired, because a three-letter code is not a country
 * the planet can place.
 */
function readEntryPlaces(value: unknown): EntryPlace[] {
  if (!Array.isArray(value)) return [];
  const places: EntryPlace[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    const code = typeof record['code'] === 'string' ? record['code'].trim().toUpperCase() : '';
    if (!/^[A-Z]{2}$/.test(code) || seen.has(code)) continue;
    seen.add(code);
    const city = readNullableString(record['city']);
    const ping = record['pingMs'];
    places.push({
      code,
      city: city === null ? null : city.slice(0, 40),
      pingMs:
        typeof ping === 'number' && Number.isFinite(ping) && ping >= 0 && ping <= 9999
          ? Math.round(ping)
          : null,
    });
    if (places.length >= 12) break;
  }
  return places;
}
