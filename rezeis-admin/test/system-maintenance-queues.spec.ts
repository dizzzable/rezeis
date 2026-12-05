import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { UserRole } from '@prisma/client';

import { AdminSystemMaintenanceController } from '../src/modules/system-maintenance/controllers/admin-system-maintenance.controller';
import type { MigrationsStatusView } from '../src/modules/system-maintenance/services/migrations-status.service';
import type { CurrentAdminInterface } from '../src/modules/auth/interfaces/current-admin.interface';

/**
 * A5 — "On-demand cleanup (can be called from admin API)".
 *
 * `QueueMaintenanceService.cleanAll` was written for exactly this and no
 * controller ever called it: the only way to clean a queue was to wait up to
 * six hours for the cron. The route must run the same sweep, report real
 * numbers and leave an audit row, because it deletes jobs.
 */
describe('AdminSystemMaintenanceController.cleanQueues', () => {
  it('runs the maintenance sweep, totals the counters and audits the action', async () => {
    const audits: Array<{ action: string; metadata: Record<string, unknown> }> = [];
    const controller = createController({
      cleanAll: async () => ({
        broadcast: { completed: 3, failed: 1 },
        backup: { completed: 2, failed: 0 },
        imports: { completed: 0, failed: 4 },
      }),
      onAudit: (action, metadata) => audits.push({ action, metadata }),
    });

    const result = await controller.cleanQueues(admin(), request());

    assert.deepEqual(result, {
      queues: {
        broadcast: { completed: 3, failed: 1 },
        backup: { completed: 2, failed: 0 },
        imports: { completed: 0, failed: 4 },
      },
      completedRemoved: 5,
      failedRemoved: 5,
    });
    assert.equal(audits.length, 1);
    assert.equal(audits[0]?.action, 'system.queues_cleaned');
    assert.equal(audits[0]?.metadata['completedRemoved'], 5);
    assert.equal(audits[0]?.metadata['failedRemoved'], 5);
  });

  it('does not pretend to have cleaned anything when the sweep is empty', async () => {
    const controller = createController({
      cleanAll: async () => ({ backup: { completed: 0, failed: 0 } }),
    });

    const result = await controller.cleanQueues(admin(), request());

    assert.equal(result.completedRemoved, 0);
    assert.equal(result.failedRemoved, 0);
  });

  it('surfaces a queue failure instead of reporting a clean sweep', async () => {
    const controller = createController({
      cleanAll: async () => {
        throw new Error('Redis is unreachable');
      },
    });

    await assert.rejects(() => controller.cleanQueues(admin(), request()), /Redis is unreachable/u);
  });
});

describe('AdminSystemMaintenanceController.getMigrations', () => {
  it('delegates to the ledger reader', async () => {
    const expected: MigrationsStatusView = {
      available: true,
      applied: 2,
      failed: 0,
      lastAppliedAt: '2026-12-05T10:00:00.000Z',
      items: [],
    };
    const controller = createController({ migrations: expected });

    assert.deepEqual(await controller.getMigrations(), expected);
  });
});

function createController(input: {
  readonly cleanAll?: () => Promise<Record<string, { completed: number; failed: number }>>;
  readonly migrations?: MigrationsStatusView;
  readonly onAudit?: (action: string, metadata: Record<string, unknown>) => void;
}): AdminSystemMaintenanceController {
  const queueMaintenance = {
    cleanAll: input.cleanAll ?? (async () => ({})),
  };
  const migrationsStatus = {
    getStatus: async () =>
      input.migrations ?? {
        available: false,
        applied: 0,
        failed: 0,
        lastAppliedAt: null,
        items: [],
        error: 'migration_ledger_unavailable',
      },
  };
  const prisma = {
    adminAuditLog: {
      create: async (args: { readonly data: { action: string; metadata: Record<string, unknown> } }) => {
        input.onAudit?.(args.data.action, args.data.metadata);
        return {};
      },
    },
  };
  return new AdminSystemMaintenanceController(
    queueMaintenance as never,
    migrationsStatus as never,
    prisma as never,
  );
}

function admin(): CurrentAdminInterface {
  // The controller audits with the actor, so it now takes the whole admin
  // profile rather than an id. Everything the sweep reads is real here.
  return {
    id: 'admin-1',
    login: 'admin-1',
    email: null,
    name: null,
    role: UserRole.DEV,
    isActive: true,
    tokenVersion: 0,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    lastLoginAt: null,
    lastLoginIp: null,
    rbacRoleId: null,
    mustChangePassword: false,
  };
}

function request(): Parameters<AdminSystemMaintenanceController['cleanQueues']>[1] {
  return {
    headers: { 'x-request-id': 'req-1', 'user-agent': 'node-test' },
    ip: '10.0.0.1',
    socket: { remoteAddress: '10.0.0.1' },
  } as never;
}
