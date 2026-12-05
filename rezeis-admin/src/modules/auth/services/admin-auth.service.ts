import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigType } from '@nestjs/config';
import { ModuleRef } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Prisma, UserRole } from '@prisma/client';

import { authConfig } from '../../../common/config/auth.config';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { AdminJwtPayloadInterface } from '../interfaces/admin-jwt-payload.interface';
import { CurrentAdminInterface } from '../interfaces/current-admin.interface';
import { RequestMetadataInterface } from '../interfaces/request-metadata.interface';
import { loginPolicy } from '../utils/login-policy.util';
import { passwordPolicy } from '../utils/password-policy.util';
import { PasswordHashService } from './password-hash.service';

const adminUserProfileSelect = Prisma.validator<Prisma.AdminUserSelect>()({
  id: true,
  login: true,
  loginNormalized: true,
  email: true,
  name: true,
  role: true,
  isActive: true,
  tokenVersion: true,
  createdAt: true,
  lastLoginAt: true,
  lastLoginIp: true,
  rbacRoleId: true,
  mustChangePassword: true,
});

const adminUserAuthSelect = Prisma.validator<Prisma.AdminUserSelect>()({
  id: true,
  login: true,
  loginNormalized: true,
  email: true,
  name: true,
  role: true,
  isActive: true,
  tokenVersion: true,
  passwordHash: true,
  createdAt: true,
  lastLoginAt: true,
  lastLoginIp: true,
  rbacRoleId: true,
  mustChangePassword: true,
});

type AdminUserProfileRecord = Prisma.AdminUserGetPayload<{
  select: typeof adminUserProfileSelect;
}>;

type AdminUserAuthRecord = Prisma.AdminUserGetPayload<{
  select: typeof adminUserAuthSelect;
}>;

interface BootstrapFirstAdminInput {
  readonly login: string;
  readonly email?: string;
  readonly password: string;
  readonly name?: string;
  readonly requestMetadata: RequestMetadataInterface;
}

interface LoginAdminInput {
  readonly login: string;
  readonly password: string;
  /**
   * Optional 6-digit TOTP code (or a recovery code) supplied with
   * the login form when the admin has 2FA enabled. When 2FA is required
   * but this field is empty, `loginAdmin()` rejects the request with a
   * structured `totp_required` payload so the UI can show the prompt.
   */
  readonly totpCode?: string | null;
  readonly requestMetadata: RequestMetadataInterface;
}

interface LoginAdminResult {
  readonly accessToken: string;
  readonly tokenType: 'Bearer';
  readonly expiresIn: string;
  readonly admin: CurrentAdminInterface;
}

/**
 * Soft failure indicating 2FA is required for this account. Thrown as
 * `UnauthorizedException` by `loginAdmin()`; the controller maps it to a
 * `401` with `code: 'totp_required'` so the UI shows the TOTP screen.
 */
export class TotpRequiredError extends Error {
  public constructor() {
    super('totp_required');
  }
}

interface ChangeAdminPasswordInput {
  readonly adminId: string;
  readonly currentPassword: string;
  readonly newPassword: string;
  readonly requestMetadata: RequestMetadataInterface;
}

interface ChangeAdminPasswordResult {
  readonly accessToken: string;
  readonly tokenType: 'Bearer';
  readonly expiresIn: string;
  readonly admin: CurrentAdminInterface;
}

interface CreateAuditLogInput {
  readonly adminUserId: string | null;
  readonly action: string;
  readonly login: string;
  readonly requestMetadata: RequestMetadataInterface;
  readonly email?: string | null;
  readonly name?: string | null;
  readonly reason?: string;
}

/**
 * Implements first-dev-admin bootstrap, login, and current-user auth flows.
 */
@Injectable()
export class AdminAuthService {
  private readonly logger = new Logger('AdminAuthService');

  /**
   * Lazily-resolved 2FA + login-guard handles. We deliberately keep them
   * out of the constructor signature: `TwoFactorModule` imports
   * `AuthModule` for its guards, so a direct dependency would close the
   * graph (AuthModule --> TwoFactorService --> AuthModule). The
   * `ModuleRef.get(..., { strict: false })` lookup is the same trick
   * used by `SystemEventsService` for the realtime gateway.
   */
  private twoFactorServiceCache: import('../../two-factor/services/two-factor.service').TwoFactorService | null = null;
  private loginGuardServiceCache: import('../../two-factor/services/login-guard.service').LoginGuardService | null = null;
  private securityServicesResolved = false;

  public constructor(
    @Inject(authConfig.KEY)
    private readonly authConfiguration: ConfigType<typeof authConfig>,
    private readonly jwtService: JwtService,
    private readonly passwordHashService: PasswordHashService,
    private readonly prismaService: PrismaService,
    @Optional()
    private readonly moduleRef?: ModuleRef,
  ) {}

  private resolveSecurityServices(): {
    readonly twoFactor: import('../../two-factor/services/two-factor.service').TwoFactorService | null;
    readonly loginGuard: import('../../two-factor/services/login-guard.service').LoginGuardService | null;
  } {
    if (this.securityServicesResolved) {
      return { twoFactor: this.twoFactorServiceCache, loginGuard: this.loginGuardServiceCache };
    }
    this.securityServicesResolved = true;
    if (!this.moduleRef) {
      return { twoFactor: null, loginGuard: null };
    }
    try {
      // Dynamic require to avoid bundler picking it up at module load time
      // and creating a circular import. Phase 5: TwoFactorModule imports
      // AuthModule for guards, so we cannot import its providers here
      // statically.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { TwoFactorService } = require('../../two-factor/services/two-factor.service');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { LoginGuardService } = require('../../two-factor/services/login-guard.service');
      this.twoFactorServiceCache = this.moduleRef.get(TwoFactorService, { strict: false });
      this.loginGuardServiceCache = this.moduleRef.get(LoginGuardService, { strict: false });
    } catch {
      this.twoFactorServiceCache = null;
      this.loginGuardServiceCache = null;
    }
    return { twoFactor: this.twoFactorServiceCache, loginGuard: this.loginGuardServiceCache };
  }

  /**
   * Lazily-resolved realtime gateway.
   *
   * Kept OUT of the constructor and out of this module's imports on purpose:
   * `RealtimeModule` imports `AuthModule`, so naming the gateway as a
   * dependency here would close the graph. `ModuleRef.get(..., { strict:
   * false })` is the escape hatch `SystemEventsService` already uses to reach
   * the same gateway (its private `resolveRealtimeGateway()`), and it degrades
   * the way this call has to degrade: in a runtime with no gateway (the worker)
   * the lookup returns `null` and revocation is simply skipped, rather than an
   * absent realtime feature breaking authentication.
   */
  private realtimeGatewayCache: import('../../realtime/realtime.gateway').RealtimeGateway | null = null;
  private realtimeGatewayResolved = false;

  /**
   * Drops every open admin socket bound to `adminId`.
   *
   * `tokenVersion` is checked on the HTTP side by `AdminJwtStrategy.validate`
   * on every request, but on the realtime side ONLY in
   * `RealtimeGateway.handleConnection` — at handshake time. `broadcast()`
   * re-checks RBAC and nothing else (`realtime.gateway.ts`), so a socket that
   * was authenticated before the bump keeps receiving admin events for as long
   * as it stays open. Without this call, changing the password ends every HTTP
   * session and leaves the WebSocket one running.
   *
   * `disconnectAdmin()` was written for exactly this and had no callers at
   * all; this is one of them. Deliberately best-effort and never rethrown —
   * a realtime failure must not turn a completed credential change into an
   * error response, because the durable half (the `tokenVersion` bump) has
   * already committed by the time we get here.
   */
  private revokeRealtimeSessions(adminId: string, reason: string): void {
    const gateway = this.resolveRealtimeGateway();
    if (!gateway) return;
    try {
      const dropped = gateway.disconnectAdmin(adminId, reason);
      if (dropped > 0) {
        this.logger.log(
          `Realtime sessions revoked for admin ${adminId}: ${dropped} socket(s) (${reason})`,
        );
      }
    } catch (err) {
      this.logger.warn(
        `Realtime session revocation failed for admin ${adminId}: ${(err as Error).message}`,
      );
    }
  }

  private resolveRealtimeGateway(): import('../../realtime/realtime.gateway').RealtimeGateway | null {
    if (this.realtimeGatewayResolved) return this.realtimeGatewayCache;
    this.realtimeGatewayResolved = true;
    if (!this.moduleRef) return null;
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { RealtimeGateway } = require('../../realtime/realtime.gateway');
      this.realtimeGatewayCache = this.moduleRef.get(RealtimeGateway, { strict: false });
    } catch {
      this.realtimeGatewayCache = null;
    }
    if (!this.realtimeGatewayCache) {
      this.logger.warn(
        'RealtimeGateway not available — realtime sessions will not be revoked',
      );
    }
    return this.realtimeGatewayCache;
  }

  /**
   * Creates the first DEV admin account when the table is still empty.
   */
  public async bootstrapFirstAdmin(input: BootstrapFirstAdminInput): Promise<CurrentAdminInterface> {
    if (!loginPolicy.isValidLogin(input.login)) {
      throw new BadRequestException('admin login is invalid');
    }
    const normalizedLogin: string = loginPolicy.normalizeLogin(input.login);
    const normalizedEmail: string | null = normalizeOptionalEmail(input.email);
    const normalizedName: string | null = normalizeName(input.name);
    assertPasswordAcceptable({
      password: input.password,
      identifiers: [normalizedLogin, normalizedEmail],
    });
    const createdAdmin: AdminUserProfileRecord = await this.runBootstrapTransaction(input);
    return mapCurrentAdmin(createdAdmin);
  }

  /**
   * One bootstrap attempt under SERIALIZABLE isolation.
   *
   * WHY THE ISOLATION LEVEL AND NOT ONLY THE COUNT. `count()` then `create()`
   * inside the default READ COMMITTED transaction is a textbook race: two
   * concurrent requests with different logins both read `count = 0`, neither
   * blocks the other (the unique index is only on `loginNormalized`), and both
   * insert a DEV account — the role that bypasses RBAC entirely. The public
   * registration route made that reachable by anyone who could address the
   * service during setup.
   *
   * SERIALIZABLE turns the read-then-write pair into a serialization conflict:
   * PostgreSQL's SSI aborts one of the two transactions, Prisma surfaces that as
   * `P2034`, and this method answers exactly what the losing caller would have
   * got had it arrived a millisecond later — `409 Bootstrap DEV admin is already
   * created`. No retry loop is needed, because the "success" outcome of a retry
   * is the very duplicate this exists to prevent.
   *
   * Bounded by the caller's expectations: bootstrap is a one-shot operation on an
   * empty table, so holding a serializable transaction for one scrypt hash is
   * fine, and the loser gets a clear refusal instead of a second DEV.
   */
  private async runBootstrapTransaction(
    input: BootstrapFirstAdminInput,
  ): Promise<AdminUserProfileRecord> {
    const normalizedLogin: string = loginPolicy.normalizeLogin(input.login);
    const normalizedEmail: string | null = normalizeOptionalEmail(input.email);
    const normalizedName: string | null = normalizeName(input.name);
    try {
      return await this.prismaService.$transaction(
        async (transactionClient): Promise<AdminUserProfileRecord> => {
          const existingAdminsCount: number = await transactionClient.adminUser.count();
          if (existingAdminsCount > 0) {
            throw new ConflictException('Bootstrap DEV admin is already created');
          }
          // ADMIN: this row lands in `AdminUser` and is verified by
          // `loginAdmin`. The bootstrap account is a DEV operator.
          const passwordHash: string = await this.passwordHashService.hashPassword({
            plainTextPassword: input.password,
            audience: 'admin',
          });
          const adminUser: AdminUserProfileRecord = await transactionClient.adminUser.create({
            data: {
              login: loginPolicy.sanitizeLogin(input.login),
              loginNormalized: normalizedLogin,
              email: normalizedEmail,
              passwordHash,
              name: normalizedName,
              role: UserRole.DEV,
            },
            select: adminUserProfileSelect,
          });
          await transactionClient.adminAuditLog.create({
            data: buildAuditLogData({
              adminUserId: adminUser.id,
              action: 'admin.bootstrap',
              login: normalizedLogin,
              email: normalizedEmail,
              name: normalizedName,
              requestMetadata: input.requestMetadata,
            }),
          });
          return adminUser;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      // The concurrent caller won the empty-table race and committed. This
      // caller's transaction was rolled back with nothing written, which is the
      // outcome the endpoint promises; report it as the ordinary conflict.
      if (isPrismaSerializationFailure(error)) {
        throw new ConflictException('Bootstrap DEV admin is already created');
      }
      throw error;
    }
  }

  /**
   * Authenticates an admin and issues a JWT access token.
   */
  public async loginAdmin(input: LoginAdminInput): Promise<LoginAdminResult> {
    if (!loginPolicy.isValidLogin(input.login)) {
      throw new UnauthorizedException('Invalid login or password');
    }
    const normalizedLogin: string = loginPolicy.normalizeLogin(input.login);

    // Phase 5: rate-limit by (login, ip) before consulting the password
    // store. Returning 401 with `rate_limited` reason masks whether the
    // login exists.
    const security = this.resolveSecurityServices();
    if (security.loginGuard) {
      const rateLimited = await security.loginGuard.isRateLimited(
        input.requestMetadata.remoteAddress ?? '',
        normalizedLogin,
      );
      if (rateLimited) {
        await this.recordAuditLog({
          adminUserId: null,
          action: 'admin.login.failed',
          login: normalizedLogin,
          reason: 'rate_limited',
          requestMetadata: input.requestMetadata,
        });
        throw new UnauthorizedException('Too many login attempts. Try again later.');
      }
    }

    const adminUser: AdminUserAuthRecord | null = await this.prismaService.adminUser.findUnique({
      where: { loginNormalized: normalizedLogin },
      select: adminUserAuthSelect,
    });
    if (!adminUser) {
      await this.recordAuditLog({
        adminUserId: null,
        action: 'admin.login.failed',
        login: normalizedLogin,
        reason: 'admin_not_found',
        requestMetadata: input.requestMetadata,
      });
      if (security.loginGuard) {
        await security.loginGuard.recordAttempt({
          loginNormalized: normalizedLogin,
          ipAddress: input.requestMetadata.remoteAddress ?? '',
          success: false,
          reason: 'admin_not_found',
          userAgent: input.requestMetadata.userAgent,
        });
      }
      throw new UnauthorizedException('Invalid login or password');
    }
    if (!adminUser.isActive) {
      await this.recordAuditLog({
        adminUserId: adminUser.id,
        action: 'admin.login.failed',
        login: adminUser.loginNormalized,
        email: adminUser.email,
        reason: 'admin_inactive',
        requestMetadata: input.requestMetadata,
      });
      throw new ForbiddenException('Admin user is inactive');
    }
    const isPasswordValid: boolean = await this.passwordHashService.verifyPassword({
      plainTextPassword: input.password,
      passwordHash: adminUser.passwordHash,
    });
    if (!isPasswordValid) {
      await this.recordAuditLog({
        adminUserId: adminUser.id,
        action: 'admin.login.failed',
        login: adminUser.loginNormalized,
        email: adminUser.email,
        reason: 'invalid_password',
        requestMetadata: input.requestMetadata,
      });
      if (security.loginGuard) {
        await security.loginGuard.recordAttempt({
          loginNormalized: adminUser.loginNormalized,
          ipAddress: input.requestMetadata.remoteAddress ?? '',
          success: false,
          reason: 'invalid_password',
          userAgent: input.requestMetadata.userAgent,
        });
      }
      throw new UnauthorizedException('Invalid login or password');
    }

    // Phase 5: 2FA gate. We re-fetch the totp flag here to keep the
    // primary auth select small. The check is cheap (single column
    // already loaded by the verify-secret path).
    if (security.twoFactor && (await security.twoFactor.isEnabled(adminUser.id))) {
      const code = (input.totpCode ?? '').trim();
      if (code.length === 0) {
        if (security.loginGuard) {
          await security.loginGuard.recordAttempt({
            loginNormalized: adminUser.loginNormalized,
            ipAddress: input.requestMetadata.remoteAddress ?? '',
            success: false,
            reason: 'totp_required',
            userAgent: input.requestMetadata.userAgent,
          });
        }
        // Surface a structured signal: the controller maps this
        // exception's message to a 401 + `code: 'totp_required'`.
        throw new UnauthorizedException('totp_required');
      }
      const totpOk = await security.twoFactor.verifyForLogin(adminUser.id, code);
      if (!totpOk) {
        await this.recordAuditLog({
          adminUserId: adminUser.id,
          action: 'admin.login.failed',
          login: adminUser.loginNormalized,
          email: adminUser.email,
          reason: 'totp_invalid',
          requestMetadata: input.requestMetadata,
        });
        if (security.loginGuard) {
          await security.loginGuard.recordAttempt({
            loginNormalized: adminUser.loginNormalized,
            ipAddress: input.requestMetadata.remoteAddress ?? '',
            success: false,
            reason: 'totp_invalid',
            userAgent: input.requestMetadata.userAgent,
          });
        }
        throw new UnauthorizedException('Invalid verification code');
      }
    }

    const loggedInAdmin: AdminUserProfileRecord = await this.prismaService.$transaction(
      async (transactionClient): Promise<AdminUserProfileRecord> => {
        const updatedAdmin: AdminUserProfileRecord = await transactionClient.adminUser.update({
          where: { id: adminUser.id },
          data: {
            lastLoginAt: new Date(),
            lastLoginIp: input.requestMetadata.remoteAddress,
          },
          select: adminUserProfileSelect,
        });
        await transactionClient.adminAuditLog.create({
          data: buildAuditLogData({
            adminUserId: updatedAdmin.id,
            action: 'admin.login.succeeded',
            login: updatedAdmin.loginNormalized,
            email: updatedAdmin.email,
            requestMetadata: input.requestMetadata,
          }),
        });
        return updatedAdmin;
      },
    );
    await this.upgradePasswordHashIfNeeded({
      adminId: adminUser.id,
      storedPasswordHash: adminUser.passwordHash,
      plainTextPassword: input.password,
    });
    if (security.loginGuard) {
      await security.loginGuard.recordAttempt({
        loginNormalized: loggedInAdmin.loginNormalized,
        ipAddress: input.requestMetadata.remoteAddress ?? '',
        success: true,
        reason: null,
        userAgent: input.requestMetadata.userAgent,
      });
    }
    const accessToken: string = await this.jwtService.signAsync(
      buildAdminJwtPayload(loggedInAdmin),
    );
    return {
      accessToken,
      tokenType: 'Bearer',
      expiresIn: this.authConfiguration.jwtExpiresIn,
      admin: mapCurrentAdmin(loggedInAdmin),
    };
  }

  /**
   * Re-hashes a password that was stored below the current scrypt work factor.
   *
   * This is the half of the cost increase that is easy to forget and impossible
   * to retrofit later. `PasswordHashService` verifies each hash with the
   * parameters recorded IN that hash, so raising the constants locks nobody
   * out — but on its own it also upgrades nobody: every operator who never
   * changes their password keeps a 2^14 hash forever, and the change achieves
   * nothing for the accounts that matter most. A successful sign-in is the one
   * moment the plain text exists in memory, so it is the only moment the row
   * can be rewritten. OWASP's Password Storage Cheat Sheet names exactly this:
   * "wait until the user next authenticates, then re-hash their password with
   * the new work factor."
   *
   * Three properties this deliberately has:
   *
   *   - It runs AFTER the whole login succeeds, second factor included, so a
   *     correct password with a wrong TOTP does not write to the row.
   *   - The write is CONDITIONAL on the hash still being the one that was just
   *     verified (`updateMany` with `passwordHash` in the filter). Between the
   *     verification and this call an operator can have changed their password
   *     in another session; an unconditional write would clobber the new hash
   *     with a re-derivation of the OLD password and silently restore a
   *     credential they had just revoked.
   *   - It touches ONLY `passwordHash`. Not `passwordChangedAt`, not
   *     `tokenVersion` — a re-hash is not a password change, and bumping
   *     `tokenVersion` here would invalidate the JWT this very request is about
   *     to issue.
   *
   * It can never fail the login. The operator authenticated correctly; a
   * database hiccup while opportunistically improving storage is not their
   * problem, and the next sign-in tries again.
   */
  private async upgradePasswordHashIfNeeded(input: {
    readonly adminId: string;
    readonly storedPasswordHash: string;
    readonly plainTextPassword: string;
  }): Promise<void> {
    if (!this.passwordHashService.needsRehash(input.storedPasswordHash, 'admin')) {
      return;
    }
    try {
      const upgradedHash: string = await this.passwordHashService.hashPassword({
        plainTextPassword: input.plainTextPassword,
        audience: 'admin',
      });
      const { count } = await this.prismaService.adminUser.updateMany({
        where: { id: input.adminId, passwordHash: input.storedPasswordHash },
        data: { passwordHash: upgradedHash },
      });
      if (count > 0) {
        this.logger.log(
          `Re-hashed the password of admin ${input.adminId} at the current scrypt work factor`,
        );
      }
    } catch (error) {
      this.logger.warn(
        `Could not re-hash the password of admin ${input.adminId}: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Returns the authenticated admin profile.
   */
  public getMe(currentAdmin: CurrentAdminInterface): CurrentAdminInterface {
    return currentAdmin;
  }

  /**
   * Rotates the admin password. Bumps `tokenVersion` so any outstanding
   * JWT (other browser tabs, leaked tokens) is invalidated, then issues
   * a fresh token tied to the new version.
   *
   * Used by both the regular "change password" UI and the force-password
   * -change screen shown after a temporary password reset.
   */
  public async changePassword(input: ChangeAdminPasswordInput): Promise<ChangeAdminPasswordResult> {
    const adminUser: AdminUserAuthRecord | null = await this.prismaService.adminUser.findUnique({
      where: { id: input.adminId },
      select: adminUserAuthSelect,
    });
    if (!adminUser) {
      throw new UnauthorizedException('Admin not found');
    }
    if (!adminUser.isActive) {
      throw new ForbiddenException('Admin user is inactive');
    }
    const isCurrentValid: boolean = await this.passwordHashService.verifyPassword({
      plainTextPassword: input.currentPassword,
      passwordHash: adminUser.passwordHash,
    });
    if (!isCurrentValid) {
      await this.recordAuditLog({
        adminUserId: adminUser.id,
        action: 'admin.password.change_rejected',
        login: adminUser.loginNormalized,
        email: adminUser.email,
        reason: 'invalid_current_password',
        requestMetadata: input.requestMetadata,
      });
      throw new UnauthorizedException('Current password is incorrect');
    }
    if (input.currentPassword === input.newPassword) {
      throw new BadRequestException('New password must differ from the current one');
    }
    assertPasswordAcceptable({
      password: input.newPassword,
      identifiers: [adminUser.login, adminUser.loginNormalized, adminUser.email],
    });
    const newPasswordHash: string = await this.passwordHashService.hashPassword({
      plainTextPassword: input.newPassword,
      audience: 'admin',
    });
    const updated: AdminUserProfileRecord = await this.prismaService.$transaction(
      async (transactionClient): Promise<AdminUserProfileRecord> => {
        const updatedAdmin = await transactionClient.adminUser.update({
          where: { id: adminUser.id },
          data: {
            passwordHash: newPasswordHash,
            tokenVersion: { increment: 1 },
            mustChangePassword: false,
            passwordChangedAt: new Date(),
          },
          select: adminUserProfileSelect,
        });
        await transactionClient.adminAuditLog.create({
          data: buildAuditLogData({
            adminUserId: updatedAdmin.id,
            action: 'admin.password.changed',
            login: updatedAdmin.loginNormalized,
            email: updatedAdmin.email,
            requestMetadata: input.requestMetadata,
          }),
        });
        return updatedAdmin;
      },
    );
    // The bump above killed every outstanding JWT. Close the sockets those
    // JWTs opened too — `handleConnection` is the only place the gateway
    // compares `tokenVersion`, so an already-open stream would otherwise
    // keep delivering until the client happened to reconnect.
    this.revokeRealtimeSessions(adminUser.id, 'password_changed');
    const accessToken: string = await this.jwtService.signAsync(
      buildAdminJwtPayload(updated),
    );
    return {
      accessToken,
      tokenType: 'Bearer',
      expiresIn: this.authConfiguration.jwtExpiresIn,
      admin: mapCurrentAdmin(updated),
    };
  }

  private async recordAuditLog(input: CreateAuditLogInput): Promise<void> {
    await this.prismaService.adminAuditLog.create({
      data: buildAuditLogData(input),
    });
  }

  /**
   * Server-side sign-out.
   *
   * The SPA's "sign out" used to be a localStorage delete and nothing else: the
   * JWT stayed valid for its full 24 hours, so a copy of it taken before the
   * click kept working after the operator believed they were gone. There is no
   * admin session table to delete one row from, so the durable revocation is
   * the same one a password change uses — `tokenVersion++`, which
   * `AdminJwtStrategy.validate` compares on every request.
   *
   * Consequence, stated rather than discovered: this signs the admin out of
   * EVERY device, not only the one that clicked. Without a session table that
   * is the strongest revocation available, and it is the correct default for a
   * panel with money surfaces. "Sign out of this device only" would need the
   * session model that is out of scope here.
   */
  public async logout(input: {
    readonly adminId: string;
    readonly requestMetadata: RequestMetadataInterface;
  }): Promise<void> {
    const admin = await this.prismaService.adminUser.findUnique({
      where: { id: input.adminId },
      select: { id: true, loginNormalized: true, email: true },
    });
    if (!admin) {
      throw new UnauthorizedException('Admin not found');
    }
    await this.prismaService.$transaction(async (transactionClient) => {
      await transactionClient.adminUser.update({
        where: { id: admin.id },
        data: { tokenVersion: { increment: 1 } },
      });
      await transactionClient.adminAuditLog.create({
        data: buildAuditLogData({
          adminUserId: admin.id,
          action: 'admin.logout',
          login: admin.loginNormalized,
          email: admin.email,
          requestMetadata: input.requestMetadata,
        }),
      });
    });
    this.revokeRealtimeSessions(admin.id, 'admin_logout');
  }

  /**
   * "Sign out everywhere else" — the cabinet has had this for its customers
   * since `POST /auth/sessions/revoke-others`; the panel had no equivalent.
   *
   * Implementation is the same durable bump as `logout`, except the caller is
   * handed a fresh token bound to the NEW `tokenVersion`, so their own tab
   * survives. Order matters: the bump commits first, the token is signed from
   * the updated row, then sockets are dropped.
   */
  public async revokeOtherSessions(input: {
    readonly adminId: string;
    readonly requestMetadata: RequestMetadataInterface;
  }): Promise<LoginAdminResult> {
    const updated: AdminUserProfileRecord = await this.prismaService.$transaction(
      async (transactionClient): Promise<AdminUserProfileRecord> => {
        const admin = await transactionClient.adminUser.findUnique({
          where: { id: input.adminId },
          select: { id: true, loginNormalized: true, email: true, isActive: true },
        });
        if (!admin) {
          throw new UnauthorizedException('Admin not found');
        }
        if (!admin.isActive) {
          throw new ForbiddenException('Admin user is inactive');
        }
        const bumped = await transactionClient.adminUser.update({
          where: { id: admin.id },
          data: { tokenVersion: { increment: 1 } },
          select: adminUserProfileSelect,
        });
        await transactionClient.adminAuditLog.create({
          data: buildAuditLogData({
            adminUserId: admin.id,
            action: 'admin.sessions.revoked',
            login: admin.loginNormalized,
            email: admin.email,
            requestMetadata: input.requestMetadata,
          }),
        });
        return bumped;
      },
    );
    this.revokeRealtimeSessions(updated.id, 'admin_sessions_revoked');
    const accessToken: string = await this.jwtService.signAsync(buildAdminJwtPayload(updated));
    return {
      accessToken,
      tokenType: 'Bearer',
      expiresIn: this.authConfiguration.jwtExpiresIn,
      admin: mapCurrentAdmin(updated),
    };
  }
}

function buildAdminJwtPayload(adminUser: AdminUserProfileRecord): AdminJwtPayloadInterface {
  return {
    sub: adminUser.id,
    login: adminUser.login,
    role: adminUser.role,
    tokenVersion: adminUser.tokenVersion,
    rbacRoleId: adminUser.rbacRoleId,
  };
}

function buildAuditLogData(input: CreateAuditLogInput): Prisma.AdminAuditLogCreateInput {
  return {
    action: input.action,
    ipAddress: input.requestMetadata.remoteAddress,
    userAgent: input.requestMetadata.userAgent,
    metadata: buildAuditMetadata(input),
    ...(input.adminUserId ? { adminUser: { connect: { id: input.adminUserId } } } : {}),
  };
}

function buildAuditMetadata(input: CreateAuditLogInput): Prisma.InputJsonObject {
  const baseMetadata: Prisma.InputJsonObject = {
    login: input.login,
    requestId: input.requestMetadata.requestId,
  };
  const emailMetadata: Prisma.InputJsonObject =
    typeof input.email === 'string' ? { email: input.email } : {};
  const nameMetadata: Prisma.InputJsonObject =
    typeof input.name === 'string' ? { name: input.name } : {};
  const reasonMetadata: Prisma.InputJsonObject =
    typeof input.reason === 'string' ? { reason: input.reason } : {};
  return {
    ...baseMetadata,
    ...emailMetadata,
    ...nameMetadata,
    ...reasonMetadata,
  };
}

function mapCurrentAdmin(adminUser: AdminUserProfileRecord): CurrentAdminInterface {
  return {
    id: adminUser.id,
    login: adminUser.login,
    email: adminUser.email,
    name: adminUser.name,
    role: adminUser.role,
    isActive: adminUser.isActive,
    tokenVersion: adminUser.tokenVersion,
    createdAt: adminUser.createdAt,
    lastLoginAt: adminUser.lastLoginAt,
    lastLoginIp: adminUser.lastLoginIp,
    rbacRoleId: adminUser.rbacRoleId,
    mustChangePassword: adminUser.mustChangePassword,
  };
}

function normalizeOptionalEmail(email?: string): string | null {
  if (typeof email !== 'string') {
    return null;
  }
  const normalizedEmail: string = email.trim().toLowerCase();
  return normalizedEmail.length > 0 ? normalizedEmail : null;
}

/**
 * Applies the shared admin password policy (see `password-policy.util.ts`) to
 * every mint site in this service. Throws the first violation as a 400 so the
 * SPA's form error shows the actionable sentence rather than a list.
 */
export function assertPasswordAcceptable(input: {
  readonly password: string;
  readonly identifiers?: readonly (string | null | undefined)[];
}): void {
  const violations = passwordPolicy.validate(input);
  if (violations.length > 0) {
    throw new BadRequestException(violations[0]);
  }
}

function normalizeName(name?: string): string | null {
  if (typeof name !== 'string') {
    return null;
  }
  const normalizedName: string = name.trim();
  return normalizedName.length > 0 ? normalizedName : null;
}

/**
 * `P2034` is Prisma's "transaction failed due to a write conflict or deadlock,
 * please retry". Under the SERIALIZABLE bootstrap transaction it is PostgreSQL's
 * SSI deciding that two concurrent empty-table reads cannot both be followed by
 * an insert — the exact race the isolation level is there to settle.
 *
 * Structural rather than `instanceof` on purpose: the error may come from the
 * driver adapter, and `instanceof` across two module copies of `@prisma/client`
 * is a known way for these checks to stop matching after a build change.
 */
function isPrismaSerializationFailure(error: unknown): boolean {
  return (
    typeof error === 'object'
    && error !== null
    && (error as { code?: unknown }).code === 'P2034'
  );
}
