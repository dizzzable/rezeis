import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { UserRole } from '@prisma/client';

import { AdminAdminsController } from '../src/modules/rbac/controllers/admin-admins.controller';
import { CurrentAdminInterface } from '../src/modules/auth/interfaces/current-admin.interface';

/**
 * B4 — the admin email column existed but no surface could set or show it.
 *
 * It is read by OAuth auto-linking (`oauth-login.service.ts`) and by the audit
 * search, so an admin created from the panel was invisible to both; the only
 * writer was `bootstrapFirstAdmin`, which refuses once any admin exists.
 */
describe('B4 admin email in the management contract', () => {
  it('accepts, normalises and returns an email on create', async () => {
    const captures: Array<Record<string, unknown>> = [];
    const controller = buildController({
      create: async (args: { data: Record<string, unknown> }) => {
        captures.push(args.data);
        return adminRow({ email: args.data.email as string | null });
      },
    });

    const created = await controller.create(
      {
        username: 'second_admin',
        password: 'a-long-enough-password',
        role: 'ADMIN',
        email: '  Second.Admin@Example.COM ',
      } as never,
      ACTOR,
      REQUEST,
    );

    assert.equal(captures[0]!.email, 'second.admin@example.com');
    assert.equal(created.email, 'second.admin@example.com');
  });

  it('refuses an email already used by another admin', async () => {
    const controller = buildController({
      findUnique: async (args: { where: Record<string, unknown> }) =>
        'email' in args.where ? { id: 'someone-else' } : null,
    });

    await assert.rejects(
      () =>
        controller.create(
          {
            username: 'second_admin',
            password: 'a-long-enough-password',
            role: 'ADMIN',
            email: 'taken@example.com',
          } as never,
          ACTOR,
          REQUEST,
        ),
      /email already exists/,
    );
  });

  it('lets an edit set and clear the email', async () => {
    const updates: Array<Record<string, unknown>> = [];
    const target = {
      ...adminRow(),
      login: 'second_admin',
      loginNormalized: 'second_admin',
      rbacRole: { displayName: null },
    };
    const controller = buildController({
      findUnique: async (args: { where: Record<string, unknown> }) =>
        'id' in args.where ? target : null,
      update: async (args: { data: Record<string, unknown> }) => {
        updates.push(args.data);
        return adminRow({ email: (args.data.email as string | null) ?? null });
      },
    });

    await controller.update('admin-2', { email: ' NEW@EXAMPLE.COM ' } as never, ACTOR, REQUEST);
    assert.equal(updates[0]!.email, 'new@example.com');

    await controller.update('admin-2', { email: '' } as never, ACTOR, REQUEST);
    assert.equal(updates[1]!.email, null);
  });
});

const ACTOR: CurrentAdminInterface = {
  id: 'admin-1',
  login: 'root',
  email: 'root@example.com',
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

/** A request shape `extractRequestMetadata` can read. */
const REQUEST = { headers: {}, socket: {} } as never;

function adminRow(overrides: { email?: string | null } = {}) {
  return {
    id: 'admin-2',
    login: 'second_admin',
    email: overrides.email ?? null,
    name: null,
    role: UserRole.ADMIN,
    isActive: true,
    rbacRoleId: null,
    mustChangePassword: false,
    totpEnabled: false,
    lastLoginAt: null,
    createdAt: new Date('2026-12-05T10:00:00.000Z'),
    updatedAt: new Date('2026-12-05T10:00:00.000Z'),
    rbacRole: null,
  };
}

function buildController(overrides: Record<string, unknown> = {}): AdminAdminsController {
  const prisma = {
    adminUser: {
      findUnique: async () => null,
      findFirst: async () => ({ id: 'owner' }),
      create: async () => adminRow(),
      update: async () => adminRow(),
      ...overrides,
    },
    adminAuditLog: { create: async () => ({}) },
  };
  const rbac = {
    getEffectivePermissionTokens: async () => new Set<string>(),
    invalidateCacheForAdmin: () => undefined,
    getRoleGrantTokens: async () => new Set<string>(),
  };
  return new AdminAdminsController(
    prisma as never,
    { hashPassword: async () => 'hash' } as never,
    rbac as never,
    { emit: () => undefined } as never,
  );
}
