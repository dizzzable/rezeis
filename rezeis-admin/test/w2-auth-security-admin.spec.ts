import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ForbiddenException, RequestMethod } from '@nestjs/common';
import type { Request } from 'express';
import { UserRole } from '@prisma/client';

import { AdminAdminsController } from '../src/modules/rbac/controllers/admin-admins.controller';
import { AdminSecurityPolicyController } from '../src/modules/two-factor/controllers/admin-security-policy.controller';
import { AdminSecurityPolicyService } from '../src/modules/two-factor/services/admin-security-policy.service';
import { PasswordHashService } from '../src/modules/auth/services/password-hash.service';
import { CurrentAdminInterface } from '../src/modules/auth/interfaces/current-admin.interface';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { RbacService } from '../src/modules/rbac/services/rbac.service';
import { SystemEventsService } from '../src/common/services/system-events.service';
import { assertRoute } from './helpers/controller-routes';

/**
 * B7 — 2FA and sessions of ANOTHER admin. The panel showed a 2FA badge on the
 * card and deliberately exposed no endpoint to act on it, so a locked-out
 * operator's only recovery was SSH plus `admin-cli`. The two routes added here
 * are DEV-only, refuse self-targeting, bump `tokenVersion` and are audited.
 *
 * D2 — the panel-wide "2FA required" policy. Its reader is a separately cached
 * service because the interceptor calls it on every admin request.
 */
describe('B7 administration of another admin security posture', () => {
  it('declares the two routes', () => {
    assertRoute(
      AdminAdminsController.prototype.resetAdminTwoFactor,
      { method: RequestMethod.POST, path: ':adminId/2fa/reset' },
      'POST admin/admins/:adminId/2fa/reset',
    );
    assertRoute(
      AdminAdminsController.prototype.revokeAdminSessions,
      { method: RequestMethod.POST, path: ':adminId/sessions/revoke' },
      'POST admin/admins/:adminId/sessions/revoke',
    );
  });

  it('clears the target second factor, bumps tokenVersion and audits it', async () => {
    const harness = buildAdminsHarness({ actorRole: UserRole.DEV });

    const result = await harness.controller.resetAdminTwoFactor(
      'target-1',
      harness.actor,
      REQUEST,
    );

    assert.deepEqual(result, { twoFactorEnabled: false });
    assert.deepEqual(harness.updates, [
      {
        where: { id: 'target-1' },
        data: {
          totpEnabled: false,
          totpSecretEncrypted: null,
          totpRecoveryCodes: [],
          totpEnrolledAt: null,
          tokenVersion: { increment: 1 },
        },
      },
    ]);
    assert.deepEqual(
      harness.audit.map((row) => row.action),
      ['admin.2fa.reset'],
    );
    assert.equal(harness.audit[0]!.metadata.wasEnabled, true);
  });

  it('refuses to reset your own second factor through the admin surface', async () => {
    const harness = buildAdminsHarness({ actorRole: UserRole.DEV, actorId: 'target-1' });

    await assert.rejects(
      () => harness.controller.resetAdminTwoFactor('target-1', harness.actor, REQUEST),
      (error: unknown) => error instanceof ForbiddenException,
    );
    assert.equal(harness.updates.length, 0);
  });

  it('is DEV-only, even for a holder of admins:edit', async () => {
    const harness = buildAdminsHarness({ actorRole: UserRole.ADMIN });

    await assert.rejects(
      () => harness.controller.resetAdminTwoFactor('target-1', harness.actor, REQUEST),
      (error: unknown) => {
        assert.ok(error instanceof ForbiddenException);
        assert.match(String(error.message), /DEV administrator/);
        return true;
      },
    );
    assert.equal(harness.updates.length, 0);
  });

  it('revokes another admin sessions by bumping tokenVersion, with audit', async () => {
    const harness = buildAdminsHarness({ actorRole: UserRole.DEV });

    const result = await harness.controller.revokeAdminSessions(
      'target-1',
      harness.actor,
      REQUEST,
    );

    assert.deepEqual(result, { revoked: true });
    assert.deepEqual(harness.updates, [
      {
        where: { id: 'target-1' },
        data: { tokenVersion: { increment: 1 } },
        // The new version comes back so the audit row can name what the target's
        // sessions were invalidated to.
        select: { tokenVersion: true },
      },
    ]);
    assert.deepEqual(
      harness.audit.map((row) => row.action),
      ['admin.sessions.revoked_other'],
    );
    assert.equal(harness.audit[0]!.metadata.tokenVersionAfter, 2);
  });

  it('refuses to revoke your own sessions through the admin surface', async () => {
    const harness = buildAdminsHarness({ actorRole: UserRole.DEV, actorId: 'target-1' });

    await assert.rejects(
      () => harness.controller.revokeAdminSessions('target-1', harness.actor, REQUEST),
      (error: unknown) => error instanceof ForbiddenException,
    );
    assert.equal(harness.updates.length, 0);
  });
});

describe('D2 panel-wide mandatory 2FA policy', () => {
  it('caches the policy read and refreshes it on write', async () => {
    const reads: unknown[] = [];
    const writes: unknown[] = [];
    const prisma = {
      adminSecurityPolicy: {
        findUnique: async () => {
          reads.push(true);
          return { requireTwoFactor: false };
        },
        upsert: async (args: { create: { requireTwoFactor: boolean } }) => {
          writes.push(args);
          return args.create;
        },
      },
    };
    const service = new AdminSecurityPolicyService(prisma as unknown as PrismaService);

    assert.equal(await service.isTwoFactorRequired(), false);
    assert.equal(await service.isTwoFactorRequired(), false);
    assert.equal(reads.length, 1, 'the interceptor reads this on every request');

    assert.equal(await service.setTwoFactorRequired(true), true);
    assert.equal(writes.length, 1);
    // The write refreshes the cache, so the next read cannot be a stale `false`.
    assert.equal(await service.isTwoFactorRequired(), true);
    assert.equal(reads.length, 1);
  });

  it('treats a missing table as "policy off" rather than failing requests', async () => {
    const prisma = {
      adminSecurityPolicy: {
        findUnique: async () => {
          throw new Error('relation "admin_security_policy" does not exist');
        },
      },
    };
    const service = new AdminSecurityPolicyService(prisma as unknown as PrismaService);
    assert.equal(await service.isTwoFactorRequired(), false);
  });

  it('exposes a read route and a settings-gated write route', async () => {
    // A bare `@Get()` / `@Put()` records `/`, which is what the controller
    // prefix is joined to — the routes answer on `admin/security-policy`.
    assertRoute(
      AdminSecurityPolicyController.prototype.getPolicy,
      { method: RequestMethod.GET, path: '/' },
      'GET admin/security-policy',
    );
    assertRoute(
      AdminSecurityPolicyController.prototype.updatePolicy,
      { method: RequestMethod.PUT, path: '/' },
      'PUT admin/security-policy',
    );
  });

  it('audits the policy change with the acting login', async () => {
    const audit: Array<{ action: string; metadata: Record<string, unknown> }> = [];
    const service = {
      isTwoFactorRequired: async () => false,
      setTwoFactorRequired: async (value: boolean) => value,
    } as unknown as AdminSecurityPolicyService;
    const prisma = {
      adminAuditLog: {
        create: async (args: { data: { action: string; metadata: Record<string, unknown> } }) => {
          audit.push({ action: args.data.action, metadata: args.data.metadata });
        },
      },
    };
    const controller = new AdminSecurityPolicyController(
      service,
      prisma as unknown as PrismaService,
    );

    await controller.updatePolicy(
      { requireTwoFactor: true },
      ACTOR,
      REQUEST as never,
    );

    assert.deepEqual(
      audit.map((row) => row.action),
      ['admin.security_policy.updated'],
    );
    assert.equal(audit[0]!.metadata.actorLogin, 'root');
    assert.equal(audit[0]!.metadata.requireTwoFactor, true);
  });
});

const REQUEST = {
  // `extractRequestMetadata` reads `ip` first and falls back to
  // `socket.remoteAddress` — Express sets both on every real request, so the
  // stub carries the shape the util actually reads rather than a flat
  // `remoteAddress` of its own.
  ip: '198.51.100.25',
  socket: { remoteAddress: '198.51.100.25' },
  method: 'POST',
  url: '/api/admin/admins/target-1/2fa/reset',
  headers: {},
  // The controller reads three fields off the request; the rest of Express's
  // `Request` is never touched here, so the stub is cast rather than built.
} as unknown as Request;

const ACTOR: CurrentAdminInterface = {
  id: 'actor-1',
  login: 'root',
  email: null,
  name: null,
  role: UserRole.DEV,
  isActive: true,
  tokenVersion: 1,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  lastLoginAt: null,
  lastLoginIp: null,
  rbacRoleId: null,
  mustChangePassword: false,
};

function buildAdminsHarness(input: {
  readonly actorRole: UserRole;
  readonly actorId?: string;
}): {
  readonly controller: AdminAdminsController;
  readonly actor: CurrentAdminInterface;
  readonly updates: unknown[];
  readonly audit: Array<{ action: string; metadata: Record<string, unknown> }>;
} {
  const updates: unknown[] = [];
  const audit: Array<{ action: string; metadata: Record<string, unknown> }> = [];
  const actor: CurrentAdminInterface = { ...ACTOR, role: input.actorRole, id: input.actorId ?? ACTOR.id };
  const target = {
    id: 'target-1',
    login: 'operator',
    loginNormalized: 'operator',
    isActive: true,
    role: UserRole.ADMIN,
    rbacRoleId: null,
    totpEnabled: true,
  };
  const prisma = {
    adminUser: {
      findUnique: async () => target,
      findFirst: async () => null,
      update: async (args: unknown) => {
        updates.push(args);
        return { tokenVersion: 2, totpEnabled: false };
      },
    },
    adminAuditLog: {
      create: async (args: { data: { action: string; metadata: Record<string, unknown> } }) => {
        audit.push({ action: args.data.action, metadata: args.data.metadata });
      },
    },
  };
  const rbacService = {
    getEffectivePermissionTokens: async () => new Set(['admins:view', 'admins:edit']),
    invalidateCacheForAdmin: () => undefined,
  } as unknown as RbacService;
  return {
    controller: new AdminAdminsController(
      prisma as unknown as PrismaService,
      {} as PasswordHashService,
      rbacService,
      {} as SystemEventsService,
    ),
    actor,
    updates,
    audit,
  };
}
