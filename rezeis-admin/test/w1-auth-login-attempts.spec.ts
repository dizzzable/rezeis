import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { RequestMethod } from '@nestjs/common';

import { AdminLoginAttemptsController } from '../src/modules/audit/controllers/admin-login-attempts.controller';
import { AuditService } from '../src/modules/audit/services/audit.service';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { assertRoute, assertRoutePermission } from './helpers/controller-routes';

/**
 * A6 — the sign-in attempts screen.
 *
 * `AdminLoginAttempt` was written on every sign-in since the guard existed and
 * read only by the fail2ban counter; there was no route and no screen, so
 * "who tried to sign in as me" had no answer inside the panel.
 */
describe('A6 login attempts read contract', () => {
  it('exposes GET /admin/login-attempts behind audit:view', () => {
    const label = 'GET admin/login-attempts (sign-in attempts)';
    assertRoute(
      AdminLoginAttemptsController.prototype.list,
      { method: RequestMethod.GET, path: '/' },
      label,
    );
    assertRoutePermission(
      AdminLoginAttemptsController.prototype.list,
      { resource: 'audit', action: 'view' },
      label,
    );
  });

  it('filters by login, ip, outcome and period, and pages by cursor', async () => {
    const captures: Array<Record<string, unknown>> = [];
    const prisma = {
      adminLoginAttempt: {
        findUnique: async () => ({ id: 'attempt-2', createdAt: new Date('2026-12-05T09:00:00.000Z') }),
        findMany: async (args: Record<string, unknown>) => {
          captures.push(args);
          return [
            row('attempt-3', true),
            row('attempt-2', false),
          ];
        },
      },
    };
    const service = new AuditService(prisma as unknown as PrismaService);

    const page = await service.listLoginAttempts({
      login: '  ROOT ',
      ip: '198.51.100.25',
      success: 'false',
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-02T00:00:00.000Z',
      limit: 1,
      cursor: 'attempt-2',
    });

    const where = captures[0]!.where as Record<string, unknown>;
    assert.deepEqual(where.loginNormalized, { contains: 'root' });
    assert.equal(where.ipAddress, '198.51.100.25');
    assert.equal(where.success, false);
    assert.ok(where.AND !== undefined, 'the cursor seek is combined with the filters');
    const orderBy = captures[0]!.orderBy as Array<Record<string, string>>;
    assert.deepEqual(orderBy, [{ createdAt: 'desc' }, { id: 'desc' }]);
    assert.equal(captures[0]!.take, 2);
    assert.deepEqual(page.items.map((item) => item.id), ['attempt-3']);
    assert.equal(page.nextCursor, 'attempt-3');
  });
});

function row(id: string, success: boolean) {
  return {
    id,
    loginNormalized: 'root',
    ipAddress: '198.51.100.25',
    success,
    reason: success ? null : 'invalid_password',
    userAgent: 'spec',
    createdAt: new Date('2026-12-05T09:00:00.000Z'),
  };
}
