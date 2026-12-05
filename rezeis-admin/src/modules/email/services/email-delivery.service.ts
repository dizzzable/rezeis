import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigType } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import * as nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';

import { emailConfig } from '../../../common/config/email.config';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { EVENT_TYPES, SystemEventsService } from '../../../common/services/system-events.service';
import { ReiwaCacheInvalidatorService } from '../../bot-config/services/reiwa-cache-invalidator.service';
import { readBrandingSettings } from '../../settings/utils/branding-settings.util';
import { mutateExistingSettingsRow } from '../../settings/utils/settings-row-write.util';
import { EMAIL_QUEUE, EMAIL_JOBS } from '../email.constants';
import type {
  SendEmailPayload,
  SmtpEditorSettingsInterface,
  SmtpSettingsInterface,
} from '../interfaces/email.interface';
import { EmailTemplateRendererService } from './email-template-renderer.service';

/**
 * Email delivery service — sends emails via SMTP using nodemailer.
 *
 * Configuration priority:
 *   1. Settings.systemNotifications.email (DB — editable from admin UI)
 *   2. Environment variables (EMAIL_HOST, EMAIL_PORT, etc.)
 *
 * Delivery modes:
 *   - Async (default): enqueues a BullMQ job → processor sends
 *   - Sync (for test emails): sends immediately and returns result
 *
 * Branding:
 *   All emails are wrapped in a branded HTML template that pulls
 *   logo, colors, and service name from Settings.brandingSettings.
 *   Reiwa operators customize this through the admin panel.
 */
@Injectable()
export class EmailDeliveryService {
  private readonly logger = new Logger(EmailDeliveryService.name);
  private transporter: Transporter | null = null;

  public constructor(
    @Inject(emailConfig.KEY)
    private readonly emailConfiguration: ConfigType<typeof emailConfig>,
    private readonly prismaService: PrismaService,
    private readonly templateRenderer: EmailTemplateRendererService,
    @Optional()
    private readonly events?: SystemEventsService,
    @Optional()
    @InjectQueue(EMAIL_QUEUE)
    private readonly emailQueue?: Queue,
    /**
     * Tells the cabinet to drop its public-config, whose `emailEnabled` comes
     * from these settings. Last and `@Optional()` so positional construction
     * in the specs keeps working; `EmailDeliveryModule` provides it.
     */
    @Optional()
    private readonly reiwaCacheInvalidator?: ReiwaCacheInvalidatorService,
  ) {}

  // ── Public API ─────────────────────────────────────────────────────────

  /**
   * Enqueue an email for async delivery via BullMQ.
   * Returns immediately — the processor handles actual sending.
   */
  public async send(payload: SendEmailPayload): Promise<void> {
    const config = await this.resolveSmtpConfig();
    if (!config.enabled) {
      this.logger.debug(`Email disabled — skipping send to ${payload.to}`);
      return;
    }

    if (!this.emailQueue) {
      // Fallback: send synchronously if queue not available
      await this.sendImmediate(payload);
      return;
    }

    await this.emailQueue.add(EMAIL_JOBS.SEND, payload, {
      // A caller-supplied key becomes the job id, so a second enqueue for the
      // same recipient and the same reason is collapsed by BullMQ instead of
      // producing a second letter. Retained for a day, which comfortably
      // outlives a broadcast's retries.
      ...(payload.dedupeKey === undefined ? {} : { jobId: `email:${payload.dedupeKey}` }),
      attempts: 3,
      backoff: { type: 'exponential', delay: 30_000 },
      removeOnComplete: { age: 86_400 },
      removeOnFail: { age: 604_800 },
    });
  }

  /**
   * Send an email immediately (synchronous). Used by:
   *   - BullMQ processor
   *   - Test email endpoint
   */
  /**
   * Whether SMTP is configured and switched on — without sending anything.
   *
   * `send()` answers `void` and returns quietly when mail is disabled, so a
   * caller counting letters could not tell "queued" from "the channel is off".
   * A broadcast used to report N letters sent with SMTP off; this is the
   * question it asks first now.
   */
  public async isEnabled(): Promise<boolean> {
    const config = await this.resolveSmtpConfig();
    return config.enabled && typeof config.host === 'string' && config.host.length > 0;
  }

  public async sendImmediate(payload: SendEmailPayload): Promise<{ success: boolean; error?: string }> {
    const config = await this.resolveSmtpConfig();
    if (!config.enabled || !config.host) {
      return { success: false, error: 'SMTP not configured or disabled' };
    }

    // Render template
    const rendered = await this.templateRenderer.render({
      templateType: payload.templateType,
      variables: payload.variables,
      rawHtml: payload.rawHtml,
      subject: payload.subject,
      locale: payload.locale,
    });

    if (!rendered) {
      return { success: false, error: `Template "${payload.templateType}" not found or inactive` };
    }

    // Get or create transporter
    const transporter = await this.getTransporter(config);

    try {
      await transporter.sendMail({
        // An address OBJECT, so nodemailer writes the RFC 5322 quoted string
        // (or an encoded word) itself. The name is operator-typed — a saved
        // name or the brand — and pasted between quotes it broke out of them:
        // «Winger "Pro" VPN» arrived as «WingerPro VPN», and a name holding
        // `" <…>, "` added a second sender to the header.
        from: { name: config.fromName, address: config.fromAddress },
        to: payload.to,
        subject: rendered.subject,
        html: rendered.html,
        // Only when the caller supplied one: nodemailer would otherwise derive a
        // text part from the HTML, and its derivation of a branded layout is
        // worse than the caller's own rendering of the body.
        ...(payload.text === undefined ? {} : { text: payload.text }),
        // A pinned `Date`, when the caller orders its letters by it; otherwise
        // nodemailer's own, taken as it builds the message.
        ...(payload.date === undefined ? {} : { date: payload.date }),
        // Caller-built headers only — the unsubscribe declaration is the one
        // use, and it carries a signed URL this panel minted.
        ...(payload.headers === undefined ? {} : { headers: { ...payload.headers } }),
      });
      this.logger.log(`Email sent: to=${payload.to} template=${payload.templateType}`);
      // AFTER the mail server accepted it, and only then. This is the fact a
      // broadcast's «писем: отправлено N из M» is made of; recording it at
      // `send()` time would say "sent" the moment the queue took the job, which
      // is the exact claim the counter exists to stop making.
      await this.recordBroadcastLetterDelivered(payload.broadcastId);
      return { success: true };
    } catch (err) {
      const message = (err as Error).message;
      this.logger.warn(`Email send failed: to=${payload.to} error=${message}`);
      return { success: false, error: message };
    }
  }

  /**
   * Record on the broadcast that one of its letters was ACCEPTED by SMTP.
   *
   * ── Why this lives in the mail path and not in the broadcast batch ────────
   *
   * A broadcast batch calls `send()`, which only enqueues. Whether the letter
   * went out is decided later, by the worker, by whether `transporter.sendMail`
   * resolved — and a batch that counted its own enqueue as a delivery is
   * exactly the defect this counter removes. So the increment happens HERE, at
   * the one moment the evidence exists, which also covers the synchronous
   * fallback `send()` uses when no queue is wired.
   *
   * Never throws: the letter has already left, and a bookkeeping write must not
   * turn a delivered message into a failed job that is retried and sent again.
   * A missing column (a deployment mid-migration) is warned about, not fatal.
   */
  private async recordBroadcastLetterDelivered(broadcastId: string | undefined): Promise<void> {
    if (broadcastId === undefined || broadcastId.length === 0) return;
    try {
      await this.prismaService.broadcast.update({
        where: { id: broadcastId },
        data: { emailSent: { increment: 1 } },
      });
    } catch (err) {
      this.logger.warn(
        `Broadcast ${broadcastId}: delivered letter not counted: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * Send a one-time verification / password-reset code as a branded email,
   * synchronously (the caller needs the success/failure result to decide
   * whether to keep or revoke the issued challenge). Bypasses the DB template
   * lookup (uses a self-contained `rawHtml` block) so code delivery never
   * depends on a seeded template being present.
   */
  public async sendVerificationCode(input: {
    readonly to: string;
    readonly code: string;
    readonly expiresAt: Date;
    /** Optional heading override (defaults to a generic confirmation copy). */
    readonly heading?: string;
    readonly intro?: string;
    /**
     * The recipient's language. Was absent, and every code letter went out in
     * Russian to every customer — the one transactional email the panel sends
     * that ignored the language the person had already chosen everywhere else.
     */
    readonly locale?: 'ru' | 'en';
  }): Promise<{ success: boolean; error?: string }> {
    const minutes = Math.max(1, Math.round((input.expiresAt.getTime() - Date.now()) / 60_000));
    const en = input.locale === 'en';
    const heading = escapeEmailHtml(
      input.heading ?? (en ? 'Confirmation code' : 'Код подтверждения'),
    );
    const intro = escapeEmailHtml(
      input.intro ??
        (en
          ? 'Use this code to confirm the action on your account.'
          : 'Используйте этот код, чтобы подтвердить действие в вашем аккаунте.'),
    );
    const code = escapeEmailHtml(input.code);
    const validity = en
      ? `The code is valid for ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}. Do not share it with anyone.`
      : `Код действует ${minutes} мин. Никому его не сообщайте.`;
    const ignore = en
      ? 'If you did not request this, simply ignore this email.'
      : 'Если вы не запрашивали это действие — просто проигнорируйте письмо.';
    const rawHtml = `
      <h2 style="margin:0 0 12px 0;color:#111827;font-size:20px;">${heading}</h2>
      <p style="margin:0 0 20px 0;color:#374151;">${intro}</p>
      <div style="margin:0 0 20px 0;padding:18px 12px;background:#f3f4f6;border-radius:10px;text-align:center;">
        <span style="font-size:30px;font-weight:700;letter-spacing:8px;color:#111827;font-family:'Courier New',monospace;">${code}</span>
      </div>
      <p style="margin:0 0 8px 0;color:#6b7280;font-size:13px;">${validity}</p>
      <p style="margin:0;color:#9ca3af;font-size:12px;">${ignore}</p>
    `;
    return this.sendImmediate({
      to: input.to,
      subject: en ? `${input.code} — confirmation code` : `${input.code} — код подтверждения`,
      templateType: '__verification_code__',
      variables: {},
      rawHtml,
      ...(input.locale === undefined ? {} : { locale: input.locale }),
    });
  }

  /**
   * Send a password-reset LINK, synchronously and never through the queue.
   *
   * The link is a live, single-use credential for fifteen minutes. `send()`
   * would put it in a BullMQ job, and the queue keeps completed jobs for a day
   * and failed ones for a week — the link would sit readable in Redis long after
   * it stopped being valid, and a retry could deliver it after it expired. One
   * direct SMTP attempt keeps it in memory only; the caller learns the outcome
   * and the customer can simply ask again.
   */
  public async sendPasswordResetLink(input: {
    readonly to: string;
    readonly login: string;
    readonly link: string;
    readonly expiresAt: Date;
    readonly locale: 'ru' | 'en';
  }): Promise<{ success: boolean; error?: string }> {
    const minutes = Math.max(1, Math.round((input.expiresAt.getTime() - Date.now()) / 60_000));
    const login = escapeEmailHtml(input.login);
    const href = escapeEmailHtml(input.link);
    const en = input.locale === 'en';
    const heading = en ? 'Password reset' : 'Сброс пароля';
    const intro = en
      ? `Someone asked to reset the cabinet password for the login <b>${login}</b>.`
      : `Запросили сброс пароля от кабинета для логина <b>${login}</b>.`;
    const action = en ? 'Set a new password' : 'Задать новый пароль';
    const validity = en
      ? `The link works once and expires in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`
      : `Ссылка сработает один раз и действует ${minutes} ${pluralMinutesRu(minutes)}.`;
    const ignore = en
      ? 'If it wasn’t you, ignore this email — your password stays the same.'
      : 'Если это были не вы — просто проигнорируйте письмо, пароль останется прежним.';
    const rawHtml = `
      <h2 style="margin:0 0 12px 0;color:#111827;font-size:20px;">${heading}</h2>
      <p style="margin:0 0 20px 0;color:#374151;">${intro}</p>
      <p style="margin:0 0 20px 0;text-align:center;">
        <a href="${href}" style="display:inline-block;padding:12px 22px;background:#111827;color:#ffffff;border-radius:10px;text-decoration:none;font-weight:600;">${action}</a>
      </p>
      <p style="margin:0 0 8px 0;color:#6b7280;font-size:13px;">${validity}</p>
      <p style="margin:0;color:#9ca3af;font-size:12px;">${ignore}</p>
    `;
    return this.sendImmediate({
      to: input.to,
      subject: heading,
      templateType: '__password_reset_link__',
      variables: {},
      rawHtml,
      locale: input.locale,
    });
  }

  /**
   * Send a test email to verify SMTP configuration.
   */
  public async sendTest(to: string): Promise<{ success: boolean; error?: string }> {
    // Always rebuild from the latest settings — a test must reflect exactly
    // what the operator just entered, never a stale cached transporter.
    this.transporter = null;
    return this.sendImmediate({
      to,
      subject: 'Test Email',
      templateType: '__test__',
      variables: {},
      // The branded layout already shows the operator's brand in the header;
      // keep the body brand-neutral so a test never leaks the panel name.
      rawHtml: `
        <h2 style="margin:0 0 16px 0;color:#1f2937;">SMTP Test</h2>
        <p>This is a test email confirming your outgoing mail settings.</p>
        <p>If you received this, your SMTP configuration is working correctly.</p>
        <p style="margin-top:16px;padding:12px;background:#f0fdf4;border-radius:8px;color:#166534;">
          &#10004; SMTP connection verified successfully
        </p>
      `,
    });
  }

  /**
   * Verify SMTP connection without sending an email.
   */
  public async verifyConnection(): Promise<{ success: boolean; error?: string }> {
    const config = await this.resolveSmtpConfig();
    if (!config.enabled || !config.host) {
      return { success: false, error: 'SMTP not configured or disabled' };
    }

    // Rebuild from the latest settings for an accurate connection check.
    this.transporter = null;
    const transporter = await this.getTransporter(config);
    try {
      await transporter.verify();
      return { success: true };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  }

  // ── SMTP Settings Management ───────────────────────────────────────────

  /**
   * Get current SMTP settings (from DB or env fallback).
   */
  public async getSmtpSettings(): Promise<SmtpSettingsInterface> {
    return this.resolveSmtpConfig();
  }

  /**
   * The SMTP card's view: the same settings, except the sender name.
   *
   * `fromName` is the name SAVED in the panel (`''` when none), and
   * `fromNameFallback` the name letters go out under while it stays empty —
   * `EMAIL_FROM_NAME`, else the brand — which the card shows as a placeholder.
   * The card used to be filled with the EFFECTIVE name and refused an empty
   * one, so its first save froze whatever was showing into the database:
   * "Rezeis" for years, then today's brand, which no later rename would reach.
   */
  public async getSmtpSettingsForEditor(): Promise<SmtpEditorSettingsInterface> {
    const { effective, sender } = await this.readSmtpSettings();
    return {
      ...effective,
      fromName: sender.saved ?? '',
      fromNameFallback: sender.fallback,
      fromNameFallbackSource: sender.fallbackSource,
    };
  }

  /**
   * Save SMTP settings to the database (Settings.systemNotifications.email).
   *
   * This read the column and wrote it back with no transaction and no lock,
   * so a save overlapping any other `systemNotifications` writer — the bot
   * token, VAPID keys, Telegram routing — kept only one of the two changes.
   * The merge now starts from the row read under the lock. No row means no
   * write, exactly as before: SMTP settings never create the singleton.
   */
  public async saveSmtpSettings(input: Partial<SmtpSettingsInterface>): Promise<SmtpSettingsInterface> {
    const saved = await mutateExistingSettingsRow(
      this.prismaService,
      async ({ row: settings, write }) => {
        const existing = (settings.systemNotifications ?? {}) as Record<string, unknown>;
        const currentEmail = (existing.email ?? {}) as Record<string, unknown>;

        const updated = {
          ...existing,
          email: withSavedSenderName({
            ...currentEmail,
            ...input,
          }),
        };

        await write({ systemNotifications: updated });
        return true;
      },
      () => false,
    );

    // Announced only once the transaction has committed.
    if (saved) {
      const updatedFields = Object.keys(input)
        .map((field) => field === 'password' ? 'passwordSet' : field)
        .sort();
      if (updatedFields.length > 0) {
        this.events?.info(EVENT_TYPES.SETTINGS_EMAIL_UPDATED, 'SYSTEM', 'Email settings updated', {
          updatedFields,
        });
      }
      // The cabinet's public-config carries `emailEnabled` (SMTP on and a
      // host set) and keeps it for 60 seconds: without this, turning SMTP on
      // left "link email" hidden, and turning it off kept offering codes that
      // could not be delivered.
      void this.reiwaCacheInvalidator?.invalidateBranding('email.smtp');
    }

    // Invalidate cached transporter
    this.transporter = null;

    return this.resolveSmtpConfig();
  }

  // ── Private ────────────────────────────────────────────────────────────

  private async resolveSmtpConfig(): Promise<SmtpSettingsInterface> {
    return (await this.readSmtpSettings()).effective;
  }

  private async readSmtpSettings(): Promise<{
    readonly effective: SmtpSettingsInterface;
    readonly sender: SenderName;
  }> {
    // Priority 1: DB settings
    const settings = await this.prismaService.settings.findFirst({
      select: { systemNotifications: true, brandingSettings: true },
    });
    const json = (settings?.systemNotifications ?? {}) as Record<string, unknown>;
    const dbEmail = (json.email ?? {}) as Record<string, unknown>;

    // Sender NAME default = the operator's user-facing brand (e.g. "Reiwa"),
    // NEVER the hidden admin-panel name. Chain: DB value → explicit
    // EMAIL_FROM_NAME env → brand. So out of the box users see the project,
    // not "Rezeis".
    //
    // The env step is the config's own `null`, not a second look at
    // `process.env`: that look is what the schema's old `'Rezeis'` default
    // defeated, because Nest had already copied the default INTO `process.env`
    // — every install was "explicitly" named Rezeis and the brand step never ran.
    const brandName = readBrandingSettings(settings?.brandingSettings ?? null).brandName;
    const savedName = typeof dbEmail.fromName === 'string' ? dbEmail.fromName.trim() : '';
    const envName = this.emailConfiguration.fromName;
    const sender: SenderName = {
      saved: savedName.length > 0 ? savedName : null,
      fallback: envName ?? brandName,
      fallbackSource: envName !== null ? 'env' : 'brand',
    };

    // Merge: DB overrides env
    const effective: SmtpSettingsInterface = {
      enabled: typeof dbEmail.enabled === 'boolean' ? dbEmail.enabled : this.emailConfiguration.enabled,
      // No environment fallback and no default-on: an install that upgrades
      // into this feature must not start mailing its customers because a
      // column was absent.
      notifyUsers: dbEmail.notifyUsers === true,
      host: typeof dbEmail.host === 'string' ? dbEmail.host : this.emailConfiguration.host,
      port: typeof dbEmail.port === 'number' ? dbEmail.port : this.emailConfiguration.port,
      username: typeof dbEmail.username === 'string' ? dbEmail.username : this.emailConfiguration.username,
      password: typeof dbEmail.password === 'string' ? dbEmail.password : this.emailConfiguration.password,
      fromAddress: typeof dbEmail.fromAddress === 'string' ? dbEmail.fromAddress : this.emailConfiguration.fromAddress,
      fromName: sender.saved ?? sender.fallback,
      useTls: typeof dbEmail.useTls === 'boolean' ? dbEmail.useTls : this.emailConfiguration.useTls,
      useSsl: typeof dbEmail.useSsl === 'boolean' ? dbEmail.useSsl : this.emailConfiguration.useSsl,
    };
    return { effective, sender };
  }

  private async getTransporter(config: SmtpSettingsInterface): Promise<Transporter> {
    if (this.transporter) return this.transporter;

    // Encryption is chosen primarily by PORT, not by the raw toggle — using
    // implicit TLS (`secure:true`) on a STARTTLS port (587/25) is the classic
    // cause of `SSL routines:...:wrong version number`. We auto-heal that:
    //   - 465        → implicit TLS (SMTPS)
    //   - 587 / 25   → plaintext socket upgraded via STARTTLS (forced when the
    //                  operator asked for any encryption)
    //   - other ports → honour the explicit `useSsl` flag
    const { secure, requireTls } = deriveSmtpSecurity(config);
    const useAnyTls = secure || requireTls || config.useTls || config.useSsl;

    this.transporter = nodemailer.createTransport({
      host: config.host ?? undefined,
      port: config.port,
      secure,
      requireTLS: requireTls,
      auth: config.username
        ? { user: config.username, pass: config.password ?? '' }
        : undefined,
      // Tolerate self-signed / mismatched certs on private relays; keep SNI.
      tls: useAnyTls
        ? { rejectUnauthorized: false, servername: config.host ?? undefined }
        : undefined,
    });

    return this.transporter;
  }
}

/**
 * Derive nodemailer's `secure` (implicit TLS) + `requireTLS` (STARTTLS) from
 * the SMTP port and the operator's encryption toggles. Port wins for the two
 * well-known submission ports so a "use SSL on 587" misconfiguration upgrades
 * via STARTTLS instead of crashing the TLS handshake.
 */
export function deriveSmtpSecurity(config: SmtpSettingsInterface): {
  readonly secure: boolean;
  readonly requireTls: boolean;
} {
  if (config.port === 465) {
    return { secure: true, requireTls: false };
  }
  if (config.port === 587 || config.port === 25) {
    return { secure: false, requireTls: config.useTls || config.useSsl };
  }
  // Custom port: honour the explicit implicit-TLS flag; otherwise STARTTLS
  // when the operator enabled TLS.
  return { secure: config.useSsl, requireTls: !config.useSsl && config.useTls };
}

/** The sender name, in the parts the SMTP card needs apart. */
interface SenderName {
  /** Saved in the panel, trimmed; `null` when none. Wins when present. */
  readonly saved: string | null;
  /** Used while nothing is saved: `EMAIL_FROM_NAME`, else the brand. */
  readonly fallback: string;
  readonly fallbackSource: 'env' | 'brand';
}

/**
 * The stored SMTP block with its sender name as the card means it: trimmed,
 * and a blank one — the card sends `''` for "use the brand" — removed rather
 * than kept as a name that merely reads as empty. With no name stored the
 * letters follow `EMAIL_FROM_NAME` or the brand, including a later rename.
 */
function withSavedSenderName<T extends Record<string, unknown>>(email: T): T {
  if (!('fromName' in email)) return email;
  const { fromName, ...rest } = email;
  const name = typeof fromName === 'string' ? fromName.trim() : '';
  // The same stored block, minus a blank name — its type does not change.
  return (name.length > 0 ? { ...rest, fromName: name } : rest) as T;
}

/** Minimal HTML escaping for values interpolated into a rawHtml email block. */
function escapeEmailHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Russian plural of «минута» for a count. */
function pluralMinutesRu(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return 'минуту';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'минуты';
  return 'минут';
}
