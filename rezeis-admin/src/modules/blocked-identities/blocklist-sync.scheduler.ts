import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { shouldRunSchedules } from '../../common/runtime/process-role.util';
import { JOBS_INTERVALS } from '../../common/scheduler/intervals';
import { BlocklistSyncService } from './services/blocklist-sync.service';

/**
 * Pulls the remote blocklist once a day.
 *
 * ── Only in the worker ─────────────────────────────────────────────────────
 *
 * `shouldRunSchedules()` is what keeps the API container out of it: the same
 * Nest application bootstraps both, and a cron that fired in both would sync
 * twice on every tick.
 *
 * ── The overlap guard ──────────────────────────────────────────────────────
 *
 * The tick is a network fetch followed by a fifteen-thousand-row
 * reconciliation, and a slow upstream can stretch one past its own tick. Two
 * runs walking the same window would both read "not yet applied" and both
 * write. The flag stands the second one down — and it is reset in a
 * `finally`, so a throw cannot silence the scheduler for the lifetime of the
 * process.
 *
 * ── The switch ─────────────────────────────────────────────────────────────
 *
 * The scheduled run happens only while the operator has left the schedule
 * enabled. A manual run from the panel always runs: an operator pressing the
 * button has said so, and a switch about the schedule has nothing to say
 * about that.
 */
@Injectable()
export class BlocklistSyncScheduler {
  private readonly logger = new Logger(BlocklistSyncScheduler.name);

  /** True while a run is in flight, so the next tick stands down. */
  private running = false;

  public constructor(private readonly blocklistSyncService: BlocklistSyncService) {}

  @Cron(JOBS_INTERVALS.SYNC_REMOTE_BLOCKLIST, { name: 'blocklist-sync' })
  public async tick(): Promise<void> {
    if (!shouldRunSchedules()) return;
    if (this.running) {
      this.logger.debug('Blocklist sync still running; this tick stands down');
      return;
    }
    this.running = true;
    try {
      const settings = await this.blocklistSyncService.readSettings();
      if (!settings.enabled) {
        this.logger.debug('Blocklist sync is switched off; this tick stands down');
        return;
      }
      await this.blocklistSyncService.run();
    } catch (error) {
      this.logger.error(
        `Blocklist sync failed: ${(error as Error).message}`,
        (error as Error).stack,
      );
    } finally {
      this.running = false;
    }
  }
}
