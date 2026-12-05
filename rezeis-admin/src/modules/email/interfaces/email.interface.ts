/**
 * SMTP configuration stored in Settings.systemNotifications.email JSON.
 */
export interface SmtpSettingsInterface {
  /** SMTP itself is configured and usable. Gates every email in the product. */
  readonly enabled: boolean;
  /**
   * Also deliver SUBSCRIBER notifications by email — expiry reminders and the
   * rest of the automated family.
   *
   * Separate from `enabled`, and off by default, because turning it on is an
   * outward-facing change: most addresses on file were given for signing in,
   * not for notifications, and their owners never asked to hear from the
   * product in their inbox. `enabled` says "we CAN send mail"; this says
   * "send THIS kind of mail to customers".
   */
  readonly notifyUsers: boolean;
  readonly host: string | null;
  readonly port: number;
  readonly username: string | null;
  readonly password: string | null;
  readonly fromAddress: string;
  readonly fromName: string;
  readonly useTls: boolean;
  readonly useSsl: boolean;
}

/**
 * What the SMTP card is given: the effective settings, except the sender name.
 *
 * `fromName` is the name SAVED in the panel — `''` when none — and never the
 * name letters would go out under, which is `fromNameFallback` and is shown
 * only as a placeholder. Filled with the effective name, the card saved it
 * back as a stored choice on its first save and froze it there.
 */
export interface SmtpEditorSettingsInterface extends SmtpSettingsInterface {
  /** Who the letters are from while `fromName` is empty. */
  readonly fromNameFallback: string;
  /** Where that comes from: `EMAIL_FROM_NAME` in the environment, or the brand. */
  readonly fromNameFallbackSource: 'env' | 'brand';
}

/**
 * Branding data injected into email templates.
 * Pulled from Settings.brandingSettings + reiwa config.
 */
export interface EmailBrandingInterface {
  readonly serviceName: string;
  readonly logoUrl: string | null;
  readonly primaryColor: string;
  readonly supportEmail: string | null;
  readonly websiteUrl: string | null;
  /**
   * The operator's own surface colours, so an email looks like the cabinet it
   * came from rather than a generic light card with one accent borrowed from it.
   *
   * Optional because an older stored settings blob may not carry a theme; the
   * layout falls back to the light palette it always used, which is what those
   * deployments already see.
   */
  readonly theme?: EmailThemeColorsInterface;
}

/**
 * The four colours an email actually needs out of a cabinet theme.
 *
 * Deliberately not the whole `BrandingThemeVariant`: an inbox cannot do card
 * effects, background shaders, corner-radius scales or webfonts, and pretending
 * otherwise would mean a template that claims to mirror the cabinet and
 * silently drops most of it.
 */
export interface EmailThemeColorsInterface {
  /** The page ground behind the card. */
  readonly background: string;
  /** The card itself. */
  readonly surface: string;
  /** Body text, chosen for contrast against `surface`. */
  readonly text: string;
  /** Secondary text (the footer), chosen for contrast against `surface`. */
  readonly mutedText: string;
  /** Text on the accent header, chosen for contrast against `primaryColor`. */
  readonly onPrimary: string;
}

/**
 * Payload for sending an email via the queue.
 */
export interface SendEmailPayload {
  /** Recipient email address. */
  readonly to: string;
  /**
   * Subject line — for the `rawHtml` path only.
   *
   * Optional, because the DB-template path derives the subject from the
   * template's own localized title and ignores this field entirely. While it
   * was required, two callers supplied an English literal ('Welcome', an
   * operator audit sentence) that was silently thrown away, and read to every
   * later reader as though the subject were in that language.
   */
  readonly subject?: string;
  /** Notification template type (e.g. 'expires_in_3_days'). */
  readonly templateType: string;
  /** Template variables for placeholder substitution. */
  readonly variables: Record<string, string | number | null>;
  /**
   * The recipient's language, for the DB-template path.
   *
   * Absent means Russian, which is what every caller got before this existed:
   * the renderer selected only `title`/`body` and never looked at `titleEn`/
   * `bodyEn`, so an English customer received a Russian letter from a template
   * that had been translated all along. The Telegram and web-push legs had
   * resolved the locale correctly since the day they shipped; e-mail was the
   * one channel that did not.
   *
   * The `rawHtml` path ignores this by design — that caller has already
   * rendered the copy in the right language and passes the result.
   */
  readonly locale?: 'ru' | 'en';
  /** Optional override: raw HTML body (skips template rendering). */
  readonly rawHtml?: string;
  /**
   * Optional plain-text alternative, sent alongside the HTML part.
   *
   * A message with no text alternative scores worse with spam filters, and a
   * reader whose client refuses HTML currently receives nothing at all.
   */
  readonly text?: string;
  /**
   * Optional `Date` header, for a direct send (`sendImmediate`); absent, the
   * mail composer dates the letter when it builds it.
   *
   * The guest reply letter pins it to the moment its link was minted, so an
   * inbox that sorts by `Date` puts the letters in the order of their links
   * (`SupportNotificationsService.notifyGuestReply`).
   */
  readonly date?: Date;
  /**
   * Optional stable key that makes this send happen at most once.
   *
   * Callers that can be re-run over the same recipients — a broadcast batch
   * retried by BullMQ, resumed after a lost fan-out, or replayed by the
   * "retry failed" button — pass one. Without it those paths mail the same
   * person again on every pass, which is the one leg of a broadcast that had
   * no deduplication at all while Telegram and the cabinet feed both did.
   */
  readonly dedupeKey?: string;
  /**
   * Extra RFC 5322 headers, handed to the mail composer as-is.
   *
   * The broadcast letter uses this for `List-Unsubscribe` and
   * `List-Unsubscribe-Post`: mailbox providers show their own «Отписаться»
   * control only when the message declares where to go, and that control is
   * the one a reader trusts more than a link in the body. Never operator
   * input — the caller builds these from the panel's own signed token.
   */
  readonly headers?: Readonly<Record<string, string>>;
  /**
   * The broadcast this letter belongs to, so its delivery can be recorded.
   *
   * `send()` resolves as soon as the QUEUE took the job, which is not the same
   * claim as "the letter went out" — and the panel counted it as sent for
   * exactly that reason. SMTP accepts or refuses the message later, inside the
   * worker (`sendImmediate`), and that is the only place the panel's
   * `Broadcast.emailSent` can learn the truth. Absent for every non-broadcast
   * letter.
   */
  readonly broadcastId?: string;
}
