import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Logger,
  NotFoundException,
  Optional,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Prisma, UserRole } from '@prisma/client';
import { Request } from 'express';
import {
  IsBoolean,
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

import { PrismaService } from '../../../common/prisma/prisma.service';
import {
  EVENT_TYPES,
  SystemEventsService,
} from '../../../common/services/system-events.service';
import { CurrentAdmin } from '../../auth/decorators/current-admin.decorator';
import { RequireStepUp } from '../../auth/decorators/require-step-up.decorator';
import { AdminJwtAuthGuard } from '../../auth/guards/admin-jwt-auth.guard';
import { StepUpGuard } from '../../auth/guards/step-up.guard';
import { CurrentAdminInterface } from '../../auth/interfaces/current-admin.interface';
import { PasswordHashService } from '../../auth/services/password-hash.service';
import { loginPolicy } from '../../auth/utils/login-policy.util';
import { passwordPolicy } from '../../auth/utils/password-policy.util';
import { extractRequestMetadata } from '../../auth/utils/request-metadata.util';
import { RequirePermission } from '../decorators/require-permission.decorator';
import { RbacGuard } from '../guards/rbac.guard';
import { RbacService } from '../services/rbac.service';

/**
 * Admin user CRUD endpoints. The `admins` RBAC resource gates each verb.
 *
 * This is the surface operators use to *issue dedicated panel accounts* —
 * create a login, set a temporary password (optionally forcing a change on
 * first sign-in), and bind the account to a custom RBAC role so it sees
 * exactly the sections that role grants.
 *
 * Safety rails:
 *   - Self-targeted destructive ops (deactivate / delete the currently
 *     authenticated admin) are blocked.
 *   - An actor can never change their OWN `role` or `rbacRoleId`. Holding
 *     `admins:edit` used to be indistinguishable from holding everything:
 *     PATCH your own id with `{"role":"DEV"}` and `RbacService.hasPermission`
 *     returns `true` for every question thereafter. `{"rbacRoleId":"<the
 *     superadmin role>"}` was the same move by another name.
 *   - Only a `DEV` may grant, revoke, or otherwise act on `DEV`. That enum
 *     value short-circuits the permission check itself, so it is strictly more
 *     than "holds every catalog entry" and is gated on itself rather than on a
 *     permission set.
 *   - Privilege attenuation, matching `config-import.service.ts`: an actor may
 *     not leave a target holding authority the actor does not itself hold, and
 *     may not act on a target that already holds more than the actor does.
 *     Both directions are needed - the second is what stops an account with
 *     `admins:edit` from resetting a more-privileged admin's password (which
 *     also bumps their `tokenVersion`, ending their sessions) and signing in
 *     as them.
 *   - The protected owner is untouchable by anyone else; see `resolveOwnerId`.
 *   - The *last active admin* can never be deactivated or deleted, so the
 *     panel can't be locked out entirely.
 *   - Every mutation is written to the `AdminAuditLog`.
 */

const ROLE_VALUES = ['DEV', 'ADMIN'] as const;
type AssignableRole = (typeof ROLE_VALUES)[number];

class CreateAdminDto {
  @IsString()
  @MinLength(loginPolicy.minLength)
  @MaxLength(loginPolicy.maxLength)
  @Matches(loginPolicy.pattern, {
    message: 'Login may only contain letters, digits, dots, dashes, and underscores',
  })
  public readonly username!: string;

  @IsString()
  @MinLength(passwordPolicy.minLength)
  @MaxLength(passwordPolicy.maxLength)
  public readonly password!: string;

  @IsEnum(ROLE_VALUES)
  public readonly role!: AssignableRole;

  /**
   * Optional email. Until it was accepted here, the only way an admin could
   * ever have one was `bootstrapFirstAdmin` — and that refuses once any admin
   * row exists. The column drives OAuth auto-linking
   * (`oauth-login.service.ts`) and the audit actor search, so every admin
   * created from the panel was invisible to both.
   */
  @IsOptional()
  @IsEmail()
  @MaxLength(320)
  public readonly email?: string;

  @IsOptional()
  @IsString()
  @Length(0, 120)
  public readonly name?: string;

  /**
   * Optional custom RBAC role to attach. When set, the role's permission
   * matrix fully drives access; when omitted/null the account falls back to
   * the legacy `role`-enum defaults (DEV → all, ADMIN → safe-write set).
   */
  @IsOptional()
  @IsString()
  @Length(1, 64)
  public readonly rbacRoleId?: string | null;

  /** Force a password change on the account's first sign-in. */
  @IsOptional()
  @IsBoolean()
  public readonly mustChangePassword?: boolean;

  /**
   * Step-up credential of the ACTOR (see `StepUpGuard`). Exactly one of these
   * is expected, chosen by the server from the actor's account: the current
   * password when they have no second factor, a TOTP/recovery code when they do.
   * Present in the DTO only so `forbidNonWhitelisted` does not reject the body
   * the guard has already verified.
   */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  public readonly confirmPassword?: string;

  @IsOptional()
  @IsString()
  @MinLength(6)
  @MaxLength(20)
  public readonly confirmCode?: string;
}

class UpdateAdminDto {
  @IsOptional()
  @IsString()
  @MinLength(passwordPolicy.minLength)
  @MaxLength(passwordPolicy.maxLength)
  public readonly password?: string;

  @IsOptional()
  @IsEnum(ROLE_VALUES)
  public readonly role?: AssignableRole;

  @IsOptional()
  @IsBoolean()
  public readonly isActive?: boolean;

  /** An empty string clears the email; anything else must be a valid address. */
  @IsOptional()
  @IsEmail()
  @MaxLength(320)
  public readonly email?: string;

  @IsOptional()
  @IsString()
  @Length(0, 120)
  public readonly name?: string;

  /**
   * Custom RBAC role pointer. Pass a role id to (re)assign, or an empty
   * string / null to detach the custom role and fall back to legacy
   * `role`-enum defaults.
   */
  @IsOptional()
  @IsString()
  @Length(0, 64)
  public readonly rbacRoleId?: string | null;

  /** Toggle the force-password-change flag without rotating the password. */
  @IsOptional()
  @IsBoolean()
  public readonly mustChangePassword?: boolean;

  /** Step-up credential of the actor — see `CreateAdminDto`. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  public readonly confirmPassword?: string;

  @IsOptional()
  @IsString()
  @MinLength(6)
  @MaxLength(20)
  public readonly confirmCode?: string;
}

/**
 * Body of `DELETE /admin/admins/:adminId`: the actor's step-up credential and
 * nothing else. DELETE with a body is unusual but legal in Express, and the
 * alternative — a second `POST .../delete` — would have been a second verb for
 * an operation that already has one.
 */
class DeleteAdminDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  public readonly confirmPassword?: string;

  @IsOptional()
  @IsString()
  @MinLength(6)
  @MaxLength(20)
  public readonly confirmCode?: string;
}

interface AdminListItem {
  readonly id: string;
  readonly username: string;
  readonly email: string | null;
  readonly name: string | null;
  readonly role: UserRole;
  readonly isActive: boolean;
  readonly rbacRoleId: string | null;
  readonly rbacRoleName: string | null;
  readonly mustChangePassword: boolean;
  readonly twoFactorEnabled: boolean;
  readonly lastLoginAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

const adminProjection = Prisma.validator<Prisma.AdminUserSelect>()({
  id: true,
  login: true,
  email: true,
  name: true,
  role: true,
  isActive: true,
  rbacRoleId: true,
  mustChangePassword: true,
  totpEnabled: true,
  lastLoginAt: true,
  createdAt: true,
  updatedAt: true,
  rbacRole: { select: { id: true, displayName: true } },
});

type AdminProjection = Prisma.AdminUserGetPayload<{ select: typeof adminProjection }>;

interface AdminTwoFactorResetResponse {
  readonly twoFactorEnabled: false;
}

interface AdminSessionsRevokeResponse {
  readonly revoked: true;
}

/**
 * What an admin's authority reads as on a card: the legacy enum, plus the
 * custom RBAC role when one is attached.
 *
 * Both fields reach the same place — pointing `rbacRoleId` at `superadmin`
 * grants what `role: DEV` grants — so a card that named only the enum would
 * report «ADMIN → ADMIN» for the change that made somebody a superadmin, which
 * is the one change anybody wants the card for.
 */
function describeAuthority(role: UserRole, rbacRoleName: string | null | undefined): string {
  const name = typeof rbacRoleName === 'string' && rbacRoleName.length > 0 ? rbacRoleName : null;
  return name === null ? String(role) : `${String(role)} (${name})`;
}

function toApi(admin: AdminProjection): AdminListItem {
  return {
    id: admin.id,
    username: admin.login,
    email: admin.email,
    name: admin.name,
    role: admin.role,
    isActive: admin.isActive,
    rbacRoleId: admin.rbacRoleId,
    rbacRoleName: admin.rbacRole?.displayName ?? null,
    mustChangePassword: admin.mustChangePassword,
    twoFactorEnabled: admin.totpEnabled,
    lastLoginAt: admin.lastLoginAt?.toISOString() ?? null,
    createdAt: admin.createdAt.toISOString(),
    updatedAt: admin.updatedAt.toISOString(),
  };
}

@ApiTags('admin/admins')
@ApiBearerAuth('JWT')
@UseGuards(AdminJwtAuthGuard, RbacGuard, StepUpGuard)
@Controller('admin/admins')
export class AdminAdminsController {
  private readonly logger = new Logger('AdminAdminsController');

  public constructor(
    private readonly prismaService: PrismaService,
    private readonly passwordHashService: PasswordHashService,
    private readonly rbacService: RbacService,
    private readonly events: SystemEventsService,
    // @Optional() and trailing so this controller keeps constructing without a
    // realtime container, and so a container without the realtime module still
    // boots.
    @Optional()
    private readonly moduleRef?: ModuleRef,
  ) {}

  /**
   * Lazily-resolved realtime gateway — the same `ModuleRef` escape hatch used at
   * the other two revocation sites (`admin-auth.service.ts`,
   * `passkey.service.ts`) and by `SystemEventsService:685`. Naming the gateway
   * as a constructor dependency would make `RbacModule` import `RealtimeModule`,
   * which imports `AuthModule`, which imports `RbacModule`.
   */
  private realtimeGatewayCache: import('../../realtime/realtime.gateway').RealtimeGateway | null = null;
  private realtimeGatewayResolved = false;

  /**
   * Drops every open admin socket bound to `adminId`.
   *
   * WHY A CACHE INVALIDATION IS NOT ENOUGH. `invalidateCacheForAdmin()` fixes
   * the HTTP side: `RbacGuard` re-reads the permission set on the next request.
   * The socket has no next request. `RealtimeGateway` resolves `allowedTopics`
   * ONCE, in `handleConnection`, and `broadcast()` tests that connect-time
   * snapshot (`realtime.gateway.ts`) — nothing anywhere refreshes it. So a
   * demoted admin's open stream kept delivering PAYMENT / FRAUD / PARTNER events
   * they could no longer open in the panel, at exactly the moment an operator
   * had deliberately demoted them.
   *
   * Best-effort and never rethrown: the durable half of the change has already
   * committed by the time this runs, and an absent realtime module must not turn
   * a completed demotion into a 500.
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

  private resolveRealtimeGateway():
    | import('../../realtime/realtime.gateway').RealtimeGateway
    | null {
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

  @Get()
  @RequirePermission('admins', 'view')
  @ApiOperation({ summary: 'List all admin user accounts' })
  public async list(): Promise<readonly AdminListItem[]> {
    const records = await this.prismaService.adminUser.findMany({
      orderBy: [{ createdAt: 'desc' }],
      select: adminProjection,
    });
    return records.map(toApi);
  }

  @Post()
  @RequirePermission('admins', 'create')
  @RequireStepUp()
  @ApiOperation({ summary: 'Create a new admin account' })
  public async create(
    @Body() dto: CreateAdminDto,
    @CurrentAdmin() currentAdmin: CurrentAdminInterface,
    @Req() request: Request,
  ): Promise<AdminListItem> {
    const sanitizedLogin = loginPolicy.sanitizeLogin(dto.username);
    if (!loginPolicy.isValidLogin(sanitizedLogin)) {
      throw new BadRequestException('Invalid login');
    }
    const normalizedLogin = loginPolicy.normalizeLogin(sanitizedLogin);
    const normalizedEmail = normalizeOptionalEmail(dto.email);

    const existing = await this.prismaService.adminUser.findUnique({
      where: { loginNormalized: normalizedLogin },
      select: { id: true },
    });
    if (existing !== null) {
      throw new ConflictException('Admin with this login already exists');
    }
    if (normalizedEmail !== null) {
      const existingEmail = await this.prismaService.adminUser.findUnique({
        where: { email: normalizedEmail },
        select: { id: true },
      });
      if (existingEmail !== null) {
        throw new ConflictException('Admin with this email already exists');
      }
    }

    const rbacRoleId = normalizeRoleId(dto.rbacRoleId);
    if (rbacRoleId !== null) {
      await this.assertRbacRoleExists(rbacRoleId);
    }
    // Same gate as `update`. `POST` was the shorter road to the same place:
    // `role: 'DEV'` was accepted from anyone holding `admins:create`, so an
    // actor who could not escalate itself could mint a DEV and log in as it.
    await this.assertMayGrant(currentAdmin, {
      targetId: null,
      role: dto.role,
      rbacRoleId,
    });

    // Authority first, input second — the same order `update` uses. With the
    // password check ahead of the grant check, an actor who may not mint a DEV
    // was answered "Password is too common" instead of "Only a DEV administrator
    // can grant the DEV role": a refusal by the wrong rail, and one that let the
    // caller probe the policy with a request they may not make at all. The
    // password is still validated before it is hashed (the refusal has to name
    // the rule, not spend an Argon2 run).
    assertAdminPassword(dto.password, [sanitizedLogin, normalizedLogin, normalizedEmail]);

    // ADMIN: `adminUser.create` below. Operator credential, operator cost —
    // this endpoint mints the accounts that hold every permission in the panel.
    const passwordHash = await this.passwordHashService.hashPassword({
      plainTextPassword: dto.password,
      audience: 'admin',
    });

    const created = await this.prismaService.adminUser.create({
      data: {
        login: sanitizedLogin,
        loginNormalized: normalizedLogin,
        email: normalizedEmail,
        passwordHash,
        role: dto.role,
        name: dto.name?.trim() || null,
        isActive: true,
        rbacRoleId,
        mustChangePassword: dto.mustChangePassword ?? false,
        passwordChangedAt: new Date(),
      },
      select: adminProjection,
    });
    await this.audit(currentAdmin, request, 'admin.account.created', created.id, {
      login: created.login,
      role: created.role,
      rbacRoleId,
      ...(created.email !== null ? { email: created.email } : {}),
    });
    return toApi(created);
  }

  @Patch(':adminId')
  @RequirePermission('admins', 'edit')
  @RequireStepUp()
  @ApiOperation({ summary: 'Update an admin account' })
  public async update(
    @Param('adminId') adminId: string,
    @Body() dto: UpdateAdminDto,
    @CurrentAdmin() currentAdmin: CurrentAdminInterface,
    @Req() request: Request,
  ): Promise<AdminListItem> {
    const target = await this.prismaService.adminUser.findUnique({
      where: { id: adminId },
      select: {
        id: true,
        login: true,
        loginNormalized: true,
        email: true,
        role: true,
        isActive: true,
        rbacRoleId: true,
        // The name of the role as it was BEFORE the write — the card has to
        // say what the authority was, and after the update it is gone.
        rbacRole: { select: { displayName: true } },
      },
    });
    if (target === null) {
      throw new NotFoundException('Admin not found');
    }

    if (dto.isActive === false && currentAdmin.id === adminId) {
      throw new ForbiddenException('You cannot deactivate your own account');
    }
    // Self-escalation, the shortest path there was: `admins:edit` plus your own
    // id plus `{"role":"DEV"}` was superuser, and the only self-targeting guard
    // in this method was the `isActive === false` line directly above.
    // Both authority fields are refused rather than just `role`, because
    // pointing `rbacRoleId` at the `superadmin` role reaches the same place.
    if (currentAdmin.id === adminId
      && (typeof dto.role !== 'undefined' || typeof dto.rbacRoleId !== 'undefined')) {
      throw new ForbiddenException(
        'You cannot change your own role or permissions; ask another administrator',
      );
    }
    await this.assertMayActOn(currentAdmin, target);
    await this.assertMayGrant(currentAdmin, {
      targetId: target.id,
      role: typeof dto.role === 'undefined' ? target.role : dto.role,
      rbacRoleId:
        typeof dto.rbacRoleId === 'undefined'
          ? target.rbacRoleId
          : normalizeRoleId(dto.rbacRoleId),
    });
    // Lockout guard: never let the last active admin be deactivated.
    if (dto.isActive === false && target.isActive) {
      await this.assertNotLastActiveAdmin();
    }

    const data: Prisma.AdminUserUpdateInput = {};

    if (typeof dto.role !== 'undefined') {
      data.role = dto.role;
    }
    if (typeof dto.isActive === 'boolean') {
      data.isActive = dto.isActive;
    }
    if (typeof dto.name !== 'undefined') {
      data.name = dto.name.trim().length > 0 ? dto.name.trim() : null;
    }
    if (typeof dto.mustChangePassword === 'boolean') {
      data.mustChangePassword = dto.mustChangePassword;
    }
    // RBAC role (re)assignment. An empty string / null detaches the role;
    // a non-empty value must reference an existing role.
    if (typeof dto.rbacRoleId !== 'undefined') {
      const rbacRoleId = normalizeRoleId(dto.rbacRoleId);
      if (rbacRoleId !== null) {
        await this.assertRbacRoleExists(rbacRoleId);
        data.rbacRole = { connect: { id: rbacRoleId } };
      } else {
        data.rbacRole = { disconnect: true };
      }
    }
    if (typeof dto.email === 'string') {
      const normalizedEmail = normalizeOptionalEmail(dto.email);
      if (normalizedEmail !== null) {
        const existingEmail = await this.prismaService.adminUser.findUnique({
          where: { email: normalizedEmail },
          select: { id: true },
        });
        if (existingEmail !== null && existingEmail.id !== adminId) {
          throw new ConflictException('Admin with this email already exists');
        }
      }
      data.email = normalizedEmail;
    }
    if (typeof dto.password === 'string' && dto.password.length > 0) {
      assertAdminPassword(dto.password, [
        target.login,
        target.loginNormalized,
        typeof dto.email === 'string'
          ? normalizeOptionalEmail(dto.email)
          : target.email,
      ]);
      // ADMIN: same row as `create` — an operator's password, set by another
      // operator. Not a subscriber credential despite living beside the users
      // screens in the UI.
      data.passwordHash = await this.passwordHashService.hashPassword({
        plainTextPassword: dto.password,
        audience: 'admin',
      });
      data.passwordChangedAt = new Date();
      // Bump tokenVersion to invalidate any active session of this admin.
      data.tokenVersion = { increment: 1 };
    }

    if (Object.keys(data).length === 0) {
      throw new BadRequestException('No fields to update');
    }

    // Which edits can move what the realtime stream is allowed to carry, decided
    // against the row as it was BEFORE the write. Deliberately narrow: `name` and
    // `mustChangePassword` change nothing `RealtimeGateway.resolveAllowedTopics`
    // reads, so renaming an admin must not kick them off their socket.
    //
    // Fired in BOTH directions, not only on a narrowing. A promotion leaves the
    // connect-time snapshot equally stale — harmlessly, but the admin silently
    // does not receive the categories they were just granted until they happen to
    // reconnect. Telling the two apart would mean resolving the whole permission
    // set before and after and diffing it, and a demotion misfiled as a widening
    // leaves the leak open. A reconnect costs one handshake and re-runs the
    // resolution correctly either way, so the cheap, conservative rule wins.
    const roleChanged = typeof dto.role !== 'undefined' && dto.role !== target.role;
    const rbacRoleChanged =
      typeof dto.rbacRoleId !== 'undefined'
      && normalizeRoleId(dto.rbacRoleId) !== target.rbacRoleId;
    // Deactivation and a password reset are revocations too: `handleConnection`
    // refuses an inactive admin and a stale `tokenVersion`, but only at handshake
    // — an already-open socket survives both.
    const deactivated = dto.isActive === false;
    const passwordReset = typeof data.tokenVersion !== 'undefined';
    const revocationReason: string | null = deactivated
      ? 'admin_deactivated'
      : passwordReset
        ? 'admin_password_reset'
        : roleChanged || rbacRoleChanged
          ? 'admin_role_changed'
          : null;

    const updated = await this.prismaService.adminUser.update({
      where: { id: adminId },
      data,
      select: adminProjection,
    });
    // A role/permission-affecting change must take effect immediately: drop
    // the cached permission set for this admin so the next request re-reads.
    this.rbacService.invalidateCacheForAdmin(adminId);
    // …and drop the socket, which has no next request to re-read on.
    if (revocationReason !== null) {
      this.revokeRealtimeSessions(adminId, revocationReason);
    }
    await this.audit(currentAdmin, request, 'admin.account.updated', adminId, {
      login: updated.login,
      changed: Object.keys(data),
    });
    // ── «ИЗМЕНЕНА РОЛЬ АДМИНИСТРАТОРА» — registered, and raised by nobody ──
    //
    // The type has had a title, an emoji, a line in the outbound webhook list
    // and a tick-box in «Доставка в Telegram» since the catalogue was written,
    // and nothing in the panel emitted it. An operator could tick it, grant
    // somebody DEV, and hear nothing — and the card's renderer has printed
    // `oldRole → newRole` the whole time, waiting for a producer that never
    // came.
    //
    // ONLY when authority actually moved. This endpoint also renames an admin,
    // resets a password and deactivates an account; raising the card for those
    // would have made it noise inside a week, and `roleChanged` /
    // `rbacRoleChanged` are already computed above for the socket revocation,
    // against the row as it was BEFORE the write.
    //
    // WARNING, not INFO: this is the one action on this controller that can
    // hand somebody the whole panel.
    if (roleChanged || rbacRoleChanged) {
      this.events.emit({
        type: EVENT_TYPES.USER_ROLE_CHANGED,
        category: 'AUTH',
        severity: 'WARNING',
        message: `Admin ${updated.login} authority changed by ${currentAdmin.login}`,
        adminId: currentAdmin.id,
        metadata: {
          targetAdminId: updated.id,
          targetAdminLogin: updated.login,
          oldRole: describeAuthority(target.role, target.rbacRole?.displayName),
          newRole: describeAuthority(updated.role, updated.rbacRole?.displayName),
          source: 'ADMIN_PANEL',
        },
      });
    }
    return toApi(updated);
  }

  @Delete(':adminId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('admins', 'delete')
  @RequireStepUp()
  @ApiOperation({ summary: 'Delete (revoke) an admin account' })
  public async delete(
    @Param('adminId') adminId: string,
    @Body() _dto: DeleteAdminDto,
    @CurrentAdmin() currentAdmin: CurrentAdminInterface,
    @Req() request: Request,
  ): Promise<void> {
    if (currentAdmin.id === adminId) {
      throw new ForbiddenException('You cannot delete your own account');
    }
    const target = await this.prismaService.adminUser.findUnique({
      where: { id: adminId },
      select: { id: true, login: true, isActive: true, role: true, rbacRoleId: true },
    });
    if (target === null) {
      throw new NotFoundException('Admin not found');
    }
    await this.assertMayActOn(currentAdmin, target);
    if (target.isActive) {
      await this.assertNotLastActiveAdmin();
    }
    await this.prismaService.adminUser.delete({ where: { id: adminId } });
    this.rbacService.invalidateCacheForAdmin(adminId);
    // The account no longer exists. `handleConnection` would refuse it now
    // (`admin_not_found`), but the socket it opened while it did exist has no
    // handshake left to fail.
    this.revokeRealtimeSessions(adminId, 'admin_deleted');
    await this.audit(currentAdmin, request, 'admin.account.deleted', adminId, {
      login: target.login,
    });
  }

  /**
   * Resets another admin's second factor.
   *
   * The panel deliberately had no way to do this: the two-factor controller's
   * header states «security factors are personal», and the only sanctioned path
   * for a locked-out operator was SSH plus `admin-cli.ts`. That is not a
   * recovery plan for a panel with one operator, and the self-service `disable`
   * requires the very code the operator has lost.
   *
   * What makes it safe to expose:
   *   - DEV-only (`assertSecurityOperator`). A custom role holding
   *     `admins:edit` cannot strip somebody's factor and then sign in as them.
   *   - `assertMayActOn` still applies, so no actor can disarm an account more
   *     privileged than their own, and the protected owner stays untouchable.
   *   - It refuses SELF-targeting: turning off your own factor stays on the
   *     self-service route, which asks for a live code.
   *   - `tokenVersion` is bumped in the same write, so any session that was
   *     opened with the old factor dies with it; the realtime sockets are
   *     dropped for the same reason.
   *   - The action is audited with the target's login and whether a factor was
   *     actually enabled at the time.
   */
  @Post(':adminId/2fa/reset')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('admins', 'edit')
  @ApiOperation({ summary: 'Resets another admin second factor (DEV only)' })
  public async resetAdminTwoFactor(
    @Param('adminId') adminId: string,
    @CurrentAdmin() currentAdmin: CurrentAdminInterface,
    @Req() request: Request,
  ): Promise<AdminTwoFactorResetResponse> {
    const target = await this.prismaService.adminUser.findUnique({
      where: { id: adminId },
      select: {
        id: true,
        login: true,
        isActive: true,
        role: true,
        rbacRoleId: true,
        totpEnabled: true,
      },
    });
    if (target === null) {
      throw new NotFoundException('Admin not found');
    }
    if (target.id === currentAdmin.id) {
      throw new ForbiddenException(
        'Use the self-service security page to turn off your own second factor',
      );
    }
    await this.assertMayActOn(currentAdmin, target);
    this.assertSecurityOperator(currentAdmin);

    await this.prismaService.adminUser.update({
      where: { id: adminId },
      data: {
        totpEnabled: false,
        totpSecretEncrypted: null,
        totpRecoveryCodes: [],
        totpEnrolledAt: null,
        // The factor was part of what those sessions proved; a session that
        // outlives it would keep the account usable without a second factor.
        tokenVersion: { increment: 1 },
      },
    });
    this.revokeRealtimeSessions(adminId, 'admin_2fa_reset');
    await this.audit(currentAdmin, request, 'admin.2fa.reset', adminId, {
      login: target.login,
      wasEnabled: target.totpEnabled,
    });
    return { twoFactorEnabled: false };
  }

  /**
   * Revokes every session of another admin without touching their password.
   *
   * The self-service «выйти на всех устройствах» bumps your own `tokenVersion`;
   * until this route existed an operator who needed to cut somebody else off
   * had to reset that account's password — which also handed them a temporary
   * credential and changed what the operator had to tell the affected person.
   */
  @Post(':adminId/sessions/revoke')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('admins', 'edit')
  @ApiOperation({ summary: 'Revokes every session of another admin (DEV only)' })
  public async revokeAdminSessions(
    @Param('adminId') adminId: string,
    @CurrentAdmin() currentAdmin: CurrentAdminInterface,
    @Req() request: Request,
  ): Promise<AdminSessionsRevokeResponse> {
    const target = await this.prismaService.adminUser.findUnique({
      where: { id: adminId },
      select: { id: true, login: true, isActive: true, role: true, rbacRoleId: true },
    });
    if (target === null) {
      throw new NotFoundException('Admin not found');
    }
    if (target.id === currentAdmin.id) {
      throw new ForbiddenException('Use the profile menu to sign out of your own sessions');
    }
    await this.assertMayActOn(currentAdmin, target);
    this.assertSecurityOperator(currentAdmin);

    const updated = await this.prismaService.adminUser.update({
      where: { id: adminId },
      data: { tokenVersion: { increment: 1 } },
      select: { tokenVersion: true },
    });
    this.revokeRealtimeSessions(adminId, 'admin_sessions_revoked_by_operator');
    await this.audit(currentAdmin, request, 'admin.sessions.revoked_other', adminId, {
      login: target.login,
      tokenVersionAfter: updated.tokenVersion,
    });
    return { revoked: true };
  }

  // ── Helpers ────────────────────────────────────────────────────────────

  /**
   * The protected owner: the earliest-created admin account.
   *
   * DERIVED, NOT STORED - deliberately, because a stored flag would need a
   * schema column and this tree does not take a migration for a security fix.
   * `AdminAuthService.bootstrapFirstAdmin` refuses to run once any admin row
   * exists, so the oldest row IS the account the panel was bootstrapped with,
   * and it is a `DEV` by construction. `createdAt` is written by the database
   * default and is not reachable through any admin API - neither `create` nor
   * `update` above passes it - so the ordering cannot be won by creating an
   * account, and the owner row cannot be deleted out from under the rule
   * because deleting the owner is exactly what the rule forbids.
   *
   * `id` breaks ties so two rows sharing a timestamp still give one answer.
   *
   * What the owner gets is immunity and nothing else: no extra permission, no
   * bypass. So on a panel whose bootstrap admin was already removed before this
   * shipped, the worst case is that the immunity lands on the wrong (oldest
   * surviving) account - a misplaced shield, not a granted privilege.
   */
  private async resolveOwnerId(): Promise<string | null> {
    const owner = await this.prismaService.adminUser.findFirst({
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
    return owner?.id ?? null;
  }

  /**
   * May this actor touch this account at all?
   *
   * Three refusals, in order of how specific they are:
   *
   *   1. The owner is off limits to everyone but the owner.
   *   2. A `DEV` is off limits to everyone but a `DEV`. `UserRole.DEV` is not a
   *      permission set - `RbacService.hasPermission` returns `true` for it
   *      before consulting anything - so it is guarded on itself.
   *   3. A target holding authority the actor does not hold is off limits.
   *      This is the one that closes the password-reset path: `update` can set
   *      `passwordHash` and bump `tokenVersion`, which hands the account to
   *      whoever chose the new password, so "may edit" has to mean "is at
   *      least as privileged as".
   */
  private async assertMayActOn(
    actor: CurrentAdminInterface,
    target: { readonly id: string; readonly role: UserRole; readonly rbacRoleId: string | null },
  ): Promise<void> {
    if (actor.id === target.id) return;

    const ownerId = await this.resolveOwnerId();
    if (ownerId !== null && target.id === ownerId) {
      throw new ForbiddenException('This account is the panel owner and cannot be modified');
    }
    if (target.role === UserRole.DEV && actor.role !== UserRole.DEV) {
      throw new ForbiddenException('Only a DEV administrator can modify a DEV account');
    }

    const actorTokens = await this.actorPermissionTokens(actor);
    const targetTokens = await this.rbacService.getEffectivePermissionTokens(target);
    assertSubset(
      targetTokens,
      actorTokens,
      'You cannot modify an account that holds permissions you do not hold',
    );
  }

  /**
   * May this actor leave an account in this state?
   *
   * `role` and `rbacRoleId` are the state AFTER the requested change, not the
   * delta, because detaching a role is also a grant: an `ADMIN` with no
   * `rbacRoleId` falls back to `LEGACY_ADMIN_ALLOWED_RESOURCES`, which is far
   * wider than most custom roles. Asking what the account would end up holding
   * covers assignment, reassignment and detach with one question.
   */
  private async assertMayGrant(
    actor: CurrentAdminInterface,
    next: {
      readonly targetId: string | null;
      readonly role: UserRole;
      readonly rbacRoleId: string | null;
    },
  ): Promise<void> {
    if (next.role === UserRole.DEV && actor.role !== UserRole.DEV) {
      throw new ForbiddenException('Only a DEV administrator can grant the DEV role');
    }
    const actorTokens = await this.actorPermissionTokens(actor);
    // `targetId` only reaches the permission cache key; on create there is no
    // row yet, and a name that cannot collide with a cuid keeps the miss local.
    const resulting = await this.rbacService.getEffectivePermissionTokens({
      id: next.targetId ?? 'admins-controller:pending-create',
      role: next.role,
      rbacRoleId: next.rbacRoleId,
    });
    assertSubset(
      resulting,
      actorTokens,
      'You cannot grant permissions you do not hold',
    );
  }

  private actorPermissionTokens(actor: CurrentAdminInterface): Promise<ReadonlySet<string>> {
    return this.rbacService.getEffectivePermissionTokens({
      id: actor.id,
      role: actor.role,
      rbacRoleId: actor.rbacRoleId,
    });
  }

  private async assertRbacRoleExists(rbacRoleId: string): Promise<void> {
    const role = await this.prismaService.adminRole.findUnique({
      where: { id: rbacRoleId },
      select: { id: true },
    });
    if (role === null) {
      throw new BadRequestException('Assigned RBAC role does not exist');
    }
  }

  /**
   * Guards against locking everyone out: refuse the operation when the
   * target is the only remaining active admin account.
   */
  private async assertNotLastActiveAdmin(): Promise<void> {
    const activeCount = await this.prismaService.adminUser.count({ where: { isActive: true } });
    if (activeCount <= 1) {
      throw new ForbiddenException('Cannot remove the last active admin account');
    }
  }

  /**
   * Only a DEV may change another account's security posture (reset its second
   * factor, kill its sessions).
   *
   * `admins:edit` must not be enough here. That permission lets a custom role
   * edit accounts it is already at least as privileged as; disarming a second
   * factor is different — it turns the target into a password-only account that
   * whoever holds the reset credential can then sign into. The enum value is not
   * a permission set (`RbacService.hasPermission` short-circuits it), which is
   * exactly why this is gated on the enum rather than on a catalog entry.
   * The owner is a DEV by construction, so «DEV/owner» needs no second branch.
   */
  private assertSecurityOperator(actor: CurrentAdminInterface): void {
    if (actor.role !== UserRole.DEV) {
      throw new ForbiddenException(
        'Only a DEV administrator can manage another account’s security',
      );
    }
  }

  private async audit(
    actor: CurrentAdminInterface,
    request: Request,
    action: string,
    targetAdminId: string,
    extra: Prisma.InputJsonObject,
  ): Promise<void> {
    const metadata = extractRequestMetadata(request);
    await this.prismaService.adminAuditLog.create({
      data: {
        action,
        ipAddress: metadata.remoteAddress,
        userAgent: metadata.userAgent,
        metadata: {
          requestId: metadata.requestId,
          targetAdminId,
          actorLogin: actor.login,
          ...extra,
        },
        ...(actor.id ? { adminUser: { connect: { id: actor.id } } } : {}),
      },
    });
  }
}

/**
 * Refuses when `subject` is not contained in `allowed`, naming what was over
 * the line. Same subset rule and same `resource:action` spelling as
 * `config-import.service.ts` enforces on the import path.
 */
function assertSubset(
  subject: ReadonlySet<string>,
  allowed: ReadonlySet<string>,
  message: string,
): void {
  const excess = [...subject].filter((token) => !allowed.has(token)).sort();
  if (excess.length > 0) {
    throw new ForbiddenException(`${message}: ${excess.join(', ')}`);
  }
}

/** Normalises an optional role-id input: trims, treats '' as detach (null). */
function normalizeRoleId(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Trims and lower-cases an email; an empty string means "no email". */
function normalizeOptionalEmail(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Applies the shared admin password policy to a credential this controller is
 * about to hash. `create` and the password reset in `update` are the two
 * operator-minted credential sites on this controller, and both went through
 * `@MinLength(8)` alone before this.
 */
function assertAdminPassword(
  password: string,
  identifiers: readonly (string | null | undefined)[],
): void {
  const violations = passwordPolicy.validate({ password, identifiers });
  if (violations.length > 0) {
    throw new BadRequestException(violations[0]);
  }
}
