import { InjectQueue } from '@nestjs/bullmq';
import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Queue } from 'bullmq';

import {
  MOY_NALOG_CANCEL_INCOME_ATTEMPTS,
  MOY_NALOG_CANCEL_INCOME_BACKOFF_MS,
  MOY_NALOG_JOBS,
  MOY_NALOG_QUEUE,
  MOY_NALOG_REGISTER_INCOME_ATTEMPTS,
  MOY_NALOG_REGISTER_INCOME_BACKOFF_MS,
} from '../constants/moy-nalog.constant';

/**
 * One receipt job that ended in failure, as the panel's «Чеки» screen reads it.
 *
 * The transaction is named by id rather than by payment: the job payload carries
 * the row's id, and the screen links to the payment with it.
 */
export interface MoyNalogQueueJobInterface {
  readonly jobId: string;
  /** `register-income` or `cancel-income` — which receipt operation. */
  readonly name: string;
  /** The transaction the receipt belongs to, when the payload still carries it. */
  readonly transactionId: string | null;
  readonly failedReason: string | null;
  readonly attemptsMade: number;
  /** When the last attempt ended, ISO, or null while it is still running. */
  readonly failedAt: string | null;
}

/**
 * What the queue looks like right now.
 *
 * Counters plus the failed jobs themselves: before this existed, a receipt that
 * failed its last attempt was retained in Redis (`removeOnFail: 200`) and its
 * failure was one `logger` line — no screen said a shop was behind on receipts,
 * and «Платежи» looked healthy.
 */
export interface MoyNalogQueueStateInterface {
  readonly counts: {
    readonly waiting: number;
    readonly active: number;
    readonly delayed: number;
    readonly failed: number;
    readonly completed: number;
  };
  /** Newest failures first, at most `limit`. */
  readonly failedJobs: readonly MoyNalogQueueJobInterface[];
  readonly generatedAt: string;
}

/** How many failed jobs the screen lists by default. */
const DEFAULT_FAILED_LIMIT = 20;

/**
 * Enqueues «Мой Налог» income-registration jobs. The job is best-effort and
 * idempotent (the processor skips transactions that already carry a receipt
 * uuid), so a retained finished job with the same id is safe.
 */
@Injectable()
export class MoyNalogQueueService {
  private readonly logger = new Logger(MoyNalogQueueService.name);

  public constructor(
    @InjectQueue(MOY_NALOG_QUEUE)
    private readonly queue: Queue,
  ) {}

  public async enqueueRegisterIncome(transactionId: string): Promise<void> {
    await this.queue.add(
      MOY_NALOG_JOBS.REGISTER_INCOME,
      { transactionId },
      {
        jobId: `moy_nalog_income_${transactionId}`,
        attempts: MOY_NALOG_REGISTER_INCOME_ATTEMPTS,
        backoff: { type: 'exponential', delay: MOY_NALOG_REGISTER_INCOME_BACKOFF_MS },
        removeOnComplete: 200,
        removeOnFail: 200,
      },
    );
    this.logger.debug(`Enqueued МойНалог income registration for transaction ${transactionId}`);
  }

  /**
   * Enqueues a «Мой Налог» income CANCELLATION for a refunded / charged-back
   * transaction. Idempotent: the processor no-ops when the transaction has no
   * stored receipt uuid or is already cancelled, so a retained finished job
   * with the same id is safe.
   */
  public async enqueueCancelIncome(transactionId: string): Promise<void> {
    await this.queue.add(
      MOY_NALOG_JOBS.CANCEL_INCOME,
      { transactionId },
      {
        jobId: `moy_nalog_cancel_${transactionId}`,
        attempts: MOY_NALOG_CANCEL_INCOME_ATTEMPTS,
        backoff: { type: 'exponential', delay: MOY_NALOG_CANCEL_INCOME_BACKOFF_MS },
        removeOnComplete: 200,
        removeOnFail: 200,
      },
    );
    this.logger.debug(`Enqueued МойНалог income cancellation for transaction ${transactionId}`);
  }

  /**
   * The cancellation of a receipt the registration job recorded AFTER the
   * refund's own cancellation had already run and found nothing to cancel.
   * Its own job id for that reason: the refund's job is finished and kept, so
   * enqueueing its id again would be dropped. The processor's guards make the
   * two jobs safe to overlap — whichever runs second finds the receipt
   * cancelled.
   */
  public async enqueueCancelIncomeAfterRegistration(transactionId: string): Promise<void> {
    await this.queue.add(
      MOY_NALOG_JOBS.CANCEL_INCOME,
      { transactionId },
      {
        jobId: `moy_nalog_cancel_${transactionId}_after_registration`,
        attempts: MOY_NALOG_CANCEL_INCOME_ATTEMPTS,
        backoff: { type: 'exponential', delay: MOY_NALOG_CANCEL_INCOME_BACKOFF_MS },
        removeOnComplete: 200,
        removeOnFail: 200,
      },
    );
    this.logger.debug(`Enqueued МойНалог income cancellation after registration for transaction ${transactionId}`);
  }

  /**
   * The queue as the operator's screen shows it.
   *
   * Read-only and cheap: five counters and one page of failed jobs. A Redis that
   * is down makes this throw, which the route reports — the alternative (an
   * empty list) would read as "no failures", the exact opposite of what a
   * broken queue means.
   */
  public async readState(limit: number = DEFAULT_FAILED_LIMIT): Promise<MoyNalogQueueStateInterface> {
    const counts = await this.queue.getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed');
    const failed = await this.queue.getFailed(0, Math.max(0, limit - 1));
    return {
      counts: {
        waiting: counts['waiting'] ?? 0,
        active: counts['active'] ?? 0,
        delayed: counts['delayed'] ?? 0,
        failed: counts['failed'] ?? 0,
        completed: counts['completed'] ?? 0,
      },
      failedJobs: failed.map(describeJob),
      generatedAt: new Date().toISOString(),
    };
  }

  /**
   * «Повторить» on one failed receipt job.
   *
   * The same job, put back in the queue — never a new one: the processor's own
   * guards make a re-run safe (a receipt that is already registered on the row
   * is skipped, one already cancelled likewise), and the job's id is what the
   * retries and the operator's clicks both key on.
   *
   * Only a FAILED job may be retried: a job still waiting, running or finished
   * is not the operator's to move, and BullMQ refuses it anyway.
   */
  public async retryFailed(jobId: string): Promise<MoyNalogQueueJobInterface> {
    const job = await this.queue.getJob(jobId);
    if (job === undefined) {
      throw new NotFoundException({
        code: 'MOY_NALOG_JOB_NOT_FOUND',
        message: 'No such receipt job: it may have been removed by the queue’s own retention.',
      });
    }
    if ((await job.getState()) !== 'failed') {
      throw new BadRequestException({
        code: 'MOY_NALOG_JOB_NOT_FAILED',
        message: 'Only a receipt job that failed its last attempt can be retried.',
      });
    }
    await job.retry('failed');
    this.logger.log(`Requeued МойНалог job ${jobId} by an operator`);
    return describeJob(job);
  }
}

/**
 * A BullMQ job as the screen needs it. The payload is read defensively: it is
 * whatever that attempt was given, and a malformed one must not turn the whole
 * list into an error.
 */
function describeJob(job: {
  readonly id?: string | null;
  readonly name: string;
  readonly data?: unknown;
  readonly failedReason?: string | null;
  readonly attemptsMade?: number;
  readonly finishedOn?: number | null;
}): MoyNalogQueueJobInterface {
  const data = typeof job.data === 'object' && job.data !== null ? (job.data as Record<string, unknown>) : {};
  const transactionId = data['transactionId'];
  return {
    jobId: String(job.id ?? ''),
    name: job.name,
    transactionId: typeof transactionId === 'string' && transactionId.length > 0 ? transactionId : null,
    failedReason:
      typeof job.failedReason === 'string' && job.failedReason.length > 0 ? job.failedReason : null,
    attemptsMade: typeof job.attemptsMade === 'number' ? job.attemptsMade : 0,
    failedAt:
      typeof job.finishedOn === 'number' && Number.isFinite(job.finishedOn)
        ? new Date(job.finishedOn).toISOString()
        : null,
  };
}
