import { Injectable, Logger } from '@nestjs/common';

import { PrismaService } from '../../../common/prisma/prisma.service';

/** One row of Prisma's own migration ledger. */
interface RawMigrationRow {
  readonly migration_name: string;
  readonly started_at: Date | string | null;
  readonly finished_at: Date | string | null;
  readonly rolled_back_at: Date | string | null;
  readonly applied_steps_count: number | null;
  readonly logs: string | null;
}

export interface MigrationStatusItem {
  readonly name: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly rolledBackAt: string | null;
  readonly appliedSteps: number;
  /**
   * Started, never finished, never rolled back — the row Prisma reports as
   * P3009 and the one `docker-entrypoint.sh` refuses to auto-resolve outside its
   * allowlist. Its presence means the next boot stops and waits for a human.
   */
  readonly failed: boolean;
}

export interface MigrationsStatusView {
  /** False when the ledger could not be read at all (no DB, no privileges). */
  readonly available: boolean;
  readonly applied: number;
  readonly failed: number;
  readonly lastAppliedAt: string | null;
  readonly items: readonly MigrationStatusItem[];
  /** Machine code only — never a DSN or an SQL fragment. */
  readonly error?: string;
}

/**
 * Prisma's migration ledger, read-only.
 *
 * `docker-entrypoint.sh` runs `migrate deploy` on boot and, on P3009 outside
 * its allowlist, prints `FATAL: … manual recovery required` and exits: the
 * panel never comes up, and the only way to see which migration broke was
 * `docker compose logs | grep` over SSH. This exposes the ledger itself — which
 * migration is unfinished and since when — so the operator can read the state
 * before touching anything. It deliberately does NOT resolve or retry: running
 * `migrate resolve` from the app would let one HTTP call mark a half-applied
 * migration as done.
 */
@Injectable()
export class MigrationsStatusService {
  private readonly logger = new Logger(MigrationsStatusService.name);

  /** How many ledger rows one answer carries; the ledger is linear in deploys. */
  private static readonly MAX_ROWS = 500;

  public constructor(private readonly prismaService: PrismaService) {}

  public async getStatus(): Promise<MigrationsStatusView> {
    let rows: RawMigrationRow[];
    try {
      rows = await this.prismaService.$queryRawUnsafe<RawMigrationRow[]>(
        `SELECT "migration_name", "started_at", "finished_at", "rolled_back_at", ` +
          `"applied_steps_count", "logs" FROM "_prisma_migrations" ` +
          `ORDER BY "started_at" DESC LIMIT ${MigrationsStatusService.MAX_ROWS}`,
      );
    } catch (err) {
      this.logger.warn(
        `Could not read _prisma_migrations: ${err instanceof Error ? err.message : String(err)}`,
      );
      return {
        available: false,
        applied: 0,
        failed: 0,
        lastAppliedAt: null,
        items: [],
        error: 'migration_ledger_unavailable',
      };
    }

    const items = rows.map((row) => {
      const finishedAt = toIso(row.finished_at);
      const rolledBackAt = toIso(row.rolled_back_at);
      return {
        name: row.migration_name,
        startedAt: toIso(row.started_at),
        finishedAt,
        rolledBackAt,
        appliedSteps: row.applied_steps_count ?? 0,
        failed: finishedAt === null && rolledBackAt === null,
      };
    });
    const appliedItems = items.filter((item) => item.finishedAt !== null);
    return {
      available: true,
      applied: appliedItems.length,
      failed: items.filter((item) => item.failed).length,
      lastAppliedAt: appliedItems[0]?.finishedAt ?? null,
      items,
    };
  }
}

function toIso(value: Date | string | null): string | null {
  if (value === null) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
