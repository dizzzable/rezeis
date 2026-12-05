import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { MigrationsStatusService } from '../src/modules/system-maintenance/services/migrations-status.service';

/**
 * B9 — "migrations only forward, a failed one is diagnosed over SSH".
 *
 * `docker-entrypoint.sh` refuses to boot on a P3009 outside its allowlist and
 * prints `manual recovery required`; the only way to see WHICH migration that
 * was is `docker compose logs`. The ledger is read here and exposed read-only:
 * nothing in the panel marks, resolves or retries a migration, because one HTTP
 * call must not be able to declare a half-applied migration done.
 */
describe('MigrationsStatusService', () => {
  it('lists applied and unfinished migrations from the ledger', async () => {
    const service = createService([
      {
        migration_name: '20261201000000_add_widget',
        started_at: new Date('2026-12-01T10:00:00.000Z'),
        finished_at: new Date('2026-12-01T10:00:01.000Z'),
        rolled_back_at: null,
        applied_steps_count: 1,
        logs: null,
      },
      {
        migration_name: '20261205000000_split_table',
        started_at: new Date('2026-12-05T10:00:00.000Z'),
        finished_at: null,
        rolled_back_at: null,
        applied_steps_count: 0,
        logs: 'ERROR: relation "x" already exists',
      },
    ]);

    const status = await service.getStatus();

    assert.equal(status.available, true);
    assert.equal(status.applied, 1);
    assert.equal(status.failed, 1);
    assert.equal(status.lastAppliedAt, '2026-12-01T10:00:01.000Z');
    assert.equal(status.items[1]?.failed, true);
    assert.equal(status.items[0]?.failed, false);
  });

  it('treats a rolled-back row as resolved, not as failed', async () => {
    const service = createService([
      {
        migration_name: '20261205000000_split_table',
        started_at: '2026-12-05T10:00:00.000Z',
        finished_at: null,
        rolled_back_at: '2026-12-05T11:00:00.000Z',
        applied_steps_count: 0,
        logs: null,
      },
    ]);

    const status = await service.getStatus();

    assert.equal(status.failed, 0);
    assert.equal(status.items[0]?.failed, false);
    assert.equal(status.items[0]?.rolledBackAt, '2026-12-05T11:00:00.000Z');
  });

  it('answers "cannot tell" instead of throwing when the ledger is unreadable', async () => {
    const service = createService(null);

    const status = await service.getStatus();

    assert.equal(status.available, false);
    assert.equal(status.error, 'migration_ledger_unavailable');
    assert.deepEqual(status.items, []);
  });
});

function createService(
  rows: ReadonlyArray<{
    readonly migration_name: string;
    readonly started_at: Date | string | null;
    readonly finished_at: Date | string | null;
    readonly rolled_back_at: Date | string | null;
    readonly applied_steps_count: number | null;
    readonly logs: string | null;
  }> | null,
): MigrationsStatusService {
  const prisma = {
    $queryRawUnsafe: async () => {
      if (rows === null) throw new Error('connect ECONNREFUSED 127.0.0.1:5432');
      return rows;
    },
  };
  return new MigrationsStatusService(prisma as never);
}
