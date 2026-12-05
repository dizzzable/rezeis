import { Processor, WorkerHost, OnWorkerEvent } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';

import { EVENT_TYPES, SystemEventsService } from '../../common/services/system-events.service';
import { isFinalProcessorAttempt } from '../backup/backup-delivery-retry.util';
import { BROADCAST_DELIVERY_QUEUE, BROADCAST_JOBS } from './broadcast.constants';
import { BroadcastDeliveryService } from './services/broadcast-delivery.service';
import {
  BroadcastQueueService,
  type BroadcastBatchJobData,
  type BroadcastDeleteJobData,
  type BroadcastEditJobData,
  type BroadcastRetryJobData,
  type BroadcastStartJobData,
} from './services/broadcast-queue.service';
import { processorWorkerRoleOptions } from '../../common/runtime/process-role.util';

/**
 * BullMQ processor for all broadcast operations.
 *
 * Job types:
 *   - broadcast.start         — stage recipients, split into batch jobs
 *   - broadcast.deliver-batch — send a batch to Telegram (text/photo/video)
 *   - broadcast.edit-batch    — edit sent messages (editMessageText/Caption)
 *   - broadcast.delete-batch  — delete sent messages (deleteMessage)
 *   - broadcast.retry-failed  — retry previously failed messages
 *
 * Concurrency 2: allows parallel broadcasts without overwhelming Telegram.
 */
@Processor(BROADCAST_DELIVERY_QUEUE, { ...processorWorkerRoleOptions(), concurrency: 2 })
export class BroadcastProcessor extends WorkerHost {
  private readonly logger = new Logger(BroadcastProcessor.name);

  public constructor(
    private readonly broadcastDeliveryService: BroadcastDeliveryService,
    private readonly broadcastQueueService: BroadcastQueueService,
    private readonly systemEventsService: SystemEventsService,
  ) {
    super();
  }

  public async process(job: Job): Promise<unknown> {
    switch (job.name) {
      case BROADCAST_JOBS.START:
        return this.handleStart(job as Job<BroadcastStartJobData>);
      case BROADCAST_JOBS.DELIVER_BATCH:
        return this.handleBatch(job as Job<BroadcastBatchJobData>);
      case BROADCAST_JOBS.EDIT_BATCH:
        return this.handleEdit(job as Job<BroadcastEditJobData>);
      case BROADCAST_JOBS.DELETE_BATCH:
        return this.handleDelete(job as Job<BroadcastDeleteJobData>);
      case BROADCAST_JOBS.RETRY_FAILED:
        return this.handleRetry(job as Job<BroadcastRetryJobData>);
      default:
        this.logger.warn(`Unknown broadcast job: ${job.name}`);
        return null;
    }
  }

  private async handleStart(job: Job<BroadcastStartJobData>): Promise<{ batches: number }> {
    const { broadcastId } = job.data;
    this.logger.log(`Starting broadcast: ${broadcastId}`);

    const messageIds = await this.broadcastDeliveryService.stageRecipients(broadcastId);
    if (messageIds.length === 0) {
      return { batches: 0 };
    }

    // The fan-out below covers EVERY recipient handed back, and on a resume
    // that includes ones an interrupted attempt had already queued. Clear those
    // first or the same person sits in two jobs — which for a media broadcast
    // means the photo arrives twice, and for a text one means the second
    // attempt's deduplicated `unconfirmed` overwrites a SENT row with FAILED.
    await this.broadcastQueueService.dropPendingBatches(broadcastId);

    const BATCH_SIZE = 50;
    let batchCount = 0;
    for (let i = 0; i < messageIds.length; i += BATCH_SIZE) {
      const batch = messageIds.slice(i, i + BATCH_SIZE);
      await this.broadcastQueueService.enqueueBatch({ broadcastId, messageIds: batch });
      batchCount++;
    }

    this.logger.log(`Broadcast ${broadcastId}: ${messageIds.length} messages → ${batchCount} batches`);

    // Emit progress event for admin realtime
    this.systemEventsService.info(
      EVENT_TYPES.BROADCAST_STARTED,
      'SYSTEM',
      `Broadcast delivery started: ${messageIds.length} recipients in ${batchCount} batches`,
      { broadcastId, totalMessages: messageIds.length, batches: batchCount },
    );

    return { batches: batchCount };
  }

  /**
   * `attempts: 3` on this job had never once fired, for the same reason the
   * backup relay's had not: BullMQ retries a processor that THROWS, and this
   * one returned a tally for every outcome. Now that a message is only `SENT`
   * on proven delivery, the rows a transient relay failure leaves `PENDING`
   * are exactly what a retry is for — so an unresolved count throws, and the
   * re-run picks up only those rows (`deliverBatch` reads `PENDING` ones).
   *
   * `isFinalAttempt` tells the service no re-run is coming, so it writes the
   * stragglers down as failed rather than leaving a broadcast that can never
   * finalize.
   */
  private async handleBatch(
    job: Job<BroadcastBatchJobData>,
  ): Promise<{ sent: number; failed: number; unresolved: number }> {
    const { broadcastId, messageIds } = job.data;
    const result = await this.broadcastDeliveryService.deliverBatch(broadcastId, messageIds, {
      isFinalAttempt: isFinalProcessorAttempt(job),
    });
    await job.updateProgress({ sent: result.sent, failed: result.failed, total: messageIds.length });

    // The email leg's ATTEMPTS go onto the broadcast itself, so the list can
    // show «писем: отправлено N из M» without anyone reading the event feed.
    // Deliveries are not recorded here: the mail worker writes `emailSent` when
    // SMTP accepts a letter, which this process cannot know. Recorded after the
    // rows are settled and BEFORE the unresolved throw below: on a re-run the
    // delivery service counts a recipient's letter once only, so the retry adds
    // nothing.
    await this.broadcastDeliveryService.recordEmailAttempts(broadcastId, result.emailAttempted);

    // Emit progress for realtime dashboard
    this.systemEventsService.info(
      EVENT_TYPES.BROADCAST_BATCH_COMPLETED,
      'SYSTEM',
      `Batch: ${result.sent} sent, ${result.failed} failed`,
      { broadcastId, ...result, batchSize: messageIds.length },
    );

    if (result.unresolved > 0) {
      throw new Error(
        `Broadcast ${broadcastId}: ${result.unresolved} message(s) unresolved after a relay ` +
          'transport failure; retrying the batch',
      );
    }
    return result;
  }

  private async handleEdit(job: Job<BroadcastEditJobData>): Promise<{ edited: number; failed: number }> {
    const { broadcastId, messageIds, newText, parseMode } = job.data;
    const result = await this.broadcastDeliveryService.editBatch(broadcastId, messageIds, newText, parseMode);
    await job.updateProgress({ edited: result.edited, failed: result.failed, total: messageIds.length });
    return result;
  }

  private async handleDelete(job: Job<BroadcastDeleteJobData>): Promise<{ deleted: number; failed: number }> {
    const { broadcastId, messageIds } = job.data;
    const result = await this.broadcastDeliveryService.deleteBatch(broadcastId, messageIds);
    await job.updateProgress({ deleted: result.deleted, failed: result.failed, total: messageIds.length });
    return result;
  }

  private async handleRetry(
    job: Job<BroadcastRetryJobData>,
  ): Promise<{ sent: number; failed: number; unresolved: number }> {
    const { broadcastId, messageIds } = job.data;
    const result = await this.broadcastDeliveryService.retryBatch(broadcastId, messageIds, {
      isFinalAttempt: isFinalProcessorAttempt(job),
    });
    await job.updateProgress({ sent: result.sent, failed: result.failed, total: messageIds.length });
    // Same rule as an ordinary batch: the operator's "retry failed" re-reads
    // recipients whose letter the queue already has, so the delivery service
    // reports no new attempt for them and nothing is added here. Deliveries are
    // written by the mail worker (`Broadcast.emailSent`).
    await this.broadcastDeliveryService.recordEmailAttempts(broadcastId, result.emailAttempted);
    if (result.unresolved > 0) {
      throw new Error(
        `Broadcast ${broadcastId}: ${result.unresolved} message(s) unresolved on retry`,
      );
    }
    return result;
  }

  @OnWorkerEvent('completed')
  public onCompleted(job: Job): void {
    this.logger.debug(`Job ${job.name} (${job.id}) completed`);
  }

  @OnWorkerEvent('failed')
  public onFailed(job: Job, error: Error): void {
    this.logger.error(`Job ${job.name} (${job.id}) failed: ${error.message}`, error.stack);
  }
}
