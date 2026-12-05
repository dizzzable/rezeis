import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';

import { RawCacheService } from '../cache/raw-cache.service';
import {
  getProcessRole,
  markSchedulerLeaseHeld,
  markSchedulerLeaseLost,
  shouldRunSchedules,
} from './process-role.util';

/** Redis key the worker refreshes; read by the dashboard's process panel. */
export const WORKER_HEARTBEAT_KEY = 'rezeis:worker:heartbeat';

/**
 * The one-scheduler lease. Held by the process that runs `@Cron`; a second one
 * takes over only after the holder stops refreshing it (crash, stop, upgrade).
 */
export const SCHEDULER_LEASE_KEY = 'rezeis:scheduler:lease';

/**
 * Longer than the beat interval, short enough that a dead worker's schedules
 * resume on the survivor within a minute and a half.
 */
const SCHEDULER_LEASE_TTL_SECONDS = 90;

/** A beat this old is reported as a dead worker. */
export const WORKER_HEARTBEAT_STALE_AFTER_SECONDS = 120;

/** How often the worker writes its beat. */
const HEARTBEAT_INTERVAL_MS = 30_000;

/** The key expires on its own, so a dead worker disappears instead of freezing. */
const HEARTBEAT_TTL_SECONDS = 180;

export interface WorkerHeartbeat {
  /** Unix milliseconds of the last beat. */
  readonly at: number;
  /** `RUID_PROCESS_ROLE` of the writing process. */
  readonly role: string;
  /** PID of the writing process, to tell a restart from a live worker. */
  readonly pid: number;
}

/**
 * A liveness signal from the process that runs schedules and consumes jobs.
 *
 * The compose healthcheck for `rezeis-worker` is `kill -0 1`: it proves that
 * PID 1 exists, and nothing else. A worker wedged on a dead Redis connection,
 * a worker whose BullMQ workers failed to start, and a perfectly healthy
 * worker all answer that probe identically, and the panel had no way to tell
 * them apart — the worker was invisible on every page.
 *
 * The beat is written by `worker` and `all` roles (the roles that run
 * schedules, which is exactly what a missing heartbeat costs the operator: no
 * dumps, no reconciliations). The API role writes nothing: it is not the
 * process whose death this is meant to expose.
 *
 * Written through `RawCacheService`, the panel's existing Redis client, so this
 * adds no connection of its own. Best-effort in every direction — a panel with
 * Redis trouble must not fail to boot over a metric.
 */
@Injectable()
export class WorkerHeartbeatService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WorkerHeartbeatService.name);
  private timer: NodeJS.Timeout | null = null;
  private runsSchedules = false;
  private leaseConflictLogged = false;
  /** Whether the key currently in Redis is OURS — never delete somebody else's. */
  private ownsLease = false;

  public constructor(private readonly cache: RawCacheService) {}

  public onModuleInit(): void {
    // Read the role NOW (not in a field initializer): the provider is built by
    // Nest after the entrypoint has set the role, and `worker.ts` defaults it
    // before creating the context.
    this.runsSchedules = shouldRunSchedules();
    if (!this.runsSchedules) return;
    void this.beat();
    this.timer = setInterval(() => {
      void this.beat();
    }, HEARTBEAT_INTERVAL_MS);
    // Never keeps the process alive on its own: graceful shutdown closes Nest,
    // and a timer that outlives it would hold the event loop open.
    this.timer.unref();
  }

  public onModuleDestroy(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    // Hand the scheduler lease over at once instead of making the next worker
    // wait out the TTL.
    if (this.ownsLease) {
      this.ownsLease = false;
      void this.cache.del(SCHEDULER_LEASE_KEY).catch((): void => undefined);
    }
  }

  /** One beat; public so a test can drive it without waiting for the timer. */
  public async beat(): Promise<void> {
    try {
      const payload: WorkerHeartbeat = {
        at: Date.now(),
        role: getProcessRole(),
        pid: process.pid,
      };
      await this.cache.set(WORKER_HEARTBEAT_KEY, payload, HEARTBEAT_TTL_SECONDS);
    } catch (err) {
      this.logger.warn(
        `Worker heartbeat not written: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    await this.refreshSchedulerLease();
  }

  /**
   * Claim or renew the single-scheduler lease.
   *
   * Exactly one process runs `@Cron`. Roles in compose are supposed to ensure
   * that, but nothing enforced it — two `all` containers, or a second worker
   * left up during an upgrade, each ran every tick, duplicating dumps, audit
   * rows and expiry passes. The lease is the check: whoever holds the key runs
   * schedules, everybody else flips {@link markSchedulerLeaseLost} and goes
   * quiet until the holder stops refreshing it.
   *
   * An UNAVAILABLE cache changes nothing (`setIfAbsent` says so explicitly):
   * a worker that boots before Redis must keep its schedules, as it always did,
   * rather than lose them to a lease it could not even attempt.
   */
  private async refreshSchedulerLease(): Promise<void> {
    try {
      const claim = await this.cache.setIfAbsent(
        SCHEDULER_LEASE_KEY,
        { pid: process.pid, at: Date.now() },
        SCHEDULER_LEASE_TTL_SECONDS,
      );
      if (claim === 'unavailable') return;
      if (claim === 'set') {
        this.ownsLease = true;
        markSchedulerLeaseHeld();
        this.leaseConflictLogged = false;
        return;
      }
      const holder = await this.cache.get<{ readonly pid?: number }>(SCHEDULER_LEASE_KEY);
      if (holder !== null && holder.pid !== process.pid) {
        this.ownsLease = false;
        markSchedulerLeaseLost();
        if (!this.leaseConflictLogged) {
          this.leaseConflictLogged = true;
          this.logger.error(
            `Another process (pid ${String(holder.pid)}) holds the scheduler lease. ` +
              'This process will not run @Cron jobs while that is true: two schedulers would ' +
              'double every dump, audit row and expiry pass. Check that exactly one container has ' +
              'RUID_PROCESS_ROLE worker (or all).',
          );
        }
        return;
      }
      // Ours, or the holder's key expired between the two commands.
      await this.cache.set(SCHEDULER_LEASE_KEY, { pid: process.pid, at: Date.now() }, SCHEDULER_LEASE_TTL_SECONDS);
      this.ownsLease = true;
      markSchedulerLeaseHeld();
      this.leaseConflictLogged = false;
    } catch (err) {
      this.logger.warn(
        `Scheduler lease not refreshed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * The last beat, or `null` when Redis is unavailable or nothing ever wrote
   * one. Never throws: the dashboard renders "no heartbeat" rather than
   * failing a whole metrics card.
   */
  public async read(): Promise<WorkerHeartbeat | null> {
    try {
      return await this.cache.get<WorkerHeartbeat>(WORKER_HEARTBEAT_KEY);
    } catch (err) {
      this.logger.warn(
        `Worker heartbeat not read: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }
}
