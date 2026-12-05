import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { BlockedIdentityKind, Prisma, ReferralInviteSource } from '@prisma/client';

import { PrismaService } from '../../../common/prisma/prisma.service';
import { RawCacheService } from '../../../common/cache/raw-cache.service';
import {
  EVENT_TYPES,
  SystemEventsService,
} from '../../../common/services/system-events.service';
import { PasswordHashService } from '../../auth/services/password-hash.service';
import { BlockedIdentityService } from '../../blocked-identities/services/blocked-identity.service';
import { BlockedIpService } from '../../blocked-ips/services/blocked-ip.service';
import { EmailDeliveryService } from '../../email/services/email-delivery.service';
import { LegalDocumentsService } from '../../legal-documents/services/legal-documents.service';
import { loginPolicy } from '../../auth/utils/login-policy.util';
import { readInviteBypassFlag } from '../../referrals/services/referral-invite-limits.service';
import { ReferralManualAttachService } from '../../referrals/services/referral-manual-attach.service';
import { AccessModeGuard } from '../../settings/services/access-mode-guard.service';
import { SettingsService } from '../../settings/services/settings.service';
import { tempPasswordCacheKey } from '../../users/utils/temp-password-cache.util';
import { WebAuthChangePasswordDto } from '../dto/web-auth-change-password.dto';
import { WebAuthClaimDto } from '../dto/web-auth-claim.dto';
import { WebAuthLoginDto } from '../dto/web-auth-login.dto';
import { WebAuthRegisterDto } from '../dto/web-auth-register.dto';
import { WebAuthTelegramClaimDto } from '../dto/web-auth-telegram-claim.dto';
import {
  WebAuthChangePasswordResultInterface,
  WebAuthLoginResultInterface,
  WebAuthRegisterResultInterface,
  WebAuthTelegramClaimResultInterface,
} from '../interfaces/web-auth.interface';
import { canReceiveResetLink, hasVerifiedEmail, smtpCanDeliver } from '../utils/reset-channels.util';
import { raiseSessionsRevokedAt } from '../utils/sessions-revoked-at.util';
import { RegistrationSnapshotService } from './registration-snapshot.service';

/**
 * The row a sign-in needs, whichever key found it. Every field this service
 * reads is named here, so the two lookups (login, e-mail) hand the SAME shape to
 * the SAME checks — a refusal cannot differ by the way the account was found.
 */
interface WebAccountLoginRow {
  readonly id: string;
  readonly userId: string;
  readonly passwordHash: string | null;
  readonly passwordBootstrapPending: boolean;
  readonly requiresPasswordChange: boolean;
  readonly email: string | null;
  readonly emailVerifiedAt: Date | null;
  readonly user: { readonly telegramId: bigint | null; readonly isBlocked: boolean };
}

/**
 * WebAuthService
 * ──────────────
 * Owns the four credential flows reiwa exposes to its SPA / Mini App:
 *
 *  - **register**: create a `WebAccount` either against an existing
 *    Telegram-first `User` (the bot flow that asks the user to set up
 *    credentials inside the Mini App) or against a brand-new web-first
 *    `User`. The canonical `reiwa_id` is the `User.id` CUID either way.
 *  - **login**: verify login + password and return a session payload.
 *  - **recover**: moved to `PasswordResetService` — `request` sends a
 *    reset link, `legacyRecover` keeps the old route's answers.
 *  - **change-password**: rotates the stored hash after verifying the
 *    current password.
 *
 * Threat model:
 *  - Plain text passwords land here through the JWT-authenticated
 *    internal API on the closed `remnawave-network`. The wire is hashed
 *    on TLS by the reverse proxy that fronts reiwa; admin always stores
 *    the scrypt digest emitted by `PasswordHashService`.
 *  - Login lookups go through `loginPolicy.normalizeLogin` so trailing
 *    whitespace / case differences cannot create duplicate accounts.
 *  - Failed login responses are intentionally generic (`Invalid login or
 *    password`) to avoid user-enumeration via timing or message.
 */
@Injectable()
export class WebAuthService {
  private readonly logger = new Logger(WebAuthService.name);

  public constructor(
    private readonly prismaService: PrismaService,
    private readonly passwordHashService: PasswordHashService,
    private readonly referralManualAttachService: ReferralManualAttachService,
    private readonly settingsService: SettingsService,
    private readonly accessModeGuard: AccessModeGuard,
    private readonly cacheService: RawCacheService,
    private readonly systemEventsService: SystemEventsService,
    private readonly emailDeliveryService: EmailDeliveryService,
    private readonly registrationSnapshotService: RegistrationSnapshotService,
    private readonly legalDocumentsService: LegalDocumentsService,
    /**
     * Optional so every existing construction of this service keeps working.
     * An absent list reads as "nothing is pre-blocked", which is the safe
     * direction: a missing dependency must never refuse every registration.
     */
    @Optional() private readonly blockedIdentityService?: BlockedIdentityService,
    @Optional() private readonly blockedIpService?: BlockedIpService,
  ) {}

  public async register(input: WebAuthRegisterDto): Promise<WebAuthRegisterResultInterface> {
    // Two-layer enforcement (Property 2): the reiwa edge runs the same
    // check, but a direct internal API call would otherwise bypass the
    // platform access mode. See `.kiro/specs/access-mode-enforcement`.
    const policy = await this.settingsService.getInternalPlatformPolicy();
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

    // The identity blocklist, checked BEFORE the invite resolution and before
    // any row is written. This is the door `users.is_blocked` cannot guard:
    // that flag refuses a row that already exists, and somebody registering
    // again has no row yet. All three identities are asked about at once,
    // because a person banned by e-mail will simply pick a different login.
    //
    // The refusal is deliberately the SAME shape as the access-mode one and
    // says nothing about which identity matched: a distinguishable answer here
    // turns the sign-up form into an oracle for "is this e-mail banned".
    const listed = await this.blockedIdentityService?.findFirstMatch([
      {
        kind: BlockedIdentityKind.TELEGRAM_ID,
        value: input.telegramIdToLink?.toString() ?? null,
      },
      { kind: BlockedIdentityKind.EMAIL, value: input.email ?? null },
      { kind: BlockedIdentityKind.WEB_LOGIN, value: input.login },
    ]);
    if (listed !== null && listed !== undefined) {
      this.logger.warn(`Registration refused: identity is on the blocklist (entry ${listed.id})`);
      throw new ForbiddenException({
        code: 'REGISTRATION_DISABLED',
        message: 'Registration is currently disabled',
      });
    }

    // The address the sign-up came FROM, checked against the IP blocklist.
    //
    // WHY IT IS READ FROM THE PAYLOAD AND NOT FROM THE REQUEST. The global
    // `BlockedIpGuard` in front of this panel sees whoever called it, and the
    // caller here is the cabinet, not the customer: on a split deployment every
    // sign-up in the world arrives from one address. The customer address is
    // known only because the cabinet already sends it for the registration
    // snapshot a few lines below — so this is the ONE place in the panel where
    // an IP block can actually reach a subscriber.
    //
    // It is therefore not a general defence. A blocked address still reaches
    // login, the bot and the Mini App untouched; this closes the registration
    // door specifically, which is the door ban evasion has to come through.
    const snapshotIp = input.registrationSnapshot?.ip ?? null;
    if (typeof snapshotIp === 'string' && snapshotIp.trim().length > 0) {
      const verdict = await this.blockedIpService?.isBlocked(snapshotIp);
      if (verdict?.blocked === true) {
        this.logger.warn('Registration refused: address is on the IP blocklist');
        throw new ForbiddenException({
          code: 'REGISTRATION_DISABLED',
          message: 'Registration is currently disabled',
        });
      }
    }

    // Under `INVITED` mode the referral code must actually resolve to a
    // valid referrer. We also read the inviter's per-user
    // `bypassInviteGate` flag (Property 8) — when true, the referrer is
    // exempt from any future global TTL / slot caps applied at sign-up.
    if (policy.accessMode === 'INVITED' && hasInviteCode) {
      const referrer = await this.resolveReferrerWithBypass(input.referralCode!.trim());
      // Admission requires a real single-use invite. A permanent sharing code
      // still attributes the referral once registered, but it does not open the
      // gate — otherwise every existing user is an unlimited invite generator
      // and the whole INVITED mode is decorative.
      if (referrer === null || !referrer.viaInvite) {
        throw new ForbiddenException({
          code: 'INVITE_REQUIRED',
          message: 'Referral code is invalid or has expired',
        });
      }
      this.logger.log(
        `INVITED registration accepted via referrer=${referrer.id} bypass=${referrer.bypass}`,
      );
    }

    // Legal documents the operator has switched on. Checked HERE — before any
    // row is written — so a refusal costs nothing: there is no account to
    // delete, no referral edge to unwind, no audit line claiming a
    // registration that did not happen.
    //
    // Two-layer enforcement, same reasoning as the access-mode gate above: the
    // sign-up form disables its button until every box is ticked, but a direct
    // call to this internal API would sail straight past that.
    const requiredDocuments = await this.legalDocumentsService.listRequiredKeys();
    const acceptedDocuments = input.acceptedLegalDocuments ?? [];
    const missingDocuments = requiredDocuments.filter((key) => !acceptedDocuments.includes(key));
    if (missingDocuments.length > 0) {
      throw new ForbiddenException({
        code: 'LEGAL_CONSENT_REQUIRED',
        message: 'Registration requires accepting the current legal documents',
        documents: missingDocuments,
      });
    }

    // «Регистрация по e-mail»: with the operator's switch on, the sign-up form
    // sends login + e-mail + password, and all three are required. The switch is
    // read from the policy fetched above, so a cabinet talking to a panel that
    // predates the field — absent in the policy, hence `false` — keeps the old
    // contract, where the address was optional and only used for recovery.
    //
    // The refusal names the missing field and says nothing about any account:
    // an address that is merely absent cannot reveal that one exists.
    const hasEmail = typeof input.email === 'string' && input.email.trim().length > 0;
    if (policy.emailRegistration === true && !hasEmail) {
      throw new BadRequestException('email is required');
    }

    if (!loginPolicy.isValidLogin(input.login)) {
      throw new BadRequestException('login is invalid');
    }
    const login = loginPolicy.sanitizeLogin(input.login);
    const loginNormalized = loginPolicy.normalizeLogin(input.login);
    const passwordHash = await this.passwordHashService.hashPassword({
      plainTextPassword: input.password,
      audience: 'subscriber',
    });
    const emailNormalized = input.email ? input.email.trim().toLowerCase() : null;

    const result = await this.prismaService.$transaction(async (tx) => {
      // Phase 1 — pick or create the User row that owns this credential.
      const user = await this.resolveOrCreateUser(tx, {
        telegramIdToLink: input.telegramIdToLink ?? null,
        email: emailNormalized,
      });

      // Phase 2 — guard against duplicate WebAccount on the same User.
      const existingWebAccount = await tx.webAccount.findUnique({
        where: { userId: user.id },
        select: { id: true },
      });
      if (existingWebAccount !== null) {
        throw new ConflictException('User already has a web account');
      }

      // Phase 3 — guard against login conflicts (case-insensitive).
      const loginConflict = await tx.webAccount.findUnique({
        where: { loginNormalized },
        select: { id: true },
      });
      if (loginConflict !== null) {
        throw new ConflictException('login is already taken');
      }

      // Phase 3b — guard against e-mail conflicts (case-insensitive). The
      // `email_normalized` index is unique, so a second account on the same
      // address used to fail at the write, past every check, as a 500; asking
      // here gives it the same shape as the login conflict above. It runs for
      // every registration that carries an address, switch on or off: the
      // address was already this row's unique identity before the setting
      // existed.
      if (emailNormalized !== null) {
        const emailConflict = await tx.webAccount.findUnique({
          where: { emailNormalized },
          select: { id: true },
        });
        if (emailConflict !== null) {
          throw new ConflictException('email is already taken');
        }
      }

      // Phase 4 — create the WebAccount.
      const webAccount = await tx.webAccount.create({
        data: {
          userId: user.id,
          login,
          loginNormalized,
          email: input.email ?? null,
          emailNormalized,
          passwordHash,
          requiresPasswordChange: false,
          credentialsBootstrappedAt: new Date(),
        },
        select: { id: true },
      });

      // Phase 5 — record the consent inside the same transaction that created
      // the account. Outside it, a rolled-back registration would leave a row
      // claiming someone agreed to something before they existed; and an
      // account could commit while the consent write failed, producing exactly
      // the state the gate exists to prevent.
      await this.legalDocumentsService.recordConsents(tx, user.id, requiredDocuments);

      return {
        userId: user.id,
        webAccountId: webAccount.id,
      };
    });

    // Emit the web-registration event. Previously `USER_WEB_REGISTERED` was
    // defined but never emitted, so a web sign-up notified no one. Fires once
    // per successful registration; `linkedTelegram` distinguishes a brand-new
    // web-first user from a Telegram-first user adding credentials.
    this.systemEventsService.info(
      EVENT_TYPES.USER_WEB_REGISTERED,
      'USER',
      `New web registration: ${login}`,
      {
        // `userId` makes the admin-notification "user" block render; `userName`
        // carries the login so a web-first user (no name/username/telegram) is
        // identified by their login instead of a blank line.
        userId: result.userId,
        userName: login,
        reiwaId: result.userId,
        webAccountId: result.webAccountId,
        login,
        hasEmail: emailNormalized !== null,
        linkedTelegram: input.telegramIdToLink != null,
        usedReferral: typeof input.referralCode === 'string' && input.referralCode.trim().length > 0,
        source: 'web',
      },
    );

    // Write-once registration snapshot (IP/UA/Referer/UTM). Best-effort;
    // never blocks account creation. Bot-first users keep acquisition* from
    // the bot path; this only fills empty registration* fields once.
    const snap = input.registrationSnapshot;
    if (snap !== undefined) {
      await this.registrationSnapshotService.captureBestEffort({
        userId: result.userId,
        channel:
          snap.channel === 'tma' || snap.channel === 'bot' || snap.channel === 'oauth'
            ? snap.channel
            : 'web',
        ip: snap.ip ?? null,
        userAgent: snap.userAgent ?? null,
        referer: snap.referer ?? null,
        utm: snap.utm ?? null,
      });
    }

    // Phase 5 — consume the referral invite link (best-effort, outside the
    // credential transaction so a referral hiccup never blocks sign-up).
    // The `?ref=<code>` carries the referrer's identity (reiwa_id / telegramId
    // / username / referralCode); attaching creates the Referral edge that the
    // "invited-only" gating and partner chain rely on.
    if (input.referralCode) {
      await this.consumeReferralCode(result.userId, input.referralCode);
    }

    return result;
  }

  /**
   * Claim: attach a `WebAccount` (login + password) to an ALREADY-EXISTING
   * `User` identified by its canonical reiwa_id. Used by the mandatory
   * first-entry onboarding for Telegram-first users (who have a `User` but no
   * `WebAccount`). Mirrors `register` phases 2-4 but the user is known, so it
   * never creates a new `User` and never resolves by Telegram id — the caller
   * (reiwa BFF) passes the userId from the authenticated WebSession, so it can
   * only ever attach credentials to the caller's own account.
   *
   * A `WebAccount` row with no login and no password (the shell linking an
   * e-mail from the Mini App makes) counts as "no account yet": it is filled
   * in, keeping the e-mail it holds, so the customer can set a login and
   * password after linking an address. A row with either is refused.
   */
  public async claim(input: WebAuthClaimDto): Promise<WebAuthRegisterResultInterface> {
    if (!loginPolicy.isValidLogin(input.login)) {
      throw new BadRequestException('login is invalid');
    }
    const login = loginPolicy.sanitizeLogin(input.login);
    const loginNormalized = loginPolicy.normalizeLogin(input.login);
    const passwordHash = await this.passwordHashService.hashPassword({
      plainTextPassword: input.password,
      audience: 'subscriber',
    });

    return this.prismaService.$transaction(async (tx) => {
      const user = await tx.user.findUnique({
        where: { id: input.userId },
        select: { id: true },
      });
      if (user === null) {
        throw new NotFoundException('User not found');
      }

      const existingWebAccount = await tx.webAccount.findUnique({
        where: { userId: user.id },
        select: { id: true, login: true, passwordHash: true },
      });
      // A shell — the row linking an e-mail from the Mini App makes, or a social
      // sign-up's — has no login and no password. It is the same state as no
      // row at all as far as credentials go, so it is filled in rather than
      // refused; anything with a login or a password is somebody's account.
      const shell =
        existingWebAccount !== null &&
        existingWebAccount.login === null &&
        existingWebAccount.passwordHash === null
          ? existingWebAccount
          : null;
      if (existingWebAccount !== null && shell === null) {
        throw new ConflictException('User already has a web account');
      }

      const loginConflict = await tx.webAccount.findUnique({
        where: { loginNormalized },
        select: { id: true },
      });
      if (loginConflict !== null) {
        throw new ConflictException('login is already taken');
      }

      const credentials = {
        login,
        loginNormalized,
        passwordHash,
        requiresPasswordChange: false,
        credentialsBootstrappedAt: new Date(),
      };
      try {
        if (shell !== null) {
          // Compare-and-set: two taps of the button, or a tab and a Mini App,
          // both read the shell empty; the second must not overwrite the
          // password the first just chose.
          const filled = await tx.webAccount.updateMany({
            where: { id: shell.id, login: null, passwordHash: null },
            data: credentials,
          });
          if (filled.count === 0) {
            throw new ConflictException('User already has a web account');
          }
          return { userId: user.id, webAccountId: shell.id };
        }
        const webAccount = await tx.webAccount.create({
          data: { userId: user.id, ...credentials },
          select: { id: true },
        });
        return { userId: user.id, webAccountId: webAccount.id };
      } catch (error: unknown) {
        // The login (or a row for this user) taken between the reads above and
        // the write: the same answers as the checks give, not a 500.
        if ((error as { code?: unknown } | null)?.code === 'P2002') {
          throw new ConflictException('login is already taken');
        }
        throw error;
      }
    });
  }

  /**
   * Self-service Telegram link from the Mini App. The reiwa BFF has already
   * proven control of the Telegram id `T` (via `initData`); the user proves
   * ownership of their existing web account with login + password. We then bind
   * `T` to that account when it is SAFE:
   *
   *   - `T` is unlinked            → set `target.telegramId = T` (`linked`).
   *   - `T` already → target       → idempotent (`already_linked`).
   *   - `T` → a different EMPTY     → retire the empty shell, then link
   *     shell account B               (`linked`).
   *   - `T` → a different account   → refuse (`needs_admin_merge`); the
   *     with material data            operator merges via the admin panel.
   *   - target already has a        → refuse (`web_account_has_other_telegram`).
   *     different Telegram linked
   *
   * Invalid credentials yield the same generic failure as `login` (no
   * enumeration). Runs in one transaction; re-pointing/retiring is atomic.
   */
  public async telegramClaim(
    input: WebAuthTelegramClaimDto,
  ): Promise<WebAuthTelegramClaimResultInterface> {
    if (!loginPolicy.isValidLogin(input.login)) {
      throw new UnauthorizedException('Invalid login or password');
    }
    const loginNormalized = loginPolicy.normalizeLogin(input.login);
    const telegramIdBig = BigInt(input.telegramId);

    // ── THE BAN HAS TO SURVIVE THE ACCOUNT IT WAS APPLIED TO ─────────────
    //
    // Registration checks the blocklist; this path did not, and it is the
    // second way a Telegram id gets attached to an account. So the cascade's
    // TELEGRAM_ID row was inert against exactly the move it exists to stop: a
    // blocked customer registers a fresh web account under a new e-mail and
    // login — which passes, none of those three values being listed — and then
    // claims their OLD Telegram id onto it. The bot only consults the blocklist
    // when NO row owns the id, so from that moment the account is indisputably
    // theirs and indisputably unblocked.
    //
    // Refused with the same generic failure the credential path uses. A
    // distinct message here would tell an evader which of their identities is
    // listed, which is the one thing they need to know to route around it.
    const listedTelegram = await this.blockedIdentityService?.find(
      BlockedIdentityKind.TELEGRAM_ID,
      input.telegramId.toString(),
    );
    if (listedTelegram !== null && listedTelegram !== undefined) {
      this.logger.warn(
        `Telegram claim refused: the Telegram id is on the blocklist (entry ${listedTelegram.id})`,
      );
      throw new UnauthorizedException('Invalid login or password');
    }

    // Read inside the transaction below, acted on after it: a correct password
    // that the link still refuses (an account the operator has to merge) must
    // not rewrite the credential row. A holder object rather than a plain `let`:
    // TypeScript narrows a local assigned only inside a callback to `null` and
    // then refuses every read of it.
    const rehash: {
      current: {
        readonly webAccountId: string;
        readonly storedPasswordHash: string;
        readonly legacy: boolean;
      } | null;
    } = { current: null };

    const outcome = await this.prismaService.$transaction(async (tx) => {
      // 1. Verify credentials → resolve the target web account / user.
      const webAccount = await tx.webAccount.findUnique({
        where: { loginNormalized },
        select: { id: true, userId: true, passwordHash: true },
      });
      if (webAccount === null || webAccount.passwordHash === null) {
        throw new UnauthorizedException('Invalid login or password');
      }
      // The password in the clear, with the legacy digest beside it from a
      // client that still computes one — the account may not have been through
      // the plain-text sign-in yet.
      const verified = await this.verifyRequestPassword({
        plainTextPassword: input.password,
        legacyDigest: input.passwordHash ?? null,
        passwordHash: webAccount.passwordHash,
      });
      if (!verified.ok) {
        throw new UnauthorizedException('Invalid login or password');
      }
      rehash.current = {
        webAccountId: webAccount.id,
        storedPasswordHash: webAccount.passwordHash,
        legacy: verified.legacy,
      };

      const target = await tx.user.findUnique({
        where: { id: webAccount.userId },
        select: { id: true, telegramId: true },
      });
      if (target === null) {
        // WebAccount.userId is an FK, so this is unreachable in practice; treat
        // as a generic failure rather than leaking internal state.
        throw new UnauthorizedException('Invalid login or password');
      }

      // 2. Reconcile the target's current Telegram binding.
      if (target.telegramId === telegramIdBig) {
        return { status: 'already_linked' as const, userId: target.id };
      }
      if (target.telegramId !== null) {
        return { status: 'web_account_has_other_telegram' as const };
      }

      // 3. Who currently owns Telegram id T?
      const owner = await tx.user.findUnique({
        where: { telegramId: telegramIdBig },
        select: { id: true },
      });
      if (owner === null) {
        await tx.user.update({ where: { id: target.id }, data: { telegramId: telegramIdBig } });
        return { status: 'linked' as const, userId: target.id, retiredShell: false };
      }
      if (owner.id === target.id) {
        return { status: 'already_linked' as const, userId: target.id };
      }

      // 4. A different account B owns T. Only an EMPTY shell may be retired.
      if (!(await this.isEmptyShell(tx, owner.id))) {
        return { status: 'needs_admin_merge' as const };
      }
      // Clear the unique telegram id off B before deleting so the subsequent
      // set on the target can never transiently collide; then retire B and
      // bind T to the target.
      await tx.user.update({ where: { id: owner.id }, data: { telegramId: null } });
      await tx.user.delete({ where: { id: owner.id } });
      await tx.user.update({ where: { id: target.id }, data: { telegramId: telegramIdBig } });
      return { status: 'linked' as const, userId: target.id, retiredShell: true };
    });

    if (outcome.status === 'linked') {
      // A correct password, and the link went through: this is the moment the
      // plain text is in hand, so the row is upgraded exactly as a sign-in does.
      if (rehash.current !== null) {
        await this.upgradePasswordHashIfNeeded({
          webAccountId: rehash.current.webAccountId,
          storedPasswordHash: rehash.current.storedPasswordHash,
          plainTextPassword: input.password,
          rewriteRegardless: rehash.current.legacy,
        });
      }
      this.systemEventsService.info(
        EVENT_TYPES.USER_TELEGRAM_LINKED,
        'USER',
        'Telegram linked via Mini App login',
        {
          userId: outcome.userId,
          telegramId: input.telegramId,
          source: 'miniapp_link_existing',
          retiredShell: outcome.retiredShell === true,
        },
      );
      return { status: 'linked', userId: outcome.userId };
    }
    if (outcome.status === 'already_linked') {
      if (rehash.current !== null) {
        await this.upgradePasswordHashIfNeeded({
          webAccountId: rehash.current.webAccountId,
          storedPasswordHash: rehash.current.storedPasswordHash,
          plainTextPassword: input.password,
          rewriteRegardless: rehash.current.legacy,
        });
      }
      return { status: 'already_linked', userId: outcome.userId };
    }
    return { status: outcome.status };
  }

  /**
   * True when `userId` is an EMPTY Telegram shell that is safe to retire during
   * a self-service link. A trial claim is durable eligibility history, so a
   * trial-only shell is no longer empty. Anything that would block the `User`
   * delete (`onDelete: Restrict` rows) or that belongs to someone else's ledger
   * (partner chain) makes it non-empty → the operator must merge instead.
   *
   * A `WebAccount` row no longer settles it by existing: linking an e-mail from
   * the Mini App makes one for a customer who has never chosen a login. A row
   * with no login, no password, no verified address and no social sign-in
   * behind it holds nothing the customer would lose, so it is still a shell.
   */
  private async isEmptyShell(
    tx: Prisma.TransactionClient,
    userId: string,
  ): Promise<boolean> {
    const [
      webAccount,
      oauthLinks,
      transactions,
      partner,
      nonTrialSubscriptions,
      referralRewards,
      promocodeActivations,
      referralPointsExchanges,
      partnerLedgerEntries,
      partnerReferralEdges,
      referralsGiven,
      trialClaims,
    ] = await Promise.all([
      tx.webAccount.findUnique({
        where: { userId },
        select: { login: true, passwordHash: true, emailVerifiedAt: true },
      }),
      tx.userOAuthLink.count({ where: { userId } }),
      tx.transaction.count({ where: { userId } }),
      tx.partner.findUnique({ where: { userId }, select: { id: true } }),
      tx.subscription.count({ where: { userId, isTrial: false } }),
      tx.referralReward.count({ where: { userId } }),
      tx.promocodeActivation.count({ where: { userId } }),
      tx.referralPointsExchange.count({ where: { userId } }),
      tx.partnerTransaction.count({ where: { referralUserId: userId } }),
      tx.partnerReferral.count({ where: { referralUserId: userId } }),
      tx.referral.count({ where: { referrerId: userId } }),
      tx.trialClaim.count({ where: { userId } }),
    ]);
    const bareAccount =
      webAccount === null ||
      (webAccount.login === null &&
        webAccount.passwordHash === null &&
        webAccount.emailVerifiedAt === null &&
        oauthLinks === 0);
    return (
      bareAccount &&
      transactions === 0 &&
      partner === null &&
      nonTrialSubscriptions === 0 &&
      referralRewards === 0 &&
      promocodeActivations === 0 &&
      referralPointsExchanges === 0 &&
      partnerLedgerEntries === 0 &&
      partnerReferralEdges === 0 &&
      referralsGiven === 0 &&
      trialClaims === 0
    );
  }

  /**
   * Resolves a referral code to a referrer user and attaches the new user as
   * their referral. Silently no-ops on self-referral, unknown codes, or an
   * already-attributed user — registration must never fail because of a bad
   * or duplicate referral link.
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
      // Single-use invite: claim it atomically BEFORE attaching, so two
      // concurrent registrations can't both spend the same token (which would
      // give the inviter two referrals and two rewards). Mirrors the bot path.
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
          // Reached only from a `?ref=<token>` web sign-up. A bot-issued token
          // redeemed on the web is still a WEB edge: the source records where
          // the referral was *taken up*, not who minted the token.
          inviteSource: ReferralInviteSource.WEB,
          // A customer redeemed their own invite link — no operator performed
          // this, so there is nothing to attribute. See the bot sign-up copy in
          // `internal-user-edge.service.ts`.
          operator: null,
        });
      } catch (attachError) {
        if (inviteId !== undefined) {
          await this.releaseInviteClaimBestEffort(inviteId, claimedAt, newUserId);
        }
        throw attachError;
      }
    } catch (error) {
      // Duplicate attribution / self-referral throw BadRequest — these are
      // expected and must not break the registration response.
      this.logger.warn(
        `Referral consume skipped for user ${newUserId}: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Resolves a referral code into a referrer `User`. Accepts a bot-issued
   * single-use `ReferralInvite.token`, the canonical reiwa_id (CUID), a numeric
   * telegramId, a username, or the user's `referralCode`. Returns `null` when
   * nothing matches. Mirrors `InternalUserEdgeService.resolveReferrer` so a
   * token shared from the bot works on the web sign-up too.
   */
  private async resolveReferrer(
    code: string,
  ): Promise<{ id: string; inviteId?: string } | null> {
    // Invite tokens first — they live in the narrower, server-generated
    // namespace, whereas `username` is user-controlled and could be squatted to
    // hijack a live invite link.
    const invite = await this.findLiveInvite(code);
    if (invite !== null) {
      const inviter = await this.prismaService.user.findFirst({
        where: { id: invite.inviterId, isBlocked: false },
        select: { id: true },
      });
      return inviter === null ? null : { id: inviter.id, inviteId: invite.id };
    }
    const user = await this.prismaService.user.findFirst({
      // A blocked user keeps their link but stops attributing referrals.
      where: { isBlocked: false, OR: this.buildReferrerConditions(code) },
      select: { id: true },
    });
    return user === null ? null : { id: user.id };
  }

  /**
   * Releases a single-use invite claim after a failed attach. Fenced on our own
   * claim timestamp so a concurrent sign-up's claim is never reopened, and
   * skipped entirely when the `Referral` edge already exists — the attach
   * service creates that edge before its later steps, so a partial failure
   * still means the invite was genuinely spent (releasing it would let a second
   * user redeem it and pay the inviter twice).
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
    } catch (error) {
      this.logger.warn(
        `Failed to release referral invite claim ${inviteId}: ${(error as Error).message}`,
      );
    }
  }

  /** Live (unrevoked, unconsumed, unexpired) invite for a raw token. */
  private async findLiveInvite(
    token: string,
  ): Promise<{ id: string; inviterId: string } | null> {
    return this.prismaService.referralInvite.findFirst({
      where: {
        token,
        revokedAt: null,
        consumedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
      select: { id: true, inviterId: true },
    });
  }

  /** Shared `User` lookup shapes for a referral code. */
  private buildReferrerConditions(code: string): Prisma.UserWhereInput[] {
    const orConditions: Prisma.UserWhereInput[] = [
      { id: code },
      { username: code },
      { referralCode: code },
    ];
    if (/^\d{1,19}$/.test(code)) {
      orConditions.push({ telegramId: BigInt(code) });
    }
    return orConditions;
  }

  /**
   * Like {@link resolveReferrer}, but also returns the inviter's
   * per-user `bypassInviteGate` flag from `User.referralInviteSettings`.
   * Used by the platform `INVITED` access-mode gate (Requirement 7,
   * Property 8) so a VIP referrer admits new sign-ups regardless of
   * future global TTL / slot caps.
   */
  private async resolveReferrerWithBypass(
    code: string,
  ): Promise<{ id: string; bypass: boolean; viaInvite: boolean } | null> {
    // A bot-issued invite token must open the INVITED gate, and it is the ONLY
    // thing that may: `viaInvite` lets the caller reject a permanent sharing
    // code, which resolves to a referrer for attribution but must not act as an
    // unlimited pass into an invite-only platform.
    const invite = await this.findLiveInvite(code);
    const referrer = await this.prismaService.user.findFirst({
      where:
        invite !== null
          ? { id: invite.inviterId, isBlocked: false }
          : { isBlocked: false, OR: this.buildReferrerConditions(code) },
      select: { id: true, referralInviteSettings: true },
    });
    if (referrer === null) return null;
    return {
      id: referrer.id,
      bypass: readInviteBypassFlag(referrer.referralInviteSettings),
      viaInvite: invite !== null,
    };
  }

  /**
   * Non-mutating availability probe for a login. Used by the SPA's
   * register form to give live "username taken" feedback **without**
   * creating an account or burning the registration rate limit (the old
   * behaviour fired a real `register` per keystroke with a dummy hash).
   *
   * Returns `{ available: false }` for malformed logins too, so the UI
   * doesn't advertise an invalid handle as free.
   */
  public async checkLoginAvailable(login: string): Promise<{ available: boolean }> {
    if (!loginPolicy.isValidLogin(login)) {
      return { available: false };
    }
    const loginNormalized = loginPolicy.normalizeLogin(login);
    const existing = await this.prismaService.webAccount.findUnique({
      where: { loginNormalized },
      select: { id: true },
    });
    return { available: existing === null };
  }

  /**
   * Finds the account a sign-in identifier names. Two keys, one contract.
   *
   * «Вход по e-mail»: when the operator switched e-mail registration on AND the
   * typed value contains `@`, the value is an address and the account is looked
   * up by `emailNormalized` — trimmed and lower-cased, exactly as sign-up stored
   * it and as the unique index holds it. Everything else stays a login and is
   * looked up as it always was, which is what keeps login + password working
   * with the switch on. The two spaces cannot meet: `loginPolicy` forbids `@`
   * in a login.
   *
   * With the switch OFF an `@` is not an address here — it is a login that
   * cannot exist — and this returns `null` WITHOUT a lookup, so an
   * unauthenticated visitor cannot learn whether the operator has the feature
   * on by watching how the form refuses them. The caller answers every `null`
   * the same way.
   */
  private async resolveLoginAccount(identifier: string): Promise<WebAccountLoginRow | null> {
    const trimmed = identifier.trim();
    if (trimmed.includes('@')) {
      const policy = await this.settingsService.getInternalPlatformPolicy();
      if (policy.emailRegistration !== true) {
        return null;
      }
      return this.prismaService.webAccount.findUnique({
        where: { emailNormalized: trimmed.toLowerCase() },
        include: { user: { select: { telegramId: true, isBlocked: true } } },
      });
    }
    if (!loginPolicy.isValidLogin(identifier)) {
      return null;
    }
    const loginNormalized = loginPolicy.normalizeLogin(identifier);
    return this.prismaService.webAccount.findUnique({
      where: { loginNormalized },
      include: { user: { select: { telegramId: true, isBlocked: true } } },
    });
  }

  public async login(input: WebAuthLoginDto): Promise<WebAuthLoginResultInterface> {
    const webAccount = await this.resolveLoginAccount(input.login);
    if (webAccount === null) {
      throw new UnauthorizedException('Invalid login or password');
    }
    // A blocked user could log in here with their password.
    //
    // The sibling door, `InternalUserService.signInLinkedWebAccount`, has
    // always refused them — the two verify the SAME `WebAccount.passwordHash`
    // and disagreed about who may enter, and the cabinet uses this one. That
    // is drift, not a decision: every other sign-in route (magic link, OAuth,
    // Mini App bootstrap) refuses a blocked user too.
    //
    // Refused BEFORE the password is verified, unlike the sibling, which
    // checks after. Nothing here is a credential oracle either way — the
    // message is identical to "no such account" — and refusing first means a
    // blocked account cannot be used to test passwords at all.
    if (webAccount.user.isBlocked) {
      throw new UnauthorizedException('Invalid login or password');
    }
    // An account with NO PASSWORD YET is refused like a wrong password, and the
    // typed password is never looked at.
    //
    // The AltShop importer creates these: a login that is the donor's
    // `username` — usually the customer's PUBLIC Telegram username — no
    // password, and `passwordBootstrapPending`. This branch used to adopt
    // whatever password was typed ("claim on first login"), so anybody who knew
    // the username took the account, and the owner was locked out of it.
    //
    // The owner gets in through a reset link instead: on this refusal the
    // cabinet asks `PasswordResetService.sendFirstPasswordLink`, which sends the
    // ordinary link to the account's Telegram. An account no link can reach
    // has no way in of its own — only support can help it, with a temporary
    // password from the customer's card — so the operator is told here.
    if (webAccount.passwordHash === null) {
      if (webAccount.passwordBootstrapPending && !(await this.canReceiveFirstPasswordLink(webAccount))) {
        this.logger.warn(
          `Sign-in refused: web account ${webAccount.id} has no password yet and neither Telegram nor a ` +
            'verified e-mail to set one through; it needs a temporary password from support',
        );
      }
      throw new UnauthorizedException('Invalid login or password');
    }
    const verified = await this.verifyRequestPassword({
      plainTextPassword: input.password,
      legacyDigest: input.passwordHash ?? null,
      passwordHash: webAccount.passwordHash,
    });
    if (!verified.ok) {
      throw new UnauthorizedException('Invalid login or password');
    }
    await this.upgradePasswordHashIfNeeded({
      webAccountId: webAccount.id,
      storedPasswordHash: webAccount.passwordHash,
      plainTextPassword: input.password,
      // The digest answered: the row holds `scrypt(sha256(password))`, the shape
      // this change exists to retire. It is re-saved whether or not its scrypt
      // parameters are already current.
      rewriteRegardless: verified.legacy,
    });
    // ── THE SIGN-IN ITSELF, WHICH NOTHING ANNOUNCED ───────────────────────
    //
    // `AUTH_WEB_LOGIN` was declared, catalogued as an automation trigger, offered
    // as a webhook and as a Telegram tick-box, and emitted by nobody: an operator
    // could bind a rule or an alert to "somebody signed in to the cabinet" and it
    // fired never — one of the two dead triggers this release gives an emitter.
    // Fired AFTER the password was verified and after a legacy hash was upgraded,
    // so a refused or failed sign-in announces nothing, and never for the
    // blocked-account branch above.
    this.systemEventsService.info(EVENT_TYPES.AUTH_WEB_LOGIN, 'AUTH', 'Web cabinet sign-in', {
      userId: webAccount.userId,
      // The web account's login IS its e-mail — there is no separate login
      // column on the row, and the event's consumer reads this as «who».
      login: webAccount.email,
    });
    return {
      userId: webAccount.userId,
      requiresPasswordChange: webAccount.requiresPasswordChange,
      telegramLinked: webAccount.user.telegramId !== null,
      emailVerified: webAccount.emailVerifiedAt !== null,
    };
  }

  /** `canReceiveResetLink`, with SMTP asked only when an e-mail would decide. */
  private async canReceiveFirstPasswordLink(webAccount: {
    readonly email: string | null;
    readonly emailVerifiedAt: Date | null;
    readonly user: { readonly telegramId: bigint | null };
  }): Promise<boolean> {
    const smtpOn =
      webAccount.user.telegramId === null && hasVerifiedEmail(webAccount)
        ? smtpCanDeliver(await this.emailDeliveryService.getSmtpSettings())
        : false;
    return canReceiveResetLink(
      {
        telegramId: webAccount.user.telegramId,
        email: webAccount.email,
        emailVerifiedAt: webAccount.emailVerifiedAt,
      },
      smtpOn,
    );
  }

  /**
   * Verifies the password of a request that may carry the old digest beside it.
   *
   * ONE branch, in one place: a call that carries no digest — every client that
   * knows better, and every test double ever written for this service — is
   * verified exactly as it always was, with no second derivation and no new
   * method to stub. The combined rule (`verifyPasswordOrLegacyDigest`) runs only
   * when a digest actually arrived.
   *
   * AND ONLY WHEN THE PAIR AGREES: a digest that is not `sha256(plainText)` is
   * ignored, never believed. Believing it is what would let a captured digest be
   * re-saved from a text of the sender's choosing — see `matchesDigest`.
   */
  private async verifyRequestPassword(input: {
    readonly plainTextPassword: string;
    readonly legacyDigest?: string | null;
    readonly passwordHash: string;
  }): Promise<{ readonly ok: boolean; readonly legacy: boolean }> {
    const digest = input.legacyDigest;
    if (
      digest === undefined ||
      digest === null ||
      !this.passwordHashService.matchesDigest(input.plainTextPassword, digest)
    ) {
      return {
        ok: await this.passwordHashService.verifyPassword({
          plainTextPassword: input.plainTextPassword,
          passwordHash: input.passwordHash,
        }),
        legacy: false,
      };
    }
    return this.passwordHashService.verifyPasswordOrLegacyDigest({
      plainTextPassword: input.plainTextPassword,
      legacyDigest: digest,
      passwordHash: input.passwordHash,
    });
  }

  /**
   * Re-hashes a subscriber password that was stored below the current
   * subscriber scrypt work factor.
   *
   * Raising the cost is only half a change. `PasswordHashService` verifies each
   * hash with the parameters recorded IN that hash, so nobody is locked out —
   * but on its own nobody is upgraded either: a subscriber who never changes
   * their password keeps a Node-default 2^14/r8/p1 hash forever, and subscribers
   * hold nearly every account in the system. A successful sign-in is the one
   * moment the plain text exists in memory, so it is the only moment the row can
   * be rewritten. OWASP's Password Storage Cheat Sheet names exactly this: "wait
   * until the user next authenticates, then re-hash their password with the new
   * work factor."
   *
   * This is the same shape as `AdminAuthService.upgradePasswordHashIfNeeded`,
   * deliberately, including the property that is easy to leave out:
   *
   *   - The write is CONDITIONAL on the hash still being the one that was just
   *     verified (`updateMany` with `passwordHash` in the filter). Between the
   *     verification and this call the user can have changed their password in
   *     another session — or an operator can have issued a temporary one — and
   *     an unconditional write would clobber the new hash with a re-derivation
   *     of the OLD password, silently restoring a credential that was just
   *     revoked.
   *   - It touches ONLY `passwordHash`. Not `requiresPasswordChange`, not
   *     `temporaryPasswordExpiresAt`, not `credentialsBootstrappedAt` — a
   *     re-hash is not a password change, and clearing the reset flag here would
   *     hand a user out of a forced reset they never completed.
   *   - The audience is `'subscriber'` on BOTH calls. Asking `needsRehash` about
   *     the admin row would mark every freshly-written subscriber hash as stale
   *     and rewrite the row on every single sign-in, forever.
   *
   * It can never fail the login. The user authenticated correctly; a database
   * hiccup while opportunistically improving storage is not their problem, and
   * the next sign-in tries again.
   */
  private async upgradePasswordHashIfNeeded(input: {
    readonly webAccountId: string;
    readonly storedPasswordHash: string;
    readonly plainTextPassword: string;
    /**
     * Re-save even when the cost is current. Set when the row was verified
     * through the legacy digest: its parameters can already be the highest this
     * product mints, and the row is still `scrypt(sha256(password))` — the shape
     * whose digest is itself a credential. Cost alone cannot see that.
     */
    readonly rewriteRegardless?: boolean;
  }): Promise<void> {
    if (input.rewriteRegardless !== true && !this.passwordHashService.needsRehash(input.storedPasswordHash, 'subscriber')) {
      return;
    }
    try {
      const upgradedHash = await this.passwordHashService.hashPassword({
        plainTextPassword: input.plainTextPassword,
        audience: 'subscriber',
      });
      const { count } = await this.prismaService.webAccount.updateMany({
        where: { id: input.webAccountId, passwordHash: input.storedPasswordHash },
        data: { passwordHash: upgradedHash },
      });
      if (count > 0) {
        this.logger.log(
          input.rewriteRegardless === true
            ? `Re-saved the password of web account ${input.webAccountId} from the plain text, retiring its digest-derived hash`
            : `Re-hashed the password of web account ${input.webAccountId} at the current subscriber scrypt work factor`,
        );
      }
    } catch (error) {
      this.logger.warn(
        `Could not re-hash the password of web account ${input.webAccountId}: ${(error as Error).message}`,
      );
    }
  }

  // `recover` moved to `PasswordResetService`: `legacyRecover` gives the old
  // route its old answers (and still sends nothing — those cabinets have no page
  // for a link), and `request` is the route that sends a reset link.

  public async changePassword(
    input: WebAuthChangePasswordDto,
  ): Promise<WebAuthChangePasswordResultInterface> {
    const webAccount = await this.prismaService.webAccount.findUnique({
      where: { userId: input.userId },
    });
    if (webAccount === null || webAccount.passwordHash === null) {
      throw new NotFoundException('Web account not found');
    }
    // The current password arrives in plain text, with the legacy digest beside
    // it from a client that still computes one: an account whose row is still
    // `scrypt(sha256(currentPassword))` can change its password, and the write
    // below stores the NEW one in the plain-text shape either way
    // (`verifyPasswordOrLegacyDigest`).
    const current = await this.verifyRequestPassword({
      plainTextPassword: input.currentPassword,
      legacyDigest: input.currentPasswordHash ?? null,
      passwordHash: webAccount.passwordHash,
    });
    if (!current.ok) {
      throw new UnauthorizedException('Invalid current password');
    }
    const newPasswordHash = await this.passwordHashService.hashPassword({
      plainTextPassword: input.newPassword,
      audience: 'subscriber',
    });
    // Every cabinet session opened before this moment is signed out — in the
    // same transaction as the new password, so there is never one without the
    // other, and through the statement that never moves an already later
    // moment back (`sessions-revoked-at.util.ts`). The moment is taken once the
    // new password is hashed. The cabinet hands the browser that asked a fresh
    // session that starts after it.
    const now = new Date();
    await this.prismaService.$transaction(async (tx) => {
      await tx.webAccount.update({
        where: { id: webAccount.id },
        data: {
          passwordHash: newPasswordHash,
          requiresPasswordChange: false,
          temporaryPasswordExpiresAt: null,
        },
      });
      await raiseSessionsRevokedAt(tx, webAccount.id, now);
    });
    // Clear the operator-viewable temporary password — the user has set their
    // own, so it must no longer be retrievable from the admin panel.
    await this.cacheService.del(tempPasswordCacheKey(webAccount.id));
    // ── THE PASSWORD CHANGE ITSELF ────────────────────────────────────────
    //
    // `AUTH_PASSWORD_CHANGED` had the same defect as `AUTH_WEB_LOGIN`: declared,
    // offered everywhere, emitted nowhere — so a rule, a webhook or a Telegram
    // alert about "somebody changed their cabinet password" could be saved and
    // never fired. The recovery link's own event (`AUTH_PASSWORD_RECOVERY`) is
    // separate and stays so: a reset by link and a change by the owner are
    // different acts, and the panel already words them apart.
    //
    // After the write, so it names only changes that happened. No password, no
    // hash: the metadata is who and when.
    this.systemEventsService.info(
      EVENT_TYPES.AUTH_PASSWORD_CHANGED,
      'AUTH',
      'Password changed in the web cabinet',
      { userId: input.userId, sessionsRevokedAt: now.toISOString() },
    );
    return { success: true, sessionsRevokedAt: now.toISOString() };
  }

  // ── Helpers ───────────────────────────────────────────────────────────

  private async resolveOrCreateUser(
    tx: Prisma.TransactionClient,
    input: { telegramIdToLink: string | null; email: string | null },
  ): Promise<{ id: string }> {
    if (input.telegramIdToLink !== null) {
      const telegramIdBig = BigInt(input.telegramIdToLink);
      const existing = await tx.user.findUnique({
        where: { telegramId: telegramIdBig },
        select: { id: true },
      });
      if (existing === null) {
        throw new NotFoundException(
          `User with telegramId=${input.telegramIdToLink} not found — bot must call bootstrap first`,
        );
      }
      // Optionally surface the email on the canonical `User` row for
      // recovery flows. Keep idempotent: only set when missing.
      if (input.email !== null) {
        await tx.user.updateMany({
          where: { id: existing.id, email: null },
          data: { email: input.email },
        });
      }
      return existing;
    }
    return tx.user.create({
      data: {
        name: '',
        email: input.email,
      },
      select: { id: true },
    });
  }
}
