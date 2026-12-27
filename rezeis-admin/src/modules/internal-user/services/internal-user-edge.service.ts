import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Locale, Prisma, ReferralInviteSource, TransactionStatus } from '@prisma/client';

import { listWindow } from '../../../common/prisma/list-window';
import { PrismaService } from '../../../common/prisma/prisma.service';
import {
  EVENT_TYPES,
  SystemEventsService,
} from '../../../common/services/system-events.service';
import { entitlementEndBound } from '../../add-on-entitlements/domain/add-on-lifetime';
import { entitlementTargetPart } from '../../add-on-entitlements/domain/add-on-target-part';
import { AccessModeGuard } from '../../settings/services/access-mode-guard.service';
import { SettingsService } from '../../settings/services/settings.service';
import { UserIpObservationService } from '../../device-intelligence/services/user-ip-observation.service';
import { BlockedIdentityService } from '../../blocked-identities/services/blocked-identity.service';
import { ReferralManualAttachService } from '../../referrals/services/referral-manual-attach.service';
import { InternalBootstrapUserInput } from '../interfaces/internal-user-bootstrap.interface';
import { encodeAvatar, telegramPhotoUrl } from '../utils/user-avatar';
import {
  InternalUserAddOnEntitlementInterface,
  InternalUserNotificationInterface,
  InternalUserNotificationsPageInterface,
  InternalUserTransactionInterface,
  InternalUserTransactionsPageInterface,
} from '../interfaces/internal-user-notification.interface';
import { InternalUserSessionInterface } from '../interfaces/internal-user-session.interface';
import {
  DEFAULT_TRANSACTION_PAGE_SIZE,
  MAX_TRANSACTION_PAGE,
  MAX_TRANSACTION_PAGE_SIZE,
} from '../dto/internal-transaction-list-query.dto';
import {
  DEFAULT_NOTIFICATION_PAGE_SIZE,
  MAX_NOTIFICATION_PAGE,
  MAX_NOTIFICATION_PAGE_SIZE,
} from '../dto/internal-notification-list-query.dto';
import { MAX_ACTIVITY_CURSOR_PAGE } from '../dto/activity-page';
import { buildUserReferenceWhere } from '../utils/user-reference.util';
import {
  readSubscriberNotificationPrefs,
  subscriberSwitchesOffered,
} from '../../notifications/utils/notification-toggle.util';
import { readUserNotificationToggleMap } from '../../notifications/utils/user-notification-toggle-map.reader';
import { mapInternalUserSession, INTERNAL_USER_INCLUDE } from './internal-user.mappers';
import { evaluateTrialClaim, readTrialSettings, TRIAL_CLAIM_LIMIT_MESSAGE } from '../../plans/utils/trial-settings.util';
import { selectGrantableTrialPlan } from '../../subscriptions/services/grantable-trial-plan.util';
import { countCommittedTrialClaimUnits } from '../../subscriptions/services/trial-claim-ledger.util';
import { isInvitedUser } from '../../plans/utils/trial-invite.util';

// A cursor never carries a user or a filter. Both come from the current request.
// A strict forward boundary also works when its original row has since been deleted.
function activityWindow(cursor: string | undefined, page: number, limit: number) {
  if (cursor !== undefined && !cursor.startsWith('next|')) {
    throw new BadRequestException('Invalid history cursor');
  }
  return listWindow(cursor, cursor ? 0 : (page - 1) * limit);
}

function nextCursor(rows: readonly { id: string; createdAt: Date }[], limit: number): string | null {
  const last = rows[limit - 1];
  return rows.length > limit && last ? `next|${last.createdAt.toISOString()}|${last.id}` : null;
}

/**
 * InternalUserEdgeService
 * ────────────────────────
 * User-edge specific operations consumed by reiwa over the
 * `/api/internal/user/...` surface that go beyond the read-only session
 * lookup served by `InternalUserService`.
 *
 *  - Bot-side bootstrap (idempotent create-or-refresh by `telegramId`).
 *  - Locale change (PATCH `/language`).
 *  - User notifications feed (list / unread-count / read-all / read-one).
 *  - Transaction history feed (list).
 *  - HWID device list/revoke proxied through the user resolver so reiwa
 *    can keep operating with `telegramId` end-to-end (the underlying
 *    `RemnawaveApiService` is reached via the existing devices controller).
 *
 * Kept as its own injectable so `InternalUserService` stays focused on
 * session / web-account flows.
 */
@Injectable()
export class InternalUserEdgeService {
  private readonly logger = new Logger(InternalUserEdgeService.name);

  public constructor(
    private readonly prismaService: PrismaService,
    private readonly settingsService: SettingsService,
    private readonly accessModeGuard: AccessModeGuard,
    private readonly systemEventsService: SystemEventsService,
    private readonly referralManualAttachService: ReferralManualAttachService,
    /**
     * Optional so every existing construction of this service keeps compiling.
     * An absent list reads as "nothing is pre-blocked", which is the safe
     * direction: a missing dependency must never lock everyone out of /start.
     */
    @Optional()
    private readonly blockedIdentityService?: BlockedIdentityService,
    /**
     * Optional for the same reason as the list above: an absent one means the
     * surface report simply records no address, which costs a signal and
     * breaks nothing the customer was doing.
     */
    @Optional()
    private readonly ipObservations?: UserIpObservationService,
  ) {}

  // ── Bootstrap / language ─────────────────────────────────────────────────

  /**
   * Idempotent create-or-refresh of a Telegram user.
   *
   * Identity model
   *   The canonical `reiwa_id` lives on `User.id` (CUID) and is generated
   *   automatically on first contact. `telegramId` is just one of the
   *   identity fields the user may carry — a user can exist without it
   *   (web-only sign-up) and a user can later link Telegram via the
   *   `link/telegram/generate` flow.
   *
   *   This method specifically handles the *Telegram-first* path:
   *     - Look up by `telegramId` (`@unique` on the `User` table).
   *     - If found, refresh `username` / `name` / `language` from the
   *       latest payload so the user's profile mirrors the live Telegram
   *       value without operator intervention.
   *     - If not found, create a brand-new `User` row. Prisma fills in
   *       `id` from `@default(cuid())`, so the caller does not need to
   *       supply it. That CUID becomes the user's permanent reiwa_id.
   *
   * Returns the canonical session payload so the caller can drive its
   * first UI pass (welcome message, subscription card) without a
   * follow-up `GET /session` call.
   */
  public async bootstrapByTelegram(
    input: InternalBootstrapUserInput,
  ): Promise<InternalUserSessionInterface> {
    const telegramIdBig = this.parseTelegramId(input.telegramId);

    // Two-layer enforcement (Property 2): the bot already short-circuits
    // a brand-new user under REG_BLOCKED / RESTRICTED, but a direct
    // internal call would otherwise create a User row and bypass the
    // platform mode. We re-check here against the Settings row.
    //
    // Rule: the gate applies only to BRAND-NEW users. An existing user
    // continuing to interact with the bot (refreshing name / username)
    // proceeds even in REG_BLOCKED so they don't get locked out of their
    // own account.
    const existing = await this.prismaService.user.findUnique({
      where: { telegramId: telegramIdBig },
      select: { id: true, isBlocked: true },
    });

    // Refused before anything is written, for two separate reasons.
    //
    // ALREADY BLOCKED. The bot used to re-upsert a blocked user on every
    // `/start` and hand back a full session; the whole menu kept working. The
    // block never reached the surface the person actually uses.
    //
    // ON THE BLOCKLIST. `users.is_blocked` can only refuse a row that exists,
    // so a fresh Telegram account walked straight past it. The identity list
    // is checked HERE, before the upsert, which is what makes a ban survive
    // the account it was applied to — and what lets an operator refuse an id
    // that has never pressed /start.
    if (existing?.isBlocked === true) {
      throw new ForbiddenException({
        code: 'USER_BLOCKED',
        message: 'This account is blocked',
      });
    }
    if (existing === null) {
      const blocked = await this.blockedIdentityService?.findByTelegramId(telegramIdBig);
      if (blocked !== null && blocked !== undefined) {
        throw new ForbiddenException({
          code: 'USER_BLOCKED',
          message: 'Registration is not available for this account',
        });
      }
    }
    if (existing === null) {
      const policy = await this.settingsService.getInternalPlatformPolicy();
      // A `ref_<code>` deep-link IS the Telegram-side invite: treat it exactly
      // like the web register flow does (`WebAuthService.register`), otherwise
      // INVITED mode rejects a legitimately-invited bot sign-up with
      // INVITE_REQUIRED before the user row is even created — and the bot
      // swallows the bootstrap error, so the user just sees a plain menu.
      const hasInviteCode =
        typeof input.referralCode === 'string' && input.referralCode.trim().length > 0;
      const rejection = this.accessModeGuard.evaluate({
        gate: 'register',
        mode: policy.accessMode,
        hasInvite: hasInviteCode,
      });
      if (rejection !== null) {
        throw rejection.status === 503
          ? new ServiceUnavailableException({ code: rejection.code, message: rejection.message })
          : new ForbiddenException({ code: rejection.code, message: rejection.message });
      }
      // Under INVITED, admission requires a real single-use `ReferralInvite`.
      // A permanent sharing code (reiwa_id / username / telegramId) resolves to
      // a referrer for ATTRIBUTION purposes, but accepting it here would make
      // the mode decorative: every existing user would hold an unlimited,
      // never-expiring pass, and the invite TTL / slot caps would constrain
      // nothing. Attribution and admission are deliberately different keys.
      if (policy.accessMode === 'INVITED' && hasInviteCode) {
        const referrer = await this.resolveReferrer(input.referralCode!.trim());
        if (referrer === null || referrer.inviteId === undefined) {
          throw new ForbiddenException({
            code: 'INVITE_REQUIRED',
            message: 'Referral code is invalid or has expired',
          });
        }
      }
    }

    const language = this.parseLocale(input.language);
    // THE VERIFIED @USERNAME, AND THE ACCOUNT IT BELONGS TO — always as a pair,
    // and from here alone. This bootstrap runs on the bot's `/start` and on the
    // Mini App sign-in, and both hand over what Telegram itself sent for this
    // very account, so this is the one place the nick is Telegram's own word.
    // An account with no nick is recorded as exactly that: NULL with its id.
    // `username` beside it has other writers (importers, the admin form) and
    // survives a rebind naming the old account; the pair is valid only while
    // its id is the row's `telegramId` — see `verifiedTelegramUsername`.
    const telegramUsername =
      typeof input.username === 'string' && input.username.length > 0 ? input.username : null;
    const data: Prisma.UserCreateInput = {
      telegramId: telegramIdBig,
      name: input.name,
      username: input.username ?? null,
      telegramUsername,
      telegramUsernameTgId: telegramIdBig,
      ...(language !== null ? { language } : {}),
    };
    const user = await this.prismaService.user.upsert({
      where: { telegramId: telegramIdBig },
      create: data,
      update: {
        name: input.name,
        username: input.username ?? null,
        telegramUsername,
        telegramUsernameTgId: telegramIdBig,
        ...(language !== null ? { language } : {}),
        // THE BOT IS REACHABLE AGAIN. `markBotBlocked` is the only writer of
        // `true` — the bot reports a 403 — and nothing ever wrote `false`, so a
        // customer who unblocked the bot and pressed /start stayed "blocked"
        // for every notice, the connect help's bot step and broadcasts alike.
        // A blocked chat cannot send /start, so this call is the proof.
        // The Mini App sign-in reaches the same bootstrap and proves less (a
        // Mini App can be opened from a link without the chat); the panel
        // cannot tell the two apart, and a wrong `false` costs one attempt:
        // Telegram answers it with a 403, and the bot marks the block again.
        isBotBlocked: false,
      },
      include: INTERNAL_USER_INCLUDE,
    });

    // Emit a registration event ONLY for a brand-new user (first /start).
    // `existing === null` was resolved before the upsert, so this fires once
    // per Telegram-first sign-up. Previously `USER_REGISTERED` was defined but
    // never emitted — the bot created the row silently and operators/devs got
    // no "new user registered" notification.
    if (existing === null) {
      this.systemEventsService.info(
        EVENT_TYPES.USER_REGISTERED,
        'USER',
        `New user registered via Telegram bot: ${input.name || input.username || input.telegramId}`,
        {
          reiwaId: user.id,
          telegramId: telegramIdBig.toString(),
          username: input.username ?? null,
          name: input.name || null,
          source: 'telegram_bot',
        },
      );

      // Bind the inviting user from a `ref_<token>` bot deep-link — ONLY on a
      // brand-new bootstrap, mirroring the web register flow. Previously the
      // bot's referral links (`t.me/<bot>?start=ref_<token>`) silently did
      // nothing: `ref_` was never parsed and `referralCode` never reached
      // here, so the referrer never got the reward. Best-effort: a bad /
      // duplicate / self referral must never fail the /start bootstrap.
      if (typeof input.referralCode === 'string' && input.referralCode.trim().length > 0) {
        await this.consumeReferralCode(user.id, input.referralCode);
      }
    }

    return mapInternalUserSession(user);
  }

  /**
   * Resolves a referral code to a referrer and attaches the new user as their
   * referral. Silently no-ops on self-referral, unknown codes, or an
   * already-attributed user — bootstrap must never fail because of a bad or
   * duplicate referral deep-link. Mirrors `WebAuthService.consumeReferralCode`.
   */
  private async consumeReferralCode(newUserId: string, rawCode: string): Promise<void> {
    try {
      const code = rawCode.trim();
      if (code.length === 0) {
        return;
      }
      const referrer = await this.resolveReferrer(code);
      if (referrer === null || referrer.id === newUserId) {
        return;
      }
      // A `ReferralInvite` is single-use. Claim it FIRST with a conditional
      // update guarded on `consumedAt: null` — two concurrent sign-ups both
      // read the invite as unconsumed, so stamping after the attach would let
      // both attribute it (duplicate referral + duplicate reward for the
      // inviter; the attach service's guard keys on the *referred* user, which
      // differs). `count === 0` means another sign-up won the race.
      const inviteId = referrer.inviteId;
      const claimedAt = new Date();
      if (inviteId !== undefined) {
        const claimed = await this.prismaService.referralInvite.updateMany({
          where: { id: inviteId, consumedAt: null },
          data: { consumedAt: claimedAt },
        });
        if (claimed.count === 0) {
          return;
        }
      }
      try {
        await this.referralManualAttachService.attachReferrerManually({
          userId: newUserId,
          referrerId: referrer.id,
          // This path is reached only from a `t.me/<bot>?start=ref_<token>`
          // deep-link, so the source is known here and nowhere downstream.
          inviteSource: ReferralInviteSource.BOT,
          // A customer redeemed their own invite link. Nobody performed this,
          // so there is no operator to record and `null` says so explicitly —
          // the field is required precisely so this is a decision.
          operator: null,
        });
      } catch (attachError: unknown) {
        if (inviteId !== undefined) {
          await this.releaseInviteClaimBestEffort(inviteId, claimedAt, newUserId);
        }
        throw attachError;
      }
    } catch (error: unknown) {
      // Duplicate attribution / self-referral throw BadRequest — expected,
      // must not break the bootstrap response.
      this.logger.warn(
        `Bot referral consume skipped for user ${newUserId}: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Releases a single-use invite claim after a failed attach, so a genuine
   * invite isn't burned by a sign-up that never got attributed.
   *
   * Two guards make this safe:
   *  - the release is fenced on OUR claim timestamp, so it can never reopen an
   *    invite that a concurrent sign-up has since claimed;
   *  - `attachReferrerManually` is not atomic (it creates the `Referral` edge
   *    first, then replays partner/referral side-effects, any of which can
   *    throw). If the edge already exists the invite really was spent — keep it
   *    consumed, or a second user could redeem it and the inviter would be paid
   *    twice for one invite.
   */
  private async releaseInviteClaimBestEffort(
    inviteId: string,
    claimedAt: Date,
    newUserId: string,
  ): Promise<void> {
    try {
      const attributed = await this.prismaService.referral.findUnique({
        where: { referredId: newUserId },
        select: { id: true },
      });
      if (attributed !== null) {
        return;
      }
      await this.prismaService.referralInvite.updateMany({
        where: { id: inviteId, consumedAt: claimedAt },
        data: { consumedAt: null },
      });
    } catch (error: unknown) {
      this.logger.warn(
        `Failed to release referral invite claim ${inviteId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /**
   * Resolves a referral code into a referrer `User`. Accepts the canonical
   * reiwa_id (CUID), a numeric telegramId, a username, or the user's
   * `referralCode` (all shared by the cabinet's own `ref_<code>` links), and —
   * when none of those match — a bot-issued `ReferralInvite.token`. For an
   * invite token the `inviteId` is returned too so the caller can stamp
   * `consumedAt`. Returns `null` when nothing matches. Mirrors
   * `WebAuthService.resolveReferrer` so the bot and web paths behave alike.
   */
  private async resolveReferrer(
    code: string,
  ): Promise<{ id: string; inviteId?: string } | null> {
    // Invite tokens are matched FIRST. They live in the narrower namespace
    // (server-generated base64url), whereas `User.username` is user-controlled
    // and re-synced from Telegram on every /start — checking users first would
    // let someone set their @username to a live invite token and hijack every
    // sign-up made through that link (the invite would also never be spent).
    const invite = await this.prismaService.referralInvite.findFirst({
      where: {
        token: code,
        revokedAt: null,
        consumedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
      select: { id: true, inviterId: true },
    });
    if (invite !== null) {
      // Confirm the inviter still exists and is not banned — same check the web
      // path performs, so the two surfaces cannot disagree about who may invite.
      const inviter = await this.prismaService.user.findFirst({
        where: { id: invite.inviterId, isBlocked: false },
        select: { id: true },
      });
      return inviter === null ? null : { id: inviter.id, inviteId: invite.id };
    }
    const orConditions: Prisma.UserWhereInput[] = [
      { id: code },
      { username: code },
      { referralCode: code },
    ];
    if (/^\d{1,19}$/.test(code)) {
      orConditions.push({ telegramId: BigInt(code) });
    }
    const user = await this.prismaService.user.findFirst({
      // A blocked user must stop earning referrals: they keep their link, but it
      // no longer attributes anyone.
      where: { isBlocked: false, OR: orConditions },
      select: { id: true },
    });
    return user === null ? null : { id: user.id };
  }

  public async updateLanguage(
    reference: string,
    language: string,
  ): Promise<InternalUserSessionInterface> {
    const locale = this.parseLocale(language);
    if (locale === null) {
      throw new BadRequestException(`Unsupported language: "${language}"`);
    }
    try {
      const user = await this.prismaService.user.update({
        where: buildUserReferenceWhere(reference),
        data: { language: locale },
        include: INTERNAL_USER_INCLUDE,
      });
      return mapInternalUserSession(user);
    } catch (err: unknown) {
      // The reiwa locale-detect middleware fires this for every new user on
      // their first message — before `/start` bootstrap creates the row, and
      // for users gated out by REG_BLOCKED / RESTRICTED who never get a row.
      // Treat "no such user" as a clean 404 (the bot already swallows it and
      // re-syncs the locale on the next bootstrap) instead of a noisy 500.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025') {
        throw new NotFoundException('User not found');
      }
      throw err;
    }
  }

  /**
   * The subscriber's own light/dark choice.
   *
   * Held in `localStorage` only, so the same account on a second device went
   * back to the operator's default while the chosen LANGUAGE followed the
   * account. `users.theme_mode` is the account-side copy; the cabinet keeps its
   * per-browser key as well, which is what an older panel falls back to.
   */
  public async updateThemeMode(
    reference: string,
    themeMode: string,
  ): Promise<InternalUserSessionInterface> {
    if (themeMode !== 'light' && themeMode !== 'dark') {
      throw new BadRequestException(`Unsupported theme mode: "${themeMode}"`);
    }
    try {
      const user = await this.prismaService.user.update({
        where: buildUserReferenceWhere(reference),
        data: { themeMode },
        include: INTERNAL_USER_INCLUDE,
      });
      return mapInternalUserSession(user);
    } catch (err: unknown) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025') {
        throw new NotFoundException('User not found');
      }
      throw err;
    }
  }

  // ── Notifications ────────────────────────────────────────────────────────

  /**
   * One page of the subscriber's own notification feed.
   *
   * The feed used to take the first fifty rows and stop, with nothing saying
   * more existed — the same shape the payment history had. The cabinet already
   * sent `page`/`limit`; the panel never read them. Bounds are clamped here
   * (`MAX_NOTIFICATION_PAGE_SIZE`) and `total` is returned so the screen can
   * offer «показать ещё» and stop instead of guessing.
   */
  public async listNotifications(input: {
    readonly reference: string;
    readonly page?: number | undefined;
    readonly cursor?: string | undefined;
    readonly limit?: number | undefined;
  }): Promise<InternalUserNotificationsPageInterface> {
    const userId = await this.resolveUserId(input.reference);
    const page = clampInteger(input.page, 1, input.cursor ? MAX_ACTIVITY_CURSOR_PAGE : MAX_NOTIFICATION_PAGE, 1);
    const limit = clampInteger(
      input.limit,
      1,
      MAX_NOTIFICATION_PAGE_SIZE,
      DEFAULT_NOTIFICATION_PAGE_SIZE,
    );
    const { boundary, skip } = activityWindow(input.cursor, page, limit);
    const where = { userId };
    const [events, total, support] = await Promise.all([
      this.prismaService.userNotificationEvent.findMany({
        where: { ...where, ...boundary },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip,
        take: limit + 1,
      }),
      this.prismaService.userNotificationEvent.count({ where }),
      // Only the first page carries badge counts. Group in PostgreSQL so that
      // hundreds of unread replies do not materialise whole message bodies.
      page === 1 && !input.cursor
        ? this.prismaService.$queryRaw<{ ticket: string; count: number }[]>`
            SELECT payload->>'ticketId' AS ticket, COUNT(*)::int AS count
            FROM user_notification_events
            WHERE user_id = ${userId} AND type = 'support_reply' AND read_at IS NULL
              AND jsonb_typeof(payload->'ticketId') = 'string' AND payload->>'ticketId' <> ''
            GROUP BY 1
          `
        : undefined,
    ]);
    return {
      ...(support ? { unreadSupportByTicket: Object.fromEntries(support.map(row => [row.ticket, row.count])) } : {}),
      nextCursor: nextCursor(events, limit),
      notifications: events.slice(0, limit).map((event): InternalUserNotificationInterface => ({
        id: event.id,
        type: event.type,
        payload:
          event.payload !== null && typeof event.payload === 'object' && !Array.isArray(event.payload)
            ? (event.payload as Record<string, unknown>)
            : {},
        readAt: event.readAt?.toISOString() ?? null,
        createdAt: event.createdAt.toISOString(),
      })),
      total,
      page,
      limit,
    };
  }

  public async getUnreadCount(telegramId: string): Promise<{ unread: number }> {
    const userId = await this.resolveUserId(telegramId);
    const unread = await this.prismaService.userNotificationEvent.count({
      where: { userId, readAt: null },
    });
    return { unread };
  }

  /**
   * The subscriber's own notification switches.
   *
   * Absent keys are the norm and mean "send it": the column is nullable, so a
   * customer who never opened the screen — which is nearly all of them — reads
   * back as everything on. The cabinet fills the gaps with `true`, and this
   * returns only what was actually stored so the two cannot disagree about
   * what a missing key means.
   */
  public async getNotificationPrefs(
    reference: string,
  ): Promise<{ prefs: Record<string, boolean>; available: readonly string[] }> {
    const userId = await this.resolveUserId(reference);
    const user = await this.prismaService.user.findUnique({
      where: { id: userId },
      select: { notificationPrefs: true },
    });
    if (user === null) {
      throw new NotFoundException('User not found');
    }
    return {
      prefs: readSubscriberNotificationPrefs(user.notificationPrefs),
      // The switches this build honours. Shipped WITH the values so a cabinet
      // that is a release ahead renders only what the panel can actually act
      // on, instead of a switch that silently does nothing — the exact defect
      // this whole screen had. A reminder the operator has not turned on is
      // one of those (`subscriberSwitchesOffered`).
      available: await this.notificationSwitchesOffered(),
    };
  }

  /**
   * Merge a patch into the stored switches.
   *
   * MERGED, not replaced: the cabinet sends the one switch the person just
   * moved, and a replace would silently reset every other switch to its
   * default on a screen that shows them all as still set.
   */
  public async updateNotificationPrefs(
    reference: string,
    patch: unknown,
  ): Promise<{ prefs: Record<string, boolean>; available: readonly string[] }> {
    const userId = await this.resolveUserId(reference);
    const user = await this.prismaService.user.findUnique({
      where: { id: userId },
      select: { notificationPrefs: true },
    });
    if (user === null) {
      throw new NotFoundException('User not found');
    }
    // The INCOMING patch is narrowed — the body comes from a browser, and a
    // column nobody reads is still a column somebody filled. What is already
    // STORED is not: rezeis runs installs on different panel versions, and
    // narrowing the base to the switches THIS build knows would delete a newer
    // panel's switch the first time the subscriber touched any switch on an
    // older one. A key this build cannot read is still that person's answer.
    const stored =
      user.notificationPrefs !== null &&
      typeof user.notificationPrefs === 'object' &&
      !Array.isArray(user.notificationPrefs)
        ? (user.notificationPrefs as Record<string, unknown>)
        : {};
    const accepted = readSubscriberNotificationPrefs(patch);
    const persisted = { ...stored, ...accepted };
    await this.prismaService.user.update({
      where: { id: userId },
      data: { notificationPrefs: persisted as Prisma.InputJsonObject },
    });
    // The RESPONSE is narrowed again: the cabinet only draws what it knows.
    const next = { ...readSubscriberNotificationPrefs(stored), ...accepted };
    return { prefs: next, available: await this.notificationSwitchesOffered() };
  }

  /**
   * The subscriber's switches this install offers: all of them, but a reminder
   * that is off until the operator turns it on and still off. The operator's
   * switches unreadable, those are left out — never a switch for nothing.
   */
  private async notificationSwitchesOffered(): Promise<readonly string[]> {
    let toggles: Record<string, unknown> = {};
    try {
      toggles = await readUserNotificationToggleMap(this.prismaService);
    } catch {
      // Left empty: every default-off reminder reads as off.
    }
    return [...subscriberSwitchesOffered(toggles)];
  }

  public async markAllRead(telegramId: string): Promise<{ updated: number }> {
    const userId = await this.resolveUserId(telegramId);
    const result = await this.prismaService.userNotificationEvent.updateMany({
      where: { userId, readAt: null },
      data: { readAt: new Date() },
    });
    return { updated: result.count };
  }

  public async markOneRead(
    telegramId: string,
    notificationId: string,
  ): Promise<{ ok: true }> {
    const userId = await this.resolveUserId(telegramId);
    const event = await this.prismaService.userNotificationEvent.findUnique({
      where: { id: notificationId },
      select: { id: true, userId: true },
    });
    if (event === null || event.userId !== userId) {
      throw new NotFoundException('Notification not found');
    }
    // A cabinet click can race another device's receipt. Preserve the first read.
    await this.prismaService.userNotificationEvent.updateMany({
      where: { id: notificationId, userId, readAt: null },
      data: { readAt: new Date() },
    });
    return { ok: true };
  }

  // ── Transactions ─────────────────────────────────────────────────────────

  /**
   * One page of the subscriber's own payment history.
   *
   * It used to take the first fifty rows and stop: a customer with fifty-one
   * payments had a history that simply ended, and one looking for a refund had
   * to scroll past everything else. The page, its size and the state filter are
   * the cabinet's, clamped here (`MAX_TRANSACTION_PAGE_SIZE`), and `total`
   * answers how many rows the filter matches so the cabinet can stop paging
   * instead of guessing.
   */
  public async listTransactions(input: {
    readonly reference: string;
    readonly page?: number | undefined;
    readonly cursor?: string | undefined;
    readonly limit?: number | undefined;
    readonly status?: TransactionStatus | undefined;
  }): Promise<InternalUserTransactionsPageInterface> {
    const userId = await this.resolveUserId(input.reference);
    const page = clampInteger(input.page, 1, input.cursor ? MAX_ACTIVITY_CURSOR_PAGE : MAX_TRANSACTION_PAGE, 1);
    const limit = clampInteger(input.limit, 1, MAX_TRANSACTION_PAGE_SIZE, DEFAULT_TRANSACTION_PAGE_SIZE);
    const { boundary, skip } = activityWindow(input.cursor, page, limit);
    const where = {
      userId,
      ...(input.status === undefined ? {} : { status: input.status }),
    };
    const [transactions, total] = await Promise.all([
      this.prismaService.transaction.findMany({
        where: { ...where, ...boundary },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip,
        take: limit + 1,
      }),
      this.prismaService.transaction.count({ where }),
    ]);
    return {
      nextCursor: nextCursor(transactions, limit),
      transactions: transactions.slice(0, limit).map((transaction): InternalUserTransactionInterface => ({
        id: transaction.id,
        paymentId: transaction.paymentId,
        status: transaction.status,
        purchaseType: transaction.purchaseType,
        channel: transaction.channel,
        gatewayType: transaction.gatewayType,
        currency: transaction.currency,
        amount: transaction.amount.toString(),
        title: readTransactionTitle(transaction.planSnapshot),
        // A draft's own provider link, kept on the row for exactly this: an
        // unpaid payment can be finished later, and its URL is nowhere else by
        // the time the tab that started it is gone. `checkoutUrl` is captured
        // at draft time and is the same value the payment status reports.
        checkoutUrl: readOptionalString(transaction.checkoutUrl),
        // The fiscal receipt, when the panel filed one and no refund voided
        // it. `moyNalogReceiptUuid` lives in the transaction's own gateway
        // payload; a cancelled receipt is not a document about money that was
        // paid, so it is not offered.
        receiptUuid: readFiscalReceiptUuid(transaction.gatewayData),
        createdAt: transaction.createdAt.toISOString(),
        updatedAt: transaction.updatedAt.toISOString(),
      })),
      total,
      page,
      limit,
    };
  }

  /**
   * User-facing "My add-ons" history: every durable add-on entitlement across
   * the user's own subscriptions (own data only, resolved from the identity).
   * Read-only + user-safe projection; naturally empty until the entitlement
   * ledger is populated (direct purchases, stage 2).
   */
  public async listAddOnEntitlements(
    telegramId: string,
  ): Promise<{
    entitlements: readonly InternalUserAddOnEntitlementInterface[];
    /** The operator's «Часовой пояс» for these dates; `null` = UTC. The offer carries the same. */
    displayTimeZone: string | null;
  }> {
    const userId = await this.resolveUserId(telegramId);
    const subscriptions = await this.prismaService.subscription.findMany({
      where: { userId },
      // `secondPart`: on a subscription of two parts a traffic add-on is shown
      // with the part it was bought for (`entitlementTargetPart`).
      select: { id: true, secondPart: true },
    });
    const secondPartOf = new Map(subscriptions.map((subscription) => [subscription.id, subscription.secondPart]));
    const displayTimeZone = await this.readDisplayTimeZone();
    if (subscriptions.length === 0) {
      return { entitlements: [], displayTimeZone };
    }
    const subscriptionIds = subscriptions.map((subscription) => subscription.id);
    const liveStates = ['ACTIVE', 'EXPIRING'] as const;
    // The epoch's reset instant comes along: it is the date a reset-bound
    // add-on is shown with, and what tells the two bounds apart.
    const include = { expiryEpoch: { select: { plannedEndsAt: true } } } as const;
    const liveRows = await this.prismaService.addOnEntitlement.findMany({
      where: {
        subscriptionId: { in: subscriptionIds },
        state: { in: [...liveStates] },
      },
      include,
      orderBy: { purchasedAt: 'desc' },
    });
    const terminalTake = Math.max(0, 100 - liveRows.length);
    const terminalRows = terminalTake === 0
      ? []
      : await this.prismaService.addOnEntitlement.findMany({
          where: {
            subscriptionId: { in: subscriptionIds },
            state: { notIn: [...liveStates] },
          },
          include,
          orderBy: { purchasedAt: 'desc' },
          take: terminalTake,
        });
    const rows = [...liveRows, ...terminalRows].sort(
      (left, right) => right.purchasedAt.getTime() - left.purchasedAt.getTime(),
    );
    return {
      entitlements: rows.map((entitlement): InternalUserAddOnEntitlementInterface => {
        const epochPlannedEndsAt = entitlement.expiryEpoch?.plannedEndsAt ?? null;
        const endsBound = entitlementEndBound({
          lifetime: entitlement.lifetime,
          expiresAt: entitlement.expiresAt,
          epochPlannedEndsAt,
        });
        return {
          id: entitlement.id,
          subscriptionId: entitlement.subscriptionId,
          addOnId: entitlement.addOnId,
          receiptName: entitlement.receiptName,
          type: entitlement.type,
          valuePerUnit: entitlement.valuePerUnit,
          quantity: entitlement.quantity,
          lifetime: entitlement.lifetime,
          state: entitlement.state,
          currency: entitlement.currency,
          totalAmount: entitlement.totalAmount.toString(),
          purchasedAt: entitlement.purchasedAt.toISOString(),
          activatedAt: entitlement.activatedAt === null ? null : entitlement.activatedAt.toISOString(),
          expiresAt: entitlement.expiresAt === null ? null : entitlement.expiresAt.toISOString(),
          endsBound,
          resetAt: endsBound === 'reset' && epochPlannedEndsAt !== null ? epochPlannedEndsAt.toISOString() : null,
          ...(() => {
            const targetPart = entitlementTargetPart(entitlement, secondPartOf.get(entitlement.subscriptionId));
            return targetPart === undefined ? {} : { targetPart };
          })(),
        };
      }),
      displayTimeZone,
    };
  }

  /** The operator's «Часовой пояс», or `null` (UTC) — never a reason to fail the list. */
  private async readDisplayTimeZone(): Promise<string | null> {
    try {
      return (await this.settingsService.getPlatformBranding()).timezone;
    } catch {
      return null;
    }
  }

  // ── Trial ────────────────────────────────────────────────────────────────

  public async getTrialEligibility(
    telegramId: string,
  ): Promise<{ eligible: boolean; reason: string | null }> {
    const userId = await this.resolveUserId(telegramId);
    const eligibility = await this.computeTrialEligibility(userId);
    return { eligible: eligibility.eligible, reason: eligibility.reason };
  }

  /**
   * Activates a trial subscription on behalf of the resolved Telegram
   * user. The call is delegated to the existing
   * `SubscriptionMutationsService.grantTrial`, which:
   *   - guards via `TrialGrant` (one trial per user, lifetime),
   *   - creates the local `Subscription` row with `isTrial=true`,
   *   - enqueues a Remnawave profile-sync job so the connect URL is
   *     filled in once the upstream profile is created.
   *
   * Returns `{ subscriptionId, status }`. We surface a structured error
   * (rather than throwing) when the user is ineligible so the bot can
   * render a friendly message without crashing the conversation.
   */
  public async activateTrial(
    telegramId: string,
    grantTrial: (input: { userId: string; planId: string; durationDays: number }) => Promise<{ subscriptionId: string }>,
  ): Promise<{ activated: boolean; subscriptionId?: string; reason?: string }> {
    const userId = await this.resolveUserId(telegramId);
    const eligibility = await this.computeTrialEligibility(userId);
    if (!eligibility.eligible) {
      // Logged: a refusal used to be invisible on both sides — the client showed
      // one generic sentence for every cause, and nothing reached the log, so
      // "the offer is shown but activating fails" could not be diagnosed at all.
      this.logger.log(
        `trial activation refused for user ${userId}: ${eligibility.reason ?? 'INELIGIBLE'}`,
      );
      return { activated: false, reason: eligibility.reason ?? 'INELIGIBLE' };
    }
    // One shared selection for every trial-granting path, the admin panel's
    // button included — see `selectGrantableTrialPlan`. The ordering used to be
    // restated at each site under a comment saying it must match the others;
    // the panel's site got neither the comment nor the ordering, and handed out
    // a different plan.
    const trialPlan = await selectGrantableTrialPlan(this.prismaService);
    const durationDays = trialPlan?.durationDays ?? 0;
    if (trialPlan === null || durationDays <= 0) {
      this.logger.warn(`trial activation refused for user ${userId}: TRIAL_NOT_CONFIGURED`);
      return { activated: false, reason: 'TRIAL_NOT_CONFIGURED' };
    }
    try {
      const result = await grantTrial({
        userId,
        planId: trialPlan.id,
        durationDays,
      });
      return { activated: true, subscriptionId: result.subscriptionId };
    } catch (error: unknown) {
      // `grantTrial` enforces the claim limit by throwing. Propagating that as a
      // bare 400 gave the cabinet nothing to act on, so it kept offering a retry
      // that could never succeed. Return it as a reason instead.
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes(TRIAL_CLAIM_LIMIT_MESSAGE)) {
        this.logger.log(`trial activation refused for user ${userId}: TRIAL_ALREADY_USED (grant guard)`);
        return { activated: false, reason: 'TRIAL_ALREADY_USED' };
      }
      throw error;
    }
  }

  // ── Devices (telegram-id wrappers around the existing devices service) ──

  public async resolveUserIdForDevices(telegramId: string): Promise<string> {
    return this.resolveUserId(telegramId);
  }

  // ── Internal trial helpers ───────────────────────────────────────────

  /**
   * Trial eligibility for the FREE grant path, honouring the trial plan's
   * `trialSettings`:
   *   • `maxClaims`         — a user may claim the trial up to N times
   *                           (counted by their `isTrial` subscriptions,
   *                           including deleted ones — a consumed trial
   *                           always counts).
   *   • `availabilityScope` — `INVITED` restricts the trial to users who
   *                           registered via a referral or partner link.
   * The "no active subscription" guard is free-grant specific (a paid
   * trial flows through the normal purchase pipeline and respects the
   * multi-subscription capacity instead).
   *
   * Note: a trial plan with `free: false` is NOT claimable for free — it
   * must be purchased through the payment pipeline like any NEW plan.
   */
  private async computeTrialEligibility(
    userId: string,
  ): Promise<{ eligible: boolean; reason: string | null }> {
    // The duration matters here, not only at activation: the grant needs a
    // duration row (`durations[0].days`), so a trial plan without one is not
    // configured. Checking it only on activation meant eligibility could answer
    // "yes", the cabinet showed the offer, and the button then failed every
    // single time with no way for the user to make progress.
    // The SAME selection activation makes, because it is now literally the same
    // function — `selectGrantableTrialPlan`. Both lookups used to be unordered
    // `findFirst`s with different shapes, so with more than one active TRIAL
    // plan (a remnashop import can create them; the admin API's uniqueness check
    // is a raced `findFirst`) they could resolve to different rows — eligibility
    // saying yes about one plan while activation refused about another, which is
    // the same "offer shown, button always fails" divergence this method exists
    // to prevent. Converging them on a RESTATED `orderBy` plus a comment fixed
    // these two and left the admin panel's copy behind; sharing the query is
    // what fixed that.
    //
    // `days` is checked, not just the row's existence: the grant copies it
    // straight into the expiry, and imported durations are not validated, so a
    // `days: 0` row would burn the user's one lifetime claim on a subscription
    // that expires the instant it is created.
    const trialPlan = await selectGrantableTrialPlan(this.prismaService);
    if (trialPlan === null || (trialPlan.durationDays ?? 0) <= 0) {
      return { eligible: false, reason: 'TRIAL_NOT_CONFIGURED' };
    }
    const settings = readTrialSettings(trialPlan.trialSettings);
    if (!settings.free) {
      // Paid trial — not grantable for free; the user must purchase it.
      return { eligible: false, reason: 'TRIAL_REQUIRES_PAYMENT' };
    }

    const [trialClaims, activeSubscriptions, invited, userRow] = await Promise.all([
      countCommittedTrialClaimUnits(this.prismaService, userId),
      this.prismaService.subscription.count({
        where: { userId, status: { in: ['ACTIVE', 'LIMITED'] } },
      }),
      settings.availabilityScope === 'INVITED'
        ? isInvitedUser(this.prismaService, userId)
        : Promise.resolve(true),
      this.prismaService.user.findUnique({
        where: { id: userId },
        // `isBlocked` alongside the Telegram id, in the query that was already
        // being issued — see the refusal below.
        select: { telegramId: true, isBlocked: true },
      }),
    ]);

    // A BLOCKED CUSTOMER GETS NOTHING, and the free thing was the one door left
    // open. The block gate was applied to the four paid entry points and to the
    // bot's bootstrap; the trial was reasoned about as an eligibility question
    // and never as an access one. But this is the path that hands out actual
    // service: `grantTrial` writes an ACTIVE subscription and queues a CREATE
    // job, so a blocked customer whose old subscription had already lapsed
    // could claim a trial from a cabinet session and be back on the VPN.
    //
    // Refused here rather than at the controller because both the eligibility
    // probe and the activation call run through this method — the offer stops
    // being shown and the button stops working in one place, instead of the
    // cabinet advertising something the next call refuses.
    if (userRow?.isBlocked === true) {
      return { eligible: false, reason: 'ACCOUNT_BLOCKED' };
    }
    if (activeSubscriptions > 0) {
      return { eligible: false, reason: 'ALREADY_HAS_SUBSCRIPTION' };
    }
    const claim = evaluateTrialClaim(settings, {
      priorTrialClaims: trialClaims,
      isInvited: invited,
      hasTelegram: userRow?.telegramId !== null && userRow?.telegramId !== undefined,
    });
    if (!claim.allowed) {
      return { eligible: false, reason: claim.reason };
    }
    return { eligible: true, reason: null };
  }

  // ── Bot block flag ──────────────────────────────────────────────────────

  /**
   * Lightweight existence probe used before `bootstrapByTelegram` to
   * tell reiwa-bot whether a Telegram user is brand-new (no `User` row
   * yet) or returning. Used by the platform `INVITED` / `REG_BLOCKED`
   * gate so the bot can show a mode banner instead of creating a User.
   */
  public async userExists(
    reference: string,
  ): Promise<{ exists: boolean; createdAt: string | null }> {
    const user = await this.prismaService.user.findUnique({
      where: buildUserReferenceWhere(reference),
      select: { id: true, createdAt: true },
    });
    // `createdAt` is what «Проверять только новых» compares: an account that
    // existed before the switch passes the channel gate. Additive — a reiwa
    // that predates the field reads `exists` and nothing else.
    return { exists: user !== null, createdAt: user === null ? null : user.createdAt.toISOString() };
  }

  /**
   * Idempotently marks the user as having blocked the bot. Used by
   * reiwa when Telegram returns 403 on a `/notify` delivery — saves
   * future attempts and feeds the broadcast `where` filter that
   * already excludes blocked users.
   */
  public async markBotBlocked(telegramId: string): Promise<void> {
    const telegramIdBig = this.parseTelegramId(telegramId);
    await this.prismaService.user.updateMany({
      where: { telegramId: telegramIdBig, isBotBlocked: false },
      data: { isBotBlocked: true },
    });
  }

  // ── Usage-surface tracking ────────────────────────────────────────────────

  /**
   * Record the surface the user is currently using (called once per cabinet
   * session): `surface` (tma/pwa/browser), `formFactor` (mobile/tablet/desktop)
   * and `os`. Refreshes the latest-seen snapshot + `lastSeenAt`, and stamps
   * `pwaInstalledAt` once the first time the surface is an installed PWA.
   * Idempotent and cheap. Unknown values are clamped server-side.
   */
  public async recordSurfaceSeen(
    reference: string,
    input: { surface: string; formFactor: string; os: string; clientIp?: string | null },
  ): Promise<void> {
    const surface = normalizeSurface(input.surface);
    const formFactor = normalizeFormFactor(input.formFactor);
    const os = normalizeOs(input.os);
    const now = new Date();
    try {
      // Refresh the latest-seen surface snapshot on every report.
      const touched = await this.prismaService.user.update({
        where: buildUserReferenceWhere(reference),
        data: { lastSurface: surface, lastFormFactor: formFactor, lastOs: os, lastSeenAt: now },
        select: { id: true },
      });
      // Stamp the first-install instant only when the surface is an installed
      // PWA and it isn't set yet — keeps the milestone stable without a
      // read-modify-write race. The OS of this open goes into the SAME write:
      // `lastOs` is overwritten by every later visit, from Telegram and the
      // browser too, and the audit row the milestone leaves is deleted by the
      // retention sweep — this column is the only lasting record of where the
      // app was first opened (the analytics installs-by-OS ring reads it).
      if (surface === 'pwa') {
        const stamped = await this.prismaService.user.updateMany({
          where: { id: touched.id, pwaInstalledAt: null },
          data: { pwaInstalledAt: now, pwaInstalledOs: os },
        });
        // The conditional write is ALSO the "first time" test: a count of one
        // means this very report is the one that set the milestone, so the
        // event fires exactly once per account. Reading the column back
        // afterwards instead would race the customer's other open tabs — the
        // report fires once per cabinet session, not once per lifetime.
        if (stamped.count === 1) {
          this.systemEventsService.info(
            EVENT_TYPES.USER_PWA_INSTALLED,
            'USER',
            'Клиент открыл кабинет из установленного приложения',
            { userId: touched.id, os, formFactor },
          );
        }
      }
    } catch (err: unknown) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025') {
        throw new NotFoundException('User not found');
      }
      throw err;
    }

    // ── Where they were, when the address says anything ─────────────────
    //
    // Attached HERE rather than to every request, and that cadence is the
    // point: the surface report fires once per cabinet session, so the table
    // stays proportional to visits rather than to page views.
    //
    // Most sightings are refused, and on a VPN product that is correct: a
    // customer browsing while connected arrives from one of our own exit
    // nodes, and recording that would file a node's worth of customers under
    // one address. `classifyCascadeIp` makes that call.
    //
    // Awaited but never allowed to fail the report: the surface snapshot above
    // is the thing the caller asked for.
    if (this.ipObservations !== undefined && typeof input.clientIp === 'string') {
      const userId = await this.prismaService.user
        .findUnique({ where: buildUserReferenceWhere(reference), select: { id: true } })
        .catch(() => null);
      if (userId !== null) {
        await this.ipObservations.record(userId.id, input.clientIp).catch(() => false);
      }
    }
  }

  public async getAvatar(reference: string, full: boolean) {
    const policy = await this.settingsService.getBrandingSettings();
    const user = await this.prismaService.user.findUnique({
      where: buildUserReferenceWhere(reference),
      select: {
        telegramId: true,
        avatar: { select: {
          telegramPhoto: true, photoTelegramId: true,
          image: full && policy.avatarPhotos, thumbnail: !full && policy.avatarPhotos,
        } },
      },
    });
    if (!user) throw new NotFoundException('User not found');
    const avatar = user.avatar;
    const bytes = policy.avatarPhotos && (full ? avatar?.image : avatar?.thumbnail);
    const telegram = policy.avatarPhotos && policy.avatarTelegram && user.telegramId !== null &&
      user.telegramId === avatar?.photoTelegramId ? avatar.telegramPhoto : null;
    return {
      src: bytes ? `data:image/webp;base64,${Buffer.from(bytes).toString('base64')}` : telegram,
      custom: Boolean(bytes),
      hasTelegram: Boolean(telegram),
      canUpload: policy.avatarPhotos && policy.avatarUpload,
      useLogo: policy.avatarUseLogo,
    };
  }

  public async saveAvatar(reference: string, image: unknown) {
    const userId = await this.resolveUserId(reference);
    if (image === null) {
      await this.prismaService.userAvatar.updateMany({
        where: { userId }, data: { image: null, thumbnail: null },
      });
    } else {
      const policy = await this.settingsService.getBrandingSettings();
      if (!policy.avatarPhotos || !policy.avatarUpload) throw new ForbiddenException('Avatar uploads disabled');
      const photos = await encodeAvatar(image);
      await this.prismaService.userAvatar.upsert({
        where: { userId }, create: { userId, ...photos }, update: photos,
      });
    }
    return this.getAvatar(reference, false);
  }

  public async syncTelegramPhoto(telegramId: string, photo: unknown) {
    const userId = await this.resolveUserId(telegramId);
    const policy = await this.settingsService.getBrandingSettings();
    const url = policy.avatarPhotos && policy.avatarTelegram ? telegramPhotoUrl(photo) : null;
    // A verified launch with no photo also revokes the previous Telegram fallback.
    if (!url) {
      await this.prismaService.userAvatar.updateMany({
        where: { userId, photoTelegramId: BigInt(telegramId) },
        data: { telegramPhoto: null, photoTelegramId: null },
      });
    } else {
      const fields = { telegramPhoto: url, photoTelegramId: BigInt(telegramId) };
      await this.prismaService.userAvatar.upsert({
        where: { userId }, create: { userId, ...fields }, update: fields,
      });
    }
    return { ok: true };
  }

  // ── Helpers ──────────────────────────────────────────────────────────────

  private async resolveUserId(telegramId: string): Promise<string> {
    const user = await this.prismaService.user.findUnique({
      where: buildUserReferenceWhere(telegramId),
      select: { id: true },
    });
    if (user === null) {
      throw new NotFoundException(`User not found for reference=${telegramId}`);
    }
    return user.id;
  }

  private parseTelegramId(telegramId: string): bigint {
    if (!/^\d{1,19}$/.test(telegramId)) {
      throw new BadRequestException('telegramId must be a positive numeric string up to 19 digits');
    }
    try {
      return BigInt(telegramId);
    } catch {
      throw new BadRequestException(`telegramId is not a valid bigint: ${telegramId}`);
    }
  }

  private parseLocale(value: string | null | undefined): Locale | null {
    if (typeof value !== 'string' || value.trim().length === 0) {
      return null;
    }
    const upper = value.trim().toUpperCase();
    const candidates: readonly Locale[] = Object.values(Locale);
    const match = candidates.find((c) => c === upper);
    if (match !== undefined) {
      return match;
    }
    if (this.logger.warn) {
      this.logger.warn(`Ignoring unknown locale "${value}" — keeping the existing one`);
    }
    return null;
  }
}

/** Clamp a client-reported usage surface to a known value. */
function normalizeSurface(surface: string): string {
  const value = (surface ?? '').trim().toLowerCase();
  return value === 'tma' || value === 'pwa' || value === 'browser' ? value : 'browser';
}

/** Clamp a client-reported form factor to a known value. */
function normalizeFormFactor(formFactor: string): string {
  const value = (formFactor ?? '').trim().toLowerCase();
  return value === 'mobile' || value === 'tablet' || value === 'desktop' ? value : 'desktop';
}

/** Clamp a client-reported OS to a known value. */
function normalizeOs(os: string): string {
  const value = (os ?? '').trim().toLowerCase();
  return ['ios', 'android', 'windows', 'macos', 'linux'].includes(value) ? value : 'other';
}

/**
 * Derives a human-readable transaction title from its `planSnapshot`. Both the
 * add-on purchase marker and the plan-purchase snapshot carry a `name`, so a
 * single read covers add-on top-ups ("Extra 50GB") and plan purchases alike.
 * Combined-renewal drafts (no `name`) return `null` → the client uses a
 * purchase-type / gateway fallback.
 */
function readTransactionTitle(planSnapshot: Prisma.JsonValue): string | null {
  if (
    typeof planSnapshot !== 'object' ||
    planSnapshot === null ||
    Array.isArray(planSnapshot)
  ) {
    return null;
  }
  const name = (planSnapshot as Record<string, unknown>)['name'];
  return typeof name === 'string' && name.length > 0 ? name : null;
}

/** A non-empty string from the wire, or `null`. */
function readOptionalString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * The «Мой налог» receipt filed for a transaction, read off its own gateway
 * payload. `moyNalogReceiptUuid` is written by the receipt worker; a
 * `moyNalogCancelledAt` beside it means that income was voided (the money went
 * back), so the receipt is no longer a document about a payment and is not
 * offered. Anything unreadable — no payload, a payload of the wrong shape —
 * simply has no receipt.
 */
function readFiscalReceiptUuid(gatewayData: Prisma.JsonValue): string | null {
  if (typeof gatewayData !== 'object' || gatewayData === null || Array.isArray(gatewayData)) {
    return null;
  }
  const record = gatewayData as Record<string, unknown>;
  if (readOptionalString(record['moyNalogCancelledAt']) !== null) return null;
  return readOptionalString(record['moyNalogReceiptUuid']);
}

/**
 * A whole number inside `[min, max]`, or `fallback` when it is not one.
 *
 * A value BELOW `min` is the caller getting the question wrong — «page 0», a
 * negative size, a fraction — so it falls back rather than being clamped up to
 * the minimum: clamping «limit 0» to one row answers a request nobody made. A
 * value ABOVE `max` is clamped, because «as many as you can» is a real request
 * and the ceiling is the answer to it.
 */
function clampInteger(
  value: number | undefined,
  min: number,
  max: number,
  fallback: number,
): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min) return fallback;
  return Math.min(max, value);
}
