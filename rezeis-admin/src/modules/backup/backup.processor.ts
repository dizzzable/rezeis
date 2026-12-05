import { Processor, WorkerHost, OnWorkerEvent } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';

import { SystemEventsService, EVENT_TYPES } from '../../common/services/system-events.service';
import { CustomEmojiService } from '../custom-emoji/services/custom-emoji.service';
import { isFinalFailedAttempt, isFinalProcessorAttempt } from './backup-delivery-retry.util';
import { BACKUP_QUEUE, BACKUP_JOBS } from './backup.constants';
import { BackupService } from './services/backup.service';
import { processorWorkerRoleOptions } from '../../common/runtime/process-role.util';

export interface BackupCreateJobData {
  readonly recordId: string;
  readonly filename: string;
  readonly scope: string;
  readonly initiatedBy: string | null;
}

export interface BackupRestoreJobData {
  readonly filename: string;
  readonly initiatedBy: string | null;
  /**
   * The operator explicitly acknowledged, at admission, that this archive is
   * not one this deployment can prove it produced. Absent (the default) means
   * the archive must verify on its own before `psql` sees a byte of it — see
   * `BackupService.admitArchiveForRestore`. Written only by the enqueue paths
   * on the service, which check `admins:edit` at the controller first.
   */
  readonly allowForeignArchive?: boolean;
}

export interface BackupDeliverTelegramJobData {
  readonly recordId: string;
  readonly filename: string;
}

/**
 * The only way to ask BullMQ for another attempt: throw.
 *
 * A distinct type because `onFailed` fires for this exactly as it fires for a
 * genuine crash, and the two need opposite treatment — the delivery path has
 * already told the operator by the time it throws for the last time, so
 * `onFailed` must stay quiet for this error and speak up for anything else.
 */
export class BackupDeliveryRetryError extends Error {
  /** Marks the operator alert as already emitted by the delivery path. */
  public readonly operatorAlerted: boolean;

  public constructor(reason: string, operatorAlerted: boolean) {
    super(`Backup Telegram delivery failed (${reason})`);
    this.name = 'BackupDeliveryRetryError';
    this.operatorAlerted = operatorAlerted;
  }
}

/**
 * BullMQ processor for backup operations.
 *
 * Jobs:
 *   - backup.create — runs pg_dump, compresses, checksums, applies retention
 *   - backup.restore — runs pg_restore from a backup file
 *   - backup.deliver-telegram — sends completed backup file to Telegram
 *
 * Concurrency 1: only one backup/restore at a time to avoid DB contention.
 */
@Processor(BACKUP_QUEUE, { ...processorWorkerRoleOptions(), concurrency: 1 })
export class BackupProcessor extends WorkerHost {
  private readonly logger = new Logger(BackupProcessor.name);

  public constructor(
    private readonly backupService: BackupService,
    private readonly systemEventsService: SystemEventsService,
    private readonly customEmojiService: CustomEmojiService,
  ) {
    super();
  }

  public async process(job: Job): Promise<unknown> {
    switch (job.name) {
      case BACKUP_JOBS.CREATE:
        return this.handleCreate(job as Job<BackupCreateJobData>);
      case BACKUP_JOBS.RESTORE:
        return this.handleRestore(job as Job<BackupRestoreJobData>);
      case BACKUP_JOBS.RESTORE_ASSETS:
        return this.handleRestoreAssets(job as Job<BackupRestoreJobData>);
      case BACKUP_JOBS.DELIVER_TELEGRAM:
        return this.handleDeliverTelegram(job as Job<BackupDeliverTelegramJobData>);
      default:
        this.logger.warn(`Unknown backup job: ${job.name}`);
        return null;
    }
  }

  private async handleCreate(job: Job<BackupCreateJobData>): Promise<{ sizeBytes: number; checksum: string }> {
    const { recordId, filename, scope, initiatedBy } = job.data;
    this.logger.log(`Starting backup: ${filename} (scope=${scope})`);

    await job.updateProgress({ stage: 'dumping', percent: 10 });

    // ONE reading of the setting, used for both decisions it governs: whether
    // the completion card stays quiet, and whether the archive is handed to
    // Telegram at all. Two readings could disagree — see `runDump`.
    const shouldDeliver = await this.backupService.shouldDeliverToTelegram();
    const result = await this.backupService.runDump(
      recordId,
      filename,
      scope,
      initiatedBy,
      shouldDeliver,
    );

    await job.updateProgress({ stage: 'completed', percent: 100 });

    if (shouldDeliver && result.sizeBytes > 0) {
      await this.backupService.enqueueDeliverTelegram(recordId, filename);
    }

    return result;
  }

  /**
   * Restore the uploads volume only (an ASSETS archive, or the companion of a
   * FULL one). No database is touched: the archive holds two directories of
   * files and no SQL.
   */
  private async handleRestoreAssets(job: Job<BackupRestoreJobData>): Promise<{
    readonly files: number;
    readonly missingAssetReferences: { readonly total: number; readonly byFeature: Record<string, number> };
  }> {
    const { filename, initiatedBy, allowForeignArchive } = job.data;
    this.logger.log(`Starting assets restore from: ${filename}`);

    await job.updateProgress({ stage: 'restoring-assets', percent: 20 });
    const { files } = await this.backupService.runRestoreAssets(filename, {
      allowForeignArchive: allowForeignArchive === true,
    });

    await job.updateProgress({ stage: 'checking-asset-references', percent: 85 });
    const missingAssetReferences = await this.backupService.countMissingAssetReferences();

    await job.updateProgress({ stage: 'completed', percent: 100 });

    this.systemEventsService.emit({
      type: EVENT_TYPES.SYSTEM_RESTORE_COMPLETED,
      category: 'SYSTEM',
      severity: missingAssetReferences.total > 0 ? 'WARNING' : 'INFO',
      message:
        `Assets restored from ${filename} (${files} files)` +
        (missingAssetReferences.total > 0
          ? `, ${missingAssetReferences.total} database references still point at missing files`
          : ''),
      metadata: {
        filename,
        initiatedBy,
        scope: 'ASSETS',
        restoredFiles: files,
        missingAssetReferences,
        allowForeignArchive: allowForeignArchive === true,
      },
      adminId: initiatedBy,
    });

    return { files, missingAssetReferences };
  }

  private async handleRestore(job: Job<BackupRestoreJobData>): Promise<{
    success: boolean;
    migrationsApplied: boolean;
    customEmojiAssets: { recoveredEmojiCount: number; skippedPacks: number } | null;
    assetsRestored: { readonly files: number } | null;
    missingAssetReferences: { readonly total: number; readonly byFeature: Record<string, number> };
  }> {
    const { filename, initiatedBy, allowForeignArchive } = job.data;
    this.logger.log(`Starting restore from: ${filename}`);

    await job.updateProgress({ stage: 'restoring', percent: 10 });

    const success = await this.backupService.runRestore(filename, {
      allowForeignArchive: allowForeignArchive === true,
    });

    // Bring the schema forward to the current build. Restoring a backup from
    // an older version rolls the schema back; this re-applies the missing
    // migrations so the running app matches the data — without a restart.
    await job.updateProgress({ stage: 'migrating', percent: 70 });
    const migrationsApplied = await this.backupService.runMigrateDeploy();

    // A DB-only backup does not include the uploads volume (FULL does, and its
    // companion is restored below). Recreate custom emoji files from their
    // Telegram source after the restored DB is current — a missing/deleted
    // source must never invalidate the DB restore.
    await job.updateProgress({ stage: 'recovering-custom-emoji-assets', percent: 85 });
    const customEmojiAssets = await this.customEmojiService.rehydrateMissingAssets().catch((err: unknown) => {
      this.logger.warn(
        `Custom emoji asset recovery after restore failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return null;
    });

    // A FULL dump owns a companion `…assets.tar.gz`; restore it now that the
    // database is in place. A DB-only record, or a FULL one taken before assets
    // were included, simply has none — and a failure here must never mark the
    // database restore as failed, because the rows are already committed.
    await job.updateProgress({ stage: 'restoring-assets', percent: 90 });
    const assetsRestored = await this.backupService
      .restoreCompanionAssets(filename, allowForeignArchive === true)
      .catch((err: unknown) => {
        this.logger.warn(
          `Assets companion restore failed after a successful database restore: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        return null;
      });

    // The report the restore used to lack: rows pointing at files that were
    // never restored. `null` for a DB backup, a number for a FULL one.
    await job.updateProgress({ stage: 'checking-asset-references', percent: 95 });
    const missingAssetReferences = await this.backupService.countMissingAssetReferences();

    await job.updateProgress({ stage: 'completed', percent: 100 });

    // `emit` rather than `info`: a restore is the single most destructive thing
    // this panel can do, and `info` cannot carry `adminId`, so every restore
    // used to be attributed to "system" on the audit page with the real
    // initiator surviving only inside `metadata.initiatedBy`. The job payload
    // has carried the admin all along; it just never reached the column an
    // incident responder filters on.
    //
    // WARNING when the schema was not brought forward: the data is in, but a
    // build newer than the archive is now running against the archive's older
    // schema, and queries on anything added since fail until migrations run.
    // `migrationsApplied: false` used to sit in the metadata of an INFO event.
    this.systemEventsService.emit({
      type: EVENT_TYPES.SYSTEM_RESTORE_COMPLETED,
      category: 'SYSTEM',
      severity: migrationsApplied ? 'INFO' : 'WARNING',
      message: migrationsApplied
        ? `Database restored from ${filename}`
        : `Database restored from ${filename}, but the pending migrations were not applied — ` +
          'restart the panel (API container) so its entrypoint applies them',
      metadata: {
        filename,
        initiatedBy,
        success,
        migrationsApplied,
        customEmojiAssets,
        assetsRestored,
        missingAssetReferences,
        allowForeignArchive: allowForeignArchive === true,
        // The card prints no message, so the instruction travels as its note.
        ...(migrationsApplied
          ? {}
          : {
              note:
                'Данные восстановлены, но миграции этой сборки не применены — перезапустите контейнер API панели: ' +
                'при запуске он применит их сам (если не задан RUID_SKIP_MIGRATIONS=true).',
            }),
      },
      adminId: initiatedBy,
    });

    return { success, migrationsApplied, customEmojiAssets, assetsRestored, missingAssetReferences };
  }

  /**
   * The job is queued with `attempts: 3`, and BullMQ retries only a processor
   * that THROWS. This one used to return `{ delivered: false }` for every
   * failure, so those three attempts had never once fired: a four-second
   * timeout or a passing 502 left the backup local-only for good, where a
   * retry ten seconds later would very likely have landed it.
   *
   * So: throw on the failures worth repeating (see `isRetryableRelayOutcome`),
   * return on the ones that are not. The alert is emitted by the delivery path
   * itself and held back until the final attempt, which is why the attempt
   * count is passed down rather than kept here.
   */
  private async handleDeliverTelegram(job: Job<BackupDeliverTelegramJobData>): Promise<{ delivered: boolean }> {
    const { recordId, filename } = job.data;
    this.logger.log(`Delivering backup to Telegram: ${filename}`);

    await job.updateProgress({ stage: 'uploading', percent: 30 });

    const isFinalAttempt = isFinalProcessorAttempt(job);
    const outcome = await this.backupService.attemptTelegramDelivery(recordId, filename, {
      isFinalAttempt,
    });

    if (outcome.retryable) {
      // Not `updateProgress({ completed })` first: this attempt did not finish
      // the work. `operatorAlerted` is true exactly when the delivery path just
      // emitted the one alert this job is allowed, so `onFailed` stays quiet.
      throw new BackupDeliveryRetryError(outcome.reason ?? 'unknown', isFinalAttempt);
    }

    await job.updateProgress({ stage: 'completed', percent: 100 });

    return { delivered: outcome.delivered };
  }

  @OnWorkerEvent('completed')
  public onCompleted(job: Job): void {
    this.logger.log(`Backup job ${job.name} (${job.id}) completed`);
  }

  /**
   * Fires on EVERY failed attempt, not only the last: `Worker.handleFailed`
   * emits `failed` unconditionally, right after `moveToFailed` has decided
   * retry-vs-fail. Alerting from here without checking the count therefore
   * means one alert per attempt — two for `backup.create` (`attempts: 2`),
   * three for a retrying delivery. Gate on the last attempt.
   *
   * Delivery jobs belong here too, but only for failures the delivery path did
   * NOT already report: a `BackupDeliveryRetryError` thrown on the final
   * attempt has an alert of its own, naming the backup, the file and the relay
   * status — strictly more useful than a generic SYSTEM_ERROR carrying a job
   * id. Emitting both would be the same incident twice. Anything else that
   * escapes the delivery job — a Prisma outage in `loadTelegramConfig`, a
   * failing `updateProgress` — has told nobody, and is exactly what this is for.
   */
  @OnWorkerEvent('failed')
  public onFailed(job: Job, error: Error): void {
    this.logger.error(`Backup job ${job.name} (${job.id}) failed: ${error.message}`, error.stack);
    if (!isFinalFailedAttempt(job)) return;
    if (error instanceof BackupDeliveryRetryError && error.operatorAlerted) return;
    if (job.name === BACKUP_JOBS.RESTORE) {
      // A restore that throws — psql refusing a statement (it runs with
      // `ON_ERROR_STOP` now, so a failing archive no longer passes for a
      // restored one), an archive that no longer verifies, a missing file —
      // used to leave only the log line above, after the operator had been
      // told "restore started". Attributed like the completion event.
      const { filename, initiatedBy } = (job.data ?? {}) as Partial<BackupRestoreJobData>;
      const archive = filename ?? 'неизвестного архива';
      // Where it failed decides what the operator may assume. `runRestore` is
      // `psql --single-transaction` with ON_ERROR_STOP: it commits whole or not
      // at all, so a failure while `restoring` (or before any progress) left
      // the data as it was. Past it — `migrating` onwards, where only a
      // progress write can still throw — the archive is already in.
      const stage = (job.progress as { readonly stage?: unknown } | null | undefined)?.stage;
      const restored = stage !== undefined && stage !== 'restoring';
      this.systemEventsService.emit({
        type: EVENT_TYPES.SYSTEM_ERROR,
        category: 'SYSTEM',
        severity: 'ERROR',
        message: `Database restore from ${filename ?? 'an unknown archive'} failed: ${error.message}`,
        metadata: {
          jobId: job.id,
          jobName: job.name,
          filename,
          initiatedBy,
          error: error.message,
          reason: 'restore_failed',
          why: restored
            ? `Данные из «${archive}» уже восстановлены, но шаг после восстановления не завершился.`
            : `Восстановление базы из «${archive}» не удалось. База осталась как была: восстановление ` +
              'идёт одной транзакцией и при ошибке откатывается целиком.',
          nextSteps: restored
            ? 'Перезапустите контейнер API панели: при запуске он применит недостающие миграции сам. ' +
              'Причина — в «💬 Сообщение» ниже.'
            : 'Причина — в «💬 Сообщение» ниже. Устраните её и запустите восстановление ещё раз или ' +
              'выберите другой бэкап на странице «Бэкапы» («Восстановить»).',
        },
        adminId: initiatedBy ?? null,
      });
      return;
    }
    if (job.name === BACKUP_JOBS.RESTORE_ASSETS) {
      const { filename, initiatedBy } = (job.data ?? {}) as Partial<BackupRestoreJobData>;
      this.systemEventsService.emit({
        type: EVENT_TYPES.SYSTEM_ERROR,
        category: 'SYSTEM',
        severity: 'ERROR',
        message: `Assets restore from ${filename ?? 'an unknown archive'} failed: ${error.message}`,
        metadata: {
          jobId: job.id,
          jobName: job.name,
          filename,
          initiatedBy,
          error: error.message,
          reason: 'restore_assets_failed',
          why:
            `Файлы из «${filename ?? 'без имени'}» не восстановлены. База данных не затрагивалась — ` +
            'это отдельный архив файлов.',
          nextSteps:
            'Причина — в «💬 Сообщение» ниже. Устраните её и запустите восстановление файлов ещё раз.',
        },
        adminId: initiatedBy ?? null,
      });
      return;
    }
    if (job.name === BACKUP_JOBS.CREATE) {
      // The ONE card for a backup that failed: `runDump` no longer speaks on
      // each attempt (see there).
      const { recordId, filename, scope, initiatedBy } = (job.data ?? {}) as Partial<BackupCreateJobData>;
      this.systemEventsService.error(
        EVENT_TYPES.SYSTEM_ERROR,
        'SYSTEM',
        `Backup job failed: ${error.message}`,
        {
          jobId: job.id,
          jobName: job.name,
          backupId: recordId,
          filename,
          scope,
          initiatedBy,
          error: error.message,
          reason: 'backup_failed',
          why:
            `Бэкап «${filename ?? 'без имени'}» не создан ни с первой попытки, ни с повтора. Свежей ` +
            'копии базы нет — последняя удачная осталась в списке на странице «Бэкапы».',
          nextSteps:
            'Причина — в «💬 Сообщение» ниже; на странице «Бэкапы» у этой записи только отметка «Ошибка». ' +
            'Проверьте место на диске сервера и доступ к базе, затем нажмите «Создать бэкап».',
        },
      );
      return;
    }
    if (job.name === BACKUP_JOBS.DELIVER_TELEGRAM) {
      const { filename } = (job.data ?? {}) as Partial<BackupDeliverTelegramJobData>;
      this.systemEventsService.error(
        EVENT_TYPES.SYSTEM_ERROR,
        'SYSTEM',
        `Backup job failed: ${error.message}`,
        {
          jobId: job.id,
          jobName: job.name,
          filename,
          error: error.message,
          reason: 'backup_delivery_failed',
          why:
            `Бэкап «${filename ?? 'без имени'}» создан, но отправить его файлом в Telegram не удалось. ` +
            'Сам бэкап цел и лежит на сервере.',
          nextSteps:
            'Бэкап есть в списке на странице «Бэкапы». Причина недоставки — в «💬 Сообщение» ниже.',
        },
      );
    }
  }
}
