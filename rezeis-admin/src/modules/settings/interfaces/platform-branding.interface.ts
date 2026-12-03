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
}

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
};
