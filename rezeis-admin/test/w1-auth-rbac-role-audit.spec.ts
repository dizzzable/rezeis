import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { RbacService } from '../src/modules/rbac/services/rbac.service';
import { PrismaService } from '../src/common/prisma/prisma.service';

/**
 * B1 — role-matrix mutations were the only RBAC writes that left no trace.
 * `createRole` / `updateRole` / `deleteRole` wrote neither an audit row nor an
 * event, while assigning the same role to one account was audited.
 */
describe('B1 role mutations are audited', () => {
  it('audits creation with the pairs the new role grants', async () => {
    const store = createStore();
    const service = new RbacService(store.prisma as unknown as PrismaService);

    await service.createRole({
      name: 'ops_lead',
      displayName: 'Ops lead',
      description: null,
      permissions: [
        { resource: 'audit', action: 'view' },
        { resource: 'users', action: 'view' },
      ],
      actorPermissions: new Set(['audit:view', 'users:view']),
      audit: { actor: { id: 'admin-1', login: 'root' }, requestMetadata: REQUEST },
    });

    assert.equal(store.audit.length, 1);
    const row = store.audit[0]!;
    assert.equal(row.action, 'admin.role.created');
    assert.equal(row.adminUserId, 'admin-1');
    assert.deepEqual(row.metadata.added.sort(), ['audit:view', 'users:view']);
    assert.deepEqual(row.metadata.removed, []);
    assert.equal(row.metadata.actorLogin, 'root');
  });

  it('audits an edit with the added and removed pairs, and only those', async () => {
    const store = createStore();
    store.permissions.push(
      { roleId: 'role-1', resource: 'users', action: 'view' },
      { roleId: 'role-1', resource: 'users', action: 'edit' },
    );
    const service = new RbacService(store.prisma as unknown as PrismaService);

    await service.updateRole('role-1', {
      displayName: 'Ops lead',
      description: null,
      // `users:edit` removed, `audit:view` added, `users:view` untouched.
      permissions: [
        { resource: 'users', action: 'view' },
        { resource: 'audit', action: 'view' },
      ],
      actorPermissions: new Set(['users:view', 'users:edit', 'audit:view']),
      audit: { actor: { id: 'admin-1', login: 'root' }, requestMetadata: REQUEST },
    });

    assert.equal(store.audit.length, 1);
    assert.equal(store.audit[0]!.action, 'admin.role.updated');
    assert.deepEqual(store.audit[0]!.metadata.added, ['audit:view']);
    assert.deepEqual(store.audit[0]!.metadata.removed, ['users:edit']);
  });

  it('audits deletion by name', async () => {
    const store = createStore();
    store.roles.push({
      id: 'role-2',
      name: 'temporary',
      displayName: 'Temporary',
      description: null,
      isSystem: false,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      permissions: [],
    });
    const service = new RbacService(store.prisma as unknown as PrismaService);

    await service.deleteRole('role-2', {
      actor: { id: 'admin-1', login: 'root' },
      requestMetadata: REQUEST,
    });

    assert.equal(store.audit.length, 1);
    assert.equal(store.audit[0]!.action, 'admin.role.deleted');
    assert.equal(store.audit[0]!.metadata.roleName, 'temporary');
  });

  it('writes nothing when no actor is supplied (boot seed / direct service use)', async () => {
    const store = createStore();
    const service = new RbacService(store.prisma as unknown as PrismaService);

    await service.createRole({
      name: 'seed_only',
      displayName: 'Seed only',
      description: null,
      permissions: [],
      actorPermissions: new Set<string>(),
    });

    assert.deepEqual(store.audit, []);
  });
});

const REQUEST = {
  requestId: 'request-1',
  remoteAddress: '198.51.100.25',
  userAgent: 'rbac-audit-spec',
};

interface StoreRole {
  readonly id: string;
  name: string;
  displayName: string;
  description: string | null;
  isSystem: boolean;
  createdAt: Date;
  updatedAt: Date;
  permissions: { roleId: string; resource: string; action: string }[];
}

interface AuditRow {
  action: string;
  adminUserId: string;
  metadata: Record<string, unknown> & {
    added: string[];
    removed: string[];
    actorLogin?: string;
    roleName?: string;
  };
}

function createStore() {
  const store = {
    roles: [
      {
        id: 'role-1',
        name: 'ops',
        displayName: 'Ops',
        description: null,
        isSystem: false,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
        permissions: [] as StoreRole['permissions'],
      },
    ] as StoreRole[],
    permissions: [] as { roleId: string; resource: string; action: string }[],
    audit: [] as AuditRow[],
    prisma: {} as Record<string, unknown>,
  };

  const findRole = (id: string): StoreRole | null => {
    const role = store.roles.find((candidate) => candidate.id === id);
    return role ?? null;
  };

  store.prisma = {
    adminAuditLog: {
      create: async (args: {
        data: AuditRow & { adminUser?: { connect?: { id?: string } } };
      }) => {
        // The writer connects the actor relation; capture it as the scalar the
        // assertions read.
        const captured: AuditRow = {
          ...args.data,
          adminUserId: args.data.adminUserId ?? args.data.adminUser?.connect?.id ?? 'unknown',
        };
        store.audit.push(captured);
        return captured;
      },
    },
    adminRole: {
      findUnique: async (args: { where: { id?: string; name?: string } }) => {
        if (typeof args.where.id === 'string') {
          const role = findRole(args.where.id);
          if (role === null) return null;
          return {
            ...role,
            permissions: store.permissions.filter((permission) => permission.roleId === role.id),
            _count: { admins: 0 },
          };
        }
        const byName = store.roles.find((role) => role.name === args.where.name);
        return byName === undefined ? null : byName;
      },
      findUniqueOrThrow: async (args: { where: { id: string } }) => {
        const role = findRole(args.where.id);
        if (role === null) throw new Error('role vanished');
        return {
          ...role,
          permissions: store.permissions.filter((permission) => permission.roleId === role.id),
          _count: { admins: 0 },
        };
      },
      create: async (args: { data: Partial<StoreRole> }) => {
        const created: StoreRole = {
          id: `role-${store.roles.length + 1}`,
          name: args.data.name ?? 'new',
          displayName: args.data.displayName ?? 'New',
          description: args.data.description ?? null,
          isSystem: Boolean(args.data.isSystem),
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          updatedAt: new Date('2026-01-01T00:00:00.000Z'),
          permissions: [],
        };
        store.roles.push(created);
        return created;
      },
      update: async () => undefined,
      delete: async (args: { where: { id: string } }) => {
        store.roles = store.roles.filter((role) => role.id !== args.where.id);
        return {};
      },
    },
    adminPermission: {
      createMany: async (args: {
        data: { roleId: string; resource: string; action: string }[];
      }) => {
        store.permissions.push(...args.data);
        return { count: args.data.length };
      },
      deleteMany: async (args: { where: { roleId: string } }) => {
        const before = store.permissions.length;
        store.permissions = store.permissions.filter(
          (permission) => permission.roleId !== args.where.roleId,
        );
        return { count: before - store.permissions.length };
      },
    },
    $transaction: async <R>(fn: (tx: unknown) => Promise<R>): Promise<R> =>
      fn(store.prisma),
  };
  return store;
}
