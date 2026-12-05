import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';

import { BACKUP_QUEUE } from '../../modules/backup/backup.constants';
import { IMPORT_QUEUE } from '../../modules/imports/imports.constants';
import { applySerialBullMqGlobalConcurrency } from './bullmq-global-concurrency';

/**
 * Serial execution for the queues where two jobs at once is destruction.
 *
 * `bullmq-global-concurrency.ts` and `worker-concurrency.ts` were written for
 * this and then never imported by anything: `setGlobalConcurrency` appeared
 * exactly once in the repository, inside the file that defines it. The queues
 * that needed the policy ran with a per-WORKER `concurrency: 1` and nothing
 * else, which is serial only while there is one worker — a second replica (an
 * overlapping deploy, a mistakenly duplicated container, `RUID_PROCESS_ROLE=all`
 * on a second host) could start a second `pg_dump`/`psql` or a second bulk
 * import against the same tables. `concurrency` in the `@Processor` options is
 * local to the process; `setGlobalConcurrency` lives in Redis and bounds the
 * queue across all of them.
 *
 * Two queues, not all sixteen: these are where the module's own tooling already
 * says seriality is required (both processors declare `concurrency: 1`, and both
 * touch the whole database).
 *
 * Applying it is idempotent and safe to repeat on every boot. A Redis that
 * cannot answer must not stop the container — the policy is enforced again on
 * the next start, and the failure is logged.
 */
@Injectable()
export class SerialQueuePolicyService implements OnModuleInit {
  private readonly logger = new Logger(SerialQueuePolicyService.name);

  public constructor(
    @InjectQueue(BACKUP_QUEUE) private readonly backupQueue: Queue,
    @InjectQueue(IMPORT_QUEUE) private readonly importQueue: Queue,
  ) {}

  public async onModuleInit(): Promise<void> {
    // Destructured rather than read from the constructor: the two queues are
    // independent Redis keys, and one refusing must not skip the other.
    for (const queue of [this.backupQueue, this.importQueue]) {
      try {
        await applySerialBullMqGlobalConcurrency(queue);
        this.logger.log(`Queue ${queue.name}: global concurrency = 1`);
      } catch (err) {
        this.logger.warn(
          `Could not apply serial global concurrency to queue ${queue.name}: ${
            err instanceof Error ? err.message : String(err)
          }. It is retried on the next start.`,
        );
      }
    }
  }
}
