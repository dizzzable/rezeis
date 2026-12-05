import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { AuditService } from '../src/modules/audit/services/audit.service';
import { AdminAuditController } from '../src/modules/audit/controllers/admin-audit.controller';
import { PrismaService } from '../src/common/prisma/prisma.service';

/**
 * B2 — the actor filter and column.
 * B3 — the period filter and a filtered export.
 *
 * B2: facets carried LOGINS while the filter compared `adminUserId` to the
 * value, and the event projection carried no login at all, so the column
 * printed a cuid and choosing an actor emptied the page.
 *
 * B3: V2 had no `from`/`to`, and the export route filtered only by
 * kind/systemOnly while the SPA called it with no parameters — "download the
 * incident" downloaded something else.
 */
describe('B2 audit actors', () => {
  it('returns actors as {id, login} and puts the login on the event', async () => {
    const prisma = {
      adminAuditLog: {
        findMany: async (args: { select?: { action?: boolean; adminUser?: unknown } }) => {
          if (args.select?.action) return [{ action: 'admin.login.succeeded' }];
          if (args.select?.adminUser) {
            return [{ adminUserId: 'admin-1', adminUser: { login: 'root' } }];
          }
          return [
            {
              id: 'event-1',
              action: 'admin.login.succeeded',
              adminUserId: 'admin-1',
              ipAddress: '198.51.100.25',
              userAgent: 'spec',
              metadata: {},
              createdAt: new Date('2026-12-05T10:00:00.000Z'),
              adminUser: { id: 'admin-1', login: 'root', email: null, name: null },
            },
          ];
        },
      },
      $queryRaw: async () => [],
    };
    const service = new AuditService(prisma as unknown as PrismaService);

    const facets = await service.getFacets();
    assert.deepEqual(facets.actors, [{ id: 'admin-1', login: 'root' }]);

    const page = await service.listEventsV2({});
    assert.equal(page.items[0]!.actorId, 'admin-1');
    assert.equal(page.items[0]!.actorLogin, 'root');
  });

  it('filters by the actor id the facets hand out', async () => {
    const where: unknown[] = [];
    const prisma = {
      adminAuditLog: {
        findMany: async (args: { where: unknown }) => {
          where.push(args.where);
          return [];
        },
      },
    };
    const service = new AuditService(prisma as unknown as PrismaService);

    await service.listEventsV2({ actorId: 'admin-1' });

    assert.deepEqual((where[0] as { adminUserId: string }).adminUserId, 'admin-1');
  });
});

describe('B3 audit period and filtered export', () => {
  it('applies from/to to the V2 list', async () => {
    const where: unknown[] = [];
    const prisma = {
      adminAuditLog: {
        findMany: async (args: { where: unknown }) => {
          where.push(args.where);
          return [];
        },
      },
    };
    const service = new AuditService(prisma as unknown as PrismaService);

    await service.listEventsV2({
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-02T00:00:00.000Z',
    });

    const createdAt = (where[0] as { createdAt: { gte: Date; lte: Date } }).createdAt;
    assert.equal(createdAt.gte.toISOString(), '2026-12-01T00:00:00.000Z');
    assert.equal(createdAt.lte.toISOString(), '2026-12-02T00:00:00.000Z');
  });

  it('exports the rows the current filter selects, not the last 5000 of everything', async () => {
    const captured: { where?: unknown; take?: number } = {};
    const prisma = {
      adminAuditLog: {
        findMany: async (args: { where: unknown; take: number }) => {
          captured.where = args.where;
          captured.take = args.take;
          return [];
        },
      },
    };
    const service = new AuditService(prisma as unknown as PrismaService);

    const txt = await service.exportEventsTxt({
      systemOnly: false,
      kind: 'admin.login.failed',
      actorId: 'admin-1',
      targetType: 'admin_user',
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-02T00:00:00.000Z',
    });

    const where = captured.where as {
      action: string;
      adminUserId: string;
      metadata: { path: string[]; equals: string };
      createdAt: { gte: Date; lte: Date };
    };
    assert.equal(where.action, 'admin.login.failed');
    assert.equal(where.adminUserId, 'admin-1');
    assert.deepEqual(where.metadata, { path: ['targetType'], equals: 'admin_user' });
    assert.equal(where.createdAt.gte.toISOString(), '2026-12-01T00:00:00.000Z');
    assert.match(txt, /# filters: kind=admin\.login\.failed actor=admin-1 target=admin_user/);
  });

  it('forwards every filter through the export route', async () => {
    const calls: unknown[] = [];
    const controller = new AdminAuditController({
      exportEventsTxt: async (input: unknown) => {
        calls.push(input);
        return 'txt';
      },
    } as never);
    const response = { setHeader: () => undefined, send: () => undefined };

    await controller.export(
      {
        systemOnly: 'false',
        kind: 'admin.login.failed',
        q: 'root',
        actorId: 'admin-1',
        targetType: 'admin_user',
        from: '2026-12-01T00:00:00.000Z',
        to: '2026-12-02T00:00:00.000Z',
      },
      response as never,
    );

    assert.deepEqual(calls, [
      {
        systemOnly: false,
        kind: 'admin.login.failed',
        q: 'root',
        actorId: 'admin-1',
        targetType: 'admin_user',
        from: '2026-12-01T00:00:00.000Z',
        to: '2026-12-02T00:00:00.000Z',
      },
    ]);
  });
});
