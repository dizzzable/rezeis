import { createHash, randomBytes } from 'node:crypto';

import { ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';

import { PrismaService } from '../../../common/prisma/prisma.service';
import { BlockedIdentityKind } from '@prisma/client';
import { BlockedIdentityService } from '../../blocked-identities/services/blocked-identity.service';
import { EmailService } from '../../email/services/email.service';
import { EVENT_TYPES, SystemEventsService } from '../../../common/services/system-events.service';
import {
  LinkEmailInitiateDto,
  LinkEmailVerifyDto,
  LinkTelegramConsumeDto,
  LinkTelegramGenerateDto,
} from '../dto/linking.dto';
import {
  LinkEmailInitiateResultInterface,
  LinkEmailVerifyResultInterface,
  LinkTelegramConsumeResultInterface,
  LinkTelegramGenerateResultInterface,
} from '../interfaces/linking.interface';

/** What `emailInitiate` needs to know about the account the challenge hangs off. */
interface LinkableWebAccount {
  readonly id: string;
  readonly emailVerifiedAt: Date | null;
  readonly login: string | null;
  readonly passwordHash: string | null;
}

/**
 * LinkingService
 * ──────────────
 * Owns the *opt-in* identity-channel attachments for an existing
 * `reiwa_id` (`User.id`):
 *
 *  - **Telegram link**: the SPA settings page generates a 6-digit code
 *    and instructs the user to type it into the bot. The bot calls
 *    `consume` on behalf of the receiving Telegram identity. On
 *    success, `User.telegramId` is set on the *web-first* User row.
 *
 *  - **Email link / verification**: the SPA settings page asks for an
 *    email; we issue a 6-digit code via `EmailService` and persist its
 *    hash. `verify` consumes the challenge and stamps
 *    `WebAccount.email` + `emailVerifiedAt`. We deliberately do NOT
 *    migrate the email onto `User.email` — keeping it on `WebAccount`
 *    matches the recovery / login lookup paths. A customer who came through
 *    the bot or the Mini App has no `WebAccount` at all; the first attempt
 *    makes a credential-less shell for the challenge to hang off (see
 *    `ensureWebAccount`). Login and password are chosen later, and only then
 *    does "forgot password" find the account by that address.
 *
 * Storage:
 *   We reuse the `AuthChallenge` table (`auth_challenges`) for both
 *   purposes. The `purpose` discriminator is `telegram_link` /
 *   `email_link`; `destination` carries the email address (or the
 *   user-id sentinel for telegram). TTL defaults to 10 min.
 *
 * Security:
 *   - Codes are stored as `sha256(code)` — we never persist the raw
 *     value beyond the response payload returned to the web caller.
 *   - We decrement `attemptsLeft` on bad guesses and refuse codes once
 *     the counter hits zero.
 *   - All mutations run inside a `$transaction` so a partial failure
 *     never leaves a half-linked state.
 */
@Injectable()
export class LinkingService {
  private readonly logger = new Logger(LinkingService.name);
  private static readonly CODE_TTL_MS = 10 * 60 * 1000;
  private static readonly DEFAULT_ATTEMPTS_LEFT = 5;
  private static readonly TELEGRAM_PURPOSE = 'telegram_link';
  private static readonly EMAIL_PURPOSE = 'email_link';

  public constructor(
    private readonly prismaService: PrismaService,
    private readonly emailService: EmailService,
    @Optional() private readonly events?: SystemEventsService,
    @Optional() private readonly blockedIdentityService?: BlockedIdentityService,
  ) {}

  // ── Telegram ─────────────────────────────────────────────────────────

  public async telegramGenerate(
    input: LinkTelegramGenerateDto,
  ): Promise<LinkTelegramGenerateResultInterface> {
    const webAccount = await this.prismaService.webAccount.findUnique({
      where: { userId: input.userId },
      select: { id: true },
    });
    if (webAccount === null) {
      throw new NotFoundException('Web account not found for this userId');
    }
    const code = this.makeNumericCode(6);
    const codeHash = this.hash(code);
    const expiresAt = new Date(Date.now() + LinkingService.CODE_TTL_MS);

    await this.prismaService.$transaction(async (tx) => {
      // Invalidate any prior pending telegram_link challenges for this
      // web-account so the user always gets a single live code.
      await tx.authChallenge.updateMany({
        where: {
          webAccountId: webAccount.id,
          purpose: LinkingService.TELEGRAM_PURPOSE,
          consumedAt: null,
        },
        data: { consumedAt: new Date() },
      });
      await tx.authChallenge.create({
        data: {
          webAccountId: webAccount.id,
          purpose: LinkingService.TELEGRAM_PURPOSE,
          channel: 'telegram',
          // The destination for telegram-link challenges is the userId
          // because we don't have a Telegram address yet — that's the
          // whole point of the flow. Lookup happens by `userId` plus
          // `purpose`, never by destination, so this stays consistent.
          destination: input.userId,
          codeHash,
          attemptsLeft: LinkingService.DEFAULT_ATTEMPTS_LEFT,
          expiresAt,
        },
      });
    });

    return { code, expiresAt: expiresAt.toISOString() };
  }

  public async telegramConsume(
    input: LinkTelegramConsumeDto,
  ): Promise<LinkTelegramConsumeResultInterface> {
    const codeHash = this.hash(input.code);
    const telegramIdBig = BigInt(input.telegramId);

    // The other door onto the same act — see `WebAuthService.telegramClaim`.
    // A blocked customer's Telegram id must not be attachable to a fresh
    // account, or the cascade's TELEGRAM_ID row is inert against the exact move
    // it exists to stop. Answered as an invalid code, which is what this path
    // says for everything it refuses: a distinct reason would tell an evader
    // which identity is listed.
    const listed = await this.blockedIdentityService?.find(
      BlockedIdentityKind.TELEGRAM_ID,
      input.telegramId.toString(),
    );
    if (listed !== null && listed !== undefined) {
      this.logger.warn(
        `Telegram link refused: the Telegram id is on the blocklist (entry ${listed.id})`,
      );
      return { success: false, reason: 'INVALID_OR_EXPIRED_CODE' as const };
    }

    let newlyLinkedUserId: string | null = null;
    const result = await this.prismaService.$transaction(async (tx) => {
      // Find the latest non-consumed challenge for this code hash. Done
      // upfront so we can early-reject before touching any User rows.
      const challenge = await tx.authChallenge.findFirst({
        where: {
          purpose: LinkingService.TELEGRAM_PURPOSE,
          codeHash,
          consumedAt: null,
          expiresAt: { gt: new Date() },
        },
        orderBy: { createdAt: 'desc' },
      });
      if (challenge === null) {
        return { success: false, reason: 'INVALID_OR_EXPIRED_CODE' as const };
      }
      if (challenge.attemptsLeft <= 0) {
        return { success: false, reason: 'INVALID_OR_EXPIRED_CODE' as const };
      }

      // Resolve the WebAccount → User behind the challenge.
      const webAccount = await tx.webAccount.findUnique({
        where: { id: challenge.webAccountId },
        select: { userId: true, user: { select: { telegramId: true } } },
      });
      if (webAccount === null) {
        return { success: false, reason: 'USER_NOT_FOUND' as const };
      }

      // Refuse silent merges: if the incoming Telegram id already owns a
      // *different* User, we cannot move history without explicit operator
      // intervention. The bot user can register web credentials directly
      // via the Mini App instead.
      const conflicting = await tx.user.findUnique({
        where: { telegramId: telegramIdBig },
        select: { id: true },
      });
      if (conflicting !== null && conflicting.id !== webAccount.userId) {
        return { success: false, reason: 'TELEGRAM_ALREADY_LINKED' as const };
      }

      // Already linked to the same user — idempotent success.
      if (webAccount.user.telegramId === telegramIdBig) {
        await tx.authChallenge.update({
          where: { id: challenge.id },
          data: { consumedAt: new Date() },
        });
        return { success: true, userId: webAccount.userId };
      }

      // Attach the telegram id and consume the challenge.
      await tx.user.update({
        where: { id: webAccount.userId },
        data: { telegramId: telegramIdBig },
      });
      await tx.authChallenge.update({
        where: { id: challenge.id },
        data: { consumedAt: new Date() },
      });
      newlyLinkedUserId = webAccount.userId;
      return { success: true, userId: webAccount.userId };
    });

    // Emit only when a NEW link was actually made (not the idempotent re-link),
    // so the dev gets a "🔗 Привязан Telegram" card once per real attachment.
    if (newlyLinkedUserId !== null) {
      this.events?.info(
        EVENT_TYPES.USER_TELEGRAM_LINKED,
        'USER',
        `Telegram linked to web account`,
        {
          userId: newlyLinkedUserId,
          telegramId: input.telegramId,
          source: 'web_cabinet',
        },
      );
    }
    return result;
  }

  // ── Email ────────────────────────────────────────────────────────────

  public async emailInitiate(
    input: LinkEmailInitiateDto,
  ): Promise<LinkEmailInitiateResultInterface> {
    // Most customers came through the bot or the Mini App and have only a
    // `User`: bootstrap never creates a `WebAccount`. The challenge hangs off
    // one, so the first link attempt makes the credential-less shell.
    const webAccount = await this.ensureWebAccount(input.userId);
    const emailNormalized = input.email.trim().toLowerCase();
    // A shell has no login and no password: it is not an account anybody signs
    // in to, and the address typed here is not yet theirs. It is kept in the
    // challenge (`destination`) and written to the row only when the code is
    // confirmed (`emailVerify`). Stashing it first, as accounts with
    // credentials do, would let anyone with a Telegram account park any
    // address on a shell without owning it — the address would then be refused
    // to its real owner (`ConflictException` above) and would receive the
    // operator's broadcasts, which read `WebAccount.email` verified or not.
    const deferAddress = webAccount.login === null && webAccount.passwordHash === null;
    const existingEmailOwner = await this.prismaService.webAccount.findFirst({
      where: {
        emailNormalized,
        userId: { not: input.userId },
      },
      select: { id: true },
    });
    if (existingEmailOwner !== null) {
      throw new ConflictException('Email is already linked to another web account');
    }
    const code = this.makeNumericCode(6);
    const codeHash = this.hash(code);
    const expiresAt = new Date(Date.now() + LinkingService.CODE_TTL_MS);

    await this.prismaService.$transaction(async (tx) => {
      await tx.authChallenge.updateMany({
        where: {
          webAccountId: webAccount.id,
          purpose: LinkingService.EMAIL_PURPOSE,
          consumedAt: null,
        },
        data: { consumedAt: new Date() },
      });
      await tx.authChallenge.create({
        data: {
          webAccountId: webAccount.id,
          purpose: LinkingService.EMAIL_PURPOSE,
          channel: 'email',
          destination: emailNormalized,
          codeHash,
          attemptsLeft: LinkingService.DEFAULT_ATTEMPTS_LEFT,
          expiresAt,
        },
      });
      // Stash the candidate email on the WebAccount but leave
      // `emailVerifiedAt` untouched until `verify` succeeds.
      if (!deferAddress) {
        await tx.webAccount.update({
          where: { id: webAccount.id },
          data: {
            email: input.email,
            emailNormalized,
            emailVerifiedAt: null,
          },
        });
      }
    });

    // The code letter follows the customer's own language. Read once, here:
    // the challenge above never needed the row, and the send is the only
    // consumer that does.
    const recipientLanguage = await this.prismaService.user.findUnique({
      where: { id: input.userId },
      select: { language: true },
    });

    try {
      await this.emailService.sendLinkedAccountVerificationCode({
        emailAddress: input.email,
        code,
        expiresAt,
        locale: recipientLanguage?.language === 'EN' ? 'en' : 'ru',
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Email link delivery failed for ${input.userId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { success: false, message: 'Failed to send verification email' };
    }
    return { success: true, message: 'Verification code sent' };
  }

  public async emailVerify(
    input: LinkEmailVerifyDto,
  ): Promise<LinkEmailVerifyResultInterface> {
    const codeHash = this.hash(input.code);
    let verifiedEmail: string | null = null;
    let addressTakenMeanwhile = false;
    const result = await this.prismaService.$transaction(async (tx) => {
      const webAccount = await tx.webAccount.findUnique({
        where: { userId: input.userId },
        select: { id: true, emailNormalized: true },
      });
      if (webAccount === null) {
        return { success: false, verified: false };
      }
      const challenge = await tx.authChallenge.findFirst({
        where: {
          webAccountId: webAccount.id,
          purpose: LinkingService.EMAIL_PURPOSE,
          consumedAt: null,
          expiresAt: { gt: new Date() },
          attemptsLeft: { gt: 0 },
        },
        orderBy: { createdAt: 'desc' },
      });
      if (challenge === null) {
        return { success: false, verified: false };
      }
      if (challenge.codeHash !== codeHash) {
        const now = new Date();
        const attemptsLeft = Math.max(challenge.attemptsLeft - 1, 0);
        await tx.authChallenge.update({
          where: { id: challenge.id },
          data: {
            attemptsLeft: { decrement: 1 },
            consumedAt: attemptsLeft === 0 ? now : null,
          },
        });
        return { success: false, verified: false };
      }
      const now = new Date();
      await tx.authChallenge.update({
        where: { id: challenge.id },
        data: { consumedAt: now },
      });
      // The address was not stashed on the row at `initiate` (a shell, see
      // there): it goes on now, that it is proven. Somebody may have taken it in
      // the meantime — then this code can never succeed, so it is spent.
      const addressWritten = webAccount.emailNormalized === challenge.destination;
      if (!addressWritten) {
        const taken = await tx.webAccount.findFirst({
          where: { emailNormalized: challenge.destination, id: { not: webAccount.id } },
          select: { id: true },
        });
        if (taken !== null) {
          addressTakenMeanwhile = true;
          return { success: false, verified: false };
        }
      }
      await tx.webAccount.update({
        where: { id: webAccount.id },
        data: addressWritten
          ? { emailVerifiedAt: now }
          : {
              email: challenge.destination,
              emailNormalized: challenge.destination,
              emailVerifiedAt: now,
            },
      });
      verifiedEmail = challenge.destination;
      return { success: true, verified: true };
    });
    if (addressTakenMeanwhile) {
      throw new ConflictException('Email is already linked to another web account');
    }

    if (result.verified && verifiedEmail !== null) {
      this.events?.info(
        EVENT_TYPES.USER_EMAIL_LINKED,
        'USER',
        `Email linked to web account`,
        {
          userId: input.userId,
          email: verifiedEmail,
          source: 'web_cabinet',
        },
      );
    }
    return result;
  }

  // ── Helpers ──────────────────────────────────────────────────────────

  /**
   * The user's `WebAccount`, made when there is none: the shell
   * `ExternalAuthService.createShellAccount` makes, with `userId` and nothing
   * else — no login, no password, no address.
   *
   * Two first attempts at once (a double tap, two tabs) race on the unique
   * `userId`; the loser reads the winner's row instead of failing.
   */
  private async ensureWebAccount(userId: string): Promise<LinkableWebAccount> {
    const select = { id: true, emailVerifiedAt: true, login: true, passwordHash: true } as const;
    const existing = await this.prismaService.webAccount.findUnique({ where: { userId }, select });
    if (existing !== null) {
      return existing;
    }
    const user = await this.prismaService.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
    if (user === null) {
      throw new NotFoundException('User not found');
    }
    try {
      return await this.prismaService.webAccount.create({ data: { userId }, select });
    } catch (error: unknown) {
      if ((error as { code?: unknown } | null)?.code !== 'P2002') {
        throw error;
      }
      const winner = await this.prismaService.webAccount.findUnique({ where: { userId }, select });
      if (winner === null) {
        throw error;
      }
      return winner;
    }
  }

  private makeNumericCode(length: number): string {
    const buf = randomBytes(length);
    let code = '';
    for (let i = 0; i < length; i += 1) {
      code += String(buf[i] % 10);
    }
    return code;
  }

  private hash(value: string): string {
    return createHash('sha256').update(value, 'utf8').digest('hex');
  }
}
