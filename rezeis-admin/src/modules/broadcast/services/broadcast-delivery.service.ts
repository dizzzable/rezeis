import { Injectable, Logger, Optional } from '@nestjs/common';
import { BroadcastAudience, BroadcastMessageStatus, BroadcastStatus, Prisma } from '@prisma/client';
import { ConfigService } from '@nestjs/config';

import { PrismaService } from '../../../common/prisma/prisma.service';
import { SystemEventsService, EVENT_TYPES } from '../../../common/services/system-events.service';
import { UserNotificationsService } from '../../notifications/services/user-notifications.service';
import {
  BotNotifierClient,
  type NotifyDeliveryResult,
} from '../../notifications/services/bot-notifier.client';
import { ReiwaRelayQueueService } from '../../notifications/services/reiwa-relay-queue.service';
import { markChannelPostNeverPublished } from '../../notifications/relay-channel-post';
import { isRelayDelivered } from '../../notifications/reiwa-relay.policy';
import { isRetryableRelayOutcome } from '../../backup/backup-delivery-retry.util';
import { CABINET_CAPABILITY } from '../../reiwa-peers/cabinet-capabilities';
import { ReiwaPeerRegistry } from '../../reiwa-peers/reiwa-peer-registry.service';
import { SettingsService } from '../../settings/services/settings.service';
import { CustomEmojiService } from '../../custom-emoji/services/custom-emoji.service';
import { EmailDeliveryService } from '../../email/services/email-delivery.service';
import {
  TELEGRAM_RATE_LIMIT_MS,
  BROADCAST_FEED_NOTIFICATION_TYPE,
  BROADCAST_PROMO_BUTTON_LABEL,
  RELAY_CIRCUIT_BREAKER_THRESHOLD,
  TELEGRAM_CAPTION_LIMIT,
  BROADCAST_CHANNEL_EVENT_PREFIX,
  BROADCAST_BLOCKED_REASON,
  BROADCAST_NO_TELEGRAM_REASON,
} from '../broadcast.constants';
import { buildPromoButton } from '../utils/broadcast-promo.util';
import { buildMenuInlineKeyboard, readMenuButton, recipientPostButtons } from '../utils/broadcast-menu-button.util';
import { captionOverflowOf, isMediaPayload } from '../utils/broadcast-caption.util';
import { BroadcastService } from './broadcast.service';
import {
  isUnreadableConnectFilter,
  normalizeAudienceFilter,
  resolveAudienceWhere,
  withPlanScope,
  type BroadcastAudienceFilter,
} from '../utils/broadcast-audience.util';
import { CONNECT_AUDIENCE_TRANSACTION_OPTIONS } from '../../connect-audience/services/connect-audience.service';
// THE allow-list renderer. This module used to carry its own escape-everything
// copy under the same name, so adding the util beside it changed nothing: both
// call sites kept resolving to the local one, and the reported "HTML does not
// work in the email" stayed live while its unit tests went green.
import {
  resolveCabinetSiteUrl,
  resolveEmailImageUrl,
  resolvePublicSiteUrl,
} from '../../../common/config/public-site-url.util';
import type { BroadcastEmailExtras, EmailEmojiInterface } from '../utils/broadcast-email-html.util';
import {
  absoluteEmailLink,
  broadcastFeedExtras,
  broadcastLinkButtons,
  resolveBroadcastMedia,
  type BroadcastFeedMedia,
  type BroadcastLinkButton,
} from '../utils/broadcast-rich-content.util';
import { ReiwaAdvertisingLinkConfigService } from '../../advertising/services/reiwa-advertising-link-config.service';
import {
  renderBroadcastEmailHtml,
  renderBroadcastEmailText,
} from '../utils/broadcast-email-html.util';
import { signBroadcastUnsubscribeToken } from '../utils/broadcast-unsubscribe-token.util';
import { isSubscriberNotificationEnabled } from '../../notifications/utils/notification-toggle.util';

/**
 * Broadcast delivery service — handles staging, sending, editing, deleting,
 * and retrying messages via Telegram Bot API.
 *
 * All methods are designed to be called from BullMQ processor jobs.
 * Each method is idempotent and safe to retry.
 */
@Injectable()
export class BroadcastDeliveryService {
  private readonly logger = new Logger(BroadcastDeliveryService.name);

  public constructor(
    private readonly prismaService: PrismaService,
    private readonly configService: ConfigService,
    private readonly systemEventsService: SystemEventsService,
    private readonly userNotifications: UserNotificationsService,
    private readonly settingsService: SettingsService,
    private readonly botNotifier: BotNotifierClient,
    private readonly relayQueue: ReiwaRelayQueueService,
    // REQUIRED, deliberately. As an `@Optional()` dependency the promo re-check
    // below would simply not run wherever DI failed to supply it, and a guard
    // that silently does nothing is worse than no guard — nothing would ever
    // point at it. Nest fails to start instead.
    private readonly broadcastService: BroadcastService,
    @Optional()
    private readonly customEmojiService?: CustomEmojiService,
    @Optional()
    private readonly emailDeliveryService?: EmailDeliveryService,
    /**
     * The cabinet's own declaration (`x-reiwa-capabilities`), read through the
     * peer registry the settings poll and the version heartbeat keep alive.
     * Absent in the unit tests, which build this service by hand: a missing
     * registry answers `canRelayMedia() → false`, the fail-safe — media keeps
     * the panel's direct Bot API send, exactly what pre-capability releases did.
     */
    @Optional()
    private readonly reiwaPeers?: ReiwaPeerRegistry,
    /**
     * The cabinet's public address, for the absolute links a LETTER needs
     * (C3): the promo button's `/promo?code=…` and the broadcast picture the
     * cabinet relays. Absent in hand-built unit tests: the .env part
     * (`resolveCabinetSiteUrl`) is used instead, and a link with no cabinet
     * address is left out rather than pointed at the admin panel.
     */
    @Optional()
    private readonly cabinetLinks?: ReiwaAdvertisingLinkConfigService,
  ) {}

  // ═══════════════════════════════════════════════════════════════════════════
  //  TEST SEND (dev only)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Send a one-off preview of a broadcast draft to the platform developer(s)
   * only — never to real recipients. Delivers on TWO surfaces so the dev sees
   * exactly what users will get:
   *   • Telegram DM to the bot's `BOT_DEV_ID` (via the reiwa relay), and
   *   • the in-cabinet feed + web-push of every user whose profile role is
   *     `DEV` (so the test shows up in the web cabinet too, not just the bot).
   *
   * Text-only on the Telegram leg (the dev-DM relay carries no media).
   *
   * `ok` reports what the attempts proved, not what was tried
   * ────────────────────────────────────────────────────────
   * It used to report success for two things that are not evidence of one.
   * The Telegram leg went out through `notifyDev`, which returns
   * `Promise<void>`, and `deliver()` never throws — so a rejected payload, a
   * ten-second timeout and a delivered message all left the same trace, and
   * `relayed` was set to `true` immediately after the call regardless. The
   * cabinet leg counted DEV rows found in the database, while every `create()`
   * below sits inside a `catch` that logs and moves on. An operator pressing
   * "send test" could be told `{ ok: true }` with nothing having left the
   * building on either surface.
   *
   * Both legs now report an outcome. The Telegram leg makes ONE direct attempt
   * through `deliverRelayEvent` — the only entry point on the client that
   * returns what it proved — and reads the verdict from `isRelayDelivered`,
   * which is where the per-event bar lives (`/notify-dev` answers a bodiless
   * 204, so a 2xx is the strongest evidence this event can produce). Routing
   * it through the durable queue instead would turn the operator's answer into
   * "we wrote it down", which is exactly the claim being removed here; the
   * same reasoning, for the same reason, as
   * `ReiwaCacheInvalidatorService.invalidateNow`. The cabinet leg counts the
   * writes that actually landed.
   *
   * Returns `{ ok: false }` with a reason when the draft has no content, or
   * when neither surface delivered.
   */
  public async sendTestToDev(
    broadcastId: string,
    /**
     * «Кому» — an explicit Telegram id for the test, instead of the bot's
     * developer. The button was hard-wired to `BOT_DEV_ID` and the DEV role,
     * so checking a post on your own phone meant asking somebody else to give
     * an account that role — and an operator has no way to do that at all.
     */
    options?: { readonly telegramId?: string },
  ): Promise<{ ok: boolean; reason?: string; emailPreviewed?: boolean }> {
    const broadcast = await this.prismaService.broadcast.findUnique({
      where: { id: broadcastId },
      select: { payload: true, promoCode: true },
    });
    if (!broadcast) return { ok: false, reason: 'not-found' };

    const payload = broadcast.payload as Record<string, unknown> | null;
    const title = typeof payload?.title === 'string' ? payload.title.trim() : '';
    const text = typeof payload?.text === 'string' ? payload.text : '';
    // The same test delivery uses: a photo or a video with no words is a post.
    const hasMedia = isMediaPayload(payload);
    if (!title && !text.trim() && !hasMedia) {
      return { ok: false, reason: 'empty' };
    }

    // ── THE POST AS A RECIPIENT GETS IT ──────────────────────────────────
    //
    // The owner (15.10.2026): «что бы тестово так же было». The preview was the
    // text alone, HTML, under «❌ Закрыть»: a photo broadcast previewed with no
    // photo, and neither the promo button nor «🏠 Главное меню» in sight. Now
    // the text is composed exactly as `deliverBatch` composes it — HTML for a
    // text post, the operator's own mode for a caption — the photo or video
    // rides along by its file id, and the buttons are the recipients' own
    // (`recipientPostButtons`). The bot draws them as it draws a recipient's
    // and leaves «❌ Закрыть» off (`preview`). A bot older than this sends the
    // text alone, as before.
    const parseMode = (payload?.parseMode as string) ?? undefined;
    // The caption format the operator chose (see `captionParseModeOf`): HTML,
    // or none — a legacy MarkdownV2 draft keeps its own mode. The test send
    // composes exactly what delivery composes, so it asks the same helper.
    const captionMode = captionParseModeOf(hasMedia, parseMode);
    const composed = await this.composeTelegram(title || null, text, hasMedia ? captionMode === 'HTML' : true);
    const buttons = recipientPostButtons({
      promoCode: broadcast.promoCode,
      menuButton: readMenuButton(payload),
      hasMedia: hasMedia && !(await this.canRelayMedia()),
    });
    // The feed row's and the letter's picture and links, as delivery builds
    // them (C3) — a preview that drops them would preview something else.
    const richContent = this.richContentOf(payload, broadcast.promoCode);

    // ── «КОМУ»: an explicit test account ────────────────────────────────
    //
    // Delivered straight to the given Telegram id through the relay, and — when
    // that id belongs to a known user — into their cabinet feed and inbox too,
    // so the operator can check every leg on their own phone. The DEV fanout
    // below is skipped: an addressed test is not a broadcast to the team.
    const targetTelegramId = options?.telegramId?.trim() ?? '';
    if (targetTelegramId.length > 0) {
      return this.sendTestToTelegramId(broadcastId, targetTelegramId, {
        title,
        text,
        hasMedia,
        captionMode,
        composed,
        buttons,
        richContent,
      });
    }

    // 1) Telegram DM to the bot's BOT_DEV_ID (only when the relay is wired).
    let relayed = false;
    let relayStatus: string | null = null;
    if (this.botNotifier.isEnabled) {
      const outcome = await this.botNotifier.deliverRelayEvent('reiwa.dev.notify', {
        text: composed || ' ',
        ...(captionMode !== undefined
          ? { parseMode: captionMode }
          : hasMedia
            ? {}
            : { parseMode: 'HTML' }),
        preview: true,
        ...(hasMedia
          ? { media: { type: payload?.mediaType === 'video' ? 'video' : 'photo', fileId: String(payload?.mediaFileId) } }
          : {}),
        ...(buttons.length > 0 ? { buttons } : {}),
      });
      relayStatus = outcome.status;
      relayed = isRelayDelivered('reiwa.dev.notify', outcome);
      if (!relayed) {
        this.logger.warn(
          `Broadcast ${broadcastId} test preview: dev relay did not deliver (${outcome.status}` +
            `${outcome.detail === null ? '' : `: ${outcome.detail}`})`,
        );
      }
    }

    // 2) Web cabinet (feed + web-push) for every DEV-role user. `skipTelegram`
    //    avoids a duplicate Telegram DM (the relay leg above already covers the
    //    dev's Telegram); the cabinet feed row + web-push are what was missing.
    const devUsers = await this.prismaService.user.findMany({
      where: { role: 'DEV', isBlocked: false },
      select: { id: true },
    });
    let cabinetDelivered = 0;
    for (const dev of devUsers) {
      try {
        // No `broadcastMessageId`: a preview belongs to no `BroadcastMessage`,
        // and that absence is what keeps it out of the delivery-side lookup
        // below. A DEV-role user who previewed a broadcast and is then in its
        // audience must still get the real feed row.
        await this.userNotifications.create({
          userId: dev.id,
          type: BROADCAST_FEED_NOTIFICATION_TYPE,
          payload: {
            broadcastId,
            text,
            ...(title ? { title } : {}),
            ...broadcastFeedExtras(richContent.media, richContent.buttons),
          },
          preRenderedText: composed || ' ',
          skipTelegram: true,
        });
        cabinetDelivered += 1;
      } catch (err: unknown) {
        this.logger.warn(
          `Test broadcast cabinet delivery failed for dev ${dev.id}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    if (!relayed && cabinetDelivered === 0) {
      // Nothing was delivered on either surface. The reason distinguishes the
      // three ways that happens, because they need different operator action:
      // a relay that was tried and refused reports its own status, a relay
      // that was never configured keeps the `relay-disabled` reason the
      // controller turns into "configure REIWA_URL or set a DEV role", and a
      // deployment with DEV users whose cabinet writes all failed says so
      // rather than blaming the relay it never had.
      const reason =
        relayStatus !== null && relayStatus !== 'disabled'
          ? `relay-${relayStatus}`
          : devUsers.length > 0
            ? 'cabinet-failed'
            : 'relay-disabled';
      return { ok: false, reason };
    }
    // ── The EMAIL leg of the preview ─────────────────────────────────────
    //
    // The test send used to cover exactly two surfaces — the dev DM and the DEV
    // cabinet feed — and neither of them is email. So the one button an
    // operator presses to check a broadcast before sending it was structurally
    // blind to the email body, which is where the formatting broke. A preview
    // that cannot show the thing that breaks is not a preview.
    //
    // Sent only when the draft actually has the email channel switched on, and
    // only to a DEV user who has an address — resolved the same way delivery
    // resolves it, `User.email ?? WebAccount.email`.
    let emailPreviewed = false;
    const emailEnabled = payload?.emailEnabled === true;
    if (emailEnabled && this.emailDeliveryService) {
      const devWithEmail = await this.prismaService.user.findFirst({
        where: { role: 'DEV', isBlocked: false },
        select: { email: true, webAccount: { select: { email: true } } },
      });
      const address = devWithEmail?.email ?? devWithEmail?.webAccount?.email ?? null;
      const previewBody = this.customEmojiService
        ? await this.customEmojiService.substituteFallbacks(text)
        : text;
      const rawPreviewTitle = title || null;
      const previewTitle =
        rawPreviewTitle !== null && this.customEmojiService
          ? await this.customEmojiService.substituteFallbacks(rawPreviewTitle)
          : rawPreviewTitle;
      if (address !== null) {
        const previewExtras = await this.emailExtrasOf(richContent);
        try {
          await this.emailDeliveryService.send({
            to: address,
            subject: title || 'Уведомление',
            templateType: '__broadcast__',
            variables: {},
            // Substituted the same way the real send substitutes it — a
            // preview that renders differently from the thing it previews is
            // worse than no preview.
            rawHtml: renderBroadcastEmailHtml(
              title || null,
              text,
              await this.emailEmojiMap(),
              undefined,
              previewExtras,
            ),
            text: renderBroadcastEmailText(previewTitle, previewBody, undefined, previewExtras),
          });
          emailPreviewed = true;
        } catch (err: unknown) {
          this.logger.warn(
            `Broadcast ${broadcastId} test preview: email leg failed: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }
    }

    this.logger.log(
      `Broadcast ${broadcastId} test preview: telegram=${relayed}` +
        `${relayStatus === null ? '' : ` (${relayStatus})`}` +
        ` devCabinet=${cabinetDelivered}/${devUsers.length}` +
        `${emailEnabled ? ` email=${emailPreviewed}` : ''}`,
    );
    return { ok: true, ...(emailEnabled ? { emailPreviewed } : {}) };
  }

  /**
   * The preview addressed to ONE explicit Telegram id — «отправить тест себе».
   *
   * The id is caller-supplied, so it is used only as a delivery address: the
   * relay sends an ordinary message to that chat, and the cabinet feed / inbox
   * legs are written only for a user this panel actually knows. For an id with
   * no local user the Telegram leg is still the answer, and that is what makes
   * checking a post on your own phone possible without handing anybody the DEV
   * role.
   */
  private async sendTestToTelegramId(
    broadcastId: string,
    telegramId: string,
    preview: {
      readonly title: string;
      readonly text: string;
      readonly hasMedia: boolean;
      readonly captionMode: 'HTML' | 'MarkdownV2' | undefined;
      readonly composed: string;
      readonly buttons: ReturnType<typeof recipientPostButtons>;
      readonly richContent: {
        readonly media: BroadcastFeedMedia | null;
        readonly buttons: BroadcastLinkButton[];
      };
    },
  ): Promise<{ ok: boolean; reason?: string; emailPreviewed?: boolean }> {
    const stored = await this.prismaService.broadcast.findUnique({
      where: { id: broadcastId },
      select: { payload: true },
    });
    const payload = stored?.payload as Record<string, unknown> | null;

    let relayed = false;
    let relayStatus: string | null = null;
    if (this.botNotifier.isEnabled) {
      const outcome = await this.botNotifier.notifyUser({
        eventId: `broadcast-test:${broadcastId}:${telegramId}`,
        telegramId,
        text: preview.composed || ' ',
        // The text leg is always HTML (its composition carries `<b>` and
        // `<tg-emoji>`); a plain media caption goes without a mode.
        ...(preview.hasMedia
          ? preview.captionMode === undefined
            ? {}
            : { parseMode: preview.captionMode }
          : { parseMode: 'HTML' }),
        buttons: preview.buttons.length > 0 ? preview.buttons : undefined,
        ...(preview.hasMedia
          ? {
              media: {
                type: payload?.mediaType === 'video' ? 'video' : 'photo',
                fileId: String(payload?.mediaFileId ?? ''),
              },
            }
          : {}),
      });
      relayStatus = outcome.status;
      relayed = outcome.status === 'confirmed';
    }

    let cabinetDelivered = false;
    let emailPreviewed = false;
    const targetUser = await this.findUserByTelegramId(telegramId);
    if (targetUser !== null) {
      try {
        await this.userNotifications.create({
          userId: targetUser.id,
          type: BROADCAST_FEED_NOTIFICATION_TYPE,
          payload: {
            broadcastId,
            text: preview.text,
            ...(preview.title ? { title: preview.title } : {}),
            ...broadcastFeedExtras(preview.richContent.media, preview.richContent.buttons),
          },
          preRenderedText: preview.composed || ' ',
          skipTelegram: true,
        });
        cabinetDelivered = true;
      } catch (err: unknown) {
        this.logger.warn(
          `Test broadcast cabinet delivery failed for ${targetUser.id}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }

      const emailAddress = verifiedEmailOf(targetUser);
      if (payload?.emailEnabled === true && emailAddress !== null && this.emailDeliveryService) {
        try {
          const unsubscribeUrl = this.broadcastUnsubscribeUrl(targetUser.id);
          const previewExtras = await this.emailExtrasOf(preview.richContent);
          await this.emailDeliveryService.send({
            to: emailAddress,
            subject: preview.title || 'Уведомление',
            templateType: '__broadcast__',
            variables: {},
            rawHtml: renderBroadcastEmailHtml(
              preview.title || null,
              preview.text,
              await this.emailEmojiMap(),
              unsubscribeUrl,
              previewExtras,
            ),
            text: renderBroadcastEmailText(
              preview.title || null,
              preview.text,
              unsubscribeUrl,
              previewExtras,
            ),
            ...(unsubscribeUrl === null ? {} : { headers: unsubscribeHeaders(unsubscribeUrl) }),
          });
          emailPreviewed = true;
        } catch (err: unknown) {
          this.logger.warn(
            `Broadcast ${broadcastId} addressed test: email leg failed: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }
    }

    if (!relayed && !cabinetDelivered && !emailPreviewed) {
      return {
        ok: false,
        reason:
          relayStatus === null || relayStatus === 'disabled'
            ? 'relay-disabled'
            : `relay-${relayStatus}`,
      };
    }
    return { ok: true, ...(emailPreviewed ? { emailPreviewed } : {}) };
  }

  /** The local user behind a Telegram id, for the cabinet / inbox test legs. */
  private async findUserByTelegramId(telegramId: string): Promise<{
    readonly id: string;
    readonly notificationPrefs: Prisma.JsonValue;
    readonly webAccount: { readonly email: string | null; readonly emailVerifiedAt: Date | null } | null;
  } | null> {
    let parsed: bigint;
    try {
      parsed = BigInt(telegramId);
    } catch {
      return null;
    }
    return this.prismaService.user.findFirst({
      where: { telegramId: parsed },
      select: {
        id: true,
        notificationPrefs: true,
        webAccount: { select: { email: true, emailVerifiedAt: true } },
      },
    });
  }

  /**
   * The signed «Отписаться» address for one recipient, or `null` when this
   * deployment has no public panel address (the link would be dead) or no
   * crypt key to sign with.
   */
  private broadcastUnsubscribeUrl(userId: string): string | null {
    const base = resolvePublicSiteUrl();
    if (base === null) return null;
    const token = signBroadcastUnsubscribeToken(userId, process.env.REZEIS_CRYPT_KEY ?? '');
    if (token === null) return null;
    return `${base}/api/broadcast/unsubscribe?token=${encodeURIComponent(token)}`;
  }

  /**
   * The picture and link buttons a broadcast's feed row and letter carry (C3),
   * decided once per batch — the same for every recipient.
   *
   * The buttons are the recipients' own (`recipientPostButtons`) asked as for
   * a TEXT post: the promo's «Активировать промокод» is a cabinet link here,
   * which a feed row and a letter can always carry, even when the Telegram copy
   * of a photo post cannot draw it. «🏠 Главное меню» is a callback and drops
   * out in `broadcastLinkButtons`.
   */
  private richContentOf(
    payload: Record<string, unknown> | null,
    promoCode: string | null | undefined,
  ): { readonly media: BroadcastFeedMedia | null; readonly buttons: BroadcastLinkButton[] } {
    return {
      media: resolveBroadcastMedia(payload),
      buttons: broadcastLinkButtons(
        recipientPostButtons({ promoCode, menuButton: readMenuButton(payload), hasMedia: false }),
      ),
    };
  }

  /**
   * The same content with every address absolute, for a letter. The cabinet's
   * address is asked once per call (the resolver caches it); without one, a
   * cabinet path is left out and an upload falls back to the panel's public
   * site, exactly like the letter's logo.
   */
  private async emailExtrasOf(rich: {
    readonly media: BroadcastFeedMedia | null;
    readonly buttons: readonly BroadcastLinkButton[];
  }): Promise<BroadcastEmailExtras> {
    if (rich.media === null && rich.buttons.length === 0) return {};
    let cabinetBase: string | null;
    try {
      cabinetBase = this.cabinetLinks
        ? await this.cabinetLinks.resolveCabinetWebBaseUrl()
        : resolveCabinetSiteUrl();
    } catch {
      cabinetBase = resolveCabinetSiteUrl();
    }
    const resolveUpload = (path: string): string | null => {
      const absolute = resolveEmailImageUrl(path, cabinetBase);
      // `resolveEmailImageUrl` also passes `http://` and `data:` through; a
      // letter's media link is https or nothing.
      return absolute !== null && /^https:\/\//i.test(absolute) ? absolute : null;
    };
    const mediaUrl =
      rich.media === null ? null : absoluteEmailLink(rich.media.url, cabinetBase, resolveUpload);
    const buttons = rich.buttons.flatMap((button) => {
      const url = absoluteEmailLink(button.url, cabinetBase, resolveUpload);
      return url === null ? [] : [{ label: button.label, url }];
    });
    return {
      ...(rich.media !== null && mediaUrl !== null ? { media: { url: mediaUrl, kind: rich.media.kind } } : {}),
      ...(buttons.length > 0 ? { buttons } : {}),
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  STAGE RECIPIENTS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Resolve audience, create message rows, transition to PROCESSING.
   * @returns Array of created BroadcastMessage IDs (for batching)
   */
  public async stageRecipients(broadcastId: string): Promise<string[]> {
    const broadcast = await this.prismaService.broadcast.findUnique({
      where: { id: broadcastId },
      select: {
        id: true,
        status: true,
        audience: true,
        audienceFilter: true,
        audiencePlanId: true,
        payload: true,
        promoCode: true,
        pausedAt: true,
      },
    });
    if (broadcast === null) {
      this.logger.warn(`Broadcast ${broadcastId} not found`);
      return [];
    }
    // A start job that fires while the broadcast is paused (D4) — a revival,
    // or a resume pressed and paused again before the job ran — stages and
    // batches nothing. The resume enqueues a start job of its own.
    if (broadcast.status === BroadcastStatus.PROCESSING && broadcast.pausedAt != null) {
      this.logger.log(`Broadcast ${broadcastId} is paused — start job stands down`);
      return [];
    }
    if (broadcast.status !== BroadcastStatus.DRAFT && broadcast.status !== BroadcastStatus.SCHEDULED) {
      // ── NOT AN EMPTY ANSWER: RESUME ────────────────────────────────────
      //
      // Staging is claim-once on purpose — a retry must not create a second set
      // of recipient rows or post to the channel twice. But the caller uses
      // this return value to decide WHICH BATCHES TO ENQUEUE, and that loop
      // lives outside the claim. So a throw partway through it (a Redis blip, a
      // container restart mid-deploy) used to end like this: the retry found
      // PROCESSING, returned nothing, and the start job reported success while
      // every batch it had not yet enqueued was lost for good. That is how a
      // 400-recipient broadcast reached 40 people with no error anywhere.
      //
      // Handing back the rows still PENDING makes the retry a RESUME: the ones
      // already dispatched are SENT or FAILED and are not in this list, so
      // nobody is written to twice.
      if (broadcast.status === BroadcastStatus.PROCESSING) {
        const outstanding = await this.prismaService.broadcastMessage.findMany({
          where: { broadcastId, status: BroadcastMessageStatus.PENDING },
          select: { id: true },
          orderBy: { createdAt: 'asc' },
        });
        this.logger.warn(
          `Broadcast ${broadcastId} already claimed — resuming ${outstanding.length} undispatched recipients`,
        );
        return outstanding.map((m) => m.id);
      }
      this.logger.warn(`Broadcast ${broadcastId} not DRAFT (current: ${broadcast.status})`);
      return [];
    }

    // ── A CAPTION THAT CANNOT BE SENT IS REFUSED ONCE, NOT PER RECIPIENT ──
    //
    // Telegram allows a quarter as many characters on a photo or video as on a
    // plain message, and rejects the overflow per call. Composing now refuses
    // it up front, but a draft written before that check existed can still be
    // sitting on a schedule — and staging it would spend one rejection per
    // recipient, which reads in the panel as hundreds of unrelated delivery
    // failures rather than one fixable mistake.
    //
    // Put back to DRAFT rather than FAILED: the content is fine, only too long,
    // and DRAFT is the one status the operator can still edit. It also leaves
    // the reconciler's overdue-schedule query, so this stops rather than being
    // revived every ten minutes.
    const captionOverflow = captionOverflowOf(broadcast.payload);
    if (captionOverflow !== null) {
      await this.prismaService.broadcast.updateMany({
        where: { id: broadcastId, status: { in: [BroadcastStatus.DRAFT, BroadcastStatus.SCHEDULED] } },
        data: { status: BroadcastStatus.DRAFT, scheduledAt: null, queueJobId: null },
      });
      this.systemEventsService.error(
        EVENT_TYPES.BROADCAST_STARTED,
        'SYSTEM',
        `Broadcast not sent: a photo/video caption may be at most ${TELEGRAM_CAPTION_LIMIT} characters, this one is ${captionOverflow}. Shorten it and send again.`,
        {
          broadcastId,
          captionLength: captionOverflow,
          limit: TELEGRAM_CAPTION_LIMIT,
          reason: 'caption_too_long',
          // The card prints `why`, never `message`: `broadcast.started` does not
          // opt into `showMessage`, and the sentence above is the audit log's
          // English. Until this line the whole card was a title and an id, and
          // the broadcast had silently gone back to черновики.
          why:
            `Подпись к фото или видео не может быть длиннее ${TELEGRAM_CAPTION_LIMIT} символов, ` +
            `а в этой рассылке их ${captionOverflow}. Рассылка возвращена в черновики — ` +
            'она никому не отправлена.',
          nextSteps:
            'Откройте черновик на странице «Рассылки», укоротите подпись к фото или ' +
            'видео и отправьте снова.',
        },
      );
      return [];
    }

    // ── THE PROMO IS RE-CHECKED AT THE MOMENT IT FIRES, NOT WHEN IT WAS SET ─
    //
    // The gate on `POST /send` runs when the operator presses the button. On a
    // scheduled send that is hours before dispatch, and a code can expire or be
    // used up in between — the send then reached the whole audience carrying a
    // button that opens a dead code, which cannot be taken back. A revival by
    // the reconciler has the same gap, only wider.
    //
    // Refused rather than sent without the button: the button is what a
    // promo-tagged broadcast is FOR, and its text almost always names the
    // offer. A late announcement is recoverable; four hundred people holding a
    // code that does not work is not.
    const promoVerdict = await this.broadcastService.checkPromoCodeDispatchable(broadcastId);
    if (!promoVerdict.ok) {
      await this.prismaService.broadcast.updateMany({
        where: { id: broadcastId, status: { in: [BroadcastStatus.DRAFT, BroadcastStatus.SCHEDULED] } },
        data: { status: BroadcastStatus.DRAFT, scheduledAt: null, queueJobId: null },
      });
      this.systemEventsService.error(
        EVENT_TYPES.BROADCAST_STARTED,
        'SYSTEM',
        `Broadcast not sent: ${promoVerdict.reason}. Clear or replace the promo tag and send again.`,
        // `reason` is a stable code for the feed and the Telegram card's
        // «Причина» line; the English sentence it used to carry is already in
        // the message above, and printed raw it put English on a Russian card.
        {
          broadcastId,
          reason: 'promo_unusable',
          why: promoVerdict.why,
          nextSteps:
            'Откройте черновик на странице «Рассылки», уберите или замените промокод ' +
            'и отправьте снова.',
        },
      );
      return [];
    }

    // ── «ПОДКЛЮЧЕНИЕ VPN» IS RESOLVED BEFORE THE CLAIM ────────────────────
    //
    // Its people come from one bounded query, and that query can refuse: more
    // than 20 000 of them, a count that did not finish in its 10 s, a stored
    // filter this panel version cannot read, or a connection signal that
    // cannot currently tell who connected (`webhooks_only`, `blind`). Each is
    // refused HERE, like the caption and the promo above — back to DRAFT, where
    // the operator can shorten the period or send again later, with one card
    // that says why — and never after the claim, where the channel copy has
    // already gone out and the only exit is FAILED. The list it produces is the
    // list staged below, only ever NARROWED there: whoever the automatic help
    // reached, or who connected, in the seconds in between is left out.
    const filter = normalizeAudienceFilter(broadcast.audienceFilter);
    const now = new Date();
    let connectUserIds: readonly string[] | undefined;
    if (filter?.connect !== undefined) {
      const verdict = await this.broadcastService.checkConnectAudience(filter.connect, now);
      if (!verdict.ok) {
        await this.prismaService.broadcast.updateMany({
          where: { id: broadcastId, status: { in: [BroadcastStatus.DRAFT, BroadcastStatus.SCHEDULED] } },
          data: { status: BroadcastStatus.DRAFT, scheduledAt: null, queueJobId: null },
        });
        this.systemEventsService.error(
          EVENT_TYPES.BROADCAST_STARTED,
          'SYSTEM',
          `Рассылка не отправлена. ${verdict.reason}`,
          {
            broadcastId,
            ...verdict.metadata,
            reason: `connect_${verdict.refusal}`,
            // The sentence this verdict has carried since it was written - «A whole
            // sentence for the operator's event» - reaching the operator at last.
            // As `message` it only ever reached «Журнал аудита».
            why: verdict.reason,
            nextSteps:
              'Черновик цел и лежит на странице «Рассылки» — отправьте его снова, ' +
              'когда причина выше устранена.',
          },
        );
        return [];
      }
      connectUserIds = verdict.userIds;
    }

    // Atomically CLAIM the broadcast (DRAFT → PROCESSING) before doing any
    // side-effecting work. The start job runs with attempts:3, so a throw after
    // the channel post but before the status flip would otherwise let a retry
    // re-enter staging (status still DRAFT) and DOUBLE-post the channel /
    // duplicate recipient rows. Winning the claim (count === 1) guarantees this
    // body runs at most once; a retry sees PROCESSING and no-ops.
    const claim = await this.prismaService.broadcast.updateMany({
      // SCHEDULED is claimable for the same reason DRAFT is: it is a send that
      // has not started. The delayed job that fires for it transitions the row
      // exactly as an immediate one does.
      where: {
        id: broadcastId,
        status: { in: [BroadcastStatus.DRAFT, BroadcastStatus.SCHEDULED] },
      },
      data: { status: BroadcastStatus.PROCESSING, startedAt: new Date() },
    });
    if (claim.count === 0) {
      this.logger.warn(
        `Broadcast ${broadcastId} already claimed (concurrent send or retry) — skipping stage`,
      );
      return [];
    }

    // We now own the broadcast (status is PROCESSING). Any throw past this
    // point would otherwise leave it stuck in PROCESSING forever — a retry
    // no-ops on the claim. Wrap the side-effecting body so a failure is a
    // clean terminal FAILED instead of a silent stuck state.
    try {
      // Additive channel: a ONE-SHOT post to an operator-configured Telegram
      // channel/group, independent of (and in addition to) the per-recipient
      // fanout below. Never blocks recipient delivery. Runs once (guarded by
      // the atomic claim above) and is handed to the durable relay queue,
      // which owns every attempt after this line.
      const channelPost = await this.postToChannelIfConfigured(
        broadcastId,
        broadcast.payload,
        broadcast.promoCode,
      );
      if (channelPost === 'dropped' || channelPost === 'disabled') {
        // The operator asked for a channel copy, it was not delivered, and
        // nothing else has said so. That has to be visible somewhere they
        // look: the previous code's only record was a `logger.warn` into an
        // in-memory ring buffer, and on the failure path that mattered most it
        // did not even reach that (`notifyBroadcast` swallowed the outcome, so
        // the `catch` never fired). A WARNING event is durable in
        // `AdminAuditLog` and on the realtime stream.
        //
        // EXACTLY ONE card per lost post, and it names the broadcast. A post the
        // relay itself gave up on AND carded — `recorded`: Redis refused the
        // job, the one direct attempt did not deliver either, and a
        // `reiwa.relay_undelivered` card about this very post went out — is
        // already reported, with the status and the cabinet's reason. This
        // event used to follow it for the same post, two cards saying one
        // thing. It is now for every loss no card has named: the relay is not
        // configured, the post could not be composed, or the relay's record of
        // it was only COUNTED into an earlier alert — which named some other
        // post, or none. "The relay recorded it" is not "the operator was
        // told", and treating it as such lost the second broadcast's card.
        //
        // Its own type, not `system.broadcast_sent`. That one is presented as
        // 📢 «Рассылка отправлена», so this card arrived titled with the exact
        // claim its body denies — and it fired every subscriber to "broadcast
        // sent" (tick-boxes, automation rules) from the middle of staging, on
        // a failure. `system.broadcast_sent` stays the terminal, successful
        // one; this is the undelivered channel copy and says so.
        this.systemEventsService.warn(
          EVENT_TYPES.BROADCAST_CHANNEL_POST_UNDELIVERED,
          'SYSTEM',
          `Broadcast ${broadcastId}: channel post not delivered (${channelPost})`,
          { broadcastId, channelPost },
        );
      }

      const recipientUserIds = await this.resolveRecipients(
        broadcast.audience,
        filter,
        connectUserIds,
        now,
        broadcast.audiencePlanId,
      );
      if (recipientUserIds.length === 0) {
        await this.prismaService.broadcast.update({
          where: { id: broadcastId },
          data: { status: BroadcastStatus.COMPLETED, totalCount: 0, completedAt: new Date() },
        });
        return [];
      }

      const rowsFor = (userIds: readonly string[]) =>
        userIds.map((userId) => ({
          broadcastId,
          userId,
          status: BroadcastMessageStatus.PENDING,
        }));
      let stagedUserIds: readonly string[] = recipientUserIds;
      const connect = filter?.connect;
      if (connect !== undefined && !isUnreadableConnectFilter(connect)) {
        // ── THE ONCE-MARKER, WITH THE ROWS IT IS ABOUT ─────────────────────
        //
        // A «не подключился» broadcast IS help given: the recipients' matching
        // subscriptions are marked so the automatic «Помощь с подключением»
        // never repeats them. Written in the SAME transaction as the recipient
        // rows — marked without rows would silence the automatic help for
        // people nothing reached; rows without the mark would let it write to
        // them a second time. No event: the automatic moment owns that one.
        //
        // AND THE ROWS ARE FOR WHO IS STILL THERE. The list was resolved
        // before the claim and the channel post; in between, the automatic
        // help may have claimed a subscription, or a connection may have been
        // recorded. So the rows are written for the list NARROWED after the
        // marker, in this transaction: people still verified not connected
        // and — with «Не слать тем, кому уже помогли» — holding a subscription
        // this broadcast marked. A second message to somebody the automatic
        // help just reached, or a «не подключился» to somebody who just
        // connected, is what this prevents.
        stagedUserIds = await this.prismaService.$transaction(async (tx) => {
          const reachable = await this.broadcastService.stageConnectRecipients({
            broadcastId,
            connect,
            userIds: recipientUserIds,
            now,
            client: tx,
          });
          if (reachable.length > 0) {
            await tx.broadcastMessage.createMany({ data: rowsFor(reachable) });
          }
          return reachable;
        }, CONNECT_AUDIENCE_TRANSACTION_OPTIONS);
        if (stagedUserIds.length === 0) {
          // Everybody it named was reached or connected in those seconds.
          await this.prismaService.broadcast.update({
            where: { id: broadcastId },
            data: { status: BroadcastStatus.COMPLETED, totalCount: 0, completedAt: new Date() },
          });
          return [];
        }
      } else {
        await this.prismaService.broadcastMessage.createMany({ data: rowsFor(recipientUserIds) });
      }

      const messages = await this.prismaService.broadcastMessage.findMany({
        where: { broadcastId, status: BroadcastMessageStatus.PENDING },
        select: { id: true },
        orderBy: { createdAt: 'asc' },
      });

      // Status is already PROCESSING and startedAt is set (atomic claim above);
      // here we only record the recipient total — the rows actually written.
      await this.prismaService.broadcast.update({
        where: { id: broadcastId },
        data: { totalCount: stagedUserIds.length },
      });

      // NOT `SYSTEM_BROADCAST_SENT`. This fires before a single message has
      // gone anywhere, and it used to raise the same 📢 "Рассылка отправлена"
      // card as the finaliser — so the operator got "sent" twice per broadcast,
      // the first time before delivery had started.
      this.systemEventsService.info(
        EVENT_TYPES.BROADCAST_STARTED,
        'SYSTEM',
        `Broadcast staging: ${messages.length} recipients`,
        { broadcastId, recipientCount: messages.length, channelPost },
      );

      return messages.map((m) => m.id);
    } catch (err: unknown) {
      this.logger.error(
        `Broadcast ${broadcastId} staging failed after claim: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      // Terminal FAILED so the broadcast never hangs in PROCESSING; a start-job
      // retry then no-ops on the claim (status is no longer DRAFT).
      await this.prismaService.broadcast
        .update({
          where: { id: broadcastId },
          data: { status: BroadcastStatus.FAILED, completedAt: new Date() },
        })
        .catch(() => undefined);
      return [];
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  DELIVER BATCH (text + media)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Send a batch of messages. Supports text-only, photo, and video broadcasts.
   *
   * What `SENT` now means
   * ─────────────────────
   * It used to mean `feedOk` — that `userNotifications.create()` returned,
   * which it does after a local Prisma insert and a `void this.fanout(...)`.
   * So a broadcast reported success for writing a row in our own database,
   * whether or not anything crossed the network to the cabinet, let alone
   * reached Telegram. The evidence was already in hand and thrown away:
   * `notifyUser` returns the Telegram message id the bot echoes back.
   *
   * The rule now is that `SENT` never rests on an unproven attempt. It rests
   * on one of exactly two things:
   *
   *  - a proven Telegram delivery — a message id from the relay, or an `ok`
   *    from the direct media send; or
   *  - the cabinet-feed channel, where a Telegram delivery was never in play:
   *    the recipient has no usable `telegramId`, or the relay is not
   *    configured on this deployment at all. Nothing was attempted, so nothing
   *    is being claimed. `errorMessage` still records why the Telegram leg was
   *    skipped when the recipient could have received one.
   *
   * An attempt that was made and not proven is never `SENT`. Where another
   * attempt could still change that it stays `PENDING` and this method reports
   * it as unresolved so the caller can re-run the batch; where it could not,
   * it becomes `FAILED` with the relay status as the reason.
   *
   * `isFinalAttempt` is the caller's answer to "is a re-run coming?" — on the
   * last one, everything still unresolved is written down as failed so the
   * broadcast can finalize instead of hanging on rows nobody will revisit.
   */
  public async deliverBatch(
    broadcastId: string,
    messageIds: string[],
    options?: { readonly isFinalAttempt?: boolean },
  ): Promise<{
    sent: number;
    failed: number;
    unresolved: number;
    /** Recipients this batch had an address for; `0` means nobody was mailed. */
    emailAttempted: number;
    /**
     * Of those, the letters the mail path took.
     *
     * This batch-level number is what the `broadcast.batch_completed` event
     * reports. It is NOT what the broadcast's `emailSent` column holds: whether
     * SMTP accepted a letter is known later, in the mail worker, and recorded
     * there. Kept apart on purpose — collapsing them is how "queued" became
     * "sent" in the first place.
     */
    emailSent: number;
  }> {
    // BOT_TOKEN is only needed for DIRECT media delivery (sendPhoto/sendVideo).
    // Text broadcasts are delivered via the reiwa bot (notification path), so a
    // missing token must NOT fail the whole batch — web-push + cabinet feed +
    // text Telegram all still work. Prefer the panel-managed encrypted token,
    // falling back to the env var.
    const botToken = await this.getBotToken();

    const broadcast = await this.prismaService.broadcast.findUnique({
      where: { id: broadcastId },
      select: { id: true, status: true, payload: true, promoCode: true, pausedAt: true },
    });
    if (!broadcast) return { sent: 0, failed: 0, unresolved: 0, emailAttempted: 0, emailSent: 0 };

    // ── PAUSED: TAKE NOTHING NEW (D4) ─────────────────────────────────────
    //
    // Pausing drops the waiting batch jobs, but a job can be promoted to
    // active between that scan and the remove. It lands here and stands down
    // without touching a row: its recipients stay PENDING, and the resume's
    // start job hands every PENDING recipient to fresh batches. A batch that
    // was already past this line when the pause landed finishes — the operator
    // was told so.
    if (broadcast.pausedAt != null && broadcast.status === BroadcastStatus.PROCESSING) {
      this.logger.log(`Broadcast ${broadcastId} is paused — batch of ${messageIds.length} left for the resume`);
      return { sent: 0, failed: 0, unresolved: 0, emailAttempted: 0, emailSent: 0 };
    }

    // If broadcast was canceled mid-flight, skip remaining
    if (broadcast.status === BroadcastStatus.CANCELED) {
      await this.prismaService.broadcastMessage.updateMany({
        where: { id: { in: messageIds }, status: BroadcastMessageStatus.PENDING },
        data: { status: BroadcastMessageStatus.CANCELED },
      });
      return { sent: 0, failed: 0, unresolved: 0, emailAttempted: 0, emailSent: 0 };
    }

    const payload = broadcast.payload as Record<string, unknown> | null;
    const title = typeof payload?.title === 'string' ? payload.title : null;
    const text = typeof payload?.text === 'string' ? payload.text : '';
    const mediaType = payload?.mediaType as string | undefined;
    const mediaFileId = typeof payload?.mediaFileId === 'string' ? payload.mediaFileId : null;
    const parseMode = (payload?.parseMode as string) ?? undefined;
    const emailEnabled = payload?.emailEnabled === true;

    if (!text && !mediaFileId) {
      await this.failBatch(messageIds, 'Empty broadcast: no text and no media');
      await this.checkAndFinalize(broadcastId);
      return {
        sent: 0,
        failed: messageIds.length,
        unresolved: 0,
        emailAttempted: 0,
        emailSent: 0,
      };
    }

    // THE shared test, so the caption guard and delivery cannot disagree about
    // what counts as media. `mediaFileId !== null` alone let an empty string
    // through: the caption gate skipped the payload as "not media" while this
    // line called it media and sent `sendPhoto` with an empty `photo`.
    const hasMedia = isMediaPayload(payload);

    // Media rides the relay when the cabinet can take it. The bot then renders
    // the caption itself — HTML, `<tg-emoji>` premium emoji and the promo
    // `webAppPath` button, the way a text post has always been drawn — and the
    // panel's own direct Bot API send is left for what the relay cannot serve:
    // a deployment with no reiwa, or a cabinet older than
    // `bot.broadcast-media-notify`, whose `/notify` would drop the media field
    // and answer with a message id anyway (a text-only post recorded SENT).
    // The relay flag is per broadcast, not per recipient, so one composition
    // and one button list serve the whole batch.
    const relayMedia =
      hasMedia &&
      this.botNotifier.isEnabled &&
      (await this.canRelayMedia());

    // Telegram-bound text. Custom-emoji `:slug:` shortcodes become Telegram
    // premium custom-emoji via `<tg-emoji>` HTML tags when sent with parse_mode
    // HTML (text broadcasts always are; media captions only when the operator
    // chose HTML). Otherwise we fall back to the plain glyph.
    //
    // `useHtmlEmoji` decides the FORMAT only. Whether a tag is built at all is
    // decided inside `CustomEmojiService.substituteTelegramHtml`, which reads
    // the operator's owner-premium switch from settings: Telegram rejects a bot
    // message carrying custom-emoji entities when the owner has no Premium — it
    // does not degrade to the glyph — so a non-premium operator gets the plain
    // carrier glyph here and keeps the broadcast.
    //
    // The cabinet feed keeps the raw `:slug:` text (rendered as inline images).
    // The operator title (when set) leads the message as a bold headline —
    // rendered through the same custom-emoji substitution so premium emoji in
    // the title show up in Telegram too (not just the cabinet).
    const useHtmlEmoji = hasMedia ? parseMode === 'HTML' : true;
    // Absent used to mean "no parse_mode at all", and the compose form promised
    // HTML — so `<b>` in a caption reached every recipient as literal tags.
    // The form now sends the operator's choice explicitly (`HTML` by default,
    // `none` for "no markup"); a caption carrying a bare `<` must stay `none`,
    // because Telegram refuses an unparseable HTML message per recipient.
    const captionParseMode = captionParseModeOf(hasMedia, parseMode);
    const telegramText = await this.composeTelegram(title, text, useHtmlEmoji);

    // ── EMAIL GETS THE GLYPH, NEVER THE CUSTOM EMOJI ──────────────────────
    //
    // A premium Telegram custom emoji is a lottie animation addressed by id and
    // rendered by Telegram's own client. No mail client can draw one — there is
    // no format to send — so the only correct output for email is the fallback
    // GLYPH the operator picked for that emoji, which is an ordinary unicode
    // character every inbox shows.
    //
    // The email leg used to be handed the RAW payload text, which is neither:
    // it still carries the `:slug:` shortcodes, so a broadcast that reached
    // Telegram with the operator's emoji reached the inbox with `:party:`
    // written out in the middle of a sentence. Same source, two renderings, and
    // the email was the one that looked broken — exactly like the raw `<b>`
    // tags did before the allow-list renderer.
    //
    // Computed once per batch, not per recipient: it is the same text for
    // everyone and the substitution reads the emoji packs.
    // The HTML part gets the PICTURES (with the glyph as their alt, so a
    // blocked or unreachable image degrades to exactly the glyph); the plain
    // text alternative has nowhere to put an image and gets the glyph itself.
    const emailEmoji = await this.emailEmojiMap();
    const emailBody = this.customEmojiService
      ? await this.customEmojiService.substituteFallbacks(text)
      : text;
    const emailTitle =
      title !== null && this.customEmojiService
        ? await this.customEmojiService.substituteFallbacks(title)
        : title;

    // The relay's buttons (`recipientPostButtons`, shared with the test send):
    // a promo-tagged broadcast's Mini App "activate promo" button — the reiwa
    // bot resolves its `webAppPath` against its own miniAppUrl, deep-linking
    // `/promo?code=…` — and «Кнопка «Меню» под постом» under it. The promo
    // button rides wherever the BOT renders the post, which is every text
    // broadcast and now a relay-carried media one; a direct Bot API send
    // cannot build it (`sendTelegramMessage` explains why), so that path
    // carries the menu alone.
    const menuButton = readMenuButton(payload);
    const relayButtons = recipientPostButtons({
      promoCode: broadcast.promoCode,
      menuButton,
      hasMedia: hasMedia && !relayMedia,
    });

    // The picture and link buttons for the feed row and the letter (C3).
    // The letter's absolute addresses are only worked out when a letter can go.
    const richContent = this.richContentOf(payload, broadcast.promoCode);
    const feedExtras = broadcastFeedExtras(richContent.media, richContent.buttons);
    const emailExtras: BroadcastEmailExtras = emailEnabled
      ? await this.emailExtrasOf(richContent)
      : {};

    const messages = await this.prismaService.broadcastMessage.findMany({
      where: { id: { in: messageIds }, status: BroadcastMessageStatus.PENDING },
      select: { id: true, userId: true },
    });

    // Which of these recipients already HAS their cabinet-feed row for this
    // broadcast. Asked of the feed itself, once per batch — see
    // `loadMessagesWithFeedRow` for why no property of the `BroadcastMessage`
    // row can answer it.
    const messagesWithFeedRow = await this.loadMessagesWithFeedRow(broadcastId, messages);

    let sent = 0;
    let failed = 0;
    // ── THE EMAIL CHANNEL, ASKED ABOUT ONCE ───────────────────────────────
    //
    // `send()` answers nothing and returns quietly when SMTP is switched off,
    // and the batch counted the attempt anyway — so a broadcast with mail off
    // reported letters sent. Asked once per batch, before the loop: the answer
    // cannot change halfway through it.
    let emailSmtpEnabled = false;
    if (emailEnabled && this.emailDeliveryService !== undefined) {
      try {
        emailSmtpEnabled = await this.emailDeliveryService.isEnabled();
      } catch {
        emailSmtpEnabled = false;
      }
    }
    // Counted per batch and reported with it. The email channel had NO tally
    // of any kind: an operator could not tell fifty letters sent from zero,
    // and with SMTP switched off the panel still said the broadcast completed.
    let emailAttempted = 0;
    let emailSent = 0;
    let unresolved = 0;
    /**
     * Circuit breaker.
     * ────────────────
     * This loop awaits one relay call per recipient, so an unreachable cabinet
     * used to cost `recipients x timeout` — and the timeout just went from 4s
     * to 10s, which would have made it four times worse. Five consecutive
     * TRANSPORT failures is not a run of bad luck, it is the link being down;
     * grinding through the rest of the list proves nothing and delays the
     * retry that might actually work.
     *
     * Only transport failures count. A recipient who blocked the bot is a
     * normal per-recipient outcome, and a queue of them must not be mistaken
     * for an outage — so anything that is not a retryable transport failure
     * resets the run to zero.
     */
    let consecutiveTransportFailures = 0;
    let circuitOpen = false;
    /** Recipients the operator cancelled while this batch was already running. */
    let cancelledMidBatch = 0;
    /** Recipients whose cancellation arrived too late — the message had gone. */
    let sentAfterCancel = 0;

    for (const message of messages) {
      // Re-read this row's status before spending anything on it.
      //
      // The batch above is ONE query; this loop is a relay call, an SMTP send
      // and a feed write PER RECIPIENT, with a deliberate pause between them —
      // this file's own estimate is "minutes" for a large audience against an
      // unwell relay. Cancelling cannot stop that: `cancelBroadcast` removes
      // WAITING and DELAYED jobs from BullMQ and flips the remaining rows to
      // CANCELED, but a batch already running is not removable and its rows
      // were selected before any of it happened.
      //
      // So the operator pressed Cancel — usually because the text or the
      // audience is wrong — the panel answered "cancelled N", and up to a
      // hundred people received the message anyway. The email half of that is
      // not recoverable at all: revoke reaches Telegram only, and only inside
      // its 48-hour window.
      //
      // One indexed read, against a recipient that costs a network round trip.
      const current = await this.prismaService.broadcastMessage.findUnique({
        where: { id: message.id },
        select: { status: true },
      });
      if (current === null || current.status !== BroadcastMessageStatus.PENDING) {
        cancelledMidBatch++;
        continue;
      }

      const user = await this.prismaService.user.findUnique({
        where: { id: message.userId },
        // `webAccount` comes along because `User.email` alone is NOT where
        // this codebase keeps a VERIFIED address. Every OAuth sign-up
        // deliberately leaves `User.email` unset (see `external-auth.service.ts`)
        // and every AltShop import writes to the web account only — so reading
        // one column silently skipped all of them. The canonical resolution is
        // `WebAccount.email` with `emailVerifiedAt`, exactly what the
        // notification fanout has always required (see `deliverEmail`).
        //
        // `notificationPrefs` is the subscriber's own «Рассылки» switch. The
        // fanout here used to bypass every switch: it wrote a pre-rendered row
        // straight into the feed and mailed the address on file, so a customer
        // who had turned broadcasts off still got both.
        select: {
          telegramId: true,
          notificationPrefs: true,
          webAccount: { select: { email: true, emailVerifiedAt: true } },
        },
      });
      if (!user) {
        await this.markFailed(message.id, 'User not found');
        failed++;
        continue;
      }

      /**
       * «Рассылки» is OFF for this subscriber.
       *
       * The cabinet feed row is still written below, exactly like every other
       * switch in `SUBSCRIBER_MUTABLE_NOTIFICATION_TYPES`: the switch means
       * "stop pushing this at me", not "hide it". What stops are the two legs
       * that reach OUT — the Telegram DM and the letter.
       */
      const wantsBroadcasts = isSubscriberNotificationEnabled(user.notificationPrefs, 'broadcast');

      // ── Additive channel: email ──────────────────────────────────────
      //
      // Attempted BEFORE the Telegram circuit breaker is honoured, and outside
      // it. The breaker exists because the Telegram relay is unwell; SMTP is a
      // different transport with a different failure, and cutting it along with
      // Telegram left healthy mail unsent for the rest of every batch.
      //
      // Only a VERIFIED address, and only while the subscriber has not turned
      // «Рассылки» off. Best-effort for the message's own SENT/FAILED verdict —
      // the app fanout below decides that — but the attempt is COUNTED, so an
      // operator can tell "no mail was sent" from "mail was sent".
      // ── A LETTER IS COUNTED ONCE PER RECIPIENT PER BROADCAST ─────────────
      //
      // The attempt tally is per batch and per recipient; the broadcast's own
      // `emailAttempted` is written from it by `recordEmailAttempts`, because an
      // email attempt leaves no row of its own to count later. (Whether a
      // letter was DELIVERED is a separate fact, written by the mail worker
      // once SMTP accepts it.) The same recipient CAN come back — the batch
      // job's own retry after a relay timeout, or the operator's "retry failed"
      // — and his letter has already been queued with a stable key
      // (`dedupeKey: broadcast:<message id>`), which the mail queue collapses.
      // Counting it again would report 50 letters to a 25-person audience,
      // which is the one thing a counter must not do.
      //
      // The feed row written on an earlier pass is the proof. It is written
      // BEFORE the Telegram leg and after this one, so a row that already has
      // it has already been through the email leg.
      const feedRowExists = messagesWithFeedRow.has(message.id);
      const emailAddress = verifiedEmailOf(user);
      const unsubscribeUrl =
        emailEnabled && emailAddress !== null
          ? this.broadcastUnsubscribeUrl(message.userId)
          : null;
      if (emailEnabled && emailSmtpEnabled && wantsBroadcasts && emailAddress !== null && this.emailDeliveryService) {
        if (!feedRowExists) emailAttempted++;
        try {
          await this.emailDeliveryService.send({
            to: emailAddress,
            subject: title?.trim() || 'Уведомление',
            templateType: '__broadcast__',
            variables: {},
            // RAW text for the HTML part: the shortcodes have to survive as far
            // as the image substitution, which runs after the sanitiser.
            rawHtml: renderBroadcastEmailHtml(title, text, emailEmoji, unsubscribeUrl, emailExtras),
            text: renderBroadcastEmailText(emailTitle, emailBody, unsubscribeUrl, emailExtras),
            // The mailbox's own «Отписаться» control, when there is an address
            // to point it at.
            ...(unsubscribeUrl === null ? {} : { headers: unsubscribeHeaders(unsubscribeUrl) }),
            // One letter per recipient per broadcast, whatever happens to the
            // batch job. The message row id is stable across every retry,
            // resume and "retry failed" press — the same property the relay
            // key relies on for the Telegram leg.
            dedupeKey: `broadcast:${message.id}`,
            // For the ONE thing this batch cannot know: whether SMTP took the
            // letter. The worker records that on the broadcast when it does
            // (`Broadcast.emailSent`), so «писем: отправлено N из M» means
            // delivered, not queued.
            broadcastId,
          });
          if (!feedRowExists) emailSent++;
        } catch (err: unknown) {
          this.logger.warn(
            `Broadcast email failed for ${message.userId}: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }

      // The Telegram breaker is honoured HERE — after the email attempt above,
      // so a sick relay stops the Telegram fan-out and nothing else.
      if (circuitOpen) break;

      // Deliver via the notification fanout: cabinet feed (always) + web-push
      // (always). The fanout's Telegram leg is skipped here — for TEXT we send
      // the Telegram message ourselves right below so we can capture the
      // returned message id (needed for later edit/delete within Telegram's
      // 48h window). For MEDIA we send the photo/video directly further down.
      //
      // Retries changed the shape of this. Until the batch job could actually
      // retry, `deliverBatch` ran once per row and creating the feed row here
      // was unconditional. Now every re-run of this block would give the
      // subscriber a second copy of the same broadcast in their in-app feed —
      // for a message whose only problem was that the Telegram hop timed out.
      //
      // The guard reads the feed, not the message row. `errorMessage` used to
      // stand in for it and could not: `retryBatch` clears the field, so an
      // operator pressing "retry failed" made every already-delivered feed row
      // look absent and minted a second one — every press, one duplicate.
      // `feedRowExists` is read above the email leg, which counts on it.
      let feedOk = feedRowExists;
      if (!feedRowExists) {
        try {
          // `broadcastMessageId` is what makes the lookup above exact: one
          // `BroadcastMessage`, at most one feed row, whichever pass wrote it.
          //
          // The id this call RETURNS is deliberately not the relay dedup key.
          // It exists only on the pass that writes the row, so keying the
          // Telegram leg on it made that leg unreachable on exactly the passes
          // that needed it. `broadcast:${message.id}` below is stable across
          // attempts instead.
          await this.userNotifications.create({
            userId: message.userId,
            type: BROADCAST_FEED_NOTIFICATION_TYPE,
            payload: {
              broadcastId,
              broadcastMessageId: message.id,
              text,
              ...(title ? { title } : {}),
              // `media` / `buttons` (C3): the cabinet draws the picture or the
              // player and the links; absent for a text post, as before.
              ...feedExtras,
            },
            preRenderedText: telegramText || ' ',
            skipTelegram: true,
          });
          feedOk = true;
        } catch (err: unknown) {
          this.logger.warn(
            `Broadcast fanout failed for ${message.userId}: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }

      // ── «РАССЫЛКИ» OFF: NOTHING LEAVES THIS BUILDING ─────────────────────
      //
      // Handled BEFORE the Telegram verdict, because a MEDIA broadcast with no
      // Telegram leg is recorded as FAILED ('no Telegram account: media cannot
      // be delivered') and would then sit in the retry button for ever — for
      // somebody who asked, in the cabinet, to stop receiving broadcasts. The
      // feed row above is the delivery; `errorMessage` says why nothing else
      // happened, so the operator sees a reason instead of a mystery.
      if (!wantsBroadcasts) {
        if (feedOk) {
          await this.prismaService.broadcastMessage.update({
            where: { id: message.id },
            data: {
              status: BroadcastMessageStatus.SENT,
              telegramMessageId: null,
              sentAt: new Date(),
              errorMessage: 'broadcasts_opted_out',
            },
          });
          sent++;
        } else {
          await this.markFailed(message.id, 'Delivery failed on all channels');
          failed++;
        }
        continue;
      }

      // Media Telegram delivery, in one of two shapes: the relay (a cabinet that
      // renders media captions — the bot answers with the message id it proved)
      // or the panel's own direct Bot API send (needs a local BOT_TOKEN).
      let mediaOk = false;
      let mediaMessageId: number | undefined;
      let mediaError: string | null = null;
      // Telegram message id captured from the reiwa bot fanout — the media
      // relay's or a text broadcast's — plus the outcome it came from;
      // `messageId` alone collapses "the bot proved a delivery" and "the hop
      // timed out" into the same `null`.
      let textMessageId: number | null = null;
      let relayOutcome: NotifyDeliveryResult | null = null;
      if (user.telegramId !== null && user.telegramId > 0n) {
        if (relayMedia) {
          // `relayMedia` is only true when `hasMedia` is, and `hasMedia` is
          // only true when the file id is a non-empty string — the locals
          // narrow what the payload's `string | null` type cannot.
          const relayFileId = mediaFileId ?? '';
          // The same idempotency contract the text leg has: keyed on the
          // BroadcastMessage id, which is stable across every attempt at this
          // row, so a retry can never become a second photo.
          relayOutcome = await this.botNotifier.notifyUser({
            eventId: `broadcast:${message.id}`,
            telegramId: user.telegramId.toString(),
            text: telegramText || ' ',
            ...(captionParseMode !== undefined ? { parseMode: captionParseMode } : {}),
            buttons: relayButtons.length > 0 ? relayButtons : undefined,
            media: { type: mediaType === 'video' ? 'video' : 'photo', fileId: relayFileId },
          });
          textMessageId = relayOutcome.messageId;
          await sleep(TELEGRAM_RATE_LIMIT_MS);
        } else if (hasMedia) {
          if (botToken) {
            const result = await this.sendTelegramMessage(botToken, {
              chatId: user.telegramId.toString(),
              text: telegramText,
              mediaType: mediaType ?? 'none',
              mediaFileId,
              parseMode: captionParseMode,
              ...(menuButton ? { replyMarkup: buildMenuInlineKeyboard() } : {}),
            });
            mediaOk = result.ok;
            mediaMessageId = result.messageId;
            mediaError = result.ok ? null : (result.error ?? 'Unknown error');
            await sleep(TELEGRAM_RATE_LIMIT_MS);
          } else {
            mediaError = 'BOT_TOKEN not configured for media delivery';
          }
        } else if (feedOk) {
          // Text Telegram via the reiwa bot, keyed on the BroadcastMessage id
          // rather than the cabinet event id.
          //
          // The cabinet event id used to be the natural key: one feed row, one
          // notify, same CUID for both. It stops working the moment a batch can
          // be retried, because a re-run mints a NEW feed row and therefore a new
          // CUID — so the bot's idempotency cache, which is the only thing
          // standing between a false-negative timeout and a duplicate Telegram
          // message, would see an id it has never seen and deliver it again.
          //
          // `BroadcastMessage.id` is stable across every attempt at this row,
          // which is exactly the property the key needs.
          relayOutcome = await this.botNotifier.notifyUser({
            eventId: `broadcast:${message.id}`,
            telegramId: user.telegramId.toString(),
            text: telegramText || ' ',
            parseMode: 'HTML',
            buttons: relayButtons.length > 0 ? relayButtons : undefined,
          });
          textMessageId = relayOutcome.messageId;
          await sleep(TELEGRAM_RATE_LIMIT_MS);
        }
      }

      // Verdict.
      // A Telegram delivery was in play for this recipient only if they have a
      // usable id AND something actually tried. A `disabled` relay status means
      // the client returned without a request because this deployment has no
      // REIWA_URL: nothing was attempted, so there is no unproven claim to
      // guard against, and the cabinet feed is the delivery.
      const telegramAddressable = user.telegramId !== null && user.telegramId > 0n;
      const relayAttempted = relayOutcome !== null && relayOutcome.status !== 'disabled';
      const telegramAttempted = hasMedia
        ? relayMedia
          ? relayAttempted
          : telegramAddressable && botToken !== null
        : relayAttempted;

      if (relayOutcome !== null) {
        // Breaker bookkeeping, before the verdict — a run of timeouts is about
        // the link, not about these five recipients.
        if (isRetryableRelayOutcome(relayOutcome)) {
          consecutiveTransportFailures += 1;
          if (consecutiveTransportFailures >= RELAY_CIRCUIT_BREAKER_THRESHOLD) {
            circuitOpen = true;
          }
        } else {
          consecutiveTransportFailures = 0;
        }
      }

      if (!telegramAttempted) {
        // ── A MEDIA BROADCAST WITH NO ADDRESS HAS ONLY ONE ROUTE ───────────
        //
        // The cabinet feed row and the letter carry the picture only when the
        // broadcast has an ADDRESS for it (`resolveBroadcastMedia`: the panel's
        // upload copy or the operator's https link, C3). Then a recipient with
        // no Telegram account got what the operator sent — in the cabinet —
        // and that is a delivery, with the reason the chat was skipped kept.
        if (hasMedia && !telegramAddressable && feedOk && richContent.media !== null) {
          await this.prismaService.broadcastMessage.update({
            where: { id: message.id },
            data: {
              status: BroadcastMessageStatus.SENT,
              telegramMessageId: null,
              sentAt: new Date(),
              errorMessage: 'telegram_skipped_no_account',
            },
          });
          sent++;
          continue;
        }

        // A bare Telegram `file_id` has no address, so for such a broadcast
        // the Telegram leg IS the delivery, and a recipient it could not reach
        // did not get what the operator sent.
        //
        // This was recorded as SENT. On a deployment with no bot token that
        // meant a photo announcement reporting `400/400` in green with not one
        // image delivered, and the reason parked in a column no screen renders.
        // Marking it failed is noisier and true: the finaliser now reports a
        // partial delivery as a warning, which is exactly the news that a media
        // broadcast reaches Telegram users only.
        //
        // A recipient with NO Telegram account is a terminal skip, not a
        // failure a retry could fix (B10): `BROADCAST_NO_TELEGRAM_REASON` keeps
        // it out of "retry failed" and counts it apart. A missing bot token is
        // still a retryable failure — configuring the token fixes it.
        if (hasMedia) {
          await this.markFailed(
            message.id,
            mediaError ??
              (telegramAddressable
                ? 'BOT_TOKEN not configured for media delivery'
                : BROADCAST_NO_TELEGRAM_REASON),
          );
          failed++;
          continue;
        }

        // No Telegram leg for a TEXT broadcast. The cabinet feed row +
        // web-push ARE the delivery, and `feedOk` is honest evidence of them.
        // The reason the Telegram leg was skipped is still written down when
        // the recipient could have had one, so a misconfigured relay does not
        // hide behind a green row.
        if (feedOk) {
          // Only the relay arm is reachable here: a media broadcast that could
          // not be delivered fails the recipient outright further up and never
          // reaches this branch.
          const skipReason =
            telegramAddressable && relayOutcome !== null
              ? `telegram_skipped_${relayOutcome.status}`
              : null;
          await this.prismaService.broadcastMessage.update({
            where: { id: message.id },
            data: {
              status: BroadcastMessageStatus.SENT,
              telegramMessageId: null,
              sentAt: new Date(),
              errorMessage: skipReason,
            },
          });
          sent++;
        } else {
          await this.markFailed(message.id, 'Delivery failed on all channels');
          failed++;
        }
        continue;
      }

      // A Telegram delivery WAS attempted. From here SENT needs proof of it.
      const telegramProven = relayMedia
        ? relayOutcome?.status === 'confirmed'
        : hasMedia
          ? mediaOk
          : relayOutcome?.status === 'confirmed';
      if (telegramProven) {
        const telegramMessageId =
          mediaMessageId !== undefined
            ? BigInt(mediaMessageId)
            : textMessageId !== null
              ? BigInt(textMessageId)
              : null;
        // Unconditional, unlike `markFailed` beside it, and deliberately so.
        // This runs AFTER the message left for Telegram: a cancellation that
        // landed in the moment between the guard above and this line does not
        // un-send it. Refusing to record the send would leave a message in the
        // subscriber's chat with no `telegramMessageId` on our side — and that
        // id is the only thing revoke can work from, so the row would be
        // unrevokable as well as unsent-looking. A send that happened is
        // recorded as a send.
        // Conditional first, and the miss is the signal.
        //
        // Zero rows affected means this message was PENDING when the guard
        // looked and is not PENDING now — i.e. the cancellation landed while
        // it was in flight. Nothing can un-send it, so it is still recorded as
        // SENT (a sent message must stay revokable, and revoke reads
        // `telegramMessageId` off SENT rows) — but it says how it got there,
        // instead of erasing the only trace. `cancelBroadcast` answers the
        // operator with a count overstated by exactly these, and "did anyone
        // get it anyway" is the one thing an operator who cancelled because
        // the text was wrong actually needs to know.
        const sentData = {
          status: BroadcastMessageStatus.SENT,
          telegramMessageId,
          sentAt: new Date(),
        };
        const claimed = await this.prismaService.broadcastMessage.updateMany({
          where: { id: message.id, status: BroadcastMessageStatus.PENDING },
          data: { ...sentData, errorMessage: null },
        });
        if (claimed.count === 0) {
          sentAfterCancel++;
          await this.prismaService.broadcastMessage.update({
            where: { id: message.id },
            data: { ...sentData, errorMessage: 'sent_after_cancel' },
          });
        }
        sent++;
        continue;
      }

      // ── "BLOCKED THE BOT" IS A KNOWN ANSWER, NOT AN UNKNOWN FAILURE ─────
      //
      // The bot answers a bodiless 204 for a blocked recipient on purpose — the
      // delivery decision is final — which the relay reads as `unconfirmed`,
      // the same shape a transient hiccup produces. Written down as one, the
      // most common reason a broadcast does not arrive became "N ошибок" and a
      // retry button that could never clear them: the relay deduplicates the
      // retry by the same event id, it returns `unconfirmed` again, the number
      // does not move.
      //
      // Re-read rather than selected with the recipient, because the bot sets
      // the flag DURING this delivery — a value read before the send is by
      // definition stale for exactly the recipients this is about. One extra
      // query, only on the path that already failed. A relay-carried media
      // broadcast hits the same 204 for a blocked recipient a text one does,
      // so it reads the flag back the same way.
      const blocked =
        relayOutcome?.status === 'unconfirmed'
          ? ((
              await this.prismaService.user.findUnique({
                where: { id: message.userId },
                select: { isBotBlocked: true },
              })
            )?.isBotBlocked ?? false)
          : false;

      // Attempted, not proven. Retryable failures stay PENDING so a re-run of
      // this batch picks them up (it re-reads PENDING rows, so a proven row is
      // never re-sent); everything else is final now. A relay-carried media
      // failure speaks the relay's language (`relayFailureReason`), a direct
      // one the Bot API's (`mediaError`).
      const reason = blocked
        ? BROADCAST_BLOCKED_REASON
        : relayMedia || !hasMedia
          ? relayFailureReason(relayOutcome)
          : (mediaError ?? 'Media delivery failed');
      // A blocked recipient is never retryable. Retrying is what made this
      // class invisible in the first place.
      const retryable =
        !blocked && relayOutcome !== null && isRetryableRelayOutcome(relayOutcome);
      if (retryable && options?.isFinalAttempt !== true) {
        await this.prismaService.broadcastMessage.update({
          where: { id: message.id },
          data: { errorMessage: reason.slice(0, 500) },
        });
        unresolved++;
        continue;
      }
      await this.markFailed(message.id, reason);
      failed++;
    }

    if (circuitOpen) {
      // Everything after the trip was never attempted and is still PENDING.
      const untouched = await this.prismaService.broadcastMessage.count({
        where: { id: { in: messageIds }, status: BroadcastMessageStatus.PENDING },
      });
      this.logger.warn(
        `Broadcast ${broadcastId}: relay circuit opened after ` +
          `${RELAY_CIRCUIT_BREAKER_THRESHOLD} consecutive transport failures; ` +
          `${untouched} message(s) left for the next attempt`,
      );
      if (options?.isFinalAttempt === true) {
        const { count } = await this.prismaService.broadcastMessage.updateMany({
          where: { id: { in: messageIds }, status: BroadcastMessageStatus.PENDING },
          data: {
            status: BroadcastMessageStatus.FAILED,
            errorMessage: 'telegram_relay_circuit_open',
          },
        });
        failed += count;
      } else {
        // Assignment, not accumulation: the per-recipient branch above already
        // counted the rows that timed out before the trip, and they are still
        // PENDING — so the count includes them. Adding would report more
        // owed messages than the batch has.
        unresolved = untouched;
      }
    }

    await this.checkAndFinalize(broadcastId);
    if (sentAfterCancel > 0) {
      this.logger.warn(
        `Broadcast ${broadcastId}: ${sentAfterCancel} message(s) had already left for Telegram when the ` +
          "cancellation reached them — recorded SENT with errorMessage 'sent_after_cancel'",
      );
    }
    if (cancelledMidBatch > 0) {
      // Worth a line of its own: from the tally alone, a batch stopped by the
      // operator and a batch that found nobody to write to look identical.
      this.logger.log(
        `Broadcast ${broadcastId}: skipped ${cancelledMidBatch} recipient(s) cancelled while ` +
          'this batch was running',
      );
    }
    return { sent, failed, unresolved, emailAttempted, emailSent };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  EDIT BATCH (editMessageText / editMessageCaption)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Edit already-sent messages. Uses editMessageText for text-only broadcasts,
   * editMessageCaption for photo/video broadcasts.
   */
  // ═══════════════════════════════════════════════════════════════════════════
  //  THE OPERATOR-CHANNEL COPY
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Bring the channel post in line with an edited broadcast.
   *
   * ── Why this is not optional ──────────────────────────────────────────────
   *
   * The channel copy is the PUBLIC one. Correcting a broadcast used to rewrite
   * every private message and leave the channel showing the original — so the
   * wrong price, the wrong date, the wrong link stayed up in the one place
   * anyone could still read it, and nothing in the panel said so.
   *
   * Once, not per batch: there is a single post no matter how many recipients.
   *
   * Never throws. A channel that cannot be edited must not fail the edit of the
   * recipients' messages, which is the larger part of the correction.
   */
  /**
   * ── "NO POST" AND "CANNOT ADDRESS THE POST" ARE NOT THE SAME ANSWER ───────
   *
   * A broadcast that configured no channel has nothing to keep in step, and
   * that is a success. A broadcast that DID post to a channel whose message id
   * was never stored has a public copy that this code cannot touch — and
   * reporting that as a success is the exact failure the channel work exists to
   * remove: the operator recalls a mistaken broadcast from four hundred private
   * chats, the public copy stays up, and the panel says "recall started".
   *
   * The id can genuinely be missing on a working system: an older reiwa bot
   * answers a bodiless 204, which the relay policy counts as delivered but
   * carries no id, and the relay's direct fallback (used when Redis refuses the
   * job) never runs the processor that stores it. So this is not a rare
   * corner — it is the normal state of any deployment whose bot predates the
   * id echo, and it has to be visible.
   *
   * `payload.telegramChannelChatId` is what separates the two: it is the
   * operator's intent, written at compose time, independent of what delivery
   * managed to record.
   */
  private async channelPostAddress(
    broadcastId: string,
  ): Promise<
    | { readonly kind: 'addressable'; readonly chatId: string; readonly messageId: bigint }
    | { readonly kind: 'no-post' }
    | { readonly kind: 'unaddressable' }
  > {
    const broadcast = await this.prismaService.broadcast.findUnique({
      where: { id: broadcastId },
      select: { channelChatId: true, channelMessageId: true, payload: true },
    });
    const chatId = broadcast?.channelChatId ?? null;
    const messageId = broadcast?.channelMessageId ?? null;
    if (chatId !== null && messageId !== null) {
      return { kind: 'addressable', chatId, messageId };
    }
    // A stored chat with no message id means there is no post up. Either we HAD
    // the address and used it — a successful recall clears the id and keeps
    // the chat; reporting that as unaddressable made a second recall
    // (reachable whenever the first left some messages behind, e.g. one past
    // Telegram's 48-hour window) warn about a post that had already been taken
    // down — or the post certainly never went up, which the relay records the
    // same way (`rememberLostChannelPost`, `markChannelPostNeverPublished`).
    if (chatId !== null) return { kind: 'no-post' };

    const payload = broadcast?.payload as Record<string, unknown> | null;
    const configured =
      typeof payload?.telegramChannelChatId === 'string' &&
      payload.telegramChannelChatId.trim().length > 0;
    return configured ? { kind: 'unaddressable' } : { kind: 'no-post' };
  }

  /**
   * Whether this broadcast still has a public copy, and whether it is reachable.
   *
   * Public because two callers outside delivery need it: the recall route, which
   * must not refuse just because no recipient message is left (a broadcast
   * delivered only to web-only users has no Telegram message ids at all, and
   * its channel post had no route in the panel), and the list, so the button
   * appears for exactly those broadcasts.
   */
  public async channelPostState(
    broadcastId: string,
  ): Promise<'addressable' | 'no-post' | 'unaddressable'> {
    return (await this.channelPostAddress(broadcastId)).kind;
  }


  /**
   * The operator's custom emoji, addressed the way a mail client can fetch them.
   *
   * ── Why the URL has to be rebuilt ─────────────────────────────────────────
   *
   * The panel stores each imported emoji's picture as `/uploads/emoji/<file>` —
   * root-relative, which is meaningless to an inbox with no origin to resolve
   * it against. The cabinet already proxies that exact path publicly (the same
   * route its own SPA uses for these assets), so joining it to the operator's
   * public site gives an address a reader's mail client can actually reach.
   *
   * Returns an EMPTY map when there is no public site configured, and the
   * caller then falls back to the plain glyph — which is what every one of
   * these emoji renders as today.
   */
  private async emailEmojiMap(): Promise<ReadonlyMap<string, EmailEmojiInterface>> {
    const map = new Map<string, EmailEmojiInterface>();
    if (this.customEmojiService === undefined) return map;
    const site = resolvePublicSiteUrl();
    let packs;
    try {
      packs = await this.customEmojiService.listPacks();
    } catch {
      // The emoji packs live in settings; a read failure must not stop a
      // broadcast. The glyph path needs none of this.
      return map;
    }
    for (const pack of packs) {
      for (const emoji of pack.emojis) {
        const glyph = emoji.fallback?.trim() ?? '';
        const relative = emoji.imageUrl?.trim() ?? '';
        // An absolute url stored by some other importer is used as-is; a
        // root-relative one needs the public site, and without one there is
        // nothing a mail client could fetch.
        const imageUrl =
          relative.length === 0
            ? null
            : /^https?:\/\//i.test(relative)
              ? relative
              : site === null
                ? null
                : `${site}${relative.startsWith('/') ? '' : '/'}${relative}`;
        if (glyph.length === 0 && imageUrl === null) continue;
        map.set(emoji.slug, { imageUrl, fallback: glyph });
      }
    }
    return map;
  }

  public async syncChannelPost(
    broadcastId: string,
    newText: string,
    parseMode: string | null,
  ): Promise<'edited' | 'no-post' | 'unaddressable' | 'failed'> {
    const address = await this.channelPostAddress(broadcastId);
    if (address.kind !== 'addressable') return address.kind;
    const { chatId, messageId } = address;

    const botToken = await this.getBotToken();
    if (!botToken) return 'failed';

    // ── COMPOSED THE WAY THE POST WAS COMPOSED ────────────────────────────
    //
    // `postToChannelIfConfigured` creates this post with
    // `composeTelegram(title, text, true)` — a bold headline, a blank line, the
    // body — always under parse mode HTML. Editing it with the body alone
    // silently deleted the headline from the one copy anyone can read, while
    // the handler reported `edited` and the panel showed a plain success. Same
    // defect that was fixed inside `editBatch`, left standing one method away.
    //
    // A media broadcast's channel copy is now a photo/video message (its
    // `media` rides the relay beside the text), so it edits through
    // `editMessageCaption`, not `editMessageText`. The endpoint follows the
    // POST, not the payload alone: `postToChannelIfConfigured` sent media only
    // for a cabinet that declares `bot.broadcast-media-notify`, and for any
    // other one the copy up there is a plain text message — a caption edit
    // aimed at it is refused by Telegram every time, which is the same defect
    // the payload-only choice was meant to end.
    const broadcastPayload = await this.prismaService.broadcast.findUnique({
      where: { id: broadcastId },
      select: { payload: true },
    });
    const channelPayload = broadcastPayload?.payload as Record<string, unknown> | null;
    const channelTitle = typeof channelPayload?.title === 'string' ? channelPayload.title : null;
    const channelIsMedia = isMediaPayload(channelPayload) && (await this.canRelayMedia());
    const telegramText = await this.composeTelegram(channelTitle, newText, true);

    const editAs = (asCaption: boolean): Promise<Response> =>
      fetch(`https://api.telegram.org/bot${botToken}/${asCaption ? 'editMessageCaption' : 'editMessageText'}`, {
        method: 'POST',
        // BOUNDED, because unlike every other Telegram call in this file this
        // one runs inside the admin's HTTP request. Unbounded, a hung
        // api.telegram.org holds the panel's "save" spinning until undici's own
        // default gives up.
        signal: AbortSignal.timeout(CHANNEL_EDIT_TIMEOUT_MS),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          message_id: Number(messageId),
          // The media endpoint takes the composed text as `caption`; the text
          // endpoint takes it as `text`. The media itself stays — a caption
          // edit never touches the attachment.
          ...(asCaption ? { caption: telegramText } : { text: telegramText }),
          parse_mode: parseMode ?? undefined,
          // No `reply_markup`, same reason as the per-recipient edit.
        }),
      });

    try {
      const first = await editAs(channelIsMedia);
      let refusal = first.ok ? null : await first.text();
      if (refusal !== null && isMediaPayload(channelPayload) && WRONG_EDIT_ENDPOINT.test(refusal)) {
        const second = await editAs(!channelIsMedia);
        refusal = second.ok ? null : await second.text();
      }
      if (refusal === null) return 'edited';
      this.logger.warn(
        `Broadcast ${broadcastId}: channel post edit refused: ${sanitizeTelegramDiagnostic(
          refusal,
          botToken,
          chatId,
          200,
        )}`,
      );
      return 'failed';
    } catch (err: unknown) {
      this.logger.warn(
        `Broadcast ${broadcastId}: channel post edit threw: ${sanitizeTelegramDiagnostic(
          err instanceof Error ? err.message : String(err),
          botToken,
          chatId,
          200,
        )}`,
      );
      return 'failed';
    }
  }

  /**
   * Take the channel post down with a recalled broadcast.
   *
   * Recalling used to delete the message from every private chat and leave the
   * public copy in place — the one that is hardest to explain away, and the one
   * a recall is usually FOR. Clears the stored address on success so a second
   * recall does not report a failure for a post that is already gone.
   */
  public async deleteChannelPost(
    broadcastId: string,
  ): Promise<'deleted' | 'no-post' | 'unaddressable' | 'failed'> {
    const address = await this.channelPostAddress(broadcastId);
    if (address.kind !== 'addressable') return address.kind;
    const { chatId, messageId } = address;

    const botToken = await this.getBotToken();
    if (!botToken) return 'failed';

    try {
      const response = await fetch(`https://api.telegram.org/bot${botToken}/deleteMessage`, {
        method: 'POST',
        // Bounded for the same reason as the channel edit: this one runs inside
        // the admin's request too.
        signal: AbortSignal.timeout(CHANNEL_EDIT_TIMEOUT_MS),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, message_id: Number(messageId) }),
      });
      if (response.ok) {
        await this.prismaService.broadcast.update({
          where: { id: broadcastId },
          data: { channelMessageId: null },
        });
        return 'deleted';
      }
      this.logger.warn(
        `Broadcast ${broadcastId}: channel post delete refused: ${sanitizeTelegramDiagnostic(
          await response.text(),
          botToken,
          chatId,
          200,
        )}`,
      );
      return 'failed';
    } catch (err: unknown) {
      this.logger.warn(
        `Broadcast ${broadcastId}: channel post delete threw: ${sanitizeTelegramDiagnostic(
          err instanceof Error ? err.message : String(err),
          botToken,
          chatId,
          200,
        )}`,
      );
      return 'failed';
    }
  }

  public async editBatch(
    broadcastId: string,
    messageIds: string[],
    newText: string,
    parseMode: string | null,
  ): Promise<{ edited: number; failed: number }> {
    const botToken = await this.getBotToken();
    if (!botToken) return { edited: 0, failed: messageIds.length };
    // Determine if this is a media broadcast (use editMessageCaption)
    const broadcast = await this.prismaService.broadcast.findUnique({
      where: { id: broadcastId },
      select: { payload: true },
    });
    const payload = broadcast?.payload as Record<string, unknown> | null;
    // The SAME test delivery used when it chose sendPhoto over sendMessage. A
    // separate `mediaType`-only reading would aim `editMessageCaption` at a
    // message that was sent as plain text, and Telegram refuses that.
    const isMedia = isMediaPayload(payload);
    const menuButton = readMenuButton(payload);
    const title = typeof payload?.title === 'string' ? payload.title : null;

    // Telegram can't render our custom-emoji images — substitute `:slug:` just
    // like the initial delivery: `<tg-emoji>` tags under parse_mode HTML,
    // otherwise the plain fallback glyph. The premium gate that decides whether
    // a tag may be built at all lives inside the substitution, not here.
    // ── AN EDIT MUST PRODUCE WHAT A RESEND WOULD PRODUCE ──────────────────
    //
    // Composed through the same function delivery uses, title included. Sending
    // the body alone made the two disagree in two visible ways: the edit
    // silently stripped the title from every message that had one, and a later
    // "retry failed" — which goes through `deliverBatch` and DOES compose the
    // title — sent the stragglers a longer caption than everyone else. On a
    // media broadcast that second one is not cosmetic: a correction sized to
    // exactly the caption limit became limit-plus-title on the retry, and
    // Telegram refused every retried recipient, for ever, with the reason only
    // in a column no screen renders.
    //
    // A text broadcast is always sent as HTML, so its edit renders custom emoji
    // as `<tg-emoji>` tags too; a media caption follows whatever the operator
    // chose. Same split as `deliverBatch`.
    const rendersHtml = isMedia ? parseMode !== 'MarkdownV2' : true;
    const telegramText = await this.composeTelegram(title, newText, rendersHtml);

    const messages = await this.prismaService.broadcastMessage.findMany({
      where: { id: { in: messageIds }, broadcastId, status: 'SENT', telegramMessageId: { not: null } },
      select: { id: true, userId: true, telegramMessageId: true },
    });

    let edited = 0;
    let failed = 0;

    for (const message of messages) {
      const user = await this.prismaService.user.findUnique({
        where: { id: message.userId },
        select: { telegramId: true },
      });

      if (!user?.telegramId || !message.telegramMessageId) {
        failed++;
        continue;
      }

      const endpoint = isMedia ? 'editMessageCaption' : 'editMessageText';
      const body: Record<string, unknown> = {
        chat_id: user.telegramId.toString(),
        message_id: Number(message.telegramMessageId),
        // No promo button — see `sendTelegramMessage`'s note on why it cannot
        // be built here.
        // Telegram reads an absent `reply_markup` as "remove the keyboard", so
        // this edit does drop the promo button. That is stated on the compose
        // screen rather than papered over: the alternative attempt — sending
        // the relay DTO as an inline keyboard — is refused by Telegram with a
        // 400 per recipient, so the whole correction lands nowhere.
        // The «Главное меню» button is an ordinary one and is sent again, or
        // the edit would take it off every post.
        ...(menuButton ? { reply_markup: buildMenuInlineKeyboard() } : {}),
      };
      // THE WIRE VALUE, derived exactly as delivery derives it: a text
      // broadcast always goes out as HTML, a media caption only when the
      // operator asked for it. Reading the caller's value for both is what let
      // a transport default leak into the stored payload.
      if (isMedia) {
        body.caption = telegramText;
        // Only what the operator asked for: an absent / `none` mode is a plain
        // caption, and a legacy stored MarkdownV2 keeps that mode.
        if (parseMode === 'HTML' || parseMode === 'MarkdownV2') body.parse_mode = parseMode;
      } else {
        body.text = telegramText;
        body.parse_mode = 'HTML';
      }

      try {
        const response = await fetch(
          `https://api.telegram.org/bot${botToken}/${endpoint}`,
          { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
        );
        if (response.ok) {
          edited++;
        } else {
          const err = await response.text();
          this.logger.warn(
            `Edit ${message.id} failed: ${sanitizeTelegramDiagnostic(
              err,
              botToken,
              user.telegramId.toString(),
              200,
            )}`,
          );
          failed++;
        }
      } catch (err: unknown) {
        this.logger.warn(
          `Edit ${message.id} threw: ${sanitizeTelegramDiagnostic(
            err,
            botToken,
            user.telegramId.toString(),
            200,
          )}`,
        );
        failed++;
      }

      await sleep(TELEGRAM_RATE_LIMIT_MS);
    }

    // Update broadcast payload
    if (edited > 0) {
      const existing = (broadcast?.payload as Record<string, unknown>) ?? {};
      await this.prismaService.broadcast.update({
        where: { id: broadcastId },
        // KEEP the stored parse mode when the caller supplied none. Writing
        // `parseMode ?? null` looked equivalent and was not: the controller
        // hands the worker 'HTML' as a transport default while storing null, so
        // this line promoted that default into the payload. A later "retry
        // failed" then re-sent to the remaining recipients WITH parse_mode
        // HTML, where everyone before them got plain text — and a bare < or &
        // in the operator's copy made Telegram refuse them.
        data: {
          payload: {
            ...existing,
            text: newText,
            ...(parseMode === null ? {} : { parseMode }),
          },
        },
      });
    }

    return { edited, failed };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  DELETE BATCH (deleteMessage)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Delete already-sent messages from Telegram chats.
   * Telegram allows deletion within 48 hours of sending.
   */
  public async deleteBatch(
    broadcastId: string,
    messageIds: string[],
  ): Promise<{ deleted: number; failed: number }> {
    const botToken = await this.getBotToken();
    if (!botToken) {
      // NOT a silent return. A deployment with no BOT_TOKEN is supported — text
      // broadcasts go out through the reiwa bot — but a recall cannot: every
      // message stays in every chat and every row stays SENT, so the button
      // stays lit and the panel's toast still said the messages were being
      // removed. This early return sat in front of the report at the end of the
      // method, so the one configuration where a recall can do nothing at all
      // was the one that said nothing at all.
      this.systemEventsService.error(
        EVENT_TYPES.BROADCAST_STARTED,
        'SYSTEM',
        `Recall removed nothing: no bot token is configured, so these ${messageIds.length} messages cannot be deleted from Telegram`,
        {
          broadcastId,
          deleted: 0,
          failed: messageIds.length,
          reason: 'recall_no_bot_token',
          why:
            `В панели не задан токен бота, поэтому удалить эти ${messageIds.length} сообщений ` +
            'из Telegram невозможно — они останутся у получателей.',
          nextSteps:
            'Задайте токен на странице «Платформа», в карточке «Токен бота», и отзовите ' +
            'рассылку снова.',
        },
      );
      return { deleted: 0, failed: messageIds.length };
    }

    const messages = await this.prismaService.broadcastMessage.findMany({
      where: { id: { in: messageIds }, broadcastId, status: 'SENT', telegramMessageId: { not: null } },
      select: { id: true, userId: true, telegramMessageId: true },
    });

    let deleted = 0;
    let failed = 0;

    for (const message of messages) {
      const user = await this.prismaService.user.findUnique({
        where: { id: message.userId },
        select: { telegramId: true },
      });

      if (!user?.telegramId || !message.telegramMessageId) {
        failed++;
        continue;
      }

      try {
        const response = await fetch(
          `https://api.telegram.org/bot${botToken}/deleteMessage`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: user.telegramId.toString(),
              message_id: Number(message.telegramMessageId),
            }),
          },
        );

        if (response.ok) {
          await this.prismaService.broadcastMessage.update({
            where: { id: message.id },
            // The id STAYS. It is the only thing that distinguishes a message
            // that was delivered and then withdrawn from one cancelled before
            // it was ever sent — and `checkAndFinalize` needs that distinction
            // to keep reporting how many people the broadcast reached. Nothing
            // re-sends off this row: `getSentMessageIds` filters on SENT.
            data: { status: BroadcastMessageStatus.CANCELED },
          });
          deleted++;
        } else {
          const err = await response.text();
          this.logger.warn(
            `Delete ${message.id} failed: ${sanitizeTelegramDiagnostic(
              err,
              botToken,
              user.telegramId.toString(),
              200,
            )}`,
          );
          failed++;
        }
      } catch (err: unknown) {
        this.logger.warn(
          `Delete ${message.id} threw: ${sanitizeTelegramDiagnostic(
            err,
            botToken,
            user.telegramId.toString(),
            200,
          )}`,
        );
        failed++;
      }

      await sleep(TELEGRAM_RATE_LIMIT_MS);
    }

    // ── THE RECALL IS NOT AN UNDO OF THE SEND ─────────────────────────────
    //
    // `successCount` is how many recipients the broadcast reached, and it did
    // reach them — recalling the message afterwards does not change that. The
    // withdrawal is its own fact, and it is visible as `canceledCount`, counted
    // from the message rows this loop has just moved to CANCELED.
    //
    // Decrementing here was also actively wrong, because the panel derived
    // "still delivering" as `total - success - failed`: every recalled message
    // silently added one to that, so a finished broadcast claimed for ever that
    // it was mid-flight to people whose message had just been deleted. The
    // panel counts that state directly now, and this counter is left alone.

    // ── A RECALL THAT DELETED NOTHING IS NOT A QUIET EVENT ────────────────
    //
    // The panel's toast fires the moment the batches are QUEUED, so it can only
    // ever report that the work started. What actually happened is decided
    // here, and it used to end in a `logger.warn` into an in-memory ring
    // buffer. Recall a broadcast past Telegram's 48-hour window and every
    // delete is refused: all rows stay SENT, the row still reads 400/400, and
    // the operator was told the messages were being removed. Nothing anywhere
    // contradicted it.
    if (failed > 0) {
      const nothingRemoved = deleted === 0;
      // "in this batch", because a recall is fanned out fifty at a time and
      // this fires per job. Worded as a whole-broadcast claim it would report
      // that nothing was removed while other batches were succeeding.
      const message = nothingRemoved
        ? `Recall removed nothing in this batch: all ${failed} deletions failed (a message older than 48 hours cannot be deleted; a network error or a rate limit fails the same way)`
        : `Recall removed ${deleted} of ${deleted + failed} messages in this batch; ${failed} could not be deleted`;
      if (nothingRemoved) {
        this.systemEventsService.error(EVENT_TYPES.BROADCAST_STARTED, 'SYSTEM', message, {
          broadcastId,
          deleted,
          failed,
          reason: 'recall_all_rejected',
          // Bounded to THIS batch, like the message above: a recall is fanned out
          // fifty at a time, and a whole-broadcast claim would be wrong.
          //
          // And not «nothing can be done»: `failed` also counts a thrown fetch,
          // a 429 or a 5xx, and a recipient with no Telegram id. Those rows stay
          // SENT, so the recall button still reaches them, and inside 48 hours
          // pressing it again is exactly the fix.
          why:
            `Ни одно из ${failed} удалений в этой партии не прошло. Чаще всего это сообщения ` +
            'старше 48 часов — их Telegram удалять не даёт; но так же выглядит и временный сбой ' +
            'связи с Telegram. Другие партии этого отзыва могут пройти успешно.',
          nextSteps:
            'Если рассылке меньше 48 часов, нажмите у неё на «Рассылках» «Отозвать у ' +
            'получателей» ещё раз: неудалённые сообщения там по-прежнему числятся ' +
            'отправленными. Если больше — удалить их уже нельзя.',
        });
      } else {
        this.systemEventsService.warn(EVENT_TYPES.BROADCAST_STARTED, 'SYSTEM', message, {
          broadcastId,
          deleted,
          failed,
        });
      }
    }

    return { deleted, failed };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  RETRY FAILED
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Retry previously failed messages. Resets them to PENDING and re-delivers.
   *
   * Clearing `errorMessage` is right and is no longer load-bearing: the field
   * describes the LAST attempt, so carrying a stale reason into a fresh one
   * would misreport it. It used to double as delivery's "the cabinet-feed row
   * already exists" flag, which made this line the cause of a duplicate feed
   * entry on every press of "retry failed"; that question is now asked of the
   * feed itself (`loadMessagesWithFeedRow`).
   */
  public async retryBatch(
    broadcastId: string,
    messageIds: string[],
    options?: { readonly isFinalAttempt?: boolean },
  ): Promise<{
    sent: number;
    failed: number;
    unresolved: number;
    emailAttempted: number;
    emailSent: number;
  }> {
    // Reset failed messages back to PENDING
    await this.prismaService.broadcastMessage.updateMany({
      where: { id: { in: messageIds }, broadcastId, status: 'FAILED' },
      data: { status: BroadcastMessageStatus.PENDING, errorMessage: null },
    });

    // Re-deliver using the standard batch logic
    return this.deliverBatch(broadcastId, messageIds, options);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  FINALIZATION
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Add one batch's email ATTEMPT tally to the broadcast's stored counters.
   *
   * Only attempts: whether a letter was actually delivered is decided later, by
   * the mail worker, and written by the mail path itself
   * (`EmailDeliveryService` increments `Broadcast.emailSent` on SMTP acceptance).
   * Counting a delivery here would make the column say "sent" the moment the
   * queue took the job — the defect this face of the counter exists to remove.
   *
   * `increment`, not `set`: two batches of the same broadcast run concurrently
   * (processor concurrency 2) and a read-then-write would lose one of them.
   * Zero is not written at all — a batch that mailed nobody has nothing to add.
   *
   * Never throws. This is bookkeeping AFTER the recipients' rows are settled, so
   * letting a counter write fail the job would make BullMQ re-run a batch that
   * has nothing left to deliver and, on the final attempt, could turn a finished
   * broadcast into a failure over a number on a screen.
   */
  public async recordEmailAttempts(broadcastId: string, attempted: number): Promise<void> {
    const attempts = Number.isFinite(attempted) ? Math.max(0, Math.trunc(attempted)) : 0;
    if (attempts === 0) return;
    try {
      await this.prismaService.broadcast.update({
        where: { id: broadcastId },
        data: { emailAttempted: { increment: attempts } },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Broadcast ${broadcastId}: email attempts not recorded (attempted=${attempts}): ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** Check if all messages processed; if so, mark broadcast COMPLETED. */
  public async checkAndFinalize(broadcastId: string): Promise<void> {
    const pendingCount = await this.prismaService.broadcastMessage.count({
      where: { broadcastId, status: BroadcastMessageStatus.PENDING },
    });
    if (pendingCount > 0) return;

    const broadcast = await this.prismaService.broadcast.findUnique({
      where: { id: broadcastId },
      select: { status: true },
    });
    // Don't overwrite CANCELED status
    if (broadcast?.status === BroadcastStatus.CANCELED) return;

    // ── "REACHED" INCLUDES THE ONES SINCE RECALLED ────────────────────────
    //
    // `successCount` means "this broadcast reached N people", and a recall does
    // not change that — it happened. Recalling moves a row to CANCELED, so
    // counting SENT alone re-derived the number DOWNWARD the next time this
    // ran: recall 400, then press "retry failed" for the 20 stragglers, and
    // this line rewrote 400 to ~20 with nothing on screen to explain it.
    //
    // A recalled row is told apart from one cancelled before it ever went out
    // by its Telegram message id — only a delivered message has one. That is
    // also why `deleteBatch` no longer clears it.
    const [sentCount, recalledCount, failedCount] = await Promise.all([
      this.prismaService.broadcastMessage.count({ where: { broadcastId, status: BroadcastMessageStatus.SENT } }),
      this.prismaService.broadcastMessage.count({
        where: {
          broadcastId,
          status: BroadcastMessageStatus.CANCELED,
          telegramMessageId: { not: null },
        },
      }),
      this.prismaService.broadcastMessage.count({ where: { broadcastId, status: BroadcastMessageStatus.FAILED } }),
    ]);
    const reachedCount = sentCount + recalledCount;

    // ── THE STATUS FOLLOWS THE OUTCOME ──────────────────────────────────
    //
    // COMPLETED used to be written unconditionally, and `FAILED` was reachable
    // only when audience resolution itself threw. So a broadcast that reached
    // 40 of 400 people showed the same green "Завершено" as one that reached
    // all of them, and announced itself with an INFO card titled "Рассылка
    // отправлена". That is why nobody was told: there was no path that could
    // tell them.
    const nothingArrived = reachedCount === 0 && failedCount > 0;
    await this.prismaService.broadcast.update({
      where: { id: broadcastId },
      data: {
        status: nothingArrived ? BroadcastStatus.FAILED : BroadcastStatus.COMPLETED,
        successCount: reachedCount,
        failedCount,
        completedAt: new Date(),
      },
    });

    this.logger.log(
      `Broadcast ${broadcastId} completed: ${reachedCount} reached (${recalledCount} since recalled), ${failedCount} failed`,
    );

    // And the announcement follows it. A partial delivery is a WARNING the
    // operator's Telegram actually surfaces, not an INFO card that reads as
    // success — the whole point of the report is to be seen without asking.
    if (nothingArrived) {
      this.systemEventsService.error(
        EVENT_TYPES.SYSTEM_BROADCAST_SENT,
        'SYSTEM',
        `Broadcast delivered to NOBODY: ${failedCount} recipients failed`,
        {
          broadcastId,
          sentCount: reachedCount,
          failedCount,
          // Only this producer sets it: the card's own header
          // («Рассылка не дошла ни до кого») keys on it, where the warning
          // header would have said «доставлена не всем» about nobody at all.
          reason: 'nobody_reached',
          // The incident card prints these two and none of the counts above.
          // Without them the broadcast that reached no one was explained as
          // «Необработанная ошибка в панели администратора».
          why:
            `Рассылку не получил ни один из ${failedCount} получателей: не прошла ни одна ` +
            'отправка. Рассылка помечена статусом «Ошибка».',
          nextSteps:
            'Откройте её на странице «Рассылки»: тем, кто «заблокировал бота», повтор не ' +
            'поможет. Когда не проходит ни одна отправка, причина обычно общая — проверьте ' +
            'текст, кнопки и вложение рассылки и нажмите у неё кнопку ↺ «Повторить для … ' +
            'недоставленных».',
        },
      );
    } else if (failedCount > 0) {
      this.systemEventsService.warn(
        EVENT_TYPES.SYSTEM_BROADCAST_SENT,
        'SYSTEM',
        `Broadcast partially delivered: ${sentCount} sent, ${failedCount} failed`,
        { broadcastId, sentCount, failedCount },
      );
    } else {
      this.systemEventsService.info(
        EVENT_TYPES.SYSTEM_BROADCAST_SENT,
        'SYSTEM',
        `Broadcast completed: ${sentCount} sent`,
        { broadcastId, sentCount, failedCount },
      );
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  PRIVATE HELPERS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Of these `BroadcastMessage` rows, which ones already have their cabinet-feed
   * row written.
   *
   * Why this is a query and not a field
   * ───────────────────────────────────
   * The question "has this recipient already been given this broadcast in the
   * cabinet?" is a question about the FEED, and until now it was answered from
   * the message row instead: a PENDING row carrying an `errorMessage` had been
   * through the retry branch, which is reachable only after the feed row was
   * written. True as far as it went, and it did not go far enough:
   *
   *  - `retryBatch` CLEARS `errorMessage` before re-delivering, so on the one
   *    path an operator drives by hand the proxy read "no feed row" for every
   *    row that had one. Each press of "retry failed" put another copy of the
   *    same broadcast in the subscriber's feed, and the press could not deliver
   *    anything in exchange — the bot dedups the stable relay key and answers
   *    204, which reads as `unconfirmed`, which is not retryable, so the row
   *    goes straight back to FAILED. Unbounded duplicates, zero deliveries.
   *  - `telegram_relay_circuit_open` is written by `updateMany` over rows the
   *    breaker never reached, i.e. rows that may have no feed row at all. A
   *    proxy keyed on the reason string (even on its `telegram_relay_` prefix)
   *    reads those as delivered and then SKIPS the feed row on the retry, so
   *    the subscriber gets the Telegram message and nothing in the cabinet.
   *
   * `payload.broadcastMessageId` is the exact identity instead: one
   * `BroadcastMessage`, at most one feed row, independent of which pass wrote
   * it, of what the message row's reason string says, and of whether an
   * operator cleared it. It also keeps the dev preview out — `sendTestToDev`
   * writes feed rows for the same `broadcastId` and stamps no message id, so a
   * DEV-role user who previewed a broadcast still gets the real row.
   *
   * One query per batch, narrowed to the batch's own recipients. Rows staged
   * before this key existed carry no `broadcastMessageId` and are not matched,
   * so a broadcast already in flight when this ships keeps exactly the previous
   * behaviour for its remaining retries; everything staged afterwards is exact.
   */
  private async loadMessagesWithFeedRow(
    broadcastId: string,
    messages: ReadonlyArray<{ readonly id: string; readonly userId: string }>,
  ): Promise<ReadonlySet<string>> {
    const written = new Set<string>();
    if (messages.length === 0) return written;

    const rows = await this.prismaService.userNotificationEvent.findMany({
      where: {
        userId: { in: [...new Set(messages.map((message) => message.userId))] },
        type: BROADCAST_FEED_NOTIFICATION_TYPE,
        payload: { path: ['broadcastId'], equals: broadcastId },
      },
      select: { payload: true },
    });

    const inThisBatch = new Set(messages.map((message) => message.id));
    for (const row of rows) {
      const payload = row.payload;
      if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) continue;
      const messageId = (payload as Record<string, unknown>)['broadcastMessageId'];
      if (typeof messageId === 'string' && inThisBatch.has(messageId)) written.add(messageId);
    }
    return written;
  }

  /**
   * Compose the Telegram-bound message/caption from an optional operator title
   * and the body, substituting `:slug:` custom-emoji shortcodes:
   *   • `useHtmlEmoji` → `<tg-emoji>` tags for a Premium owner, the plain
   *     carrier glyph otherwise (the gate lives in
   *     `CustomEmojiService.substituteTelegramHtml`, which reads the switch
   *     from settings — Telegram rejects the message rather than degrading it);
   *     the title becomes a bold headline (`<b>…</b>`) above the body. The
   *     title is HTML-escaped first (it's plain text) before substitution; the
   *     body may carry operator HTML so it is substituted raw.
   *   • otherwise (plain-text media caption) → plain fallback glyphs and a
   *     plain (non-bold) title line, since HTML tags wouldn't be parsed.
   */
  private async composeTelegram(
    title: string | null,
    body: string,
    useHtmlEmoji: boolean,
  ): Promise<string> {
    const renderedBody = this.customEmojiService
      ? useHtmlEmoji
        ? await this.customEmojiService.substituteTelegramHtml(body)
        : await this.customEmojiService.substituteFallbacks(body)
      : body;
    const trimmedTitle = title?.trim() ?? '';
    if (trimmedTitle.length === 0) return renderedBody;
    if (useHtmlEmoji) {
      const renderedTitle = this.customEmojiService
        ? await this.customEmojiService.substituteTelegramHtml(escapeHtml(trimmedTitle))
        : escapeHtml(trimmedTitle);
      return renderedBody ? `<b>${renderedTitle}</b>\n\n${renderedBody}` : `<b>${renderedTitle}</b>`;
    }
    const renderedTitle = this.customEmojiService
      ? await this.customEmojiService.substituteFallbacks(trimmedTitle)
      : trimmedTitle;
    return renderedBody ? `${renderedTitle}\n\n${renderedBody}` : renderedTitle;
  }

  private async getBotToken(): Promise<string | null> {
    // Prefer the panel-managed (encrypted) token; fall back to the env var.
    // Returns null silently — each caller decides how to handle a missing
    // token (text broadcasts tolerate it; media/edit/delete report it).
    const stored = await this.settingsService.getDecryptedBotToken();
    if (stored) return stored;
    return this.configService.get<string>('BOT_TOKEN') ?? null;
  }

  /**
   * Whether the connected cabinet takes a media field in `/notify` — the
   * `bot.broadcast-media-notify` capability, declared by the cabinet's BOT
   * process on its own polls (the api process cannot vouch for the bot's send
   * path). Fail-safe by construction: a cabinet that says nothing, a registry
   * with no bot record yet, and a deployment that never wired the registry all
   * read as `false`, which keeps the direct Bot API send this service made
   * before the capability existed.
   */
  private async canRelayMedia(): Promise<boolean> {
    if (this.reiwaPeers === undefined) return false;
    try {
      const view = await this.reiwaPeers.view('bot');
      return view.can(CABINET_CAPABILITY.broadcastMediaNotify);
    } catch {
      // An unreadable registry is an unknown cabinet, and unknown means the
      // old path — never a broadcast half the recipients get and half do not.
      return false;
    }
  }

  private async failBatch(messageIds: string[], reason: string): Promise<void> {
    await this.prismaService.broadcastMessage.updateMany({
      where: { id: { in: messageIds } },
      data: { status: BroadcastMessageStatus.FAILED, errorMessage: reason },
    });
  }

  private async markFailed(messageId: string, reason: string): Promise<void> {
    // `updateMany` with the status in the WHERE, not `update` by id: an
    // unconditional write here overwrote the CANCELED the operator had just
    // asked for, and the finalisation tally then contradicted the cancellation
    // — "cancelled" on the screen, rows counted as processed underneath.
    await this.prismaService.broadcastMessage.updateMany({
      where: { id: messageId, status: BroadcastMessageStatus.PENDING },
      data: { status: BroadcastMessageStatus.FAILED, errorMessage: reason.slice(0, 500) },
    });
  }

  /**
   * Send a message via Telegram Bot API. Supports text, photo, and video.
   */
  private async sendTelegramMessage(
    botToken: string,
    input: {
      chatId: string;
      text: string;
      mediaType: string;
      mediaFileId: string | null;
      parseMode: string | undefined;
      /**
       * A keyboard of ordinary Telegram buttons, and of nothing else: the
       * «Главное меню» callback (`broadcast-menu-button.util.ts`) needs nothing
       * only the bot knows, so it can go straight to the Bot API. The promo
       * button cannot — see below.
       */
      replyMarkup?: ReturnType<typeof buildMenuInlineKeyboard>;
      // ── NO PROMO BUTTON HERE, DELIBERATELY ──────────────────────────────
      //
      // The obvious missing feature here is the promo button: a promo-tagged
      // PHOTO arrives with no way to activate the code, while the channel copy
      // of the same broadcast does carry one — so the operator sees a button on
      // their own screen and assumes everyone got it.
      //
      // It cannot be added from this side. `buildPromoButton` does not return a
      // Telegram button; it returns a `NotifyButton` — `{ text, webAppPath }` —
      // which is an instruction to the reiwa BOT, the only party that knows the
      // Mini App url to join that path to. Passed to Telegram as an inline
      // keyboard it is a button with a label and no action, and Telegram
      // refuses the entire call with a 400 — once per recipient. A change that
      // did exactly that turned "photo without a button" into "photo delivered
      // to nobody, broadcast FAILED", and made every edit of a promo-tagged
      // broadcast fail as well.
      //
      // The closure now exists: `deliverBatch` routes a media broadcast through
      // the relay for a cabinet that declares `bot.broadcast-media-notify`, and
      // that path's `notifyUser` carries the promo button for the bot to build.
      // This direct send is the fallback for everything the relay cannot serve,
      // and it keeps the menu button alone.
      /** Set on the one retry after a 429 pause, so it cannot recurse. */
      isRetryAfterWait?: boolean;
    },
  ): Promise<{ ok: boolean; messageId?: number; error?: string }> {
    try {
      let endpoint: string;
      let body: Record<string, unknown>;

      if (input.mediaType === 'photo' && input.mediaFileId) {
        endpoint = 'sendPhoto';
        body = {
          chat_id: input.chatId,
          photo: input.mediaFileId,
          caption: input.text || undefined,
          parse_mode: input.parseMode,
          reply_markup: input.replyMarkup,
        };
      } else if (input.mediaType === 'video' && input.mediaFileId) {
        endpoint = 'sendVideo';
        body = {
          chat_id: input.chatId,
          video: input.mediaFileId,
          caption: input.text || undefined,
          parse_mode: input.parseMode,
          supports_streaming: true,
          reply_markup: input.replyMarkup,
        };
      } else {
        endpoint = 'sendMessage';
        body = {
          chat_id: input.chatId,
          text: input.text,
          parse_mode: input.parseMode,
          reply_markup: input.replyMarkup,
        };
      }

      const response = await fetch(
        `https://api.telegram.org/bot${botToken}/${endpoint}`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
      );

      if (response.ok) {
        const data = (await response.json()) as { result?: { message_id?: number } };
        return { ok: true, messageId: data.result?.message_id };
      }
      const errorBody = await response.text();
      // ── 429 IS "TOO FAST", NOT "UNDELIVERABLE" ──────────────────────────
      //
      // Telegram throttles a bot that outruns its limit and says exactly how
      // long to wait. Treating that as a delivery failure marked the recipient
      // FAILED and moved on — so the faster the send, the more recipients were
      // recorded as permanently undeliverable, when every one of them was
      // reachable a second later. It also snowballs: the loop keeps hammering
      // at the same rate and every subsequent recipient in the batch collects
      // the same refusal.
      //
      // Waiting the interval Telegram asked for and trying once more turns the
      // whole class into a pause. `retryAfter` is capped so a hostile or
      // mistaken value cannot park a worker for an hour.
      const retryAfter = retryAfterSecondsOf(errorBody);
      if (retryAfter !== null && !input.isRetryAfterWait) {
        this.logger.warn(
          `Telegram asked for a ${retryAfter}s pause (429) — waiting, then retrying once`,
        );
        await sleep(retryAfter * 1000);
        return this.sendTelegramMessage(botToken, { ...input, isRetryAfterWait: true });
      }
      return {
        ok: false,
        error: sanitizeTelegramDiagnostic(errorBody, botToken, input.chatId),
      };
    } catch (err: unknown) {
      return {
        ok: false,
        error: sanitizeTelegramDiagnostic(
          err instanceof Error ? err.message : 'Network error',
          botToken,
          input.chatId,
        ),
      };
    }
  }

  /**
   * Additive channel: post the broadcast ONCE to an operator-configured
   * Telegram channel/group (`payload.telegramChannelChatId`) through the
   * durable relay queue (`reiwa.channel.broadcast`). No-op when unconfigured
   * or when the relay is disabled. Never throws — failure here must never
   * block staging recipients.
   *
   * Why the queue and not `notifyBroadcast`
   * ─────────────────────────────────────
   * This used to call `BotNotifierClient.notifyBroadcast` directly, which made
   * it the one call site of a `durable` event — four attempts, ~105s of window
   * — that got exactly one. The other two producers of
   * `reiwa.channel.broadcast` (the operator mirror in
   * `UserNotificationsService`, the system-event card in
   * `SystemEventsService`) went through the queue; this one did not, and
   * nothing in the type system said so.
   *
   * The second half of that is worse than the missing retries. `notifyBroadcast`
   * returns `Promise<void>` and `deliver()` never throws, so the `catch` below
   * could not fire on a delivery failure at all: a refused, timed-out or
   * rejected channel post was byte-for-byte indistinguishable from a delivered
   * one. That is the exact failure the queue exists to remove.
   *
   * The atomic DRAFT→PROCESSING claim in `stageRecipients` is what makes this
   * safe to queue rather than an argument against it. The claim guarantees the
   * body runs at most once per broadcast, so exactly one job is enqueued; the
   * retries then belong to that job and not to the broadcast start job, and a
   * start-job retry that loses the claim never reaches this method. The
   * enqueue also carries a stable `eventId`, so the queue's derived `jobId`
   * collapses an accidental double-enqueue and the bot's idempotency cache
   * collapses a replayed attempt — a retry cannot become a second post.
   *
   * Reports what happened so the caller can record it — and knows what is
   * recorded already:
   *
   *  - `queued` — the job is on the queue, which owns the outcome from there
   *    (an exhausted or refused job raises `reiwa.relay_undelivered` naming
   *    this post: the relay never coalesces one channel post with another).
   *  - `delivered` — Redis did not take the job, and the relay's one direct
   *    attempt posted it.
   *  - `recorded` — Redis did not take the job, the direct attempt did not post
   *    it, and a `reiwa.relay_undelivered` card about THIS post went out. Lost,
   *    and already reported.
   *  - `dropped` — lost, and no card names it: the post could not be composed,
   *    or the relay's record of it was only counted, or not written.
   *  - `disabled` / `skipped` — the relay is not configured / no channel set.
   *
   * A post that certainly never went up is also recorded as such on the row
   * (`markChannelPostNeverPublished`), so the broadcast page stops offering to
   * recall a public copy that does not exist. The relay does that itself for a
   * post it lost; this method for the two losses the relay never saw.
   */
  private async postToChannelIfConfigured(
    broadcastId: string,
    rawPayload: Prisma.JsonValue,
    promoCode: string | null,
  ): Promise<'skipped' | 'disabled' | 'queued' | 'delivered' | 'recorded' | 'dropped'> {
    const payload = rawPayload as Record<string, unknown> | null;
    const chatId =
      typeof payload?.telegramChannelChatId === 'string'
        ? payload.telegramChannelChatId.trim()
        : '';
    if (chatId.length === 0) return 'skipped';
    const neverPublished = (): Promise<boolean> =>
      markChannelPostNeverPublished(this.prismaService, broadcastId, chatId, (message) =>
        this.logger.warn(message),
      );
    if (!this.relayQueue.isEnabled) {
      this.logger.warn(
        `Broadcast ${broadcastId}: telegramChannelChatId set but the reiwa relay is disabled`,
      );
      await neverPublished();
      return 'disabled';
    }

    try {
      // Compose INSIDE the try — substituteTelegramHtml/buildPromoButton can
      // throw, and this method must never propagate (its failure must not abort
      // recipient staging).
      const title = typeof payload?.title === 'string' ? payload.title : null;
      const text = typeof payload?.text === 'string' ? payload.text : '';
      const composed = await this.composeTelegram(title, text, true);
      // The channel copy carries the broadcast's photo/video too, the way a
      // recipient gets the post. Only for a cabinet that takes the media field:
      // an older `/notify-broadcast` would reject the whole event (loud 400,
      // one alert per attempt) rather than drop the image quietly — and a
      // cabinet older than `bot.broadcast-media-notify` gets the plain text
      // copy it has always shown.
      const channelMedia =
        isMediaPayload(payload) && (await this.canRelayMedia())
          ? {
              type: payload?.mediaType === 'video' ? ('video' as const) : ('photo' as const),
              fileId: typeof payload?.mediaFileId === 'string' ? payload.mediaFileId : '',
            }
          : null;
      const promoButton =
        promoCode && promoCode.length > 0
          ? buildPromoButton(promoCode, BROADCAST_PROMO_BUTTON_LABEL)
          : null;
      // The metadata has to stay JSON-serialisable (it becomes the BullMQ job
      // payload), so the optional button list is spread in rather than passed
      // as an explicit `undefined`.
      // `submit`, not `enqueue`: the boolean says whether the post is in hand,
      // and a lost post needs one more fact — whether the relay already
      // reported it — or the caller reports it a second time.
      const submission = await this.relayQueue.submit('reiwa.channel.broadcast', {
        eventId: `${BROADCAST_CHANNEL_EVENT_PREFIX}${broadcastId}`,
        chatId,
        text: composed || ' ',
        parseMode: 'HTML',
        ...(promoButton !== null ? { buttons: [promoButton] } : {}),
        ...(channelMedia !== null ? { media: channelMedia } : {}),
      });
      switch (submission) {
        case 'queued':
          this.logger.log(`Broadcast ${broadcastId}: channel post to ${chatId} queued`);
          return 'queued';
        case 'delivered':
          this.logger.log(
            `Broadcast ${broadcastId}: channel post to ${chatId} delivered by the relay's direct attempt`,
          );
          return 'delivered';
        case 'lost-alerted':
          this.logger.warn(
            `Broadcast ${broadcastId}: channel post to ${chatId} was not delivered; ` +
              'the relay raised reiwa.relay_undelivered for it',
          );
          return 'recorded';
        case 'disabled':
          await neverPublished();
          return 'disabled';
        default:
          // `lost-counted` or `lost-unrecorded`: no card names this post.
          this.logger.warn(
            `Broadcast ${broadcastId}: channel post to ${chatId} was not delivered, and no alert ` +
              `named it (${submission})`,
          );
          return 'dropped';
      }
    } catch (err: unknown) {
      this.logger.warn(
        `Broadcast ${broadcastId}: channel post to ${chatId} failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      // `submit` never throws, so this is the composition: nothing reached the
      // relay, and nothing went up.
      await neverPublished();
      return 'dropped';
    }
  }

  private async resolveRecipients(
    audience: BroadcastAudience,
    filter: BroadcastAudienceFilter | null,
    connectUserIds: readonly string[] | undefined,
    now: Date,
    planId: string | null = null,
  ): Promise<string[]> {
    // Single shared where-builder (SAME as the audience-count preview) so the
    // recipients actually staged always match the previewed count — the two
    // used to diverge. Web-only users (no Telegram) are intentionally included:
    // broadcasts reach them via web-push + the in-cabinet feed. A structured
    // `audienceFilter` supersedes the `audience` enum preset when present.
    // «Подключение VPN» arrives resolved (before the claim); a filter that has
    // it and no list is a bug, and refusing beats reading it as "everyone".
    // The legacy `audiencePlanId` narrows by plan through the same helper the
    // preview counts with — before this it was written, returned and ignored.
    const where = withPlanScope(
      await resolveAudienceWhere(
        audience,
        filter,
        async () => {
          if (connectUserIds === undefined) {
            throw new Error('«Подключение VPN» reached staging unresolved');
          }
          return connectUserIds;
        },
        now,
      ),
      planId,
    );
    const users = await this.prismaService.user.findMany({
      where,
      select: { id: true },
    });
    // ── SUBSCRIBER «Рассылки» OPT-OUT ──────────────────────────────────────
    //
    // Read as its own — tiny — query and subtracted here. Expressing it as a
    // `NOT` on the JSON path instead would empty the whole audience: the
    // comparison is NULL for every user whose `notificationPrefs` is null or
    // has no `broadcast` key, and NULL in a WHERE means "not matched", so the
    // NOT would drop them all.
    const optedOutRows = await this.prismaService.user.findMany({
      where: { notificationPrefs: { path: ['broadcast'], equals: false } },
      select: { id: true },
    });
    if (optedOutRows.length === 0) return users.map((u) => u.id);
    const optedOut = new Set(optedOutRows.map((row) => row.id));
    return users.map((u) => u.id).filter((id) => !optedOut.has(id));
  }
}

/**
 * The `parse_mode` a media caption actually goes out with.
 *
 * The default is HTML (`'HTML'`), which is what the compose form promises and
 * what the operator chooses there; `'none'` — an explicit "no markup" — and an
 * absent value both mean the caption is sent unformatted, which is what every
 * draft written before the switch existed asked for and what a caption
 * carrying a bare `<` or `&` NEEDS (Telegram refuses an unparseable HTML
 * message, once per recipient). `MarkdownV2` is a legacy stored value the DTO
 * no longer accepts; it keeps the mode it asked for.
 */
function captionParseModeOf(
  hasMedia: boolean,
  parseMode: string | undefined,
): 'HTML' | 'MarkdownV2' | undefined {
  if (!hasMedia) return undefined;
  return parseMode === 'HTML' || parseMode === 'MarkdownV2' ? parseMode : undefined;
}

/**
 * The address a broadcast may mail: the web account's, and only once it is
 * verified.
 *
 * `User.email` is not a candidate. It has no verification column, so an
 * imported or social sign-up address is unproven — and a broadcast is mass
 * mail under the service's own name. This is the same rule the notification
 * fanout has always applied (`UserNotificationsService.deliverEmail`).
 */
function verifiedEmailOf(user: {
  readonly webAccount?: {
    readonly email: string | null;
    readonly emailVerifiedAt: Date | null;
  } | null;
}): string | null {
  const account = user.webAccount;
  if (account === null || account === undefined) return null;
  if (account.email === null || account.emailVerifiedAt === null) return null;
  const email = account.email.trim();
  return email.length > 0 ? email : null;
}

/** The RFC 8058 declaration a mailbox provider reads for its own «Отписаться». */
function unsubscribeHeaders(url: string): Record<string, string> {
  return {
    'List-Unsubscribe': `<${url}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Longest relay reason written after the status code on a recipient's row. */
const RELAY_FAILURE_DETAIL_LIMIT = 300;

/**
 * Why a recipient's Telegram leg did not go through, as the row records it:
 * `telegram_relay_<status>`, then the relay's own words when it has any.
 *
 * The status alone was every refusal at once. The cabinet's 422 says WHICH —
 * "can't parse entities" is the template, `BUTTON_URL_INVALID` the promo
 * button, "chat not found" the recipient — and a row written
 * `telegram_relay_rejected` threw that away, leaving an operator looking at a
 * failed broadcast with nothing to fix. The words are clipped: they come from
 * the far side of two hops, and the column is not a log.
 *
 * The status stays first and unchanged, so a reader matching on the prefix
 * reads what it always did; `BROADCAST_BLOCKED_REASON` is decided before this
 * and never passes through it.
 */
function relayFailureReason(outcome: NotifyDeliveryResult | null): string {
  const code = `telegram_relay_${outcome?.status ?? 'failed'}`;
  const detail = outcome?.detail?.replace(/\s+/g, ' ').trim() ?? '';
  if (detail.length === 0) return code;
  const clipped =
    detail.length > RELAY_FAILURE_DETAIL_LIMIT
      ? `${detail.slice(0, RELAY_FAILURE_DETAIL_LIMIT - 1)}…`
      : detail;
  return `${code}: ${clipped}`;
}

function sanitizeTelegramDiagnostic(
  value: unknown,
  botToken: string,
  chatId?: string | null,
  maxLength = 500,
): string {
  const raw = value instanceof Error ? value.message : String(value ?? 'Telegram request failed');
  let sanitized = raw
    .replace(/https?:\/\/api\.telegram\.org\/bot[^\s/]+(?:\/\S*)?/giu, '[telegram api url hidden]')
    .replace(/bot\d{4,}:[A-Za-z0-9_-]+/gu, 'bot[bot-token hidden]');

  if (botToken.length > 0) {
    sanitized = sanitized.replace(new RegExp(escapeRegExp(botToken), 'gu'), '[bot-token hidden]');
  }
  if (chatId && chatId.length > 0) {
    sanitized = sanitized.replace(new RegExp(escapeRegExp(chatId), 'gu'), '[chat-id hidden]');
  }

  return sanitized.slice(0, maxLength);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function escapeHtml(input: string): string {
  return input.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * How long the two channel-post calls made inside an admin request may take.
 *
 * The per-recipient calls run in a worker and can afford to wait; these two do
 * not — they are awaited by the panel's own "save" and "recall". Ten seconds is
 * far beyond a healthy Telegram round trip and far short of a spinner an
 * operator would sit through.
 */
const CHANNEL_EDIT_TIMEOUT_MS = 10_000;

const WRONG_EDIT_ENDPOINT = /there is no (?:caption|text) in the message to edit/i;

/**
 * Longest pause honoured from a Telegram 429 before giving up on the recipient.
 *
 * Telegram's own back-offs are seconds; a minute already means the bot is far
 * over its limit. Uncapped, one malformed or hostile `retry_after` would park a
 * delivery worker for as long as it said — and the batch behind it with it.
 */
const MAX_RETRY_AFTER_SECONDS = 60;

/**
 * The `retry_after` a Telegram 429 carries, or `null` for any other refusal.
 *
 * Reads the documented `parameters.retry_after`, and falls back to the number
 * in `description` ("Too Many Requests: retry after 17"), which is what older
 * Bot API versions send on some endpoints.
 */
export function retryAfterSecondsOf(errorBody: string): number | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(errorBody);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object') return null;
  const body = parsed as { error_code?: unknown; parameters?: unknown; description?: unknown };
  if (body.error_code !== 429) return null;

  const parameters = body.parameters as { retry_after?: unknown } | undefined;
  const declared = parameters?.retry_after;
  if (typeof declared === 'number' && Number.isFinite(declared) && declared >= 0) {
    return Math.min(Math.ceil(declared), MAX_RETRY_AFTER_SECONDS);
  }

  if (typeof body.description === 'string') {
    const match = /retry after (\d+)/i.exec(body.description);
    if (match !== null) {
      return Math.min(Number(match[1]), MAX_RETRY_AFTER_SECONDS);
    }
  }
  // A 429 with no interval at all: still a throttle, so still worth a pause —
  // one second, which is what Telegram's smallest back-off is in practice.
  return 1;
}
