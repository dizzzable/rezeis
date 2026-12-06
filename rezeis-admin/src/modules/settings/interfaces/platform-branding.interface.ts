/**
 * Platform branding texts — strongly-typed view over the
 * `Settings.platformPolicy` JSON column (an existing, previously-unused
 * column repurposed to hold these texts; no migration required).
 *
 * Distinct from `BrandingSettingsInterface` (visual branding: colors, logo,
 * card effects) which lives in `Settings.brandingSettings`. Keeping the two
 * in separate columns avoids the shape collision that caused the platform
 * settings save to 400.
 *
 * NO TELEGRAM TEMPLATES. The column also holds `verification` —
 * «Верификация (RU/EN)» and «Сброс пароля (RU/EN)», two Telegram message
 * templates the Branding card used to offer. Nothing in the panel, the cabinet
 * or the bot ever sent either (a reset goes out as a link with the bot's own
 * text, an e-mail code with the e-mail's own), so the panel no longer reads,
 * presents or writes them; what an install stored stays in the column as it
 * is. `VerificationTemplatesDto` still accepts them, for an admin SPA loaded
 * before the change.
 */
export interface PlatformBrandingInterface {
  /** Project / brand name, substituted as `{project_name}` in templates. */
  readonly projectName: string | null;
  /**
   * IANA time zone the operator works in, e.g. `Europe/Moscow`.
   *
   * The panel stores every timestamp in UTC and had nowhere to say what UTC
   * means locally, so a notification that printed a deadline printed it in a
   * zone nobody lives in. `null` keeps that behaviour — UTC, stated plainly —
   * rather than guessing from a server clock that is itself usually UTC.
   */
  readonly timezone: string | null;
  /** Browser document title for the Mini App / web cabinet. */
  readonly webTitle: string | null;
  /** Channel `@username` used to resolve the subscription-gate channel. */
  readonly channelUsername: string | null;
  /**
   * When `true` (default), channel membership is re-evaluated on each gated
   * entry point and a user who left is re-gated. When `false`, the gate is
   * enforced only until the user first passes it.
   */
  readonly channelRecheck: boolean;
  /**
   * When `true`, a Telegram-authenticated user who has no web login/password
   * yet must set them (claim / finish-setup) before entering the cabinet — on
   * both the web Telegram-widget sign-in and the Mini App. By default it is
   * `false`: signed Telegram initData is sufficient for Mini App auto-login.
   */
  readonly requireTelegramWebCredentials: boolean;
  /**
   * «Восстановление пароля по логину» (the key keeps the name it had when the
   * recovery asked for the VPN subscription link too). When `true` (default), a
   * customer whose account has neither Telegram nor a verified e-mail can set
   * a new password by entering only their login — and so can anybody else who
   * knows it. After such a recovery the other sessions are signed out, the
   * partner balance is held for 72 hours — no withdrawal, and no purchase paid
   * with it — and the operators are told. When `false`, that path refuses and
   * the cabinet points to support instead.
   */
  readonly subscriptionLinkRecovery: boolean;
  /**
   * «Регистрация и вход по e-mail». When `true`, the cabinet's sign-up asks for
   * an e-mail beside the login and the password — all three required — and its
   * sign-in form accepts an e-mail in place of the login: a typed value that
   * contains `@` is looked up by `emailNormalized`. When `false` (the default,
   * and the behaviour of every install that never touched it) the cabinet
   * registers and signs in by login only, and a request without a login is
   * refused as it always was.
   *
   * The e-mail is a SIGN-IN IDENTIFIER, not proof of ownership. Nothing in this
   * volume sends a confirmation, so `WebAccount.emailVerifiedAt` stays unset and
   * an address entered here must not be treated as a recovery channel.
   */
  readonly emailRegistration: boolean;
  /**
   * «Экран входа» — what the cabinet's unauthenticated screens are made of
   * (owner, 04.12.2026): which blocks appear, their texts, and the shape of the
   * sheet they sit on.
   *
   * ONE nested object rather than a dozen flat keys: it is edited as one section
   * of the Branding card, delivered as one object, and a cabinet older than the
   * field ignores the whole thing — which is the behaviour it already has.
   */
  readonly entry: PlatformEntrySettings;
  /** How the cabinet prints a plan's price — see PricingDisplaySettings. */
  readonly pricingDisplay: PricingDisplaySettings;
}

/** How wide the entry sheet is drawn. */
export const ENTRY_PANEL_WIDTHS = ['narrow', 'medium', 'wide'] as const;
export type EntryPanelWidth = (typeof ENTRY_PANEL_WIDTHS)[number];

/** `compact` tightens the vertical rhythm; `regular` is the shipped spacing. */
export const ENTRY_DENSITIES = ['compact', 'regular'] as const;
export type EntryDensity = (typeof ENTRY_DENSITIES)[number];

/** The entry sheet as glass, or the form straight on the background. */
export const ENTRY_SHEETS = ['glass', 'none'] as const;
export type EntrySheet = (typeof ENTRY_SHEETS)[number];

/** `classic` is the single centred sheet; `split` puts the form beside a visual. */
export const ENTRY_FORMATS = ['classic', 'split'] as const;
export type EntryFormat = (typeof ENTRY_FORMATS)[number];

/** Which side the form takes in `split`; the visual takes the other. */
export const ENTRY_SIDES = ['left', 'right'] as const;
export type EntrySide = (typeof ENTRY_SIDES)[number];

/**
 * What stands opposite the form in `split`. The three planets are the cabinet's
 * existing globe toolkit (`components/reactbits/originkit`), the same one the
 * Servers tab configures — not a second engine.
 */
export const ENTRY_VISUALS = ['none', 'globe', 'globe-mesh', 'dither', 'media', 'brand', 'effect'] as const;
export type EntryVisual = (typeof ENTRY_VISUALS)[number];

/** Route animation speed; the shader multiplies its base rate by this. */
export const ENTRY_ROUTE_SPEEDS = ['slow', 'normal', 'fast'] as const;
export type EntryRouteSpeed = (typeof ENTRY_ROUTE_SPEEDS)[number];

export interface PlatformEntrySettings {
  /** The brand mark above the sheet. */
  readonly showLogo: boolean;
  /** The one-line explanation under the heading. */
  readonly showSubtitle: boolean;
  /**
   * The heading itself; `null` keeps the cabinet's own translated text. An
   * operator's own words are NOT translated — the rule the rest of
   * `platformBranding` follows.
   */
  readonly title: string | null;
  /** The explanation under the heading; `null` keeps the cabinet's own. */
  readonly subtitle: string | null;
  /**
   * «Создать аккаунт». Hidden REGARDLESS of this when registration is closed —
   * the cabinet knows that separately and must not send a visitor into a form
   * that refuses them.
   */
  readonly showCreateAccount: boolean;
  /** The divider and the external providers under the form. */
  readonly showProviders: boolean;
  /** The guest-support capsule at the foot of the sheet. */
  readonly showSupport: boolean;
  /**
   * «Показывать тарифы гостям»: the cabinet serves the public catalogue at
   * `/tariffs` and links it from the entry screens. Off (the default) — that
   * page sends a visitor to sign in, as it always did. The catalogue it shows
   * is the anonymous one: no personal price or discount reaches a guest.
   */
  readonly showTariffs: boolean;
  readonly sheet: EntrySheet;
  readonly width: EntryPanelWidth;
  readonly density: EntryDensity;
  /**
   * The desktop format. `classic` — the one centred sheet, on every screen;
   * `split` — the form on one side and the visual on the other, from `lg` up
   * (the phone keeps the classic one either way, and never loads the visual).
   */
  readonly format: EntryFormat;
  readonly side: EntrySide;
  readonly visual: EntryVisual;
  /** Where the media visual comes from; `null` with `visual: 'media'` shows nothing. */
  readonly mediaUrl: string | null;
  /** How far the media is darkened under the copy, in percent: 0–80. */
  readonly mediaScrim: number;
  /** Draw the servers' country markers on the planet; off leaves a bare planet. */
  readonly showMarkers: boolean;
  /** The planet's size in percent of its default: 60–140. */
  readonly planetSize: number;
  /** The strip of country cards under the planet. */
  readonly placeStrip: boolean;
  /**
   * Draw each marker's country name and the travelling routes between them.
   * Needs showMarkers: without markers there is nothing to name or connect.
   */
  readonly showRoutes: boolean;
  /**
   * Colour of the names over the planet, `#rrggbb`. `null` — the marker colour,
   * which is what an install that never set one keeps.
   */
  readonly labelColor: string | null;
  /** Colour of the travelling routes; `null` — the marker colour. */
  readonly routeColor: string | null;
  /**
   * The places the planet shows and the strip under it (owner, 05.12.2026).
   * EMPTY means «the shipped set» — an install that never touched the section
   * keeps the screen it has. «Взять из Remnawave» fills this from the operator's
   * own nodes and then stores it like any hand-picked list: nothing live is
   * exposed on the unauthenticated screen.
   */
  readonly places: readonly EntryPlace[];
  /** How fast the route heads travel. */
  readonly routeSpeed: EntryRouteSpeed;
}

/**
 * One place on the entry planet.
 *
 * `city` and `pingMs` are the operator's own words and numbers, not a live
 * probe: the entry screen is unauthenticated, so a real measurement from the
 * customer's device is not available and a fabricated one would be a lie. They
 * are printed as typed — «Рига · 99 ms» — exactly like the reference design.
 */
export interface EntryPlace {
  /** ISO 3166-1 alpha-2, upper-cased on read. */
  readonly code: string;
  /** «Рига»; `null` falls back to the country's own name. */
  readonly city: string | null;
  /** The number after the dot; `null` prints no latency at all. */
  readonly pingMs: number | null;
}

export const DEFAULT_PLATFORM_ENTRY: PlatformEntrySettings = {
  showLogo: true,
  showSubtitle: true,
  title: null,
  subtitle: null,
  showCreateAccount: true,
  showProviders: true,
  showSupport: true,
  // Off until the operator opens the catalogue to guests: a cabinet that never
  // showed prices before sign-in must not start on its own.
  showTariffs: false,
  sheet: 'glass',
  width: 'medium',
  density: 'regular',
  // The classic centred screen until an operator asks for the split one: the
  // desktop pair is the richer layout, and an install that never opened the
  // section must not acquire a second pane — or a WebGL canvas — by itself.
  format: 'classic',
  side: 'left',
  visual: 'none',
  mediaUrl: null,
  mediaScrim: 35,
  showMarkers: true,
  planetSize: 100,
  placeStrip: true,
  // OFF: the routes are an extra flourish, and an install that never opened
  // the section must not start animating a second scene on its own.
  showRoutes: false,
  labelColor: null,
  routeColor: null,
  places: [],
  routeSpeed: 'normal',
};

/**
 * How the cabinet PRINTS a plan's price (owner, 05.12.2026).
 *
 * `emr` — the «effective monthly rate»: a 3-month plan at 2 970 is shown as
 * 990/мес, because that is the number a customer actually compares across
 * durations. The total is NOT hidden by that: `showPeriodTotal` keeps «2 970 за
 * 3 месяца» beside it, so nothing is sold on a rate the reader cannot check.
 */
export interface PricingDisplaySettings {
  /** Show the monthly equivalent instead of (or before) the period total. */
  readonly emr: boolean;
  /** With `emr` on, still print the period total underneath. */
  readonly showPeriodTotal: boolean;
}

export const DEFAULT_PRICING_DISPLAY: PricingDisplaySettings = {
  // OFF: every install that predates the switch keeps printing exactly the
  // price of the period it sells.
  emr: false,
  // ON: the total is the honest half of the pair, so it stays unless the
  // operator explicitly removes it.
  showPeriodTotal: true,
};

export const DEFAULT_PLATFORM_BRANDING: PlatformBrandingInterface = {
  projectName: null,
  timezone: null,
  webTitle: null,
  channelUsername: null,
  channelRecheck: true,
  requireTelegramWebCredentials: false,
  subscriptionLinkRecovery: true,
  // OFF until an operator switches it on: the cabinet's sign-up and sign-in
  // contract stays login + password for every install that never touched it.
  emailRegistration: false,
  // Every block on, the sheet as glass: an install that never opens the
  // section keeps exactly the entry screen it ships with.
  entry: DEFAULT_PLATFORM_ENTRY,
  pricingDisplay: DEFAULT_PRICING_DISPLAY,
};
