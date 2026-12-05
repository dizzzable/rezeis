import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BadRequestException } from '@nestjs/common';
import { UserRole } from '@prisma/client';

import { AdminAuthService } from '../src/modules/auth/services/admin-auth.service';
import { PasswordHashService } from '../src/modules/auth/services/password-hash.service';
import { passwordPolicy } from '../src/modules/auth/utils/password-policy.util';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { JwtService } from '@nestjs/jwt';
import { AdminAdminsController } from '../src/modules/rbac/controllers/admin-admins.controller';
import { CurrentAdminInterface } from '../src/modules/auth/interfaces/current-admin.interface';

/**
 * A4 — the admin password policy.
 *
 * Before this, every mint site carried `@MinLength(8)` and the service layer
 * checked nothing beyond "new differs from current"; `change-password.dto.ts`
 * claimed richer rules lived in a `LoginPolicyUtil` that never existed.
 */
describe('A4 admin password policy', () => {
  it('refuses short, common and identity-repeating passwords', () => {
    assert.deepEqual(passwordPolicy.validate({ password: 'short' }), [
      'Password must be at least 10 characters',
    ]);
    assert.deepEqual(passwordPolicy.validate({ password: 'password123' }), [
      'Password is too common; choose a less predictable one',
    ]);
    assert.deepEqual(
      passwordPolicy.validate({ password: 'operator-login', identifiers: ['operator-login'] }),
      ['Password must not be your login or email address'],
    );
    assert.deepEqual(passwordPolicy.validate({ password: 'a-long-enough-passphrase' }), []);
  });

  it('rejects a policy-violating new password before hashing anything', async () => {
    const hashCalls: string[] = [];
    const service = buildAuthService({
      verifyPassword: async () => true,
      hashPassword: async ({ plainTextPassword }) => {
        hashCalls.push(plainTextPassword);
        return 'hash';
      },
    });

    await assert.rejects(
      () =>
        service.changePassword({
          adminId: 'admin-1',
          currentPassword: 'current-password',
          newPassword: 'password123',
          requestMetadata: REQUEST,
        }),
      (err: unknown) =>
        err instanceof BadRequestException && /too common/.test(err.message),
    );
    assert.deepEqual(hashCalls, [], 'a refused password must never be hashed');
  });

  it('accepts a valid new password and rotates the credential', async () => {
    const service = buildAuthService({
      verifyPassword: async () => true,
      hashPassword: async () => 'new-hash',
    });

    const result = await service.changePassword({
      adminId: 'admin-1',
      currentPassword: 'current-password',
      newPassword: 'a-long-enough-passphrase',
      requestMetadata: REQUEST,
    });

    assert.equal(result.accessToken, 'signed-token');
    assert.equal(result.admin.id, 'admin-1');
  });

  it('applies the same policy when an operator creates an admin', async () => {
    const controller = buildAdminsController();
    await assert.rejects(
      () =>
        controller.create(
          {
            username: 'second_admin',
            password: 'password123',
            role: 'ADMIN',
          } as never,
          ACTOR,
          {} as never,
        ),
      (err: unknown) =>
        err instanceof BadRequestException && /too common/.test(err.message),
    );
  });
});

const REQUEST = {
  requestId: 'request-1',
  remoteAddress: '198.51.100.25',
  userAgent: 'password-policy-spec',
};

function buildAuthService(hasher: {
  verifyPassword: (input: { plainTextPassword: string; passwordHash: string }) => Promise<boolean>;
  hashPassword: (input: { plainTextPassword: string; audience: string }) => Promise<string>;
}): AdminAuthService {
  const adminRow = {
    id: 'admin-1',
    login: 'root',
    loginNormalized: 'root',
    email: 'root@example.com',
    name: null,
    role: UserRole.DEV,
    isActive: true,
    tokenVersion: 1,
    passwordHash: 'stored-hash',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    lastLoginAt: null,
    lastLoginIp: null,
    rbacRoleId: null,
    mustChangePassword: false,
  };
  const prisma = {
    adminUser: {
      findUnique: async () => adminRow,
      update: async () => adminRow,
    },
    $transaction: async <R>(fn: (tx: unknown) => Promise<R>): Promise<R> => fn(prisma),
    adminAuditLog: { create: async () => ({}) },
  };
  const jwtService = { signAsync: async () => 'signed-token' };
  return new AdminAuthService(
    { jwtSecret: 'secret', jwtExpiresIn: '24h' } as never,
    jwtService as unknown as JwtService,
    hasher as unknown as PasswordHashService,
    prisma as unknown as PrismaService,
  );
}

const ACTOR: CurrentAdminInterface = {
  id: 'admin-1',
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

function buildAdminsController(): AdminAdminsController {
  const prisma = {
    adminUser: {
      // No existing admin with this login, and no existing email either.
      findUnique: async () => null,
      create: async () => {
        throw new Error('create must not run for a refused password');
      },
    },
  };
  const rbac = { getEffectivePermissionTokens: async () => new Set<string>() };
  return new AdminAdminsController(
    prisma as never,
    { hashPassword: async () => 'hash' } as never,
    rbac as never,
    { emit: () => undefined } as never,
  );
}
