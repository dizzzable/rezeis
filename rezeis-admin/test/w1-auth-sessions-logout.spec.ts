import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { RequestMethod } from '@nestjs/common';
import { UserRole } from '@prisma/client';

import { AdminAuthController } from '../src/modules/auth/controllers/admin-auth.controller';
import { AdminAuthService } from '../src/modules/auth/services/admin-auth.service';
import { PasswordHashService } from '../src/modules/auth/services/password-hash.service';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { assertRoute } from './helpers/controller-routes';

/**
 * C1 — the panel had no server-side sign-out at all.
 *
 * The SPA's "sign out" was a localStorage delete; the JWT stayed valid for its
 * full 24 hours. The cabinet had both `logout` and "sign out everywhere" on the
 * panel's own internal API, and the panel itself had neither.
 */
describe('C1 admin session revocation', () => {
  it('exposes POST logout and POST sessions/revoke-others on the auth controller', () => {
    assertRoute(
      AdminAuthController.prototype.logout,
      { method: RequestMethod.POST, path: 'logout' },
      'POST admin/auth/logout',
    );
    assertRoute(
      AdminAuthController.prototype.revokeOtherSessions,
      { method: RequestMethod.POST, path: 'sessions/revoke-others' },
      'POST admin/auth/sessions/revoke-others',
    );
  });

  it('logs out by bumping tokenVersion and auditing the action', async () => {
    const updates: unknown[] = [];
    const audit: Array<{ action: string }> = [];
    const service = buildService({ updates, audit });

    await service.logout({
      adminId: 'admin-1',
      requestMetadata: REQUEST,
    });

    assert.deepEqual(updates, [
      { where: { id: 'admin-1' }, data: { tokenVersion: { increment: 1 } } },
    ]);
    assert.deepEqual(audit.map((entry) => entry.action), ['admin.logout']);
  });

  it('signs out everywhere else and re-issues the caller token from the bumped row', async () => {
    const updates: unknown[] = [];
    const audit: Array<{ action: string }> = [];
    const signCalls: Array<Record<string, unknown>> = [];
    const service = buildService({ updates, audit, signCalls });

    const result = await service.revokeOtherSessions({
      adminId: 'admin-1',
      requestMetadata: REQUEST,
    });

    assert.equal(result.accessToken, 'fresh-token');
    assert.equal(result.admin.id, 'admin-1');
    assert.equal(result.tokenType, 'Bearer');
    assert.deepEqual((updates[0] as { data: unknown }).data, {
      tokenVersion: { increment: 1 },
    });
    assert.deepEqual(audit.map((entry) => entry.action), ['admin.sessions.revoked']);
    assert.equal(signCalls.length, 1);
    assert.equal((signCalls[0] as { sub: string }).sub, 'admin-1');
    assert.equal((signCalls[0] as { tokenVersion: number }).tokenVersion, 3);
  });
});

const REQUEST = {
  requestId: 'request-1',
  remoteAddress: '198.51.100.25',
  userAgent: 'sessions-spec',
};

function buildService(input: {
  updates: unknown[];
  audit: Array<{ action: string }>;
  signCalls?: Array<Record<string, unknown>>;
}): AdminAuthService {
  const adminRow = {
    id: 'admin-1',
    login: 'root',
    loginNormalized: 'root',
    email: null,
    name: null,
    role: UserRole.DEV,
    isActive: true,
    tokenVersion: 2,
    passwordHash: 'hash',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    lastLoginAt: null,
    lastLoginIp: null,
    rbacRoleId: null,
    mustChangePassword: false,
  };
  const prisma = {
    adminUser: {
      findUnique: async () => adminRow,
      update: async (args: unknown) => {
        input.updates.push(args);
        return { ...adminRow, tokenVersion: 3 };
      },
    },
    adminAuditLog: {
      create: async (args: { data: { action: string } }) => {
        input.audit.push(args.data);
        return args.data;
      },
    },
    $transaction: async <R>(fn: (tx: unknown) => Promise<R>): Promise<R> => fn(prisma),
  };
  const jwtService = {
    signAsync: async (payload: Record<string, unknown>) => {
      input.signCalls?.push(payload);
      return 'fresh-token';
    },
  };
  return new AdminAuthService(
    { jwtSecret: 'secret', jwtExpiresIn: '24h' } as never,
    jwtService as never,
    {} as PasswordHashService,
    prisma as unknown as PrismaService,
  );
}
