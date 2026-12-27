import { Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { ConfigType } from '@nestjs/config';
import { ModuleRef } from '@nestjs/core';
import { Prisma } from '@prisma/client';

import { appConfig } from '../../../common/config/app.config';
import { PrismaService } from '../../../common/prisma/prisma.service';
// The one markup-safe clipper in the tree. Already in this file's import graph
// (through `WebPushService`), so importing it directly adds no cycle.
import { clipHtmlCard } from '../../../common/services/system-events.service';
import { readAdminBotToken, readEnvBotToken } from '../../../common/utils/admin-bot-token.util';
import { literalCardText, literalPlainText } from '../../../common/utils/operator-card-text.util';
import { WebPushService } from '../../push/services/web-push.service';
import { CustomEmojiService } from '../../custom-emoji/services/custom-emoji.service';

import { BotNotifierClient, NotifyButton } from './bot-notifier.client';
import { ReiwaRelayQueueService } from './reiwa-relay-queue.service';
import { TelegramDirectQueueService } from './telegram-direct-queue.service';
import { NotificationTemplatesService } from './notification-templates.service';
import {
  ADD_ON_NOT_APPLIED_NOTICE_TYPE,
  AUTOPAY_FIRST_CHARGE_FAILED_NEW_NOTICE_TYPE,
  AUTOPAY_FIRST_CHARGE_FAILED_NOTICE_TYPE,
  ADD_ON_NOT_APPLIED_OTHER_NOTICE_TYPE,
  SECOND_PART_LIMITED_NOTICE_TYPE,
} from '../catalog/default-templates.catalog';
import {
  isNotificationDeliveryEnabled,
  isSubscriberMailableType,
  isSubscriberNotificationEnabled,
  resolveToggleKey,
} from '../utils/notification-toggle.util';
import { renderBroadcastEmailText } from '../../broadcast/utils/broadcast-email-html.util';
import {
  coerceNotificationLocale,
  resolveTemplateButtons,
  resolveTemplateLocale,
  type NotificationLocale,
} from '../utils/notification-template-locale.util';
import { buildTemplateSamplePayload, sampleUserName } from '../utils/notification-template-sample.util';
import { isRelayDelivered } from '../reiwa-relay.policy';
import { readPlatformBranding } from '../../settings/utils/platform-branding.util';
import {
  buildAddOnFacts,
  buildContestFacts,
  buildPartTrafficFacts,
  buildSubscriptionFacts,
} from '../utils/subscription-facts.util';
import { EmailDeliveryService } from '../../email/services/email-delivery.service';
import { isRetryableRelayOutcome } from '../../backup/backup-delivery-retry.util';
import type { NotifyDeliveryResult } from './bot-notifier.client';
// The class is the lookup token only (`moduleRef.get`, on first use), never a
// constructor dependency: see the `moduleRef` parameter.
import { AddOnEligibilityService } from '../../add-ons/services/add-on-eligibility.service';
import type { CabinetView } from '../../reiwa-peers/cabinet-capabilities';
import { ReiwaPeerRegistry } from '../../reiwa-peers/reiwa-peer-registry.service';
import {
  offerBringsPartTrafficBack,
  offerBringsTrafficBack,
  readTrafficTopUp,
  TRAFFIC_TOP_UP_KEY,
} from '../utils/traffic-top-up.util';

/**
 * Categories the user notifications fall under for topic routing when
 * mirrored into the operator chat. User notifications are inherently
 * about the user's account state, so they route to the `USER` topic
 * (falling back to the default topic / general chat).
 */
const USER_NOTIFICATION_CATEGORY = 'USER';

/**
 * Delivery surfaces an operator can pick from when messaging ONE user from the
 * Users page.
 *
 * `feed` is in the list but is not selectable, and that is deliberate. The
 * `UserNotificationEvent` row is the durable record — it is what the cabinet's
 * bell reads, what the admin Events page lists, and the only evidence the
 * message was ever sent. Making it optional would let "Telegram only" quietly
 * destroy the history of an operator's own message, and there is no operator
 * need that buys. So the row is always written and the CHANNELS are what the
 * operator selects; "quietly, feed only" is expressed by selecting no delivery
 * channel at all, which is a supported choice.
 */
export const NOTIFICATION_DELIVERY_CHANNELS = ['telegram', 'webpush'] as const;
export type NotificationDeliveryChannel = (typeof NOTIFICATION_DELIVERY_CHANNELS)[number];

export function isNotificationDeliveryChannel(
  value: unknown,
): value is NotificationDeliveryChannel {
  return (
    typeof value === 'string' &&
    (NOTIFICATION_DELIVERY_CHANNELS as readonly string[]).includes(value)
  );
}

/**
 * Why a channel cannot be used, or how a send on it ended. Stable machine keys,
 * not prose: the SPA renders them through i18n so the operator reads the reason
 * in their own language, and a test can assert the reason rather than a
 * sentence someone will reword.
 */
export type ChannelUnavailableReason =
  | 'noTelegramId'
  | 'botBlocked'
  | 'pushNotConfigured'
  | 'noSubscription';

export type ChannelFailureReason = 'relayUnavailable' | 'pushRejected' | 'error';

export interface ChannelAvailability {
  readonly channel: NotificationDeliveryChannel;
  readonly available: boolean;
  readonly reason: ChannelUnavailableReason | null;
}

/**
 * What one channel actually did.
 *
 *  - `delivered`     — handed off successfully (queued for Telegram, accepted
 *                      by the push service for web-push).
 *  - `failed`        — selected, attempted, did not get through.
 *  - `unavailable`   — selected, but this user cannot receive on it at all.
 *  - `notSelected`   — the operator did not pick it.
 */
export type ChannelOutcomeStatus = 'delivered' | 'failed' | 'unavailable' | 'notSelected';

export interface ChannelOutcome {
  readonly channel: NotificationDeliveryChannel;
  readonly status: ChannelOutcomeStatus;
  readonly reason: ChannelUnavailableReason | ChannelFailureReason | null;
  /** Browsers reached, for web-push. `null` for channels without a fanout. */
  readonly delivered: number | null;
  /** Browsers attempted, for web-push. */
  readonly attempted: number | null;
}

export interface OperatorMessageResult {
  /** The durable `UserNotificationEvent` row — always written. */
  readonly eventId: string;
  readonly outcomes: readonly ChannelOutcome[];
}

/**
 * One step of {@link UserNotificationsService.deliverFirstReachable}, as it is
 * recorded (`subscription_connect_states.help_attempts`).
 *
 * `result` is a stable machine key, rendered in words by the operator's log:
 *
 *   bot    confirmed | unconfirmed | rejected | disabled | timeout | failed
 *          (the relay's own status, verbatim) | unavailable
 *   push   delivered | failed | unavailable
 *   email  queued | failed | unavailable
 *
 * `detail` says why a step was unavailable (`no_telegram`, `bot_blocked`,
 * `relay_off`, `not_configured`, `no_subscription`, `no_mailer`,
 * `not_mailable`, `smtp_off`, `notify_users_off`, `no_verified_email`) or how
 * it failed.
 *
 * The caller may also record a push or e-mail step as `sending` before it is
 * asked (`beforeSend`) and, if its run dies before the answer, as
 * `interrupted` — the caller's words for the row, never the ladder's.
 */
export interface LadderAttempt {
  readonly channel: 'bot' | 'push' | 'email';
  readonly result: string;
  readonly at: string;
  readonly detail?: string;
}

/**
 * How one {@link UserNotificationsService.deliverFirstReachable} call ended.
 *
 *   bot | push | email    that channel reached the customer — e-mail meaning
 *                         queued for a verified address;
 *   banner                no channel reached them: the cabinet shows the banner;
 *   opted_out             the customer switched this notice off — the feed row
 *                         is written, nothing is sent;
 *   skipped_template_off  the template is missing or switched off: nothing is
 *                         written and nothing is sent;
 *   deferred              the bot could not be asked (a timeout, a network
 *                         failure, a 5xx): call again later with the same
 *                         `eventId` and one more deferral;
 *   busy                  the caller's `beforeSend` refused a push or e-mail
 *                         step — another run holds it, or the notice is no
 *                         longer the caller's to send: nothing more was asked.
 */
export type LadderOutcome =
  | 'bot'
  | 'push'
  | 'email'
  | 'banner'
  | 'opted_out'
  | 'skipped_template_off'
  | 'deferred'
  | 'busy';

export interface DeliverFirstReachableInput {
  readonly userId: string;
  readonly type: string;
  /** Stored on the feed row as it is; the renderer reads its placeholders. */
  readonly payload: Record<string, unknown>;
  /**
   * The feed row an earlier, deferred call already wrote. The ladder resumes
   * on it instead of writing a second one — and the bot deduplicates on it.
   */
  readonly eventId?: string | null;
  /** How many times the bot step has been deferred for this notice so far. */
  readonly deferrals?: number;
  /**
   * Awaited with the new feed row's id BEFORE any channel runs, so a caller
   * can record the id first: a crash between a send and the caller's own
   * bookkeeping then resumes on the same id rather than minting another.
   */
  readonly onFeedRowWritten?: (eventId: string) => Promise<void>;
  /**
   * Push and e-mail steps an earlier run of this same notice began and never
   * answered (the worker died mid-step): not asked again — a push cannot be
   * taken back, and a second one is a second message.
   */
  readonly skipChannels?: ReadonlyArray<'push' | 'email'>;
  /**
   * Awaited right BEFORE push or e-mail is asked, with the steps this call
   * took so far, so the caller can record the step as begun first. `false`:
   * the channel is not asked, nothing after it either, and the call answers
   * `busy`.
   */
  readonly beforeSend?: (channel: 'push' | 'email', attempts: readonly LadderAttempt[]) => Promise<boolean>;
  /**
   * Awaited right AFTER push or e-mail answered, and after the bot DELIVERED,
   * with that step and the steps this call took so far (it included), before
   * the ladder returns or goes on — so an answer, a delivery above all, is on
   * record even when whatever comes after it fails.
   */
  readonly afterSend?: (attempt: LadderAttempt, attempts: readonly LadderAttempt[]) => Promise<void>;
}

export interface DeliverFirstReachableResult {
  readonly outcome: LadderOutcome;
  /** The feed row, or `null` when nothing was written (`skipped_template_off` on a first call). */
  readonly eventId: string | null;
  readonly attempts: readonly LadderAttempt[];
}

/** How long the ladder waits for the bot before it counts the step as a timeout. */
export const LADDER_BOT_DEADLINE_MS = 15_000;

/** Deferrals of the bot step after which the ladder moves on without it. */
export const LADDER_MAX_BOT_DEFERRALS = 3;

/**
 * How long «Трафик исчерпан» waits for the add-on offer before it is written
 * without an answer (and so keeps its buttons). The offer reads the database
 * and, for a monthly-by-creation-date plan whose anchor the panel has not
 * heard yet, Remnawave once, for 3 s at most (`AddOnEligibilityService`).
 */
const TRAFFIC_TOP_UP_DEADLINE_MS = 5_000;

/** «Трафик исчерпан»'s answer when the panel does not know the cabinet's web (review R1-08). */
const UNKNOWN_CABINET = Symbol('UNKNOWN_CABINET');

interface CreateUserNotificationInput {
  readonly userId: string;
  readonly type: string;
  readonly payload: Record<string, unknown>;
  /**
   * When provided, supersedes `payload` for the bot text fanout. Used
   * by callers who already know the rendered text (e.g. broadcast
   * blast that doesn't want template lookup overhead).
   */
  readonly preRenderedText?: string;
  /**
   * Optional buttons to attach to the Telegram message. SPA's cabinet
   * feed ignores them — they live only on the bot side.
   */
  readonly buttons?: ReadonlyArray<NotifyButton>;
  /**
   * When true, the Telegram fanout is skipped (web-push + cabinet feed still
   * run). Used by the broadcast pipeline, which performs its own Telegram
   * delivery with media support and only needs the web-push + feed channels.
   *
   * BOTH Telegram legs: the subscriber's message and the operator mirror. The
   * pipeline calls `create()` once per recipient, so a mirror here is one copy
   * of the broadcast per subscriber in the operator's topic.
   */
  readonly skipTelegram?: boolean;
}

/**
 * UserNotificationsService
 * ────────────────────────
 * Single source of truth for "notify this user" — writes the
 * `UserNotificationEvent` row (cabinet feed always sees it) and, in
 * parallel, fires the bot fanout for users who have a `telegramId`
 * and haven't blocked the bot.
 *
 * Refactored entry point for the three legacy callsites that used to
 * call `prisma.userNotificationEvent.create` directly:
 *   - admin/users/admin-user-management.controller (operator-pushed alerts)
 *   - partners/services/partner-notifications.service (program lifecycle)
 *   - auto-renew/auto-renew.service (subscription expiry warnings)
 *
 * Identity model: the canonical id is `User.id` (CUID = reiwa_id).
 * Telegram delivery is opt-in by virtue of `telegramId` being set;
 * web-only users (no telegramId) silently skip the bot fanout and
 * rely solely on the cabinet feed + future web-push channel.
 *
 * Failure isolation: persistence is a single transaction, fanout is
 * fire-and-forget. If Telegram is down, the user still sees the
 * notification in the cabinet on next visit.
 */
/**
 * How long a push service may hold THIS notification, in seconds.
 *
 * The default is a day, because a notification is worth delivering late
 * unless being late makes it WRONG. Two kinds are wrong when late, and both
 * are about a deadline:
 *
 *  • the last expiry warning. "Your subscription ends tomorrow" held for a
 *    full day can surface AFTER it ended, which is the same mistake the
 *    pop-up library made with a 48-hour window on a 24-hour warning. Half the
 *    window leaves the customer time to act on what they are being told.
 *
 *  • "your traffic has run out". True when sent, false the moment the
 *    customer tops up or the counter resets — and the customer who topped up
 *    is precisely the one who does not need to be told again.
 *
 * Everything else — a receipt, a support reply, a reward, a device unbound,
 * an expiry warning still days out — is as true tomorrow as it was when it
 * was sent, and a customer who opens their laptop on Monday should get it.
 *
 * This is what makes `ttlSeconds` a real parameter rather than an unused one:
 * before this, every customer push took the default and the short constant
 * lived only on the operator path.
 */
const PUSH_TTL_BY_TYPE: Readonly<Record<string, number>> = {
  // Twelve hours: sent at the one-day mark, so half the window is what is
  // left to act in.
  expires_in_1_days: 12 * 60 * 60,
  // A statement about right now, in both directions.
  limited: 60 * 60,
  // The same statement about the second part of a subscription of two parts.
  [SECOND_PART_LIMITED_NOTICE_TYPE]: 60 * 60,
};

function pushTtlForType(type: string): number | undefined {
  return PUSH_TTL_BY_TYPE[type];
}

/**
 * WHICH NOTIFICATIONS ARE ALLOWED TO REPLACE EACH OTHER IN THE TRAY.
 *
 * A browser notification carries a `tag`, and two notifications sharing one
 * are ONE notification: the second replaces the first and the first is never
 * read. The cabinet has to choose a tag for every push, and until now the
 * payload carried no identity at all, so its only material was the destination
 * plus a digest of the words — and `resolveNotificationPushUrl` below maps many
 * types onto six URLs. `/renew` alone serves `expires_in_3_days`,
 * `expires_in_1_days`, `expired`, `expired_1_day_ago` and `limited`.
 *
 * That cost nothing while every push went out with `TTL: 60`, because a closed
 * browser could never have more than one message waiting. `PUSH_TTL_SECONDS`
 * is now a day; messages genuinely queue, and a weekend's worth arrived as one
 * banner.
 *
 * ── Why a table and not a unique id per push ──────────────────────────────
 *
 * A unique id everywhere is the safe-looking answer and it is wrong for the
 * one family that matters most. `expires_in_3_days` followed by
 * `expires_in_1_days` followed by `expired` are three restatements of ONE
 * fact — where this customer's deadline stands — and the customer needs the
 * current state, not a history of it. Three banners for one subscription is
 * the noise that gets notifications switched off.
 *
 * So: an entry here means "every notification of this type belongs to this
 * family, and the newest member replaces the rest". No entry means the
 * opposite and is the DEFAULT — each notification is its own message, tagged
 * with the `UserNotificationEvent` row id, because two support replies on two
 * different tickets, two cashback credits and two broadcasts are not
 * restatements of anything and collapsing them loses a message the customer
 * needed.
 *
 * Same shape, and for the same reason, as `PUSH_TTL_BY_TYPE` above: a small
 * explicit table of the exceptions, a default for everything else, and the
 * decision written down where the emitters can be read beside it.
 *
 * Keys are CANONICAL types (`resolveToggleKey`), so a legacy alias like
 * `subscription_expiring_3d` lands in the family its modern spelling does —
 * the same trap `isSubscriberNotificationEnabled` documents.
 */
const PUSH_TAG_FAMILY_BY_TYPE: Readonly<Record<string, string>> = {
  // ONE fact — where this subscription's deadline stands — restated five
  // times as it approaches and passes. The later message is the true one, and
  // the emitter already agrees: `AutoRenewService.createExpiryWarnings`
  // excludes users notified in the last 20 hours and dedups per USER within a
  // batch, so this family never fires twice for one person in one window.
  expires_in_3_days: 'subscription-deadline',
  expires_in_2_days: 'subscription-deadline',
  expires_in_1_days: 'subscription-deadline',
  // The last hours (off until the operator turns them on): the same deadline,
  // closer — the newest reminder replaces the one before it.
  expires_in_3_hours: 'subscription-deadline',
  expires_in_1_hour: 'subscription-deadline',
  expired: 'subscription-deadline',
  expired_1_day_ago: 'subscription-deadline',
  // «Возврат покупателя»: the same deadline, long passed — the newest reminder
  // is the one that matters.
  expired_3_days_ago: 'subscription-deadline',
  expired_7_days_ago: 'subscription-deadline',
  expired_14_days_ago: 'subscription-deadline',
  // A statement about right now, and DELIBERATELY NOT the family above even
  // though both land on `/renew`. "Your subscription expires" and "your
  // traffic ran out" are different facts about different things; a customer
  // whose traffic ran out three days before their subscription ends needs to
  // read both. Its own family, so a newer traffic statement supersedes an
  // older one — the same reading of this type that gave it a one-hour TTL
  // above — without ever touching an expiry warning.
  limited: 'subscription-traffic',
  // The second part's traffic: a newer statement about it supersedes an older
  // one, and neither touches the whole subscription's «Трафик исчерпан» — the
  // first part may still be working, or may have run out on its own.
  [SECOND_PART_LIMITED_NOTICE_TYPE]: 'subscription-second-part-traffic',
};

/**
 * The tag for ONE notification: its family when it has one, otherwise its type
 * plus the row id that makes it this notification and no other.
 *
 * The type stays in the per-notification form on purpose. It costs a few bytes
 * of a 4 KB budget and it is what makes a tag readable in a log or a devtools
 * payload — `support_reply:clx…` says what collapsed, where a bare id says
 * nothing.
 */
function pushTagForNotification(type: string, eventId: string): string {
  const key = resolveToggleKey(type);
  return PUSH_TAG_FAMILY_BY_TYPE[key] ?? `${key}:${eventId}`;
}

/**
 * The `type` to put on the payload, or `undefined` to leave it off.
 *
 * The cabinet reads `data.tag` first and `data.type` only as a fallback, and a
 * fallback that is WRONG is worse than none: `type` collapses a whole class
 * into one banner, which is right for the families above and is exactly the
 * defect being fixed for everything else. Two support replies share a type.
 *
 * So this is sent only where the class is itself a correct collapse key. Where
 * it is omitted the cabinet falls back to destination-plus-digest, which at
 * least keeps two different sentences apart.
 */
function pushTypeForNotification(type: string): string | undefined {
  const key = resolveToggleKey(type);
  return PUSH_TAG_FAMILY_BY_TYPE[key] === undefined ? undefined : key;
}
@Injectable()
export class UserNotificationsService {
  private readonly logger = new Logger(UserNotificationsService.name);

  /** The add-on offer, resolved through `moduleRef` on first use; `null` where `AddOnsModule` is not registered. */
  private addOnOffers: Pick<AddOnEligibilityService, 'listForSubscription'> | null = null;
  private addOnOffersResolved = false;

  public constructor(
    private readonly prismaService: PrismaService,
    private readonly templatesService: NotificationTemplatesService,
    private readonly botNotifier: BotNotifierClient,
    private readonly webPushService: WebPushService,
    private readonly customEmojiService: CustomEmojiService,
    private readonly relayQueue: ReiwaRelayQueueService,
    /**
     * The panel's own Telegram queue, and the crypt key that unlocks the
     * token it sends with.
     *
     * `@Optional()` and at the tail because the specs construct this service
     * positionally; DI always supplies both. When the queue is absent the
     * mirror falls back to the reiwa relay, which is exactly what it did
     * before — no card is lost by the absence.
     */
    @Optional()
    private readonly telegramDirectQueue?: TelegramDirectQueueService,
    @Optional()
    @Inject(appConfig.KEY)
    private readonly applicationConfiguration?: ConfigType<typeof appConfig>,
    /**
     * The email leg, `@Optional()` at the tail for the same reason as the two
     * above: the specs construct this service positionally. Absent means the
     * channel simply does not run, which is what it did before it existed.
     */
    @Optional()
    private readonly emailDelivery?: EmailDeliveryService,
    /**
     * For the add-on offer «Трафик исчерпан» asks about (N1 gap 4), looked up
     * on first use: `AddOnsModule` reaches this module through
     * `RemnawaveModule`, so importing it here would close a module cycle — the
     * escape hatch `SystemEventsService` uses for the same reason.
     * `@Optional()` at the tail for the positional specs; without it the
     * notice decides nothing and behaves as before.
     */
    @Optional()
    private readonly moduleRef?: ModuleRef,
    /**
     * What the cabinet's web can show, for the add-on offer «Трафик исчерпан»
     * asks about: the button is there exactly when that cabinet's add-on page
     * lists something. Provided by the global `ReiwaPeersModule`; `@Optional()`
     * at the tail for the positional specs — without it the offer is asked for
     * the floor cabinet, which is never sold anything new.
     */
    @Optional()
    private readonly reiwaPeers?: ReiwaPeerRegistry,
  ) {}

  /**
   * Persist a notification + fan it out to bot.
   *
   * Returns the persisted `UserNotificationEvent.id` so callers can
   * correlate logs / audit trails. Throws only when the persistence
   * itself fails (FK violation etc.) — fanout failures are logged and
   * swallowed.
   */
  public async create(input: CreateUserNotificationInput): Promise<string> {
    const event = await this.prismaService.userNotificationEvent.create({
      data: {
        userId: input.userId,
        type: input.type,
        payload: (await this.withTrafficTopUpAnswer(input.type, input.payload)) as Prisma.InputJsonObject,
      },
      select: { id: true, userId: true, type: true, payload: true },
    });

    // Fanout is best-effort. Don't block the create() return on
    // network round-trips; let the caller continue while the bot
    // delivery happens in the background.
    void this.fanout({
      eventId: event.id,
      userId: event.userId,
      type: event.type,
      payload: event.payload,
      preRenderedText: input.preRenderedText,
      buttons: input.buttons,
      skipTelegram: input.skipTelegram,
    });

    return event.id;
  }

  /**
   * «Трафик исчерпан» about a subscription with no end date carries, from the
   * moment it is written, whether that subscription can buy anything that
   * brings traffic back (`traffic-top-up.util.ts`, N1 gap 4): the bot button,
   * the push and the cabinet's bell all read that one answer, so they agree,
   * and a redelivery later reads what the customer was first told. Asked of
   * the add-on offer itself — the list the cabinet's add-on page shows — so
   * the button is there exactly when the page has something to buy. Any other
   * notice, a payload that already answers, and an answer that could not be
   * read in time are left as they are: the notice then behaves as before.
   *
   * The page is the CABINET's, so the offer is asked for what the cabinet's
   * web can show (`ReiwaPeerRegistry.knownView('web')`): «до сброса» traffic
   * that an old cabinet is not sold does not earn the button either. When the
   * panel does not know the cabinet's web at all, nothing is asked and the
   * notice keeps its buttons (review R1-08).
   */
  private async withTrafficTopUpAnswer(
    type: string,
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    // «Трафик второй части закончился» asks the same question about its part:
    // its «📦 Докупить трафик» is there exactly when the add-on page sells
    // something that brings THAT part's traffic back (`offerBringsPartTrafficBack`).
    const secondPart = isSecondPartTrafficNotice(type);
    if ((!secondPart && !isLifetimeTrafficNotice(type, payload)) || readTrafficTopUp(payload) !== null) return payload;
    const subscriptionId = payloadSubscriptionId(payload);
    const offers = this.resolveAddOnOffers();
    if (subscriptionId === null || offers === null) return payload;
    const notice = secondPart ? '«Трафик второй части закончился»' : '«Трафик исчерпан»';
    try {
      const asked = (async () => {
        const audience = await this.cabinetWebView();
        return audience === null ? UNKNOWN_CABINET : offers.listForSubscription(subscriptionId, undefined, audience);
      })();
      const offer = await withLadderDeadline(asked, TRAFFIC_TOP_UP_DEADLINE_MS);
      if (offer === null) {
        this.logger.warn(`${notice} for ${subscriptionId}: the add-on offer did not answer in time; the notice keeps its buttons`);
        return payload;
      }
      if (offer === UNKNOWN_CABINET) {
        // The panel does not know the cabinet's web right now (never heard
        // from, or its records unreadable): the floor would stand in at a
        // gate, but written into the notice it would outlast the moment
        // (review R1-08). The notice keeps its buttons, as before the answer.
        this.logger.warn(`${notice} for ${subscriptionId}: the cabinet is not known to the panel; the notice keeps its buttons`);
        return payload;
      }
      return {
        ...payload,
        [TRAFFIC_TOP_UP_KEY]: secondPart ? offerBringsPartTrafficBack(offer, 'secondary') : offerBringsTrafficBack(offer),
      };
    } catch (err: unknown) {
      this.logger.warn(
        `${notice} for ${subscriptionId}: the add-on offer could not be read (${
          err instanceof Error ? err.message : String(err)
        }); the notice keeps its buttons`,
      );
      return payload;
    }
  }

  /**
   * What the cabinet's web can show — `null` when the panel does not know it:
   * never heard from, its records unreadable, or no registry at all (a spec).
   * Never throws.
   */
  private async cabinetWebView(): Promise<CabinetView | null> {
    if (this.reiwaPeers === undefined) return null;
    return this.reiwaPeers.knownView('web');
  }

  /** The add-on offer, looked up once (see the `moduleRef` parameter). */
  private resolveAddOnOffers(): Pick<AddOnEligibilityService, 'listForSubscription'> | null {
    if (this.addOnOffersResolved) return this.addOnOffers;
    this.addOnOffersResolved = true;
    try {
      this.addOnOffers = this.moduleRef?.get(AddOnEligibilityService, { strict: false }) ?? null;
    } catch {
      this.addOnOffers = null;
    }
    return this.addOnOffers;
  }

  /**
   * {@link create}, with the feed row written in the CALLER's transaction.
   *
   * For a sender that records "this notice was sent" itself: the record and
   * the feed row commit together or not at all, so a retry or a restart finds
   * the record and sends nothing twice, and never a record without its row
   * (`AddOnExpiryNoticeService`). The channels are not run here — inside a
   * transaction they could go out for a row that then rolls back — but by
   * `deliver`, which the caller calls once it has committed. Its promise
   * settles when the channels have run; it never rejects.
   */
  public async createInTransaction(
    tx: Prisma.TransactionClient,
    input: CreateUserNotificationInput,
  ): Promise<{ readonly eventId: string; readonly deliver: () => Promise<void> }> {
    const event = await tx.userNotificationEvent.create({
      data: {
        userId: input.userId,
        type: input.type,
        payload: input.payload as Prisma.InputJsonObject,
      },
      select: { id: true, userId: true, type: true, payload: true },
    });
    return {
      eventId: event.id,
      deliver: () =>
        this.fanout({
          eventId: event.id,
          userId: event.userId,
          type: event.type,
          payload: event.payload,
          preRenderedText: input.preRenderedText,
          buttons: input.buttons,
          skipTelegram: input.skipTelegram,
        }),
    };
  }

  /**
   * The channels of a feed row written before, run again — for a sender whose
   * own record says they may not have run: `AddOnExpiryNoticeService`, when a
   * crash fell between its commit and `deliver`. The same fanout on the same
   * row id, which the channels deduplicate on where they can (the bot on the
   * event id, the letter on its `notify:<id>` job, the browser on the push's
   * tag), so a rare second copy is the worst case — at least once, never lost.
   *
   * A template notice only: a `preRenderedText` send keeps its text nowhere to
   * be read again. `false` when the row is gone; a channel's failure is logged
   * by the fanout, as for `deliver`, and never rejects.
   */
  public async redeliver(eventId: string): Promise<boolean> {
    const event = await this.prismaService.userNotificationEvent.findUnique({
      where: { id: eventId },
      select: { id: true, userId: true, type: true, payload: true },
    });
    if (event === null) return false;
    await this.fanout({ eventId: event.id, userId: event.userId, type: event.type, payload: event.payload });
    return true;
  }

  /**
   * Which delivery channels THIS user can actually receive on.
   *
   * Read from the user row and the subscription store, never from a static
   * list: a channel offered to someone who cannot receive on it is a button
   * that lies, and the operator only finds out when the message never arrives.
   *
   * The Telegram gate is the same three conditions the fanout itself applies
   * (`fanout` below) — a linked id, a positive one, and a bot that is not
   * blocked — because an availability answer that disagrees with the sender is
   * worse than no answer.
   */
  public async getChannelAvailability(
    userId: string,
  ): Promise<readonly ChannelAvailability[]> {
    const user = await this.prismaService.user.findUnique({
      where: { id: userId },
      select: { telegramId: true, isBotBlocked: true },
    });
    const telegram: ChannelAvailability =
      user === null || user.telegramId === null || user.telegramId <= 0n
        ? { channel: 'telegram', available: false, reason: 'noTelegramId' }
        : user.isBotBlocked
          ? { channel: 'telegram', available: false, reason: 'botBlocked' }
          : { channel: 'telegram', available: true, reason: null };

    // Two distinct "no" answers on purpose. "The deployment has no VAPID keys"
    // is an operator action in Settings → Web-push; "this subscriber never
    // allowed notifications in their browser" is not something the operator can
    // fix at all. Collapsing them into one greyed-out checkbox is how "push
    // doesn't work" stayed unexplained.
    const configured = await this.webPushService.isConfigured();
    if (!configured) {
      return [telegram, { channel: 'webpush', available: false, reason: 'pushNotConfigured' }];
    }
    const subscriptions = await this.webPushService.countSubscriptions(userId);
    return [
      telegram,
      subscriptions > 0
        ? { channel: 'webpush', available: true, reason: null }
        : { channel: 'webpush', available: false, reason: 'noSubscription' },
    ];
  }

  /**
   * Operator-initiated message to ONE user, with the delivery channels the
   * operator chose — and a truthful per-channel answer about what happened.
   *
   * Three things separate this from `create()` and each is the point:
   *
   *  1. **It is awaited.** `create()` fans out through `void this.fanout(...)`
   *     and returns before a single byte leaves the process; the caller's 2xx
   *     therefore means "a row was written", never "the user heard about it".
   *     That is what made the Users-page send report success unconditionally.
   *  2. **It reports per channel.** A Telegram relay that is down and a
   *     subscriber with no browser bound are different facts and the operator
   *     needs both, not one green toast.
   *  3. **It respects availability.** A channel this user cannot receive on
   *     comes back `unavailable` with the reason, rather than being counted as
   *     sent because nothing threw.
   *
   * The operator-managed `userNotifications` toggle map is deliberately NOT
   * consulted, matching `create()`'s existing `preRenderedText` carve-out: that
   * map switches off classes of AUTOMATED notification (expiry reminders,
   * referral events). An operator typing a message to one named subscriber is
   * a deliberate one-off, not a member of any of those classes, and silently
   * dropping it because an unrelated automation was disabled would be the same
   * silent failure this method exists to end.
   * (`AdminNotificationPreferencesService` is the operators' OWN per-category
   * opt-in for panel alerts — it governs who on the staff hears about an event,
   * and has nothing to say about a message addressed to a subscriber.)
   */
  public async sendOperatorMessage(input: {
    readonly userId: string;
    readonly text: string;
    readonly channels: readonly NotificationDeliveryChannel[];
  }): Promise<OperatorMessageResult> {
    // The durable record, first and unconditionally. If every delivery channel
    // fails the operator still has the message in the user's feed and in the
    // events log — losing that to a Telegram outage would be the worse bug.
    const event = await this.prismaService.userNotificationEvent.create({
      data: {
        userId: input.userId,
        type: 'ADMIN_MESSAGE',
        payload: { text: input.text } as Prisma.InputJsonObject,
      },
      select: { id: true },
    });

    const selected = new Set<NotificationDeliveryChannel>(input.channels);
    const availability = new Map(
      (await this.getChannelAvailability(input.userId)).map((entry) => [entry.channel, entry]),
    );
    const outcomes: ChannelOutcome[] = [];

    for (const channel of NOTIFICATION_DELIVERY_CHANNELS) {
      if (!selected.has(channel)) {
        outcomes.push({
          channel,
          status: 'notSelected',
          reason: null,
          delivered: null,
          attempted: null,
        });
        continue;
      }
      const entry = availability.get(channel);
      if (entry === undefined || !entry.available) {
        outcomes.push({
          channel,
          status: 'unavailable',
          reason: entry?.reason ?? 'error',
          delivered: null,
          attempted: null,
        });
        continue;
      }
      outcomes.push(
        channel === 'telegram'
          ? await this.deliverOperatorTelegram(event.id, input.userId, input.text)
          : await this.deliverOperatorWebPush(event.id, input.userId, input.text),
      );
    }

    // Operator mirror, unchanged from the fanout path: it copies the message
    // into the OPERATOR's own chat, so it is not a user-facing channel and is
    // not one of the things being selected here.
    await this.mirrorToOperatorChat(event.id, input.text, input.userId, 'ADMIN_MESSAGE').catch((err: unknown) => {
      this.logger.warn(
        `Operator mirror failed for ${event.id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    });

    return { eventId: event.id, outcomes };
  }

  /**
   * THE FIRST CHANNEL THAT REACHES THE CUSTOMER — and only that one.
   * ════════════════════════════════════════════════════════════════
   * `create()` fans a notice out to every channel at once and learns nothing
   * back: Telegram is only enqueued, the push result is dropped. That is right
   * for a receipt and wrong for «Не получилось подключиться?», which should
   * reach a person once, by the best road they have, and fall back to the
   * cabinet banner only when nothing else can. So this walks a ladder and reads
   * every answer:
   *
   *   1. bot    a linked, positive Telegram id, a bot not blocked, the relay
   *             configured — sent SYNCHRONOUSLY and bounded by
   *             {@link LADDER_BOT_DEADLINE_MS}. Only `confirmed` (Telegram's
   *             own message id came back) counts. A recipient the bot cannot
   *             reach (`unconfirmed`), a refusal (a 4xx) or an unconfigured
   *             relay moves on. A timeout, a network failure or a 5xx is the
   *             LINK, not the person: the call answers `deferred` so the caller
   *             tries again later with the same event id — on which the bot
   *             deduplicates — and after {@link LADDER_MAX_BOT_DEFERRALS} it
   *             moves on without the bot.
   *   2. push   VAPID configured and a browser bound; delivered to at least one.
   *   3. email  SMTP on, the operator's «Слать уведомления клиентам на почту»
   *             on, a type the customer can switch off, a VERIFIED address —
   *             queued under `notify:<eventId>`, the key `fanout` uses, so the
   *             job id stays the three parts BullMQ accepts.
   *   4. banner nothing above delivered; the cabinet shows the banner.
   *
   * The feed row is written FIRST and unconditionally (unless resuming on an
   * earlier one), and the rendered copy goes into it, so the cabinet's bell has
   * the words whatever the channels did. The customer's own switch is read
   * after that and stops every channel, exactly as in `fanout`.
   *
   * The template is looked up by the EXACT type. `connect_help_trial` shares a
   * switch with `connect_help` through the alias map, not its words, and the
   * paid text says «оплачена».
   *
   * No operator mirror: the sender's own `subscription.not_connected` event is
   * the operator's copy, and a mirror would put the same customer in the topic
   * twice.
   *
   * A caller that resumes the ladder passes `beforeSend` / `afterSend` (push
   * and e-mail recorded as begun, then answered; a bot delivery recorded at
   * once) and `skipChannels` (the steps a dead run began): the bot may be
   * asked again — it deduplicates on the event id — a push or a letter never.
   */
  public async deliverFirstReachable(
    input: DeliverFirstReachableInput,
  ): Promise<DeliverFirstReachableResult> {
    const resumedEventId =
      typeof input.eventId === 'string' && input.eventId.length > 0 ? input.eventId : null;
    const template = await this.templatesService.getByType(input.type);
    if (template === null || !template.isActive) {
      return { outcome: 'skipped_template_off', eventId: resumedEventId, attempts: [] };
    }

    const user = await this.prismaService.user.findUnique({
      where: { id: input.userId },
      select: {
        telegramId: true,
        isBotBlocked: true,
        name: true,
        language: true,
        notificationPrefs: true,
      },
    });
    if (user === null) {
      throw new Error(`deliverFirstReachable: user ${input.userId} does not exist`);
    }

    let eventId = resumedEventId;
    if (eventId === null) {
      const event = await this.prismaService.userNotificationEvent.create({
        data: {
          userId: input.userId,
          type: input.type,
          payload: input.payload as Prisma.InputJsonObject,
        },
        select: { id: true },
      });
      eventId = event.id;
      if (input.onFeedRowWritten !== undefined) await input.onFeedRowWritten(eventId);
    }

    const locale = coerceNotificationLocale(user.language as string | null | undefined);
    const rendered = await this.renderFromTemplate(template, input.payload, user.name, locale);
    if (resumedEventId === null) {
      await this.persistRenderedCopy(eventId, input.payload, rendered);
    }

    if (!isSubscriberNotificationEnabled(user.notificationPrefs, input.type)) {
      return { outcome: 'opted_out', eventId, attempts: [] };
    }

    const attempts: LadderAttempt[] = [];
    const resolvedButtons = resolveTemplateButtons(
      { buttons: (template as { buttons?: unknown }).buttons ?? null },
      locale,
    );
    const bannerUrl =
      typeof template.bannerUrl === 'string' && template.bannerUrl.trim().length > 0
        ? template.bannerUrl.trim()
        : undefined;

    const bot = await this.ladderBotStep({
      eventId,
      user,
      html: rendered.html,
      buttons: resolvedButtons.length > 0 ? resolvedButtons : undefined,
      bannerUrl,
    });
    attempts.push(bot.attempt);
    if (bot.verdict === 'delivered') {
      if (input.afterSend !== undefined) await input.afterSend(bot.attempt, [...attempts]);
      return { outcome: 'bot', eventId, attempts };
    }
    if (bot.verdict === 'retry' && (input.deferrals ?? 0) < LADDER_MAX_BOT_DEFERRALS) {
      return { outcome: 'deferred', eventId, attempts };
    }

    const skip = new Set(input.skipChannels ?? []);
    if (!skip.has('push')) {
      if (input.beforeSend !== undefined && !(await input.beforeSend('push', [...attempts]))) {
        return { outcome: 'busy', eventId, attempts };
      }
      const push = await this.ladderPushStep({
        eventId,
        userId: input.userId,
        type: input.type,
        payload: input.payload,
        rendered,
      });
      attempts.push(push.attempt);
      if (input.afterSend !== undefined) await input.afterSend(push.attempt, [...attempts]);
      if (push.verdict === 'delivered') return { outcome: 'push', eventId, attempts };
    }

    if (!skip.has('email')) {
      if (input.beforeSend !== undefined && !(await input.beforeSend('email', [...attempts]))) {
        return { outcome: 'busy', eventId, attempts };
      }
      const email = await this.ladderEmailStep({
        eventId,
        userId: input.userId,
        type: input.type,
        rendered,
      });
      attempts.push(email.attempt);
      if (input.afterSend !== undefined) await input.afterSend(email.attempt, [...attempts]);
      if (email.verdict === 'delivered') return { outcome: 'email', eventId, attempts };
    }

    return { outcome: 'banner', eventId, attempts };
  }

  /** Step 1 of the ladder. Never throws. */
  private async ladderBotStep(input: {
    readonly eventId: string;
    readonly user: { readonly telegramId: bigint | null; readonly isBotBlocked: boolean };
    readonly html: string;
    readonly buttons: ReadonlyArray<NotifyButton> | undefined;
    readonly bannerUrl: string | undefined;
  }): Promise<LadderStep> {
    const { telegramId, isBotBlocked } = input.user;
    if (telegramId === null || telegramId <= 0n) return ladderUnavailable('bot', 'no_telegram');
    if (isBotBlocked) return ladderUnavailable('bot', 'bot_blocked');
    if (this.botNotifier.isEnabled !== true) return ladderUnavailable('bot', 'relay_off');
    let outcome: NotifyDeliveryResult;
    try {
      const answered = await withLadderDeadline(
        this.botNotifier.notifyUser({
          eventId: input.eventId,
          telegramId: telegramId.toString(),
          text: input.html,
          parseMode: 'HTML',
          buttons: input.buttons,
          bannerUrl: input.bannerUrl,
        }),
        LADDER_BOT_DEADLINE_MS,
      );
      outcome = answered ?? {
        status: 'timeout',
        messageId: null,
        httpStatus: null,
        detail: `no answer within ${LADDER_BOT_DEADLINE_MS}ms`,
      };
    } catch (err: unknown) {
      outcome = {
        status: 'failed',
        messageId: null,
        httpStatus: null,
        detail: err instanceof Error ? err.message : String(err),
      };
    }
    const attempt: LadderAttempt = {
      channel: 'bot',
      result: outcome.status,
      at: new Date().toISOString(),
      ...(outcome.detail === null ? {} : { detail: clipLadderDetail(outcome.detail) }),
    };
    if (outcome.status === 'confirmed') return { verdict: 'delivered', attempt };
    // The link, not the person — the same line broadcast delivery draws.
    if (isRetryableRelayOutcome(outcome)) return { verdict: 'retry', attempt };
    return { verdict: 'next', attempt };
  }

  /** Step 2 of the ladder. Never throws. */
  private async ladderPushStep(input: {
    readonly eventId: string;
    readonly userId: string;
    readonly type: string;
    readonly payload: Record<string, unknown>;
    readonly rendered: { readonly title: string; readonly body: string };
  }): Promise<LadderStep> {
    try {
      const badgeCount = await this.countUnread(input.userId);
      const result = await this.webPushService.sendToUser({
        userId: input.userId,
        title: input.rendered.title,
        body: stripHtml(input.rendered.body),
        url: resolveNotificationPushUrl(input.type, input.payload),
        tag: pushTagForNotification(input.type, input.eventId),
        ...(pushTypeForNotification(input.type) === undefined
          ? {}
          : { type: pushTypeForNotification(input.type) as string }),
        ...(pushTtlForType(input.type) === undefined
          ? {}
          : { ttlSeconds: pushTtlForType(input.type) as number }),
        ...(badgeCount === undefined ? {} : { badgeCount }),
      });
      if (result.disabled) return ladderUnavailable('push', 'not_configured');
      if (result.attempted === 0) return ladderUnavailable('push', 'no_subscription');
      const counted = `${result.delivered}/${result.attempted}`;
      return result.delivered > 0
        ? {
            verdict: 'delivered',
            attempt: { channel: 'push', result: 'delivered', at: new Date().toISOString(), detail: counted },
          }
        : {
            verdict: 'next',
            attempt: { channel: 'push', result: 'failed', at: new Date().toISOString(), detail: counted },
          };
    } catch (err: unknown) {
      return {
        verdict: 'next',
        attempt: {
          channel: 'push',
          result: 'failed',
          at: new Date().toISOString(),
          detail: clipLadderDetail(err instanceof Error ? err.message : String(err)),
        },
      };
    }
  }

  /** Step 3 of the ladder. Never throws. */
  private async ladderEmailStep(input: {
    readonly eventId: string;
    readonly userId: string;
    readonly type: string;
    readonly rendered: { readonly title: string; readonly body: string; readonly html: string };
  }): Promise<LadderStep> {
    if (this.emailDelivery === undefined) return ladderUnavailable('email', 'no_mailer');
    if (!isSubscriberMailableType(input.type)) return ladderUnavailable('email', 'not_mailable');
    try {
      const config = await this.emailDelivery.getSmtpSettings();
      if (!config.enabled) return ladderUnavailable('email', 'smtp_off');
      if (!config.notifyUsers) return ladderUnavailable('email', 'notify_users_off');
      const account = await this.prismaService.webAccount.findFirst({
        where: { userId: input.userId, emailVerifiedAt: { not: null }, email: { not: null } },
        select: { email: true },
      });
      const to = account?.email ?? null;
      if (to === null) return ladderUnavailable('email', 'no_verified_email');
      await this.emailDelivery.send({
        to,
        subject: input.rendered.title,
        templateType: input.type,
        variables: {},
        rawHtml: renderNotificationEmailHtml(input.rendered.html),
        text: renderBroadcastEmailText(null, input.rendered.body),
        // `notify:` + a cuid: BullMQ's queue id is `email:notify:<eventId>`,
        // three parts — the one shape it accepts with a colon in it.
        dedupeKey: `notify:${input.eventId}`,
      });
      return {
        verdict: 'delivered',
        attempt: { channel: 'email', result: 'queued', at: new Date().toISOString() },
      };
    } catch (err: unknown) {
      return {
        verdict: 'next',
        attempt: {
          channel: 'email',
          result: 'failed',
          at: new Date().toISOString(),
          detail: clipLadderDetail(err instanceof Error ? err.message : String(err)),
        },
      };
    }
  }

  private async deliverOperatorTelegram(
    eventId: string,
    userId: string,
    text: string,
  ): Promise<ChannelOutcome> {
    const user = await this.prismaService.user.findUnique({
      where: { id: userId },
      select: { telegramId: true },
    });
    if (user === null || user.telegramId === null) {
      return {
        channel: 'telegram',
        status: 'unavailable',
        reason: 'noTelegramId',
        delivered: null,
        attempted: null,
      };
    }
    try {
      // `enqueue` returns false when the relay is not configured or Redis was
      // unreachable AND the one direct attempt did not land. Both are "the
      // operator's message did not go out", which is exactly what must not be
      // rendered as success.
      const queued = await this.relayQueue.enqueue('reiwa.user.notify', {
        eventId,
        telegramId: user.telegramId.toString(),
        text,
        parseMode: 'HTML',
        // Never read by the cabinet (its schema drops unknown keys); it is what
        // tells this refusal apart from another template's in the alert.
        notificationType: 'ADMIN_MESSAGE',
      });
      return queued
        ? {
            channel: 'telegram',
            status: 'delivered',
            reason: null,
            delivered: null,
            attempted: null,
          }
        : {
            channel: 'telegram',
            status: 'failed',
            reason: 'relayUnavailable',
            delivered: null,
            attempted: null,
          };
    } catch (err: unknown) {
      this.logger.warn(
        `Operator Telegram send failed for ${userId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return {
        channel: 'telegram',
        status: 'failed',
        reason: 'error',
        delivered: null,
        attempted: null,
      };
    }
  }

  /**
   * How many notifications this subscriber has not read, for the icon badge.
   *
   * Never throws: the badge is a decoration on a push, and a push that arrives
   * without a number is strictly better than a push that does not arrive
   * because counting failed. `undefined` tells the sender to omit the field,
   * and an older cabinet omits it anyway.
   */
  private async countUnread(userId: string): Promise<number | undefined> {
    try {
      return await this.prismaService.userNotificationEvent.count({
        where: { userId, readAt: null },
      });
    } catch (err) {
      this.logger.warn(`Could not count unread for badge: ${(err as Error).message}`);
      return undefined;
    }
  }

  private async deliverOperatorWebPush(
    eventId: string,
    userId: string,
    text: string,
  ): Promise<ChannelOutcome> {
    try {
      // The badge total travels on THIS push too. Without it the operator's
      // own message moved the bell and left the home-screen icon behind, so the
      // icon read one short until some unrelated notification happened along
      // and jumped it by two — the one place where the icon and the bell
      // disagreed and the bell was right.
      const badgeCount = await this.countUnread(userId);
      const result = await this.webPushService.sendToUser({
        userId,
        // EMPTY ON PURPOSE — this is how the operator's brand reaches the
        // notification. `WebPushService.sendToUser` fills an empty title with
        // `brandingSettings.brandName`, the same value that names the installed
        // app; it is the only side that reads settings, and the service worker
        // cannot read them at all. This line used to say `'Reiwa'`, which is
        // the stock fallback, and a non-empty title WINS over the brand — so
        // every operator message arrived headed `Reiwa` no matter what the
        // install was called. Reported from production 2026-09-21 with a
        // screenshot from a cabinet branded «Winger VPN».
        title: '',
        body: stripHtml(text),
        url: resolveNotificationPushUrl('ADMIN_MESSAGE'),
        // A person wrote to this person, and a second message is a second
        // message — never a correction of the first. `ADMIN_MESSAGE` is not in
        // `PUSH_TAG_FAMILY_BY_TYPE`, so this takes the per-notification
        // default and two operator messages stay two banners. The row id is
        // written before any channel runs, so it is here to be used.
        tag: pushTagForNotification('ADMIN_MESSAGE', eventId),
        ...(badgeCount === undefined ? {} : { badgeCount }),
      });
      if (result.disabled) {
        return {
          channel: 'webpush',
          status: 'unavailable',
          reason: 'pushNotConfigured',
          delivered: 0,
          attempted: 0,
        };
      }
      if (result.attempted === 0) {
        return {
          channel: 'webpush',
          status: 'unavailable',
          reason: 'noSubscription',
          delivered: 0,
          attempted: 0,
        };
      }
      // Partial success is success for the operator's purpose: the user has the
      // message on at least one of their browsers. Zero out of N is a failure
      // no matter how many endpoints were tried.
      return {
        channel: 'webpush',
        status: result.delivered > 0 ? 'delivered' : 'failed',
        reason: result.delivered > 0 ? null : 'pushRejected',
        delivered: result.delivered,
        attempted: result.attempted,
      };
    } catch (err: unknown) {
      this.logger.warn(
        `Operator web-push send failed for ${userId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return {
        channel: 'webpush',
        status: 'failed',
        reason: 'error',
        delivered: null,
        attempted: null,
      };
    }
  }

  private async fanout(input: {
    eventId: string;
    userId: string;
    type: string;
    payload: unknown;
    preRenderedText?: string;
    buttons?: ReadonlyArray<NotifyButton>;
    skipTelegram?: boolean;
  }): Promise<void> {
    try {
      // Operator opt-out gate. `preRenderedText` callers (explicit
      // admin "send message to user" actions) bypass the toggle —
      // they're a deliberate one-off, not an automated notification
      // kind the operator would have toggled off. Automated kinds
      // (subscription expiry, referral, partner) honour the
      // `userNotifications` toggle map saved from the admin panel.
      if (input.preRenderedText === undefined) {
        const userToggles = await this.readUserNotificationToggles();
        if (!isNotificationDeliveryEnabled(userToggles, input.type)) {
          // Suppressed by operator — the cabinet-feed row already
          // exists (created in `create()`), so the user still sees it
          // in-app; we just skip the push channels.
          return;
        }
      }

      const user = await this.prismaService.user.findUnique({
        where: { id: input.userId },
        select: {
          telegramId: true,
          isBotBlocked: true,
          name: true,
          // Only for the operator mirror's "who was this for" block.
          username: true,
          language: true,
          notificationPrefs: true,
        },
      });
      if (user === null) return;

      // The SUBSCRIBER's own opt-out, read here rather than at create time so
      // it cannot suppress the feed row. Same shape as the operator gate
      // above and the same reason: the switch says "stop pushing this at me",
      // not "hide it from me" — somebody who opens the app should still find
      // out their subscription ended.
      //
      // `preRenderedText` sends skip it for the reason they skip the operator
      // gate: they are a person writing to this person, and the closed list
      // in `SUBSCRIBER_MUTABLE_NOTIFICATION_TYPES` excludes them anyway.
      if (
        input.preRenderedText === undefined &&
        !isSubscriberNotificationEnabled(user.notificationPrefs, input.type)
      ) {
        return;
      }

      // Render the message once for both channels — keeps Telegram and
      // browser pushes in lockstep. `null` when no active template
      // matches the (canonical) type; preRenderedText short-circuits
      // template lookup for explicit operator sends.
      const locale = coerceNotificationLocale(user.language as string | null | undefined);
      const template =
        input.preRenderedText !== undefined ? null : await this.fetchTemplate(input.type);
      // THE BRAND, NOT THE STOCK NAME. A `preRenderedText` send carries its
      // own words and no template, so this title is invented here — and it
      // was invented as the literal `Reiwa`, which is the fallback for an
      // install that configured nothing. An operator whose cabinet is called
      // «Winger VPN» wrote to a customer, and the customer was told `Reiwa`
      // had written. Read from the one place that knows
      // (`brandingSettings.brandName` — the same value that names the
      // installed app), and only for the branch that needs it.
      //
      // WHERE THIS TITLE GOES, precisely: the push banner, and today nothing
      // else. Both other readers of `rendered.title` — the e-mail subject
      // (`deliverEmail`) and the cabinet feed row (`persistRenderedCopy`) —
      // are gated on `template !== null`, which a `preRenderedText` send
      // never has. Naming a real brand rather than passing an empty string is
      // still the right shape: the next reader of this field gets a title
      // instead of a blank.
      const rendered =
        input.preRenderedText !== undefined
          ? {
              title: await this.webPushService.resolveBrandName(),
              body: input.preRenderedText,
              html: input.preRenderedText,
            }
          : template === null || !template.isActive
            ? null
            : await this.renderFromTemplate(template, input.payload, user.name, locale);

      // Resolve operator-managed buttons from the same template (single
      // lookup — Phase 1 of the bot-studio-redesign moved expiry / referral
      // / partner button declarations from per-emitter constants into
      // NotificationTemplate.buttons). Caller-supplied `input.buttons`
      // still wins for ad-hoc sends.
      const buttons =
        input.buttons !== undefined
          ? input.buttons
          : template === null
            ? undefined
            : (() => {
                const resolved = linkButtonsToSubscription(
                  withoutPartTopUpWhenNothingToBuy(
                    offerTrafficTopUpForLifetime(
                      resolveTemplateButtons({ buttons: (template as { buttons?: unknown }).buttons ?? null }, locale),
                      input.type,
                      input.payload,
                      locale,
                    ),
                    input.type,
                    input.payload,
                  ),
                  input.payload,
                );
                return resolved.length > 0 ? resolved : undefined;
              })();

      // ── The rendered copy goes back INTO the feed row ──────────────────
      //
      // The row is written first, so the cabinet shows it at once; the
      // template is rendered HERE, for Telegram and web-push. Nothing ever
      // carried the result back, so a feed row held whatever bare identifiers
      // its emitter happened to pass — and eight types pass none at all.
      // "Трафик исчерпан", "начислен кэшбэк" and "партнёру выплачено" all
      // opened as «Текст уведомления недоступен».
      //
      // Only a TEMPLATE render is persisted. The `preRenderedText` callers
      // (support replies, hints, operator messages) already put real copy in
      // the payload, and their `body` is Telegram HTML — writing that into a
      // field the feed prints would trade a blank card for one full of tags.
      if (rendered !== null && template !== null && !cabinetLocalizesItself(input.type)) {
        await this.persistRenderedCopy(input.eventId, input.payload, rendered);
      }

      // Telegram bot fanout — only for users who haven't blocked us and whose
      // telegramId is a real positive Telegram id. A non-positive value (dirty
      // import / negative chat id) would be rejected by the bot's /notify with
      // a 400, so skip Telegram here — the cabinet feed + web-push below still
      // deliver.
      if (
        user.telegramId !== null &&
        user.telegramId > 0n &&
        !user.isBotBlocked &&
        rendered !== null &&
        input.skipTelegram !== true
      ) {
        // Durable: the fanout drops whatever comes back, so before the queue a
        // 4s timeout on a busy cabinet meant a subscriber silently never heard
        // about their expiring subscription. Retries are safe here — the bot
        // dedups on this same `eventId`.
        await this.relayQueue.enqueue('reiwa.user.notify', {
          eventId: input.eventId,
          telegramId: user.telegramId.toString(),
          text: rendered.html,
          parseMode: 'HTML',
          // The template, for the undelivered alert's signature: two templates
          // Telegram refuses in the same words are two things to fix. The
          // cabinet's schema drops the key; the bot never sees it.
          notificationType: input.type,
          buttons,
          bannerUrl:
            template !== null &&
            typeof template.bannerUrl === 'string' &&
            template.bannerUrl.trim().length > 0
              ? template.bannerUrl.trim()
              : undefined,
        });
      }

      // Web-push fanout — independent of Telegram; covers browser-only
      // users and gives Telegram-linked users a second channel for when
      // they're at their desktop.
      if (rendered !== null) {
        const badgeCount = await this.countUnread(input.userId);
        await this.webPushService.sendToUser({
          userId: input.userId,
          title: rendered.title,
          // Browsers render the body as plain text inside the OS
          // Notification surface, so send the stripped form.
          body: stripHtml(rendered.body),
          // Deep-link the SW click to the page that lets the user act on
          // the notification (renewal / referrals / feed), mirroring the
          // cabinet's `resolveNotificationTarget` so PWA pushes and the
          // in-app bell agree on destinations.
          url: resolveNotificationPushUrl(input.type, input.payload),
          // WHICH notification this is. The url above is a destination and
          // many types share one, so without this the cabinet had to guess a
          // collapse key from the url and the words — and a queued weekend of
          // pushes arrived as a single banner. See `PUSH_TAG_FAMILY_BY_TYPE`
          // for what is allowed to replace what, and why the default is one
          // banner per notification rather than one per type.
          tag: pushTagForNotification(input.type, input.eventId),
          ...(pushTypeForNotification(input.type) === undefined
            ? {}
            : { type: pushTypeForNotification(input.type) as string }),
          // A DEADLINE THAT MAY NOT OUTLIVE ITSELF. Most notifications
          // take the day-long default; see `PUSH_TTL_BY_TYPE` for the two
          // that must not.
          ...(pushTtlForType(input.type) === undefined
            ? {}
            : { ttlSeconds: pushTtlForType(input.type) as number }),
          // The number for the home-screen icon, counted HERE because this is
          // the only side that knows it. The service worker cannot: it sees one
          // push, not an inbox, and anything it counted for itself would drift
          // the moment the subscriber read something on another device.
          //
          // Counted AFTER the row above was written, so it includes the
          // notification this push is announcing. Best-effort: a failed count
          // sends the push without a badge rather than not sending the push.
          ...(badgeCount === undefined ? {} : { badgeCount }),
        });
      }

      // LAST of the channels, deliberately: where no mail queue is
      // configured the sender falls through to a live SMTP handshake with
      // no timeout of its own, and in front of the Telegram and push legs
      // that puts one slow mail server between a subscriber and the
      // notification they actually look at.
      // ── Email, when the operator asked for it ──────────────────────────
      //
      // Gated on THREE things, and each one is a promise to somebody:
      //
      //  * `notifyUsers` — the operator's own switch, off by default. Most
      //    addresses on file were given for signing in; their owners never
      //    asked to hear from the product in their inbox.
      //  * a TEMPLATE render — never a `preRenderedText` send. Broadcasts have
      //    an email leg of their own and would otherwise arrive twice; support
      //    replies are answered by the support mailer; an operator's one-off
      //    message is a Telegram/push action.
      //  * a VERIFIED address. An unverified one belongs to whoever typed it,
      //    which is not necessarily the customer.
      //
      // The subscriber's own switch is already honoured: it returns above,
      // before any channel runs.
      if (rendered !== null && template !== null) {
        await this.deliverEmail(input.userId, input.type, rendered, input.eventId, locale);
      }

      // Operator mirror — when the operator enabled "mirror user
      // notifications" in Telegram delivery settings, post a copy of
      // this notification into the operator chat (routed to the USER
      // topic when configured). Variant A: one Telegram delivery
      // surface instead of a separate broadcast-channels table.
      //
      // NEVER for a `skipTelegram` send. The broadcast pipeline is the one
      // caller that sets it, and it calls `create()` once PER RECIPIENT — so
      // the mirror posted one identical copy of the broadcast into the USER
      // topic for every subscriber it reached, and a media-only broadcast,
      // whose text is `' '`, posted that many blank cards. A broadcast already
      // has its operator-facing copy: the channel post. And the flag's own
      // words are "the Telegram legs of this notification are handled
      // elsewhere"; the mirror is a Telegram leg.
      if (rendered !== null && input.skipTelegram !== true) {
        await this.mirrorToOperatorChat(input.eventId, rendered.html, input.userId, input.type, {
          name: user.name,
          username: user.username,
          telegramId: user.telegramId,
        });
      }
    } catch (err: unknown) {
      this.logger.warn(
        `User notification fanout failed for ${input.userId}/${input.type}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * Mirror a rendered user notification into the operator's Telegram
   * delivery chat when `mirrorUserNotifications` is enabled. Reads the
   * same `systemNotifications.telegram` config the system-events
   * firehose uses, routing the copy to the `USER` topic (or the
   * default topic / general chat). Fire-and-forget — never throws.
   *
   * The copy NAMES ITS RECIPIENT. Every mirror lands in the same topic, and
   * the notification text is written to the subscriber ("your subscription
   * ends tomorrow"), so without a name the topic was a column of identical
   * cards addressed to nobody an operator could find. `recipient` is the row
   * the caller already read; without one it is read here, and only once the
   * mirror is known to be wanted.
   */
  private async mirrorToOperatorChat(
    eventId: string,
    html: string,
    userId: string,
    /** The notification's type — the template the copy is of; see the alert signature. */
    notificationType: string,
    recipient?: MirrorRecipient,
  ): Promise<void> {
    // A card with no words in it is not a copy of anything. The Telegram leg
    // that sends such a text is not this one's to second-guess, but an
    // operator topic has no use for it.
    if (stripHtml(html).trim().length === 0) return;
    const config = await this.readTelegramDeliveryConfig();
    if (!config.enabled || !config.mirror || config.chatId === null) return;
    const topicThreadId =
      config.topics[USER_NOTIFICATION_CATEGORY] ?? config.defaultTopicId ?? undefined;
    const card = composeMirrorCard(
      html,
      formatMirrorRecipient(userId, recipient ?? (await this.readMirrorRecipient(userId))),
    );
    // This copy is for the OPERATOR, so the panel sends it itself when it can.
    // The subscriber's own delivery, a few lines above, still goes through the
    // bot and must: the bot owns the per-recipient state (`isBotBlocked`) and
    // the knowledge of who has started it. Same event, two audiences, two
    // roads — which is the whole shape of this change.
    if (this.telegramDirectQueue !== undefined && config.botToken !== null) {
      await this.telegramDirectQueue.enqueue(
        {
          kind: 'message',
          chatId: config.chatId,
          topicId: topicThreadId ?? null,
          text: card,
          parseMode: 'HTML',
          sourceEventType: 'user_notification.operator_mirror',
          notificationType,
        },
        `${eventId}:operator-mirror`,
      );
      return;
    }
    await this.relayQueue.enqueue('reiwa.channel.broadcast', {
      // Suffix so the bot's idempotency LRU treats the operator-mirror
      // copy as distinct from the per-user delivery of the same event.
      eventId: `${eventId}:operator-mirror`,
      chatId: config.chatId,
      topicThreadId: topicThreadId ?? undefined,
      text: card,
      parseMode: 'HTML',
      // For the undelivered alert only; the cabinet drops the keys.
      sourceEventType: 'user_notification.operator_mirror',
      notificationType,
    });
  }

  /**
   * The recipient row for a mirror whose caller did not have it in hand.
   * `null` on a miss or a failed read: the card then names the Reiwa id alone,
   * which still finds the user, rather than not going out.
   */
  private async readMirrorRecipient(userId: string): Promise<MirrorRecipient | null> {
    try {
      return await this.prismaService.user.findUnique({
        where: { id: userId },
        select: { name: true, username: true, telegramId: true },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Could not read the recipient for the operator mirror of ${userId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return null;
    }
  }

  /**
   * Admin-facing recent user-notification events feed — powers the
   * "Пользовательские события" tab of the Events page. Cursor-paginated
   * (createdAt+id desc). Joins the owning user's telegramId + name for
   * display. Read-only; never mutates.
   */
  public async listRecentEvents(input: {
    readonly limit?: number;
    readonly cursor?: string;
  }): Promise<{
    readonly items: ReadonlyArray<{
      readonly id: string;
      readonly type: string;
      readonly userId: string;
      readonly telegramId: string | null;
      readonly userName: string | null;
      readonly payload: Record<string, unknown>;
      readonly readAt: string | null;
      readonly createdAt: string;
    }>;
    readonly nextCursor: string | null;
  }> {
    const limit = Math.min(Math.max(input.limit ?? 50, 1), 100);
    let seek: Prisma.UserNotificationEventWhereInput = {};
    if (input.cursor !== undefined && input.cursor.length > 0) {
      const last = await this.prismaService.userNotificationEvent.findUnique({
        where: { id: input.cursor },
        select: { id: true, createdAt: true },
      });
      if (last !== null) {
        seek = {
          OR: [
            { createdAt: { lt: last.createdAt } },
            { createdAt: last.createdAt, id: { lt: last.id } },
          ],
        };
      }
    }
    const rows = await this.prismaService.userNotificationEvent.findMany({
      where: seek,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      include: { user: { select: { telegramId: true, name: true } } },
    });
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    return {
      items: page.map((e) => ({
        id: e.id,
        type: e.type,
        userId: e.userId,
        telegramId: e.user.telegramId !== null ? e.user.telegramId.toString() : null,
        userName: e.user.name,
        payload:
          e.payload !== null && typeof e.payload === 'object' && !Array.isArray(e.payload)
            ? (e.payload as Record<string, unknown>)
            : {},
        readAt: e.readAt?.toISOString() ?? null,
        createdAt: e.createdAt.toISOString(),
      })),
      nextCursor: hasMore ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  /**
   * Read the operator's `userNotifications` opt-out map from the
   * singleton `Settings` row. Empty object on any miss / parse failure
   * so the opt-out default (everything enabled) holds — a missing
   * settings row must never silently suppress every notification.
   */
  private async readUserNotificationToggles(): Promise<Record<string, unknown>> {
    try {
      const settings = await this.prismaService.settings.findUnique({
        where: { id: 1 },
        select: { userNotifications: true },
      });
      const raw = settings?.userNotifications;
      if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
        return raw as Record<string, unknown>;
      }
      return {};
    } catch (err: unknown) {
      this.logger.warn(
        `Failed to read userNotifications toggles, defaulting to all-enabled: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return {};
    }
  }

  /**
   * Read the Telegram delivery config (`systemNotifications.telegram`)
   * from the singleton `Settings` row. Mirrors the shape
   * `SettingsService.getTelegramDeliveryConfig` returns but read
   * directly via Prisma to avoid a cross-module dependency on
   * SettingsModule (which would create an import cycle through
   * AuthModule). Returns delivery-disabled defaults on any miss.
   */
  private async readTelegramDeliveryConfig(): Promise<{
    enabled: boolean;
    mirror: boolean;
    chatId: string | null;
    defaultTopicId: number | null;
    topics: Record<string, number | null>;
    /** Panel-managed token, decrypted. Non-null means "send this ourselves". */
    botToken: string | null;
  }> {
    try {
      const settings = await this.prismaService.settings.findUnique({
        where: { id: 1 },
        select: { systemNotifications: true },
      });
      const sysRaw = settings?.systemNotifications;
      const sys =
        sysRaw !== null && typeof sysRaw === 'object' && !Array.isArray(sysRaw)
          ? (sysRaw as Record<string, unknown>)
          : {};
      const tgRaw = sys.telegram;
      const tg =
        tgRaw !== null && typeof tgRaw === 'object' && !Array.isArray(tgRaw)
          ? (tgRaw as Record<string, unknown>)
          : {};
      const topicsRaw = tg.topics;
      const topicsObj =
        topicsRaw !== null && typeof topicsRaw === 'object' && !Array.isArray(topicsRaw)
          ? (topicsRaw as Record<string, unknown>)
          : {};
      const topics: Record<string, number | null> = {};
      for (const [key, value] of Object.entries(topicsObj)) {
        topics[key.toUpperCase()] = typeof value === 'number' ? value : null;
      }
      return {
        enabled: tg.enabled === true,
        mirror: tg.mirrorUserNotifications === true,
        chatId: typeof tg.chatId === 'string' && tg.chatId.length > 0 ? tg.chatId : null,
        defaultTopicId: typeof tg.topicId === 'number' ? tg.topicId : null,
        topics,
        botToken:
          readAdminBotToken(sysRaw, this.applicationConfiguration?.cryptKey) ?? readEnvBotToken(),
      };
    } catch (err: unknown) {
      this.logger.warn(
        `Failed to read Telegram delivery config, skipping operator mirror: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return {
        enabled: false,
        mirror: false,
        chatId: null,
        defaultTopicId: null,
        topics: {},
        botToken: null,
      };
    }
  }

  /**
   * Resolve the template for `type` (via its canonical toggle key so
   * legacy aliases like `subscription_expiring_3d` still hit the
   * `expires_in_3_days` template) and substitute `{{placeholder}}`
   * tokens with values from the event payload + the user's `name`.
   *
   * Returns `{ title, body, html }`:
   *   - `title` — the rendered template title (web-push headline)
   *   - `body`  — the rendered template body
   *   - `html`  — `<b>title</b>\n\nbody`, ready for Telegram HTML mode
   *
   * `null` when no active template matches — the caller skips all push
   * channels (the cabinet feed row still exists).
   */
  /**
   * Look up the template row matching `type` — first by canonical key
   * (so `subscription_expiring_3d` hits `expires_in_3_days`), then by
   * the raw type as a fallback. `null` when no row matches.
   */
  private async fetchTemplate(type: string): Promise<{
    readonly title: string;
    readonly body: string;
    readonly titleEn: string | null;
    readonly bodyEn: string | null;
    readonly buttons?: unknown;
    readonly bannerUrl?: string | null;
    readonly isActive: boolean;
  } | null> {
    const canonicalType = resolveToggleKey(type);
    const template =
      (await this.templatesService.getByType(canonicalType)) ??
      (await this.templatesService.getByType(type));
    if (template === null) return null;
    return template as never;
  }

  /**
   * Render `(title, body, html)` from an already-fetched template row +
   * locale + the user's payload. Pure substitution; the template lookup
   * happened upstream so we don't pay for it twice when the caller also
   * needs the row to resolve buttons.
   */
  /**
   * Merge the rendered title/body into the stored payload so the cabinet feed
   * has something to print.
   *
   * MERGED, never overwritten: an emitter that already wrote real copy knows
   * more about its own message than a re-render does, and `support_reply`
   * deliberately stores a subject-bearing body this would flatten.
   *
   * Best-effort, like everything else in the fanout: the row already exists
   * and the push channels already have the text. A failure here costs the
   * feed's wording, never the notification.
   */
  /**
   * The subscriber-notification email leg.
   *
   * Best-effort like every other channel here: a mail failure must not take
   * down the Telegram send that already happened, or the feed row that
   * already exists.
   *
   * `dedupeKey` is the notification's own id, so a retry of this fanout — or
   * two workers racing the same event — collapses into one letter rather than
   * two. The same idempotency the bot relay gets from `eventId`.
   */
  private async deliverEmail(
    userId: string,
    type: string,
    rendered: { readonly title: string; readonly body: string; readonly html: string },
    eventId: string,
    /** The language the letter is written in: the branded layout's `lang`. */
    locale?: NotificationLocale,
  ): Promise<void> {
    try {
      if (this.emailDelivery === undefined) return;
      // Before the settings read, not after: this rejects most types, and an
      // install that never mails should not pay a `Settings` query per
      // notification to find that out.
      if (!isSubscriberMailableType(type)) return;
      const config = await this.emailDelivery.getSmtpSettings();
      if (!config.enabled || !config.notifyUsers) return;

      const account = await this.prismaService.webAccount.findFirst({
        where: { userId, emailVerifiedAt: { not: null }, email: { not: null } },
        select: { email: true },
      });
      const to = account?.email ?? null;
      if (to === null) return;

      await this.emailDelivery.send({
        to,
        subject: rendered.title,
        templateType: type,
        variables: {},
        // Telegram HTML separates its lines with `\n`, which an inbox collapses
        // into a space — see `renderNotificationEmailHtml`.
        rawHtml: renderNotificationEmailHtml(rendered.html),
        // The body is a template render, and 28 of the catalogue's bodies carry
        // `<b>` — so the plain-text alternative was shipping raw tags to the
        // one reader whose client refused the HTML part.
        text: renderBroadcastEmailText(null, rendered.body),
        dedupeKey: `notify:${eventId}`,
        // An English letter in the branded layout says so (`<html lang>`).
        ...(locale === undefined ? {} : { locale }),
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Email fanout failed for notification ${eventId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private async persistRenderedCopy(
    eventId: string,
    payload: unknown,
    rendered: { readonly title: string; readonly body: string },
  ): Promise<void> {
    const current =
      payload !== null && typeof payload === 'object' && !Array.isArray(payload)
        ? (payload as Record<string, unknown>)
        : {};
    const hasTitle = typeof current['title'] === 'string' && current['title'].length > 0;
    const hasText = typeof current['text'] === 'string' && current['text'].length > 0;
    if (hasTitle && hasText) return;
    try {
      await this.prismaService.userNotificationEvent.update({
        where: { id: eventId },
        data: {
          payload: {
            ...current,
            title: hasTitle ? current['title'] : rendered.title,
            text: hasText ? current['text'] : rendered.body,
          } as Prisma.InputJsonObject,
        },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Could not store rendered copy on notification ${eventId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  // ── TEMPLATE PREVIEW AND «ОТПРАВИТЬ СЕБЕ» (D2) ────────────────────────────
  // Types: `TemplatePreviewDraft`, `TemplatePreviewResult` at the end of the file.

  /**
   * One template rendered with sample values, through the renderer delivery
   * uses — the Telegram HTML, the plain copy the cabinet feed shows, and the
   * buttons as the bot would draw them. `draft` lets the editor preview text
   * it has not saved yet; absent fields fall back to the stored template.
   */
  public async previewTemplate(
    templateId: string,
    locale: NotificationLocale,
    draft: TemplatePreviewDraft = {},
  ): Promise<TemplatePreviewResult> {
    const stored = await this.prismaService.notificationTemplate.findUnique({ where: { id: templateId } });
    if (stored === null) throw new NotFoundException('Template not found');
    const template = {
      title: draft.title ?? stored.title,
      body: draft.body ?? stored.body,
      titleEn: draft.titleEn !== undefined ? draft.titleEn : stored.titleEn,
      bodyEn: draft.bodyEn !== undefined ? draft.bodyEn : stored.bodyEn,
    };
    const payload = buildTemplateSamplePayload(
      [template.title, template.body, template.titleEn, template.bodyEn],
      locale, new Date(), stored.type,
    );
    const rendered = await this.renderFromTemplate(template, payload, sampleUserName(locale), locale);
    return {
      type: stored.type,
      locale,
      title: rendered.title,
      body: rendered.body,
      html: rendered.html,
      buttons: resolveTemplateButtons({ buttons: stored.buttons ?? null }, locale),
    };
  }

  /**
   * «Отправить себе»: the preview, delivered as a real Telegram message.
   *
   * The broadcast test send's two routes, unchanged: an explicit Telegram id
   * goes through `notifyUser` to that chat, and no id goes to the bot
   * developer through `reiwa.dev.notify`. The panel keeps no Telegram id for
   * an admin, so "yourself" is the id the operator gives. `ok` is what the
   * relay proved, exactly like the broadcast test: a confirmed message id for
   * a chat, `isRelayDelivered` for the developer relay.
   */
  public async sendTemplateTest(
    templateId: string,
    input: { readonly telegramId?: string; readonly locale: NotificationLocale; readonly draft?: TemplatePreviewDraft },
  ): Promise<{ readonly ok: boolean; readonly reason?: string; readonly addressed: boolean }> {
    const preview = await this.previewTemplate(templateId, input.locale, input.draft ?? {});
    const telegramId = input.telegramId?.trim() ?? '';
    if (!this.botNotifier.isEnabled) return { ok: false, reason: 'relay-disabled', addressed: telegramId.length > 0 };
    if (telegramId.length > 0) {
      const outcome = await this.botNotifier.notifyUser({
        // A fresh id per press: the bot deduplicates by event id, and a second
        // test of an edited template must not be swallowed as a repeat.
        eventId: `template-test:${templateId}:${telegramId}:${Date.now()}`,
        telegramId,
        text: preview.html,
        parseMode: 'HTML',
        ...(preview.buttons.length > 0 ? { buttons: preview.buttons } : {}),
      });
      return outcome.status === 'confirmed'
        ? { ok: true, addressed: true }
        : { ok: false, reason: `relay-${outcome.status}`, addressed: true };
    }
    const outcome = await this.botNotifier.deliverRelayEvent('reiwa.dev.notify', {
      text: preview.html,
      parseMode: 'HTML',
      preview: true,
      ...(preview.buttons.length > 0 ? { buttons: preview.buttons } : {}),
    });
    return isRelayDelivered('reiwa.dev.notify', outcome)
      ? { ok: true, addressed: false }
      : { ok: false, reason: `relay-${outcome.status}`, addressed: false };
  }

  private async renderFromTemplate(
    template: {
      readonly title: string;
      readonly body: string;
      readonly titleEn: string | null;
      readonly bodyEn: string | null;
    },
    payload: unknown,
    userName: string | null,
    locale: NotificationLocale,
  ): Promise<{ title: string; body: string; html: string }> {
    const branding = await this.resolveBranding();
    const projectName = branding.projectName;
    const payloadRecord =
      payload !== null && typeof payload === 'object' && !Array.isArray(payload)
        ? (payload as Record<string, unknown>)
        : {};
    const ctx: Record<string, unknown> = {
      ...payloadRecord,
      // Subscription facts derived HERE rather than stored in the payload,
      // because every one of them is locale-dependent — "Безлимит" and
      // "Unlimited", "28 августа" and "28 August" — and the locale is not
      // known when a notification is created. Formatting at emit time would
      // freeze one language into the row and send Russian to an
      // English-speaking customer.
      //
      // Spread AFTER the payload so a caller that already computed a display
      // string keeps it; spread from raw numbers so nothing here can be
      // mistaken for a fact the emitter asserted.
      ...buildSubscriptionFacts(
        {
          expiresAt: readOptionalString(payloadRecord['expiresAt']),
          trafficLimitGb: readOptionalNumber(payloadRecord['trafficLimitGb']),
          trafficUsedGb: readOptionalNumber(payloadRecord['trafficUsedGb']),
          deviceLimit: readOptionalNumber(payloadRecord['deviceLimit']),
          devicesUsed: readOptionalNumber(payloadRecord['devicesUsed']),
          timezone: branding.timezone,
        },
        locale === 'en' ? 'en' : 'ru',
      ),
      // A notice about the second part of a subscription of two parts: that
      // part's traffic line, `{{partTraffic}}` and its parts, from the part's
      // own numbers; nothing for any other payload.
      ...buildPartTrafficFacts(
        {
          trafficLimitGb: readOptionalNumber(payloadRecord['partTrafficLimitGb']),
          trafficUsedGb: readOptionalNumber(payloadRecord['partTrafficUsedGb']),
        },
        locale === 'en' ? 'en' : 'ru',
      ),
      // An add-on notice's words — «+2 устройства», when it ends — for the
      // locale in hand, from the raw facts its sender stored
      // (`AddOnExpiryNoticeService`); nothing for any other payload.
      ...buildAddOnFacts(
        {
          type: payloadRecord['addonType'],
          total: payloadRecord['addonTotal'],
          endsAt: payloadRecord['addonEndsAt'],
          resetAt: payloadRecord['addonResetAt'],
          // The part of a two-part subscription the add-on was bought for: the
          // shipped texts name it in a line of their own (`{{addonPart}}`).
          part: payloadRecord['part'],
          timezone: branding.timezone,
        },
        locale === 'en' ? 'en' : 'ru',
      ),
      // A contest notice's titles and end, in the reader's language
      // (`ContestNoticeService`); nothing for any other payload.
      ...buildContestFacts(
        {
          title: payloadRecord['contestTitle'],
          prize: payloadRecord['contestPrize'],
          endsAt: payloadRecord['contestEndsAt'],
          metric: payloadRecord['contestMetric'],
          score: payloadRecord['contestScore'],
          total: payloadRecord['contestTotal'],
          currency: payloadRecord['contestCurrency'],
          gap: payloadRecord['contestGap'],
          timezone: branding.timezone,
        },
        locale === 'en' ? 'en' : 'ru',
      ),
      // After the payload, and only when the payload has no string `currency`
      // of its own — so an emitter that names the unit keeps its word. See
      // `rewardUnitFacts` for what the unit of a referral reward is.
      ...rewardUnitFacts(payloadRecord, locale),
      name: userName ?? '',
      project_name: projectName,
      projectName,
    };
    const localized = resolveTemplateLocale(template, locale);
    // Resolve `:slug:` custom-emoji pack tokens the operator inserted via the
    // notification editor's emoji picker — same premium treatment broadcasts
    // already get, so pack emoji render consistently everywhere:
    //   • Telegram (HTML): `<tg-emoji>` tags for premium-owner bots, else the
    //     fallback glyph as plain text — the gate is inside
    //     `substituteTelegramHtml`, which reads the operator's owner-premium
    //     switch from settings, because Telegram REJECTS a bot message carrying
    //     custom-emoji entities when the owner has no Premium;
    //   • cabinet feed / web-push (plain): the fallback glyph, never a raw
    //     `:slug:`.
    // Both helpers no-op when the text has no `:` so the common (token-less)
    // notification path stays a single allocation with no settings read.
    // The HTML body is substituted SEPARATELY, with each value escaped,
    // while the plain one keeps the values as they are for the cabinet feed
    // and web-push. Reusing the plain body here is what let a customer's or an
    // operator's `<` reach Telegram's parser.
    const bodyHtmlRaw = substituteHtml(localized.body, ctx);
    // The title is text, not markup: its words escaped, and — like the body's —
    // a value the subscriber typed as typed (`SUBSCRIBER_TYPED_VALUES`).
    const html = `<b>${await this.customEmojiService.substituteTelegramHtml(
      substituteHtml(localized.title, ctx, false),
    )}</b>\n\n${await this.customEmojiService.substituteTelegramHtml(bodyHtmlRaw)}`;
    // The plain copy — the subscriber's own feed, web push, a letter's text
    // part — likewise: the operator's tokens resolved, the subscriber's own
    // values as typed (`substitutePlain`). Their name `:fire:` was a 🔥 here.
    const fallbacks = (text: string): Promise<string> => this.customEmojiService.substituteFallbacks(text);
    const title = await substitutePlain(localized.title, ctx, fallbacks);
    const body = await substitutePlain(localized.body, ctx, fallbacks);
    return { title, body, html };
  }

  /**
   * Reads the operator's project name and time zone from platform branding
   * (`Settings.platformPolicy`).
   *
   * ONE read for both, because both are needed on every render and the second
   * arrived later: a separate lookup for the zone would have doubled the
   * settings reads on the notification path for no reason.
   *
   * An empty project name so `{{project_name}}` collapses cleanly rather than
   * leaking the placeholder; a null zone so the formatter states UTC rather
   * than guessing.
   */
  private async resolveBranding(): Promise<{
    readonly projectName: string;
    readonly timezone: string | null;
  }> {
    try {
      const settings = await this.prismaService.settings.findUnique({
        where: { id: 1 },
        select: { platformPolicy: true },
      });
      const branding = readPlatformBranding(settings?.platformPolicy ?? null);
      return { projectName: branding.projectName ?? '', timezone: branding.timezone };
    } catch {
      return { projectName: '', timezone: null };
    }
  }
}

/**
 * Payload readers for the fact builder.
 *
 * A notification payload is stored JSON written by whichever emitter created
 * it, so every field is `unknown` here. Anything that is not the right type
 * reads as absent — and absent is a state the builder handles by saying
 * nothing, which is the only safe answer for a number nobody measured.
 */
function readOptionalString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function readOptionalNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

const PLACEHOLDER_PATTERN = /\{\{\s*([\w.]+)\s*\}\}/g;

/** Private-use marks around the index of a value held out of the emoji pass: no token pattern can span them. */
const HELD_OPEN = String.fromCharCode(0xe000);
const HELD_CLOSE = String.fromCharCode(0xe001);
const HELD_VALUE = new RegExp(`${HELD_OPEN}(\\d+)${HELD_CLOSE}`, 'g');

/**
 * The plain copy of a template — the subscriber's own feed, web push, the text
 * part of a letter.
 *
 * Tiny Handlebars-style substitution. Matches `{{key}}` and replaces
 * with `String(ctx[key])`. Missing keys collapse to empty string —
 * the alternative (leaving `{{key}}` in the output) leaks template
 * internals into user-facing copy and looks broken. No expression eval, no
 * sub-paths, no helpers — keep it cosmetically compatible with the existing
 * template authoring style without inheriting any of Handlebars' attack
 * surface.
 *
 * Then the operator's emoji tokens are resolved by `resolve` (their glyphs),
 * and a value the subscriber typed (`SUBSCRIBER_TYPED_VALUES`) is left as
 * typed. The HTML copy keeps such a value out of the emoji pass with
 * `literalCardText`. Plain text has no character references, so here the value
 * is held out of the text while the pass runs — a private-use mark stands in
 * its place — and put in after it, through `literalPlainText` for the cabinet's
 * feed, which draws `:slug:` by itself. The operator's own values (`{{plan}}`,
 * `{{reason}}`, …) resolve as before.
 */
async function substitutePlain(
  template: string,
  ctx: Record<string, unknown>,
  resolve: (text: string) => Promise<string>,
): Promise<string> {
  const held: string[] = [];
  const text = template.replace(PLACEHOLDER_PATTERN, (_match, key: string) => {
    const value = ctx[key];
    if (value === undefined || value === null) return '';
    if (!SUBSCRIBER_TYPED_VALUES.has(key)) return String(value);
    held.push(literalPlainText(value));
    return `${HELD_OPEN}${held.length - 1}${HELD_CLOSE}`;
  });
  const resolved = await resolve(text);
  if (held.length === 0) return resolved;
  return resolved.replace(HELD_VALUE, (_match, index: string) => held[Number(index)] ?? '');
}

/**
 * Substitution for the Telegram body, where the result is parsed as HTML.
 *
 * ESCAPES THE VALUES AND NOT THE TEMPLATE, which is the only shape that works
 * here. The template is operator-authored and may legitimately carry markup —
 * and the emoji pass that runs after this one emits `<tg-emoji>` tags — so
 * escaping the whole string would break both. The VALUES are the untrusted
 * half: `{{name}}` is a Telegram display name, `{{plan}}` is typed by an
 * operator, `{{profile}}` comes from the panel.
 *
 * What went wrong without it: a plan named `Pro <Max>` put a bare `<Max>` in
 * the body, Telegram answered `400 can't parse entities: Unsupported start
 * tag`, and the durable relay queue then retried a message that could never
 * succeed. The title was already escaped; the body was not — and the expiry
 * templates are what put a plan name and a panel username into a body for the
 * first time.
 *
 * `templateIsHtml: false` — the title — escapes the template's words as well.
 */
function substituteHtml(template: string, ctx: Record<string, unknown>, templateIsHtml = true): string {
  const words = (text: string): string => (templateIsHtml ? text : escapeHtml(text));
  let out = '';
  let last = 0;
  for (const match of template.matchAll(PLACEHOLDER_PATTERN)) {
    out += words(template.slice(last, match.index));
    const key = match[1];
    const value = ctx[key];
    if (value !== undefined && value !== null) {
      out += SUBSCRIBER_TYPED_VALUES.has(key) ? literalCardText(value) : escapeHtml(String(value));
    }
    last = (match.index ?? 0) + match[0].length;
  }
  return out + words(template.slice(last));
}

/**
 * The values a subscriber typed: their Telegram name, an address, a login, a
 * ticket subject, the name of whoever invited them or whom they invited.
 *
 * They go into the Telegram body AS TYPED (`literalCardText`). Both emoji
 * passes that follow — the panel's (`substituteTelegramHtml`) and the bot's on
 * `/notify` — resolve the operator's tokens across the whole body, and a
 * subscriber named `:fire:` or `{{VIP}}` wrote neither: their name came back to
 * them as 🔥 or •, and so did it to the operator, since this body is also the
 * operator's copy of the notification (`mirrorToOperatorChat`). The operator's
 * own words — the template, a refusal's `{{reason}}` — keep their tokens.
 */
const SUBSCRIBER_TYPED_VALUES: ReadonlySet<string> = new Set([
  'name',
  'email',
  'login',
  'subject',
  'referrerName',
  'referralName',
]);

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Drop every HTML tag from the input. Used for web-push notification
 * bodies because browsers don't render markup inside the OS-level
 * Notification surface — `<b>` etc. would just appear literally.
 *
 * And read the entities, which that surface would print as they are: a
 * pre-rendered Telegram body (a support reply's) escapes `&`, `<` and `>`, and
 * writes a client's own words with numeric references (`literalCardText`) —
 * `Тема&#58; оплата` on the lock screen is not what the client typed. `&amp;`
 * last, so an escaped reference stays text.
 */
function stripHtml(input: string): string {
  return input
    .replace(/<[^>]*>/g, '')
    .replace(/&#(\d{1,7});/g, (match, code: string) => codePointText(Number(code), match))
    .replace(/&#x([0-9a-f]{1,6});/gi, (match, code: string) => codePointText(Number.parseInt(code, 16), match))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
}

/** The character of a numeric reference, or the reference itself when it names none. */
function codePointText(code: number, reference: string): string {
  return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : reference;
}

/**
 * The unit a referral reward is counted in, per `rewardType` and language.
 *
 * `referral_reward` renders «Вам начислено <b>{{amount}}</b> {{currency}} за
 * активного реферала», and a referral reward is not money: it is points or
 * days. The payment pipeline sends no `currency` for it on purpose — the unit
 * is a word in the reader's language, and the language is known here, at
 * render time, not when the notification is created (the same reason
 * `buildSubscriptionFacts` formats at render time). Without this the sentence
 * read «Вам начислено 50 за активного реферала».
 *
 * A Map, not an object literal: `rewardType` is stored JSON, and a lookup on a
 * plain object answers `constructor` and `__proto__` with something.
 */
const REWARD_UNIT_BY_TYPE: ReadonlyMap<string, Readonly<Record<NotificationLocale, string>>> =
  new Map([
    ['POINTS', { ru: 'баллов', en: 'points' }],
    ['EXTRA_DAYS', { ru: 'дн.', en: 'days' }],
  ]);

/**
 * `{ currency }` for a referral reward whose payload names no unit, else
 * nothing. A payload that carries a string `currency` keeps it; a reward type
 * this table does not know adds nothing, and `{{currency}}` collapses exactly
 * as it did before.
 */
function rewardUnitFacts(
  payload: Record<string, unknown>,
  locale: NotificationLocale,
): Record<string, string> {
  if (typeof payload['currency'] === 'string') return {};
  const rewardType = payload['rewardType'];
  const unit = typeof rewardType === 'string' ? REWARD_UNIT_BY_TYPE.get(rewardType) : undefined;
  return unit === undefined ? {} : { currency: unit[locale] };
}

/** The recipient fields the operator mirror names. */
interface MirrorRecipient {
  readonly name: string | null;
  readonly username: string | null;
  readonly telegramId: bigint | null;
}

/**
 * The "who was this for" block under a mirrored notification.
 *
 * Laid out like the 👤 block on the panel's own event cards — same labels,
 * same order — so a topic that carries both reads as one vocabulary. Every
 * value is escaped: `name` and `username` are Telegram profile fields the
 * subscriber sets, and this text is parsed as HTML.
 */
function formatMirrorRecipient(userId: string, recipient: MirrorRecipient | null): string {
  const lines: string[] = [];
  if (recipient !== null && recipient.telegramId !== null) {
    lines.push(`🪪 Telegram ID: <code>${recipient.telegramId.toString()}</code>`);
  }
  lines.push(`👾 Reiwa ID: <code>${escapeHtml(userId)}</code>`);
  const name = recipient?.name?.trim() ?? '';
  const username = recipient?.username?.trim() ?? '';
  // As typed: a name `:fire:` is the subscriber's, not an emoji token of the
  // operator's for the bot to resolve (`literalCardText`).
  if (name.length > 0) {
    const handle = username.length > 0 ? ` (@${literalCardText(username)})` : '';
    lines.push(`👤 Имя: ${literalCardText(name)}${handle}`);
  } else if (username.length > 0) {
    lines.push(`👤 Username: @${literalCardText(username)}`);
  }
  return `👤 <b>Получатель:</b>\n<blockquote>${lines.join('\n')}</blockquote>`;
}

/**
 * What one Telegram message may hold, and what both roads of the mirror refuse
 * past it: Telegram's own `sendMessage` limit, and the cabinet's
 * `textSchema.max(4096)` on the relay. Both count less than `.length` does —
 * Telegram counts characters after the markup is parsed, the cabinet code
 * points — so a text that fits here fits there.
 */
const OPERATOR_MIRROR_TEXT_LIMIT = 4096;

const MIRROR_BLOCK_SEPARATOR = '\n\n';

/**
 * The notification, then the recipient block — inside one message.
 *
 * The block is appended to a notification that may already sit at the limit:
 * an operator's message or a long template can use every one of 4096
 * characters, and ~200 more of recipient block made the copy a message that
 * Telegram (or the cabinet, on the relay) refuses outright — one lost mirror
 * and one operator alert per such notification. So the NOTIFICATION is clipped
 * to the room the block leaves, by the same markup-safe clipper the system
 * cards use, and the block goes on intact.
 *
 * The block never takes the notification's place: if it would need more room
 * than it leaves the notification (a display name nobody could have), the copy
 * goes out without it rather than as a block with a stub attached.
 */
function composeMirrorCard(html: string, recipientBlock: string): string {
  const room = OPERATOR_MIRROR_TEXT_LIMIT - MIRROR_BLOCK_SEPARATOR.length - recipientBlock.length;
  if (room < recipientBlock.length) return clipHtmlCard(html, OPERATOR_MIRROR_TEXT_LIMIT);
  return `${clipHtmlCard(html, room)}${MIRROR_BLOCK_SEPARATOR}${recipientBlock}`;
}

/**
 * A Telegram-rendered notification, laid out for an inbox.
 *
 * `rendered.html` is Telegram HTML, and Telegram draws its `\n` as line
 * breaks; an e-mail client collapses them into single spaces. So every letter
 * arrived as one run-on paragraph — the title glued to the body, and the
 * subscription card's seven lines on one line. The branded layout has no
 * `white-space: pre-line` to rescue it, and should not get one: the other
 * `rawHtml` senders (the verification code, the SMTP test) indent their markup
 * across lines, and every one of those newlines would become a gap.
 *
 * ESCAPED FIRST, THEN THE NEWLINES. Nothing here escapes, because the escaping
 * already happened where the values went in: `renderFromTemplate` escapes the
 * title and every substituted value, and leaves only the operator's own
 * template markup live. Escaping again would print that markup as text; adding
 * `<br>` before the values were escaped would have been the unsafe order.
 * `<br>` goes only BETWEEN tags — a newline inside a tag is whitespace between
 * its attributes, and a `<br>` there would break the tag. The capturing split
 * puts every tag at an odd index, so the text runs are exactly the even ones.
 */
function renderNotificationEmailHtml(telegramHtml: string): string {
  return telegramHtml
    .split(/(<[^>]*>)/)
    .map((part, index) => (index % 2 === 1 ? part : part.replace(/\r\n|\r|\n/g, '<br>')))
    .join('');
}

/** One rung of `deliverFirstReachable`: what happened, and whether to stop. */
interface LadderStep {
  /** `delivered` stops the ladder; `retry` may defer it; `next` moves on. */
  readonly verdict: 'delivered' | 'retry' | 'next';
  readonly attempt: LadderAttempt;
}

function ladderUnavailable(channel: LadderAttempt['channel'], reason: string): LadderStep {
  return {
    verdict: 'next',
    attempt: { channel, result: 'unavailable', at: new Date().toISOString(), detail: reason },
  };
}

/** A failure's words, bounded: they go into a JSON column and an operator's log. */
function clipLadderDetail(detail: string): string {
  return detail.length > 300 ? `${detail.slice(0, 299)}…` : detail;
}

/**
 * The value, or `null` when it did not arrive within `ms`. The call is left to
 * finish on its own — the bot deduplicates on the event id, so a late success
 * followed by the retry is still one message.
 */
async function withLadderDeadline<T>(work: Promise<T>, ms: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * «Помощь с подключением» — both of its types — opens the cabinet's one deep
 * link for it, naming the subscription so the dashboard selects THAT card.
 * Relative, like every other push url.
 */
function connectHelpPushUrl(payload: unknown): string {
  const subscriptionId =
    payload !== null && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)['subscriptionId']
      : undefined;
  return typeof subscriptionId === 'string' && subscriptionId.length > 0
    ? `/dashboard?connect=help&subscriptionId=${encodeURIComponent(subscriptionId)}`
    : '/dashboard?connect=help';
}

/** The payload's `subscriptionId`, when it names one. */
function payloadSubscriptionId(payload: unknown): string | null {
  const value =
    payload !== null && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)['subscriptionId']
      : undefined;
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** The cabinet's add-on purchase: `/addons`, on the subscription a notice is about when it names one. */
const ADD_ONS_PAGE = '/addons';

/**
 * A notice about a subscription opens the add-on page ON that subscription:
 * `?subscriptionId=` is added to a Mini App button to `/addons` (typed with its
 * slash or without it), the query the cabinet's add-on page reads to skip
 * «which subscription?» (reiwa `web/src/features/addons/addons-page.tsx`). A
 * button that already names one, or another page, is left as the operator
 * saved it — the rule the support ticket's link follows
 * (`applyTicketDeepLink`). «Купить снова» of the add-on notices is such a
 * button (`AddOnExpiryNoticeService`).
 */
function linkButtonsToSubscription(buttons: NotifyButton[], payload: unknown): NotifyButton[] {
  const subscriptionId = payloadSubscriptionId(payload);
  if (subscriptionId === null) return buttons;
  return buttons.map((button) => {
    const path = button.webAppPath;
    if (path === undefined) return button;
    const cut = path.indexOf('?');
    const page = cut === -1 ? path : path.slice(0, cut);
    const query = cut === -1 ? '' : path.slice(cut + 1);
    if ((page.startsWith('/') ? page : `/${page}`) !== ADD_ONS_PAGE) return button;
    if (/(^|&)subscriptionId=/.test(query)) return button;
    const joined = `${path}${cut === -1 ? '?' : query.length > 0 ? '&' : ''}subscriptionId=${encodeURIComponent(subscriptionId)}`;
    return { ...button, webAppPath: joined };
  });
}

/**
 * A dated add-on's notice (`AddOnExpiryNoticeService`): all six of its types.
 * «Докупка не применена» shares the prefix; `resolveNotificationPushUrl` sends
 * it elsewhere before it asks this.
 */
function isAddOnNoticeType(type: string): boolean {
  return resolveToggleKey(type).startsWith('addon_');
}

/**
 * «Трафик исчерпан» (`limited`) about a subscription with no end date (the
 * owner, 24.09.2026). Such a subscription is never renewed
 * (`payments/utils/lifetime-renewal.util.ts`), so the way on is more traffic,
 * not a renewal. Read from the notice's own payload, which states the expiry
 * (`SubscriptionNoticePayloadService`): `null` there is no end date. A payload
 * without the key says nothing, and keeps the renewal.
 */
function isLifetimeTrafficNotice(type: string, payload: unknown): boolean {
  if (resolveToggleKey(type) !== 'limited') return false;
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return false;
  const record = payload as Record<string, unknown>;
  return Object.prototype.hasOwnProperty.call(record, 'expiresAt') && record['expiresAt'] === null;
}

/**
 * «Трафик второй части закончился» (`second_part_limited`): the traffic of the
 * second part of a subscription of two parts is spent, and only that part's
 * servers stopped (the owner, 29.11). Its way on is more traffic for that
 * part, never a renewal — the subscription is still running.
 */
function isSecondPartTrafficNotice(type: string): boolean {
  return resolveToggleKey(type) === SECOND_PART_LIMITED_NOTICE_TYPE;
}

/**
 * «📦 Докупить трафик» of «Трафик второй части закончился» ONLY WHEN THERE IS
 * SOMETHING TO BUY, the rule «Трафик исчерпан» keeps (N1 gap 4): when the
 * notice says nothing on the add-on page brings the part's traffic back
 * (`trafficTopUp: false`) every Mini App button of it to `/addons` is left
 * out — an empty add-on page is no way on. Any other notice or button is left
 * as the operator saved it.
 */
function withoutPartTopUpWhenNothingToBuy(buttons: NotifyButton[], type: string, payload: unknown): NotifyButton[] {
  if (!isSecondPartTrafficNotice(type) || readTrafficTopUp(payload) !== false) return buttons;
  return buttons.filter((button) => {
    const path = button.webAppPath;
    if (path === undefined) return true;
    const cut = path.search(/[?#]/);
    const page = cut === -1 ? path : path.slice(0, cut);
    return (page.startsWith('/') ? page : `/${page}`) !== ADD_ONS_PAGE;
  });
}

/** What the renewal button of such a notice becomes, in the reader's language. */
const TRAFFIC_TOP_UP_BUTTON = { ru: '📦 Докупить трафик', en: '📦 Buy more traffic' } as const;

/** The cabinet's renewal page, which a subscription with no end date is never sent to. */
const RENEWAL_PAGE = '/renew';

/**
 * The renewal button of a lifetime subscription's «Трафик исчерпан» becomes
 * «📦 Докупить трафик» on the add-on page: every Mini App button the template
 * sends to `/renew` (with its slash or without), keeping its colour and row.
 * `linkButtonsToSubscription` then names the subscription on it. ONLY WHEN
 * THERE IS SOMETHING TO BUY (N1 gap 4): when the notice says its subscription
 * can buy nothing that brings traffic back (`trafficTopUp: false`,
 * `traffic-top-up.util.ts`) such a button is left out — a renewal it cannot
 * take and an empty add-on page are both wrong — and the notice goes without
 * it. Any other notice, subscription or button is left as the operator saved
 * it. «Карта бота» draws the substitution beside the template's own buttons
 * (`BotMapComposerService`).
 */
function offerTrafficTopUpForLifetime(
  buttons: NotifyButton[],
  type: string,
  payload: unknown,
  locale: NotificationLocale,
): NotifyButton[] {
  if (!isLifetimeTrafficNotice(type, payload)) return buttons;
  const nothingToBuy = readTrafficTopUp(payload) === false;
  return buttons.flatMap((button): NotifyButton[] => {
    const path = button.webAppPath;
    if (path === undefined) return [button];
    const cut = path.search(/[?#]/);
    const page = cut === -1 ? path : path.slice(0, cut);
    if ((page.startsWith('/') ? page : `/${page}`) !== RENEWAL_PAGE) return [button];
    if (nothingToBuy) return [];
    return [{ ...button, text: locale === 'en' ? TRAFFIC_TOP_UP_BUTTON.en : TRAFFIC_TOP_UP_BUTTON.ru, webAppPath: ADD_ONS_PAGE }];
  });
}

/**
 * Resolve the cabinet route a web-push notification should deep-link to when
 * clicked, mirroring reiwa web's `resolveNotificationTarget` so the PWA push
 * and the in-app bell agree on destinations:
 *   • «Помощь с подключением»           → the dashboard's connect deep link
 *   • an add-on's end, or its approach  → the add-on page, on its subscription
 *   • expiry / traffic-limit reminders → the renewal page
 *   • the traffic limit of a subscription with no end date → the add-on page,
 *     or the dashboard when it can buy nothing that brings traffic back
 *   • referral / partner program       → the referrals cabinet
 *   • broadcasts / news                 → the notifications feed
 *   • everything else                   → the dashboard
 *
 * The connect and add-on branches are matched on the canonical type, ahead of
 * the substring rules below, and they are the ones that read the payload.
 */
function resolveNotificationPushUrl(type: string, payload?: unknown): string {
  if (resolveToggleKey(type) === 'connect_help') return connectHelpPushUrl(payload);
  // «Докупка не применена», for either reason: «мы разберёмся и свяжемся с
  // вами» — support, the page its «💬 Поддержка» button opens. Ahead of the
  // add-on branch, whose prefix it shares: the add-on page of a subscription
  // that is no longer active has nothing for it.
  if (
    resolveToggleKey(type) === ADD_ON_NOT_APPLIED_NOTICE_TYPE ||
    resolveToggleKey(type) === ADD_ON_NOT_APPLIED_OTHER_NOTICE_TYPE
  ) {
    return '/support';
  }
  // «Автосписание не прошло»: where the customer can pay — the plans for a
  // subscription that was never made, the renewal for one they have. Ahead of
  // the substring rules, which would send neither there.
  if (resolveToggleKey(type) === AUTOPAY_FIRST_CHARGE_FAILED_NEW_NOTICE_TYPE) return '/plans';
  if (resolveToggleKey(type) === AUTOPAY_FIRST_CHARGE_FAILED_NOTICE_TYPE) return '/renew';
  // «Трафик исчерпан» for a subscription that is never renewed and can buy
  // nothing that brings traffic back (N1 gap 4): not an empty add-on page, and
  // not the renewal it cannot take — the dashboard, like any other notice.
  if (isLifetimeTrafficNotice(type, payload) && readTrafficTopUp(payload) === false) return '/dashboard';
  // «Трафик второй части закончился»: the add-on page of its subscription,
  // where the customer buys the part more traffic — or the dashboard, which
  // shows both parts, when nothing there brings it back. Never the renewal
  // the substring rule below would give it: the subscription is running.
  if (isSecondPartTrafficNotice(type)) {
    if (readTrafficTopUp(payload) === false) return '/dashboard';
    const subscriptionId = payloadSubscriptionId(payload);
    return subscriptionId === null
      ? ADD_ONS_PAGE
      : `${ADD_ONS_PAGE}?subscriptionId=${encodeURIComponent(subscriptionId)}`;
  }
  // An add-on's notice, and «Трафик исчерпан» for a subscription that is never
  // renewed (`isLifetimeTrafficNotice`): the add-on page, on its subscription.
  if (isAddOnNoticeType(type) || isLifetimeTrafficNotice(type, payload)) {
    const subscriptionId = payloadSubscriptionId(payload);
    return subscriptionId === null
      ? ADD_ONS_PAGE
      : `${ADD_ONS_PAGE}?subscriptionId=${encodeURIComponent(subscriptionId)}`;
  }
  const t = type.toLowerCase();
  if (t.includes('support')) return '/support';
  // Every contest notice — the announcement, a result, a held prize, a
  // reminder — is about «События», where the contest, the board and the
  // prize are. It used to fall through to the dashboard.
  if (t.startsWith('contest_')) return '/events';
  if (t.includes('expir') || t.includes('limited')) return '/renew';
  if (t.includes('points') || t.includes('cashback')) return '/referrals';
  if (t.includes('referral') || t.includes('partner')) return '/referrals';
  if (t.includes('broadcast') || t.includes('news')) return '/settings/notifications/feed';
  return '/dashboard';
}

/**
 * Whether the cabinet builds this card's words itself.
 *
 * The expiry family carries `daysLeft` and `planName` and no text at all, and
 * the cabinet composes the sentence from them in the language the reader is
 * looking at RIGHT NOW. Writing a render into the row would put one language
 * there permanently — the very thing `renderFromTemplate` refuses to do a few
 * hundred lines above, and a regression for a subscriber who later switches
 * the cabinet to the other language.
 *
 * The types this patch actually set out to fix ("Трафик исчерпан", cashback,
 * partner payouts) have no such presenter and keep the stored copy.
 */
function cabinetLocalizesItself(type: string): boolean {
  return type.toLowerCase().includes('expir');
}

/** Unsaved editor text a preview may use instead of the stored template (D2). */
export interface TemplatePreviewDraft {
  readonly title?: string;
  readonly body?: string;
  readonly titleEn?: string | null;
  readonly bodyEn?: string | null;
}

/** A template rendered with sample values (D2). */
export interface TemplatePreviewResult {
  readonly type: string;
  readonly locale: NotificationLocale;
  /** Plain title and body — what the cabinet feed and web-push show. */
  readonly title: string;
  readonly body: string;
  /** The Telegram HTML message. */
  readonly html: string;
  readonly buttons: readonly NotifyButton[];
}
