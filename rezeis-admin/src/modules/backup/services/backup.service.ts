import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  createReadStream,
  createWriteStream,
  promises as fsp,
  type ReadStream,
} from 'node:fs';
import * as path from 'node:path';
import { pipeline } from 'node:stream';
import * as zlib from 'node:zlib';

import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { ConfigType } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { BackupScope } from '@prisma/client';
import { Queue } from 'bullmq';

import { databaseConfig } from '../../../common/config/database.config';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { shouldRunSchedules } from '../../../common/runtime/process-role.util';
import {
  diskSpaceIsLow,
  readDiskSpace,
  resolveDiskThresholds,
  type DiskSpaceSnapshot,
} from '../../../common/utils/disk-space.util';
import {
  EVENT_TYPES,
  SystemEventsService,
} from '../../../common/services/system-events.service';
import { BACKUP_QUEUE, BACKUP_JOBS } from '../backup.constants';
import { SettingsService } from '../../settings/services/settings.service';
import { mutateExistingSettingsRow } from '../../settings/utils/settings-row-write.util';
import {
  BotNotifierClient,
  type NotifyDeliveryResult,
} from '../../notifications/services/bot-notifier.client';
import { isRetryableRelayOutcome } from '../backup-delivery-retry.util';
import { signBackupDownloadToken } from '../utils/backup-download-token.util';
import {
  type ArchiveProvenance,
  buildProvenanceSidecar,
  buildProvenanceTrailer,
  describeForeignReason,
  readArchiveProvenance,
  readSidecarProvenance,
} from '../utils/backup-provenance.util';
import {
  assetsCompanionFilename,
  createAssetsArchive as writeAssetsArchive,
  extractAssetsArchive,
  inspectAssetsArchive,
  isAssetsArchiveFilename,
  listAssetsArchiveMembers,
  provenanceSidecarPath,
  resolveSupportAttachmentsDirectory,
  resolveUploadsDirectory,
} from '../utils/backup-assets.util';
import type { BackupCreateJobData, BackupDeliverTelegramJobData, BackupRestoreJobData } from '../backup.processor';

const DEFAULT_BACKUP_LOCATION = '/app/data/backups';
const RETENTION_FALLBACK = 7;
const INTERVAL_HOURS_FALLBACK = 24;

/**
 * A record whose job died is stuck at `sizeBytes = 0` for ever: nothing writes
 * a failure into it unless `runDump` itself catches the error, and a killed
 * process (OOM, SIGKILL, a crashed container) never reaches that `catch`. The
 * page then shows «Обработка…» with a 5-second poll and no end.
 *
 * An hour is well past a normal dump: the queue is serial and retention keeps
 * plenty of room, so the only run this can misjudge is one waiting behind a
 * restore — and a successful run clears the mark again (see `runDump`).
 */
const STUCK_BACKUP_AFTER_MS = 60 * 60_000;

/**
 * How long an unreferenced file may sit in the backup directory before it is
 * reaped. An upload that landed on disk (multer writes the whole archive before
 * the handler runs) is briefly record-less by design, and so is a `.tmp` file a
 * running dump will rename; the grace period keeps both out of the reaper.
 */
const ORPHAN_FILE_GRACE_MS = 60 * 60_000;

/**
 * Files this module can create. A `readdir` sweep must not touch what it did
 * not write — most importantly `pre-migration.sql.gz`, which the container
 * entrypoint leaves in the same directory and which has no `BackupRecord` on
 * purpose.
 */
const OWN_BACKUP_FILE_PATTERN =
  /^(?:rezeis-(?:db|full|assets)-.+\.(?:sql\.gz|tar\.gz)|uploaded-db-.+\.sql\.gz)(?:\.provenance)?$/u;

/**
 * Mode every backup file is left at.
 *
 * A dump is the whole database in one file — customers, transactions, admin
 * password hashes, the SMTP password. `createWriteStream` used the default
 * 0666 & ~umask, i.e. 0644: world-readable to anything else sharing the
 * `rezeis-data` volume. The API and the worker run as the SAME uid (1001,
 * `rezeis` — `docker-entrypoint.sh` drops to it with `su-exec` for both
 * services), so 0600 costs the worker nothing: it is the owner.
 */
const BACKUP_FILE_MODE = 0o600;

/** Cloud Bot API upload cap; raised via BACKUP_MAX_DELIVERY_BYTES for a Local Bot API Server. */
const DEFAULT_MAX_DELIVERY_BYTES = 50 * 1024 * 1024;
const HARD_MAX_DELIVERY_BYTES = 2 * 1024 * 1024 * 1024;

function resolveMaxDeliveryBytes(): number {
  const raw = Number.parseInt(process.env.BACKUP_MAX_DELIVERY_BYTES ?? '', 10);
  if (Number.isFinite(raw) && raw > 0) {
    return Math.min(raw, HARD_MAX_DELIVERY_BYTES);
  }
  return DEFAULT_MAX_DELIVERY_BYTES;
}

// ── DTOs ────────────────────────────────────────────────────────────────────

interface BackupListInput {
  readonly limit?: number;
  readonly offset?: number;
}

interface BackupListResult {
  readonly items: readonly BackupRecordDto[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
}

export interface BackupRecordDto {
  readonly id: string;
  readonly filename: string;
  readonly scope: BackupScope;
  readonly sizeBytes: string;
  readonly checksum: string | null;
  readonly deliveryChannel: string | null;
  readonly deliveryRecipient: string | null;
  readonly deliveredAt: string | null;
  readonly errorMessage: string | null;
  readonly createdAt: string;
}

/**
 * What the backup page's cards used to compute from the first 50 rows it had
 * loaded: how many are ready, how many failed, when the last good one was
 * taken and how much room the whole directory takes. Those numbers were wrong
 * exactly when it mattered — an installation with a thousand records showed
 * the totals of fifty, and the newest successful dump was not distinguished
 * from the newest (failed) one.
 */
export interface BackupStatsView {
  readonly total: number;
  readonly ready: number;
  readonly failed: number;
  readonly processing: number;
  /** Newest record with no error and a non-zero file. */
  readonly lastSuccessful: BackupRecordDto | null;
  /** Sum of the sizes recorded in the database (the main archive of each record). */
  readonly totalRecordedBytes: number;
  /** Everything actually on disk in the backup directory, companions included. */
  readonly directoryBytes: number;
  /** The volume the directory lives on; `null` when it cannot be read. */
  readonly disk: DiskSpaceSnapshot | null;
}

/** One BullMQ job's state, as the restore progress screen reads it. */
export interface BackupJobStatusView {
  readonly id: string;
  readonly name: string;
  readonly state: string;
  /** `{ stage, percent }` for backups and restores; `null` before the first write. */
  readonly progress: unknown;
  readonly failedReason: string | null;
  readonly attemptsMade: number;
  readonly timestamp: number | null;
  readonly processedOn: number | null;
  readonly finishedOn: number | null;
  readonly filename: string | null;
  readonly recordId: string | null;
  readonly scope: string | null;
}

/** What one storage reconciliation repaired. */
export interface BackupReconcileResult {
  readonly stuckMarked: number;
  readonly orphansRemoved: number;
}

interface CreateBackupInput {
  readonly scope: BackupScope;
  readonly initiatedBy: string | null;
}

/** Caller's decision about an archive this deployment cannot prove it produced. */
export interface RestoreOptions {
  /**
   * The operator has said, explicitly, that they know this archive is not
   * verifiably ours and want it restored anyway (server migration, or a dump
   * predating provenance stamping). Never defaulted to `true` anywhere, and
   * never read from anything but a request the controller has already checked
   * `admins:edit` on.
   */
  readonly allowForeignArchive?: boolean;
}

export interface RestoreEnqueueResult {
  readonly jobId: string;
  /** What the admission check concluded, for the audit row and the response. */
  readonly provenance: ArchiveProvenance;
}

/** An uploaded assets archive: adopted under a `.tar.gz` name before enqueueing. */
export interface AssetsUploadRestoreResult extends RestoreEnqueueResult {
  /** The name the upload was adopted under in the backup directory. */
  readonly filename: string;
}

/** Operator-managed backup settings (persisted in `Settings.systemNotifications.backup`). */
export interface BackupSettingsView {
  readonly autoEnabled: boolean;
  readonly intervalHours: number;
  readonly maxKeep: number;
  readonly telegram: {
    readonly enabled: boolean;
    readonly chatId: string | null;
    readonly topicId: number | null;
  };
  /** Whether an admin bot token is configured (encrypted) or available via env.
   *  Telegram delivery of the backup FILE only works when this is true. */
  readonly botTokenConfigured: boolean;
}

/** What one `backup.deliver-telegram` attempt achieved, and whether to try again. */
export interface BackupDeliveryOutcome {
  /**
   * True only on proof of delivery — a Telegram message id via the relay, or a
   * 2xx from the Bot API on the direct path. Same standard as before.
   */
  readonly delivered: boolean;
  /**
   * Whether another BullMQ attempt could plausibly change `delivered`. The
   * processor throws on `true` (the only thing that makes BullMQ retry) and
   * returns on `false`.
   */
  readonly retryable: boolean;
  /** Names the outcome for the log line and the retry error; `null` on success. */
  readonly reason: string | null;
}

/**
 * Terminal outcomes that raise their own operator event on the way out, and
 * must therefore NOT get the card of last resort as well — two cards about one
 * archive is the split-message problem this whole change is undoing.
 *
 *   - `too_large_for_telegram` warns with the size, which is the actionable
 *     part and belongs in that message rather than a generic one;
 *   - `telegram_relay_failed` goes through `recordRelayNotDelivered`, whose
 *     alert carries the relay status, the HTTP code and the detail.
 *
 * Everything else — a missing file, an unconfigured chat, an absent crypt key,
 * a refusal from the Bot API on the direct path — returned in silence.
 */
/**
 * The one spelling of the too-large outcome, shared by the `return` that
 * produces it and the set that excludes it from a second card. They used to be
 * two literals 790 lines apart with nothing tying them together: rename one and
 * the operator silently gets two cards about one archive — exactly the split
 * message this work was undoing.
 */
const TOO_LARGE_REASON = 'too_large_for_telegram';

const REASONS_THAT_ALREADY_REPORTED: ReadonlySet<string> = new Set([TOO_LARGE_REASON]);

/**
 * Every relay outcome, whatever its status. The reason is built as
 * `telegram_relay_${outcome.status}` — `unconfirmed`, `rejected`, `failed` and
 * whatever the relay learns to say next — and each one has already gone
 * through `recordRelayNotDelivered`, which writes the record AND raises the
 * alert with the relay status, the HTTP code and the detail. A prefix rather
 * than a list, so a new status does not silently start double-reporting.
 */
const RELAY_REASON_PREFIX = 'telegram_relay_';

function alreadyReported(reason: string | null): boolean {
  const value = reason ?? '';
  return REASONS_THAT_ALREADY_REPORTED.has(value) || value.startsWith(RELAY_REASON_PREFIX);
}

/** A failure no further attempt can help with. */
function terminalDelivery(reason: string): BackupDeliveryOutcome {
  return { delivered: false, retryable: false, reason };
}

export interface UpdateBackupSettingsInput {
  readonly autoEnabled?: boolean;
  readonly intervalHours?: number;
  readonly maxKeep?: number;
  readonly telegram?: {
    readonly enabled?: boolean;
    readonly chatId?: string | null;
    readonly topicId?: number | string | null;
  };
}

// ── Service ─────────────────────────────────────────────────────────────────

/**
 * Backup service — pg_dump/restore via BullMQ with Telegram delivery.
 *
 * Lifecycle:
 *   1. `createBackup()` → creates DB record + enqueues BullMQ job
 *   2. Processor calls `runDump()` → pg_dump → gzip → checksum → retention
 *   3. If Telegram delivery configured → `deliverToTelegram()` sends file
 *   4. `restoreBackup()` → enqueues restore job → `runRestore()` → pg_restore
 *
 * All heavy operations run in BullMQ jobs (survive container restarts).
 */
@Injectable()
export class BackupService implements OnModuleInit {
  private readonly logger = new Logger(BackupService.name);

  public constructor(
    @Inject(databaseConfig.KEY)
    private readonly databaseConfiguration: ConfigType<typeof databaseConfig>,
    private readonly prismaService: PrismaService,
    private readonly systemEventsService: SystemEventsService,
    private readonly settingsService: SettingsService,
    @InjectQueue(BACKUP_QUEUE)
    private readonly backupQueue: Queue,
    @Optional()
    private readonly botNotifier?: BotNotifierClient,
  ) {}

  // ── Lifecycle ──────────────────────────────────────────────────────────

  public async onModuleInit(): Promise<void> {
    try {
      await fsp.mkdir(this.getBackupLocation(), { recursive: true });
    } catch (err) {
      this.logger.warn(`Could not ensure backup directory: ${(err as Error).message}`);
    }
  }

  // ── Public read API ────────────────────────────────────────────────────

  public async list(input: BackupListInput = {}): Promise<BackupListResult> {
    const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
    const offset = Math.max(input.offset ?? 0, 0);
    const [rows, total] = await Promise.all([
      this.prismaService.backupRecord.findMany({
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit,
        skip: offset,
      }),
      this.prismaService.backupRecord.count(),
    ]);
    return { items: rows.map(toDto), total, limit, offset };
  }

  /**
   * The numbers the backup page's cards show — computed over the WHOLE table,
   * not over the page of records the list happened to load.
   *
   * `lastBackup` used to be the newest row of any kind, which after one failed
   * run reads as "last backup: a few minutes ago" while the newest restorable
   * copy is days old. The stale watch already made that distinction
   * (`errorMessage: null, sizeBytes: { gt: 0 }`); this endpoint now agrees with
   * it, and adds the directory's real footprint plus the volume it sits on.
   */
  public async getStats(): Promise<BackupStatsView> {
    const [total, ready, failed, lastSuccessful, aggregate] = await Promise.all([
      this.prismaService.backupRecord.count(),
      this.prismaService.backupRecord.count({
        where: { errorMessage: null, sizeBytes: { gt: 0n } },
      }),
      this.prismaService.backupRecord.count({ where: { errorMessage: { not: null } } }),
      this.prismaService.backupRecord.findFirst({
        where: { errorMessage: null, sizeBytes: { gt: 0n } },
        orderBy: { createdAt: 'desc' },
      }),
      this.prismaService.backupRecord.aggregate({ _sum: { sizeBytes: true } }),
    ]);
    const directoryBytes = await this.readBackupDirectoryBytes();
    const disk = await readDiskSpace(this.getBackupLocation());
    return {
      total,
      ready,
      failed,
      processing: Math.max(total - ready - failed, 0),
      lastSuccessful: lastSuccessful ? toDto(lastSuccessful) : null,
      totalRecordedBytes: Number(aggregate._sum.sizeBytes ?? 0n),
      directoryBytes,
      disk,
    };
  }

  /**
   * Send an archive that is already on disk to Telegram again.
   *
   * `enqueueDeliverTelegram` had exactly one caller — the processor, right after
   * a dump — so a delivery that failed for a reason the operator has since
   * fixed (a wrong chat id, a token added after the fact) could never be
   * retried: the only way was to take another backup and wait.
   *
   * Refusals are explicit per precondition, because "nothing happened" after
   * pressing a button is indistinguishable from a delivery in flight.
   */
  public async redeliverTelegram(
    recordId: string,
  ): Promise<{ readonly jobId: string; readonly filename: string }> {
    const record = await this.prismaService.backupRecord.findUnique({
      where: { id: recordId },
      select: { id: true, filename: true, sizeBytes: true, errorMessage: true },
    });
    if (record === null) throw new NotFoundException('Backup not found');
    if (record.errorMessage !== null) {
      throw new BadRequestException(
        'This backup has no archive to deliver: the run failed and no file was written.',
      );
    }
    if (record.sizeBytes <= 0n) {
      throw new BadRequestException('The archive is still being written — try again when it is ready.');
    }
    const fullPath = path.resolve(this.getBackupLocation(), record.filename);
    try {
      await fsp.access(fullPath);
    } catch {
      throw new BadRequestException(
        'The archive file is missing from the backup directory — it may have been deleted outside the panel.',
      );
    }
    const telegram = await this.loadTelegramConfig();
    if (!telegram.enabled) {
      throw new BadRequestException(
        'Telegram delivery is switched off in the backup settings.',
      );
    }
    if (telegram.botToken === null || telegram.chatId === null) {
      throw new BadRequestException(
        'Telegram delivery is not configured: a bot token and a chat id are both required.',
      );
    }
    const jobId = await this.enqueueDeliverTelegram(record.id, record.filename);
    this.logger.log(`Backup Telegram delivery re-enqueued: ${record.filename} (job ${jobId})`);
    return { jobId, filename: record.filename };
  }

  /**
   * The state of one backup/restore/delivery job.
   *
   * Restores have always been asynchronous and the endpoint that started one
   * answered `{ jobId, message: 'Restore job enqueued' }` with nothing that
   * could read the job back: the operator learned the outcome from Telegram or
   * a system event, and the page could not tell a running restore from a
   * finished one. `backup.restore` writes `{ stage, percent }` progress and
   * `backup.create` does the same, so this is a read over data that was
   * already being produced.
   */
  public async getJobStatus(jobId: string): Promise<BackupJobStatusView> {
    const job = await this.backupQueue.getJob(jobId);
    if (job === null || job === undefined) {
      throw new NotFoundException('Backup job not found (it may have been cleaned up already).');
    }
    const data = (job.data ?? {}) as Partial<BackupCreateJobData & BackupRestoreJobData>;
    return {
      id: String(job.id),
      name: job.name,
      state: await job.getState(),
      progress: job.progress ?? null,
      failedReason: job.failedReason ?? null,
      attemptsMade: job.attemptsMade,
      timestamp: job.timestamp ?? null,
      processedOn: job.processedOn ?? null,
      finishedOn: job.finishedOn ?? null,
      filename: data.filename ?? null,
      recordId: data.recordId ?? null,
      scope: data.scope ?? null,
    };
  }

  /**
   * Repair the two states the module could not previously reach: a record whose
   * job died (stuck at «Обработка…» for ever) and a file on disk that no record
   * names (permanent, invisible, never inside retention).
   *
   * Run hourly from the worker, and on demand from the admin API. Refusals are
   * per item: one unreadable entry must not abort the sweep.
   */
  public async reconcileBackupStorage(): Promise<BackupReconcileResult> {
    const stuckMarked = await this.markStuckRecords();
    const orphansRemoved = await this.removeOrphanFiles();
    if (stuckMarked > 0 || orphansRemoved > 0) {
      this.systemEventsService.warn(
        EVENT_TYPES.SYSTEM_BACKUP_RECONCILED,
        'SYSTEM',
        `Backup storage reconciled: ${stuckMarked} stuck record(s), ${orphansRemoved} orphaned file(s)`,
        {
          stuckMarked,
          orphansRemoved,
          reason: 'backup_storage_reconciled',
          note:
            (stuckMarked > 0
              ? `Записей, зависших в состоянии «Обработка» дольше часа, помечено ошибкой: ${stuckMarked}. `
              : '') +
            (orphansRemoved > 0
              ? `Файлов в каталоге бэкапов, на которые не ссылается ни одна запись, удалено: ${orphansRemoved}. `
              : '') +
            'Подробности — на странице «Бэкапы».',
        },
      );
    }
    return { stuckMarked, orphansRemoved };
  }

  /** Mark records whose job never wrote anything. Returns how many were marked. */
  private async markStuckRecords(): Promise<number> {
    const cutoff = new Date(Date.now() - STUCK_BACKUP_AFTER_MS);
    const stuck = await this.prismaService.backupRecord.findMany({
      where: {
        sizeBytes: 0n,
        errorMessage: null,
        deliveredAt: null,
        createdAt: { lt: cutoff },
      },
      select: { id: true, filename: true },
    });
    let marked = 0;
    for (const record of stuck) {
      try {
        await this.prismaService.backupRecord.update({
          where: { id: record.id },
          data: {
            errorMessage:
              'The backup job stopped before writing the archive (the process was killed or restarted). ' +
              'Nothing was saved; run the backup again.',
          },
        });
        marked += 1;
        this.logger.warn(`Stuck backup record marked as failed: ${record.filename}`);
      } catch (err) {
        this.logger.warn(
          `Could not mark stuck backup record ${record.id}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
    return marked;
  }

  /**
   * Delete archives in the backup directory that no `BackupRecord` names.
   *
   * Only names this module produces are candidates (`OWN_BACKUP_FILE_PATTERN`),
   * so `pre-migration.sql.gz` — deliberately record-less, written by the
   * container entrypoint before migrations — is never touched. A file younger
   * than {@link ORPHAN_FILE_GRACE_MS} is left alone: multer writes an upload
   * completely before the handler adopts it, and a dump that is being written
   * has a record already.
   */
  private async removeOrphanFiles(): Promise<number> {
    const dir = this.getBackupLocation();
    let entries: string[];
    try {
      entries = await fsp.readdir(dir);
    } catch {
      return 0;
    }
    const records = await this.prismaService.backupRecord.findMany({
      select: { filename: true },
    });
    const known = new Set<string>();
    for (const record of records) {
      known.add(record.filename);
      const companion = assetsCompanionFilename(record.filename);
      if (companion !== record.filename) {
        known.add(companion);
        known.add(provenanceSidecarName(companion));
      }
      if (isAssetsArchiveFilename(record.filename)) {
        known.add(provenanceSidecarName(record.filename));
      }
    }
    let removed = 0;
    for (const name of entries) {
      if (!OWN_BACKUP_FILE_PATTERN.test(name)) continue;
      if (known.has(name)) continue;
      const fullPath = path.resolve(dir, name);
      try {
        const stat = await fsp.stat(fullPath);
        if (!stat.isFile()) continue;
        if (Date.now() - stat.mtimeMs < ORPHAN_FILE_GRACE_MS) continue;
        await fsp.unlink(fullPath);
        removed += 1;
        this.logger.warn(`Orphaned backup file removed: ${name} (no BackupRecord references it)`);
      } catch (err) {
        this.logger.warn(
          `Could not remove orphaned backup file ${name}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
    return removed;
  }

  /**
   * Bytes occupied by the backups themselves.
   *
   * Only names this module produces are counted: the directory also holds
   * `pre-migration.sql.gz` (written by the entrypoint, record-less by design)
   * and whatever an operator dropped there by hand, and neither is what the
   * "occupied by backups" card claims to measure.
   */
  private async readBackupDirectoryBytes(): Promise<number> {
    const dir = this.getBackupLocation();
    try {
      const entries = await fsp.readdir(dir);
      let sum = 0;
      for (const name of entries) {
        if (!OWN_BACKUP_FILE_PATTERN.test(name)) continue;
        try {
          const stat = await fsp.stat(path.resolve(dir, name));
          if (stat.isFile()) sum += stat.size;
        } catch {
          // A file that vanished or cannot be read is not part of the footprint.
        }
      }
      return sum;
    } catch {
      return 0;
    }
  }

  // ── Settings (persisted in Settings.systemNotifications.backup) ──────────

  /** Read the operator backup settings, merged with env/defaults. */
  public async getSettings(): Promise<BackupSettingsView> {
    const cfg = await this.readBackupConfig();
    const token = await this.resolveBotToken();
    return {
      autoEnabled: cfg.autoEnabled,
      intervalHours: cfg.intervalHours,
      maxKeep: cfg.maxKeep,
      telegram: { enabled: cfg.telegram.enabled, chatId: cfg.telegram.chatId, topicId: cfg.telegram.topicId },
      botTokenConfigured: token !== null,
    };
  }

  /**
   * Persist a partial backup-settings patch into `systemNotifications.backup`.
   *
   * `{ ...sys, backup }` writes the WHOLE column back, and `sys` used to be
   * read outside any transaction, so a save racing another writer of the
   * column (the bot token, the SMTP password, VAPID keys) restored that key's
   * previous value. It is read under the row lock now.
   */
  public async updateSettings(patch: UpdateBackupSettingsInput): Promise<BackupSettingsView> {
    await mutateExistingSettingsRow(
      this.prismaService,
      async ({ row: settings, write }) => {
        const sys =
          typeof settings.systemNotifications === 'object' && settings.systemNotifications !== null
            ? (settings.systemNotifications as Record<string, unknown>)
            : {};
        const current = this.normalizeBackupConfig(sys.backup);

        const nextTelegram = {
          enabled: patch.telegram?.enabled ?? current.telegram.enabled,
          chatId:
            patch.telegram?.chatId !== undefined
              ? normalizeNullableString(patch.telegram.chatId)
              : current.telegram.chatId,
          topicId:
            patch.telegram?.topicId !== undefined
              ? normalizeNullableTopicId(patch.telegram.topicId)
              : current.telegram.topicId,
        };
        const next = {
          autoEnabled: patch.autoEnabled ?? current.autoEnabled,
          intervalHours: clampInt(patch.intervalHours ?? current.intervalHours, 1, 168),
          maxKeep: clampInt(patch.maxKeep ?? current.maxKeep, 1, 100),
          telegram: nextTelegram,
        };

        await write({ systemNotifications: { ...sys, backup: next } as never });
      },
      () => {
        throw new BadRequestException('Settings row not initialised');
      },
    );
    return this.getSettings();
  }

  public async resolveDownloadStream(filename: string): Promise<{
    readonly stream: ReadStream;
    readonly mimeType: string;
    readonly filename: string;
  }> {
    if (!isSafeFilename(filename)) {
      throw new BadRequestException('Invalid backup filename');
    }
    const fullPath = path.resolve(this.getBackupLocation(), filename);
    if (!fullPath.startsWith(path.resolve(this.getBackupLocation()) + path.sep)) {
      throw new BadRequestException('Refusing to read outside backup directory');
    }
    try {
      await fsp.access(fullPath);
    } catch {
      throw new NotFoundException('Backup file not found');
    }
    return {
      stream: createReadStream(fullPath),
      mimeType: filename.endsWith('.gz') ? 'application/gzip' : 'application/octet-stream',
      filename,
    };
  }

  // ── Public write API (enqueue jobs) ────────────────────────────────────

  public async createBackup(input: CreateBackupInput): Promise<BackupRecordDto> {
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    // ASSETS is a `tar.gz` of the upload volume and has no SQL in it; DB and
    // FULL stay `.sql.gz` because that is what `psql` consumes. FULL additionally
    // writes a companion `…assets.tar.gz` next to the dump (see `runDump`).
    const filename =
      input.scope === BackupScope.ASSETS
        ? `rezeis-assets-${ts}.tar.gz`
        : `rezeis-${input.scope.toLowerCase()}-${ts}.sql.gz`;
    const record = await this.prismaService.backupRecord.create({
      data: {
        filename,
        scope: input.scope,
        sizeBytes: 0n,
        checksum: null,
        deliveryChannel: 'local',
        deliveryRecipient: null,
      },
    });

    // Enqueue the actual dump job (survives container restarts)
    await this.backupQueue.add(
      BACKUP_JOBS.CREATE,
      {
        recordId: record.id,
        filename,
        scope: input.scope,
        initiatedBy: input.initiatedBy,
      } satisfies BackupCreateJobData,
      {
        attempts: 2,
        backoff: { type: 'exponential', delay: 30_000 },
        removeOnComplete: { age: 86_400 },
        removeOnFail: { age: 604_800 },
      },
    );

    return toDto(record);
  }

  public async restoreBackup(
    filename: string,
    initiatedBy: string | null,
    options: RestoreOptions = {},
  ): Promise<RestoreEnqueueResult> {
    if (!isSafeFilename(filename)) {
      throw new BadRequestException('Invalid backup filename');
    }
    const fullPath = path.resolve(this.getBackupLocation(), filename);
    try {
      await fsp.access(fullPath);
    } catch {
      throw new NotFoundException('Backup file not found');
    }

    const allowForeignArchive = options.allowForeignArchive === true;
    const provenance = await this.admitArchiveForRestore(fullPath, allowForeignArchive);

    const job = await this.backupQueue.add(
      BACKUP_JOBS.RESTORE,
      { filename, initiatedBy, allowForeignArchive } satisfies BackupRestoreJobData,
      {
        attempts: 1, // restore should not auto-retry
        removeOnComplete: { age: 86_400 },
        removeOnFail: { age: 604_800 },
      },
    );

    return { jobId: job.id ?? filename, provenance };
  }

  /**
   * Decide whether an archive may be fed to `psql` at all.
   *
   * The control sits HERE, at admission, and not inside the restore pipeline,
   * because the pipeline has no seam: `psql --single-transaction` reads a
   * single stdin stream and the only way to vet it statement-by-statement
   * would be to parse a PostgreSQL dump — a parser whose bugs would each be a
   * silent bypass. Admission has to answer one question instead, about the
   * file as a whole, and it can answer it in a second.
   *
   * A provably-native archive restores on `backups:run` alone; that is the
   * disaster-recovery path and it is unchanged. Anything else — another
   * deployment's archive (server migration), an archive taken before stamping
   * existed, or a file somebody assembled — needs the caller to have said so
   * explicitly, and the CALLER is where that costs something: the controller
   * only accepts the acknowledgement from an admin who also holds
   * `admins:edit`, because that is exactly the power a foreign restore hands
   * out. See `AdminBackupController.restoreUpload`.
   */
  private async admitArchiveForRestore(
    fullPath: string,
    allowForeignArchive: boolean,
  ): Promise<ArchiveProvenance> {
    const provenance = await readArchiveProvenance(fullPath, process.env.REZEIS_CRYPT_KEY ?? '');
    if (provenance.status === 'native') return provenance;
    if (allowForeignArchive) {
      this.logger.warn(
        `Restoring an archive this deployment cannot verify (${provenance.reason}) — acknowledged by the operator`,
      );
      return provenance;
    }
    throw new BadRequestException(
      `Refusing to restore an archive this deployment cannot verify: ${describeForeignReason(provenance.reason)}. `
        + 'Restoring it runs whatever SQL it contains as the database owner, which can replace admin_users, '
        + 'roles, permissions and the IP allowlist. If this archive really is yours — a server migration, or a '
        + 'dump taken before provenance stamping existed — re-send the request with '
        + '"acknowledgeForeignArchive": true. That path additionally requires the admins:edit permission.',
    );
  }

  /** Read-only provenance check, for a UI that wants to warn before asking. */
  public async inspectArchiveProvenance(filename: string): Promise<ArchiveProvenance> {
    if (!isSafeFilename(filename)) {
      throw new BadRequestException('Invalid backup filename');
    }
    const fullPath = path.resolve(this.getBackupLocation(), filename);
    if (isAssetsArchiveFilename(filename)) {
      return readSidecarProvenance(
        provenanceSidecarPath(fullPath),
        fullPath,
        process.env.REZEIS_CRYPT_KEY ?? '',
      );
    }
    return readArchiveProvenance(fullPath, process.env.REZEIS_CRYPT_KEY ?? '');
  }

  /**
   * Restore from an UPLOADED backup file (disaster recovery / server
   * migration). Unlike {@link restoreBackup}, which restores a file already
   * present on the server, this accepts a `.sql.gz` the operator downloaded
   * earlier (from this panel or its Telegram delivery) and:
   *   1. validates it is a gzip dump (the restore pipeline pipes through gunzip),
   *   2. records it as a BackupRecord so it shows in the list and can be
   *      re-restored / deleted later,
   *   3. enqueues the same async restore job as a server-side restore.
   *
   * The file is expected to already be on disk under the backup directory
   * (multer disk storage), identified by `filename`.
   */
  public async restoreFromUpload(
    file: { readonly filename?: string; readonly path?: string; readonly size?: number },
    initiatedBy: string | null,
    options: RestoreOptions = {},
  ): Promise<RestoreEnqueueResult> {
    const filename = file.filename;
    if (!filename || !isSafeFilename(filename)) {
      await this.safeUnlink(file.path);
      throw new BadRequestException('Invalid uploaded backup filename');
    }
    const fullPath = path.resolve(this.getBackupLocation(), filename);
    // Guard against path traversal escaping the backup directory.
    if (!fullPath.startsWith(path.resolve(this.getBackupLocation()) + path.sep)) {
      await this.safeUnlink(fullPath);
      throw new BadRequestException('Refusing to write outside backup directory');
    }
    try {
      await fsp.access(fullPath);
    } catch {
      throw new BadRequestException('Uploaded file was not stored');
    }

    // The restore pipeline pipes the file through gunzip, so the upload MUST be
    // a gzip-compressed dump (.sql.gz) — exactly what this panel produces and
    // delivers. Reject anything else up front with a clear error.
    if (!(await firstBytesAreGzip(fullPath))) {
      await this.safeUnlink(fullPath);
      throw new BadRequestException('Uploaded file is not a gzip (.sql.gz) backup');
    }

    // A dump is world-readable at 0644 under the default umask, on a volume the
    // worker shares. Same uid on both services, so 0600 loses nothing.
    await fsp.chmod(fullPath, BACKUP_FILE_MODE).catch((err: unknown): void => {
      this.logger.warn(
        `Could not tighten permissions on ${filename}: ${err instanceof Error ? err.message : String(err)}`,
      );
    });

    // Provenance BEFORE the record is written: an archive that is refused must
    // not leave a BackupRecord behind, or it would be restorable later through
    // `restore/:filename` — a path that would then see a file "this panel
    // knows about" and never learn where it came from.
    const allowForeignArchive = options.allowForeignArchive === true;
    let provenance: ArchiveProvenance;
    try {
      provenance = await this.admitArchiveForRestore(fullPath, allowForeignArchive);
    } catch (err) {
      await this.safeUnlink(fullPath);
      throw err;
    }

    // ── The upload is an ORPHAN until this block returns ─────────────────
    //
    // `admitArchiveForRestore` above unlinks when it refuses, and the queue
    // call below must NOT unlink when it fails. Everything in between was the
    // gap: the archive is on disk, admitted, and still nameless. Nothing in
    // the system points at it — `GET /admin/backup` lists
    // `backupRecord.findMany`, `DELETE /admin/backup/:id` needs a record id,
    // and `applyRetention` iterates those same rows — and there is no
    // `readdir` anywhere in this module, so a throw here left up to 2 GiB that
    // no operator could see or remove short of logging into the host.
    //
    // Three things can throw in that gap and none is far-fetched: `fsp.stat`
    // (the file removed under us between admission and here), `sha256OfFile`
    // (a full read of up to 2 GiB — much the longest window of the three, and
    // the one that fails on EIO or a descriptor limit) and `create` itself
    // (database unreachable, pool exhausted, statement timeout). `BigInt` on a
    // `stat.size` cannot realistically throw but is inside the block anyway.
    //
    // The block ENDS at a successful `create`, deliberately. That row is the
    // only durable thing that names the file: once it exists the archive is
    // listed, deletable and inside retention, so it is no longer an orphan and
    // unlinking it would be the worse bug. `backupQueue.add` below fails with
    // Redis down, and cleaning up there would destroy a disaster-recovery
    // upload the operator can otherwise simply restore again — leaving a
    // BackupRecord pointing at nothing.
    try {
      const stat = await fsp.stat(fullPath);
      const checksum = await sha256OfFile(fullPath);
      await this.prismaService.backupRecord.create({
        data: {
          filename,
          scope: BackupScope.DB,
          sizeBytes: BigInt(stat.size),
          checksum,
          deliveryChannel: 'uploaded',
          deliveryRecipient: initiatedBy,
          deliveredAt: new Date(),
        },
      });
    } catch (err) {
      await this.safeUnlink(fullPath);
      throw err;
    }

    // Retention had exactly one caller — the tail of a successful `runDump` —
    // so uploads accumulated forever: N uploads of up to 1 GiB each, never
    // pruned, on the same volume the next dump needs space on. Housekeeping
    // must not be able to block a disaster-recovery restore, hence the catch.
    await this.applyRetention().catch((err: unknown): void => {
      this.logger.warn(
        `Retention after upload failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    });

    const job = await this.backupQueue.add(
      BACKUP_JOBS.RESTORE,
      { filename, initiatedBy, allowForeignArchive } satisfies BackupRestoreJobData,
      {
        attempts: 1, // restore must not auto-retry
        removeOnComplete: { age: 86_400 },
        removeOnFail: { age: 604_800 },
      },
    );
    return { jobId: job.id ?? filename, provenance };
  }

  private async safeUnlink(target: string | undefined): Promise<void> {
    if (!target) return;
    await fsp.unlink(target).catch((): void => undefined);
  }

  public async deleteBackup(id: string): Promise<void> {
    const record = await this.prismaService.backupRecord.findUnique({
      where: { id },
      select: { filename: true },
    });
    if (!record) throw new NotFoundException('Backup not found');
    await this.removeArchiveArtifacts(record.filename);
    await this.prismaService.backupRecord.delete({ where: { id } });
  }

  /**
   * Remove every file a record owns: the archive, the companion of a FULL dump
   * and the assets provenance sidecar.
   *
   * A record used to reap exactly one path, so retention and the delete button
   * both left a FULL dump's `…assets.tar.gz` and every `.provenance` sidecar
   * behind — files no row names and no `readdir` ever reclaims.
   */
  private async removeArchiveArtifacts(filename: string): Promise<void> {
    const dir = this.getBackupLocation();
    const fullPath = path.resolve(dir, filename);
    try {
      await fsp.unlink(fullPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.logger.warn(`Backup file removal failed: ${(err as Error).message}`);
      }
    }
    const companion = assetsCompanionFilename(filename);
    if (companion !== filename) {
      const companionPath = path.resolve(dir, companion);
      await fsp.unlink(companionPath).catch((): void => undefined);
      await fsp.unlink(provenanceSidecarPath(companionPath)).catch((): void => undefined);
    }
    if (isAssetsArchiveFilename(filename)) {
      await fsp.unlink(provenanceSidecarPath(fullPath)).catch((): void => undefined);
    }
  }

  /**
   * Queue one Telegram delivery of an archive already on disk.
   *
   * Returns the job id so the admin route can show the operator what it just
   * enqueued — the processor's call ignores it, as it always did.
   */
  public async enqueueDeliverTelegram(recordId: string, filename: string): Promise<string> {
    const job = await this.backupQueue.add(
      BACKUP_JOBS.DELIVER_TELEGRAM,
      { recordId, filename } satisfies BackupDeliverTelegramJobData,
      {
        attempts: 3,
        backoff: { type: 'exponential', delay: 10_000 },
        removeOnComplete: { age: 86_400 },
        removeOnFail: { age: 604_800 },
      },
    );
    return job.id ?? '';
  }

  // ── Cron ───────────────────────────────────────────────────────────────

  /** Last time the staleness card was raised; the watch runs hourly. */
  private lastStaleAlertAt: number | null = null;

  /** How rarely the staleness card may repeat while the condition holds. */
  private static readonly STALE_ALERT_COOLDOWN_MS = 12 * 3_600_000;

  /** Last time the low-disk card was raised; the watch runs hourly. */
  private lastDiskAlertAt: number | null = null;

  /** How rarely the low-disk card may repeat while the condition holds. */
  private static readonly DISK_ALERT_COOLDOWN_MS = 12 * 3_600_000;

  /**
   * «Бэкап устарел» — the one check nothing performed.
   *
   * `runScheduled` above is the only producer of automatic dumps, and it runs
   * in the worker process. If that process is down (a crash loop, a stopped
   * container, a wrong `RUID_PROCESS_ROLE`) no dump happens and NOTHING is
   * said: every other backup event is emitted BY a run, so the failure mode is
   * silence, indistinguishable from a schedule that is working. This reads the
   * newest successful record instead of waiting to be told.
   *
   * Edge-triggered with a 12-hour cooldown: the condition is a state, not an
   * event, and one card per hour would train the operator to ignore it. Skipped
   * entirely when automatic backups are off — then there is no schedule to be
   * late for. A panel that has never backed up at all is not warned about here;
   * the first card would otherwise greet every fresh install.
   */
  @Cron(CronExpression.EVERY_HOUR)
  public async checkBackupFreshness(): Promise<void> {
    if (!shouldRunSchedules()) return;
    const cfg = await this.readBackupConfig();
    if (!cfg.autoEnabled) return;

    const last = await this.prismaService.backupRecord.findFirst({
      where: { errorMessage: null, sizeBytes: { gt: 0n } },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true, filename: true },
    });
    if (last === null) return;

    const ageMs = Date.now() - last.createdAt.getTime();
    // One hour of grace on top of the interval: the watcher itself ticks
    // hourly, so a backup taken exactly `intervalHours` ago may still be the
    // newest one for up to another hour without anything being wrong.
    const maxAgeMs = cfg.intervalHours * 3_600_000 + 3_600_000;
    if (ageMs <= maxAgeMs) return;
    if (
      this.lastStaleAlertAt !== null &&
      Date.now() - this.lastStaleAlertAt < BackupService.STALE_ALERT_COOLDOWN_MS
    ) {
      return;
    }
    this.lastStaleAlertAt = Date.now();

    const ageHours = Math.floor(ageMs / 3_600_000);
    this.systemEventsService.warn(
      EVENT_TYPES.SYSTEM_BACKUP_STALE,
      'SYSTEM',
      `The newest successful backup is ${ageHours} h old (interval ${cfg.intervalHours} h)`,
      {
        filename: last.filename,
        lastSuccessfulAt: last.createdAt.toISOString(),
        ageHours,
        intervalHours: cfg.intervalHours,
        reason: 'backup_stale',
        note:
          `Свежайшая удачная копия — «${last.filename}» от ${last.createdAt.toISOString()} ` +
          `(${ageHours} ч назад), а интервал — ${cfg.intervalHours} ч. ` +
          'Автобэкап не создаётся: проверьте контейнер воркера (он выполняет расписания) и ' +
          'значение RUID_PROCESS_ROLE, затем нажмите «Создать бэкап» на странице «Бэкапы».',
      },
    );
  }

  /**
   * «Место на диске бэкапов» — the volume the dumps are written to, which
   * nothing measured.
   *
   * `HealthService.checkDisk` proves only that a file can be written there, and
   * the dashboard gauge read `df -B1 /` — the container's root overlay, not the
   * `rezeis-data` volume mounted at `/app/data`. Neither says anything about a
   * backup volume filling up until a `pg_dump` or `tar` fails with ENOSPC.
   *
   * `statfs` on the backup directory answers for the right filesystem. The
   * alarm is edge-triggered with a long cooldown (the condition is a state, not
   * an event) and says what to do, because "disk low" alone is not actionable.
   */
  @Cron(CronExpression.EVERY_HOUR)
  public async checkBackupDiskSpace(): Promise<void> {
    if (!shouldRunSchedules()) return;
    const snapshot = await readDiskSpace(this.getBackupLocation());
    // Cannot tell → say nothing. A fabricated 0 % free would page the operator
    // every hour on a platform whose statfs is unavailable.
    if (snapshot === null) return;
    if (!diskSpaceIsLow(snapshot)) return;
    if (
      this.lastDiskAlertAt !== null &&
      Date.now() - this.lastDiskAlertAt < BackupService.DISK_ALERT_COOLDOWN_MS
    ) {
      return;
    }
    this.lastDiskAlertAt = Date.now();

    const thresholds = resolveDiskThresholds();
    const freePercent = Math.round((snapshot.freeBytes / snapshot.totalBytes) * 1000) / 10;
    this.systemEventsService.warn(
      EVENT_TYPES.SYSTEM_DISK_LOW,
      'SYSTEM',
      `Backup volume ${snapshot.path} has ${formatBytes(snapshot.freeBytes)} free (${freePercent} %)`,
      {
        path: snapshot.path,
        freeBytes: snapshot.freeBytes,
        totalBytes: snapshot.totalBytes,
        usedPercent: snapshot.usagePercent,
        minFreePercent: thresholds.minFreePercent,
        minFreeBytes: thresholds.minFreeBytes,
        reason: 'backup_disk_low',
        note:
          `На томе с бэкапами («${snapshot.path}») свободно ${formatBytes(snapshot.freeBytes)} из ` +
          `${formatBytes(snapshot.totalBytes)} (${freePercent} %). ` +
          'Пока места хватает, новые копии создаются; когда оно кончится, pg_dump завершится ошибкой. ' +
          'Удалите старые бэкапы на странице «Бэкапы» (или уменьшите «Хранить (шт.)» в настройках), ' +
          'либо увеличьте том rezeis-data на сервере.',
      },
    );
  }

  /**
   * Repair what nothing repaired: records left at «Обработка…» by a killed job,
   * and archives on disk that no record names. Runs hourly in the worker.
   */
  @Cron(CronExpression.EVERY_HOUR)
  public async reconcileStorageWatchdog(): Promise<void> {
    if (!shouldRunSchedules()) return;
    try {
      await this.reconcileBackupStorage();
    } catch (err) {
      this.logger.error(
        `Backup storage reconciliation failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  @Cron(CronExpression.EVERY_HOUR)
  public async runScheduled(): Promise<void> {
    if (!shouldRunSchedules()) return;
    const cfg = await this.readBackupConfig();
    if (!cfg.autoEnabled) return;
    // Honor the configured interval: only run once enough time has elapsed
    // since the most recent backup (hourly tick + elapsed check).
    const last = await this.prismaService.backupRecord.findFirst({
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    if (last !== null) {
      const elapsedMs = Date.now() - last.createdAt.getTime();
      // 1-minute grace so a slightly-early hourly tick still fires on schedule.
      if (elapsedMs < cfg.intervalHours * 3_600_000 - 60_000) return;
    }
    try {
      await this.createBackup({ scope: BackupScope.DB, initiatedBy: null });
    } catch (err) {
      this.logger.error(`Scheduled backup failed: ${(err as Error).message}`);
    }
  }

  // ── Methods called by processor ────────────────────────────────────────

  /**
   * Execute pg_dump, compress, checksum, update record, apply retention.
   * Called by BackupProcessor — NOT directly from HTTP handlers.
   */
  public async runDump(
    recordId: string,
    filename: string,
    scope: string,
    initiatedBy: string | null,
    willDeliverFile: boolean,
  ): Promise<{
    sizeBytes: number;
    checksum: string;
    assets: { readonly filename: string; readonly sizeBytes: number } | null;
  }> {
    const dir = this.getBackupLocation();
    await fsp.mkdir(dir, { recursive: true });
    const fullPath = path.join(dir, filename);

    try {
      // ASSETS has no database half at all. It exists so the uploads volume
      // can be swept on its own (before moving hosts, say); FULL writes the
      // same archive beside the dump and restores both.
      if (scope === BackupScope.ASSETS) {
        const assets = await this.writeAssetsArchiveFor(fullPath);
        const checksum = await sha256OfFile(fullPath);
        await this.prismaService.backupRecord.update({
          where: { id: recordId },
          // `errorMessage: null`: a retained retry, or a record the watchdog had
          // already given up on, must not keep saying "failed" after a
          // successful run wrote the archive.
          data: {
            sizeBytes: BigInt(assets.sizeBytes),
            checksum,
            deliveredAt: new Date(),
            errorMessage: null,
          },
        });
        this.systemEventsService.emit({
          type: EVENT_TYPES.SYSTEM_BACKUP_COMPLETED,
          category: 'SYSTEM',
          severity: 'INFO',
          message: `Assets backup completed: ${filename} (${formatBytes(assets.sizeBytes)})`,
          metadata: {
            backupId: recordId,
            filename,
            scope,
            sizeBytes: assets.sizeBytes,
            checksum,
            initiatedBy,
            kind: 'assets',
            assetsFiles: assets.files,
          },
          adminId: initiatedBy,
          skipTelegram: willDeliverFile,
        });
        await this.applyRetention();
        return { sizeBytes: assets.sizeBytes, checksum, assets: { filename, sizeBytes: assets.sizeBytes } };
      }

      await this.spawnPgDumpToFile(fullPath);
      const stamped = await this.stampProvenance(fullPath);
      const sizeBytes = (await fsp.stat(fullPath)).size;
      const checksum = await sha256OfFile(fullPath);

      // FULL = the dump above PLUS the upload volume. The assets travel in a
      // companion file rather than inside the `.sql.gz`, so the existing
      // restore path (gunzip → psql) and the provenance trailer keep working
      // untouched. A missing companion on a FULL record just means it was
      // taken before assets were included; the DB restore still runs.
      let assets: { readonly filename: string; readonly sizeBytes: number } | null = null;
      let assetsError: string | null = null;
      if (scope === BackupScope.FULL) {
        const companionName = assetsCompanionFilename(filename);
        try {
          const written = await this.writeAssetsArchiveFor(path.join(dir, companionName));
          assets = { filename: companionName, sizeBytes: written.sizeBytes };
        } catch (err) {
          // The database half is already written and verified. Throwing here
          // would delete a perfectly good dump because the uploads volume
          // could not be tarred (no tar in the image, a permission on one
          // directory) — and the operator would have NO backup instead of a
          // database-only one. Keep the dump, and say the files are missing.
          assetsError = err instanceof Error ? err.message : String(err);
          this.logger.error(`Assets companion for ${filename} failed: ${assetsError}`);
        }
      }

      await this.prismaService.backupRecord.update({
        where: { id: recordId },
        // See the ASSETS branch above: a record marked failed by a previous
        // attempt (or by the stuck-record watchdog) is cleared by a success.
        data: {
          sizeBytes: BigInt(sizeBytes),
          checksum,
          deliveredAt: new Date(),
          errorMessage: null,
        },
      });
      // `emit` rather than `info`, for the one field `info` cannot carry:
      // `adminId`. Every backup/restore completion used to land in the audit
      // log with `adminUserId: null` and `ipAddress: 'system'`, so the audit
      // page showed "system" as the actor for all of them and the admin who
      // pressed the button survived only as a metadata string.
      // The card is suppressed ONLY when the archive itself is about to be
      // uploaded, because then the archive carries the same facts as its
      // caption and the card was a second copy of them in a second topic — the
      // file in "Бэкапы", the description of that file in "Система". With
      // Telegram delivery off there is no other message, so the card goes as
      // before: a silent success is indistinguishable from a backup that never
      // ran.
      this.systemEventsService.emit({
        type: EVENT_TYPES.SYSTEM_BACKUP_COMPLETED,
        category: 'SYSTEM',
        severity: 'INFO',
        message: `Backup completed: ${filename} (${formatBytes(sizeBytes)})`,
        metadata: {
          backupId: recordId,
          filename,
          scope,
          sizeBytes,
          checksum,
          initiatedBy,
          stamped,
          ...(assets === null ? {} : { assetsFilename: assets.filename, assetsSizeBytes: assets.sizeBytes }),
          ...(assetsError === null ? {} : { assetsError }),
        },
        adminId: initiatedBy,
        skipTelegram: willDeliverFile,
      });

      if (assetsError !== null) {
        // Its own card: a FULL backup without its files is not a FULL backup,
        // and silence about it reads like the files are in the archive.
        this.systemEventsService.warn(
          EVENT_TYPES.SYSTEM_ERROR,
          'SYSTEM',
          `Backup ${filename} was written without the uploads volume: ${assetsError}`,
          {
            backupId: recordId,
            filename,
            scope,
            assetsError,
            reason: 'backup_assets_failed',
            why:
              `База сохранена в «${filename}», но файлы (картинки, вложения поддержки) в бэкап не ` +
              'попали: архив файлов собрать не удалось.',
            nextSteps:
              'Проверьте, что в контейнере есть tar и что каталог /app/data/uploads доступен на чтение, ' +
              'затем создайте бэкап «Полный» ещё раз. Для восстановления файлов подойдёт отдельный ' +
              'бэкап «Только файлы».',
          },
        );
      }

      await this.applyRetention();
      return { sizeBytes, checksum, assets };
    } catch (err) {
      const message = (err as Error).message;
      await this.prismaService.backupRecord
        .update({ where: { id: recordId }, data: { errorMessage: message } })
        .catch((): void => undefined);
      await fsp.unlink(fullPath).catch((): void => undefined);

      // No card from here. The job has two attempts, and this line used to
      // speak on each of them while `BackupProcessor.onFailed` spoke once more
      // after the last: three cards for one backup that did not happen. The
      // processor alone knows the attempt was the last, so it alone reports.
      throw err;
    }
  }

  /**
   * Append the provenance member that lets a later restore prove this file is
   * ours. Returns whether the stamp was written.
   *
   * An append of ~190 bytes, not a rewrite: `.gz` files concatenate, so the
   * stamp costs nothing on a gigabyte dump. Without `REZEIS_CRYPT_KEY` there
   * is nothing to sign with — the dump is still perfectly good, it simply
   * cannot be verified later, and restoring it will demand the explicit
   * foreign-archive acknowledgement.
   */
  private async stampProvenance(fullPath: string): Promise<boolean> {
    const cryptKey = process.env.REZEIS_CRYPT_KEY ?? '';
    if (cryptKey.length === 0) {
      this.logger.warn(
        'REZEIS_CRYPT_KEY is not set — this backup cannot be stamped, and restoring it later '
          + 'will require an explicit foreign-archive acknowledgement',
      );
      return false;
    }
    const payloadSha256 = await sha256OfFile(fullPath);
    await fsp.appendFile(fullPath, buildProvenanceTrailer(payloadSha256, cryptKey));
    return true;
  }

  /**
   * Write the assets archive and stamp it with a SIDECAR provenance file.
   *
   * A `.tar.gz` cannot take the gzip-member trailer the SQL dump uses — `tar`
   * would read the appended member as more tar data — so the same line is
   * written next to the archive instead. Without `REZEIS_CRYPT_KEY` there is
   * nothing to sign: the archive is still usable, restoring it just demands the
   * explicit acknowledgement, exactly like an unstamped dump.
   */
  private async writeAssetsArchiveFor(
    destination: string,
  ): Promise<{ readonly sizeBytes: number; readonly files: number }> {
    await writeAssetsArchive(destination);
    const files = (await listAssetsArchiveMembers(destination).catch((): string[] => []))
      .filter((member) => !member.endsWith('/')).length;
    const cryptKey = process.env.REZEIS_CRYPT_KEY ?? '';
    if (cryptKey.length === 0) {
      this.logger.warn(
        'REZEIS_CRYPT_KEY is not set — the assets archive cannot be stamped, and restoring it later '
          + 'will require an explicit foreign-archive acknowledgement',
      );
    } else {
      const payloadSha256 = await sha256OfFile(destination);
      await fsp.writeFile(
        provenanceSidecarPath(destination),
        buildProvenanceSidecar(payloadSha256, cryptKey),
        { mode: BACKUP_FILE_MODE },
      );
    }
    const stat = await fsp.stat(destination);
    return { sizeBytes: stat.size, files };
  }

  /**
   * Decide whether an assets archive may be extracted.
   *
   * Same admission shape as {@link admitArchiveForRestore}, and just as
   * deliberately at the seam rather than inside: extraction happens after this
   * answer. The sidecar is checked first, then every member is validated by
   * `inspectAssetsArchive` — a tarball can name any path it likes, and a
   * signature proves who built it, not that its members stay inside the two
   * asset directories.
   */
  private async admitAssetsArchive(
    fullPath: string,
    allowForeignArchive: boolean,
  ): Promise<ArchiveProvenance> {
    const provenance = await readSidecarProvenance(
      provenanceSidecarPath(fullPath),
      fullPath,
      process.env.REZEIS_CRYPT_KEY ?? '',
    );
    if (provenance.status === 'foreign' && !allowForeignArchive) {
      throw new BadRequestException(
        `Refusing to restore an assets archive this deployment cannot verify: ${describeForeignReason(provenance.reason)}. `
          + 'Re-send the request with "acknowledgeForeignArchive": true (requires admins:edit).',
      );
    }
    if (provenance.status === 'foreign') {
      this.logger.warn(
        `Restoring an assets archive this deployment cannot verify (${provenance.reason}) — acknowledged by the operator`,
      );
    }
    // Member validation is independent of provenance: even a stamped archive is
    // refused if it names a path outside the two asset directories.
    await inspectAssetsArchive(fullPath);
    return provenance;
  }

  /**
   * Restore the uploads volume from a `.tar.gz` produced by ASSETS or FULL.
   *
   * Returns the number of files copied. The database is untouched — an assets
   * restore has no SQL in it at all.
   */
  public async runRestoreAssets(
    filename: string,
    options: RestoreOptions = {},
  ): Promise<{ readonly files: number }> {
    if (!isSafeFilename(filename) || !isAssetsArchiveFilename(filename)) {
      throw new BadRequestException('Not an assets archive (.tar.gz)');
    }
    const fullPath = path.resolve(this.getBackupLocation(), filename);
    try {
      await fsp.access(fullPath);
    } catch {
      throw new NotFoundException('Assets archive not found for restore');
    }
    await this.admitAssetsArchive(fullPath, options.allowForeignArchive === true);
    return extractAssetsArchive(fullPath);
  }

  /**
   * Restore the companion assets archive of a FULL dump, when one exists.
   *
   * Returns `null` for a DB-only record, or a FULL record taken before assets
   * were included: a missing companion must never fail a database restore that
   * already succeeded.
   */
  public async restoreCompanionAssets(
    dumpFilename: string,
    allowForeignArchive: boolean,
  ): Promise<{ readonly files: number } | null> {
    const companion = assetsCompanionFilename(dumpFilename);
    if (companion === dumpFilename || !isSafeFilename(companion)) return null;
    const fullPath = path.resolve(this.getBackupLocation(), companion);
    try {
      await fsp.access(fullPath);
    } catch {
      return null;
    }
    return this.runRestoreAssets(companion, { allowForeignArchive });
  }

  /** Enqueue an assets-only restore (ASSETS scope, or the companion of a FULL dump). */
  public async restoreAssetsBackup(
    filename: string,
    initiatedBy: string | null,
    options: RestoreOptions = {},
  ): Promise<RestoreEnqueueResult> {
    if (!isSafeFilename(filename) || !isAssetsArchiveFilename(filename)) {
      throw new BadRequestException('Not an assets archive (.tar.gz)');
    }
    const fullPath = path.resolve(this.getBackupLocation(), filename);
    try {
      await fsp.access(fullPath);
    } catch {
      throw new NotFoundException('Assets archive not found');
    }
    const allowForeignArchive = options.allowForeignArchive === true;
    const provenance = await this.admitAssetsArchive(fullPath, allowForeignArchive);
    const job = await this.backupQueue.add(
      BACKUP_JOBS.RESTORE_ASSETS,
      { filename, initiatedBy, allowForeignArchive } satisfies BackupRestoreJobData,
      {
        attempts: 1,
        removeOnComplete: { age: 86_400 },
        removeOnFail: { age: 604_800 },
      },
    );
    return { jobId: job.id ?? filename, provenance };
  }

  /**
   * Adopt an UPLOADED assets archive and enqueue its restore.
   *
   * This is the file half of disaster recovery: the upload route only knows
   * "a gzip arrived", the DB path would feed a tarball to `psql`, and the
   * operator had no way to bring the uploads volume onto a new host at all.
   *
   * The upload is renamed to a `.tar.gz` name (the route names everything
   * `uploaded-db-*.sql.gz`), its member list is validated BEFORE a record
   * exists, and it is then listed like any other upload so retention can prune
   * it and the operator can restore it again. Provenance is `foreign` by
   * definition — we did not produce it — and the job is enqueued with the
   * acknowledgement already made by the operator's own upload: extraction is
   * bounded to the two asset directories by the member check.
   */
  public async restoreAssetsFromUpload(
    file: { readonly filename?: string; readonly path?: string; readonly size?: number },
    initiatedBy: string | null,
  ): Promise<AssetsUploadRestoreResult> {
    const source = file.path;
    if (source === undefined || source.length === 0) {
      throw new BadRequestException('Uploaded file was not stored');
    }
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `uploaded-assets-${ts}.tar.gz`;
    const fullPath = path.resolve(this.getBackupLocation(), filename);

    try {
      await fsp.rename(source, fullPath);
    } catch {
      await this.safeUnlink(source);
      throw new BadRequestException('Uploaded assets archive could not be stored');
    }

    try {
      await inspectAssetsArchive(fullPath);
    } catch (err) {
      await this.safeUnlink(fullPath);
      throw new BadRequestException(
        `Uploaded file is not a valid assets archive: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    try {
      const stat = await fsp.stat(fullPath);
      const checksum = await sha256OfFile(fullPath);
      await this.prismaService.backupRecord.create({
        data: {
          filename,
          scope: BackupScope.ASSETS,
          sizeBytes: BigInt(stat.size),
          checksum,
          deliveryChannel: 'uploaded',
          deliveryRecipient: initiatedBy,
          deliveredAt: new Date(),
        },
      });
    } catch (err) {
      await this.safeUnlink(fullPath);
      throw err;
    }

    await this.applyRetention().catch((err: unknown): void => {
      this.logger.warn(
        `Retention after assets upload failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    });

    const job = await this.backupQueue.add(
      BACKUP_JOBS.RESTORE_ASSETS,
      { filename, initiatedBy, allowForeignArchive: true } satisfies BackupRestoreJobData,
      {
        attempts: 1,
        removeOnComplete: { age: 86_400 },
        removeOnFail: { age: 604_800 },
      },
    );
    return {
      jobId: job.id ?? filename,
      filename,
      provenance: { status: 'foreign', reason: 'unstamped' },
    };
  }

  /**
   * Count database rows that point at an upload file that is not on disk.
   *
   * This is the report a restore is missing: after restoring the database alone
   * (or an archive taken before assets were included), `FaqItem.mediaUrls`,
   * `BotFlowScreen.mediaUrl` and `SupportAttachment.storedName` may reference
   * files that were never restored. Nothing in the panel noticed, so the first
   * symptom was a broken image. Best-effort: a query failure reports zero and
   * never turns a completed restore into a failed one.
   */
  public async countMissingAssetReferences(): Promise<{
    readonly total: number;
    readonly byFeature: Readonly<Record<string, number>>;
  }> {
    try {
      const [faqItems, screens, attachments] = await Promise.all([
        this.prismaService.faqItem.findMany({ select: { mediaUrls: true } }),
        this.prismaService.botFlowScreen.findMany({
          where: { mediaUrl: { not: null } },
          select: { mediaUrl: true },
        }),
        this.prismaService.supportAttachment.findMany({
          where: { purgedAt: null },
          select: { storedName: true },
        }),
      ]);

      const byFeature: Record<string, number> = { faq: 0, 'bot-flow': 0, 'support-attachments': 0 };

      for (const item of faqItems) {
        for (const url of item.mediaUrls ?? []) {
          const local = localUploadPath(url);
          if (local !== null && !(await fileExists(resolveUploadsDirectory(), local))) byFeature.faq += 1;
        }
      }
      for (const screen of screens) {
        const local = localUploadPath(screen.mediaUrl ?? '');
        if (local !== null && !(await fileExists(resolveUploadsDirectory(), local))) byFeature['bot-flow'] += 1;
      }
      for (const attachment of attachments) {
        if (!(await fileExists(resolveSupportAttachmentsDirectory(), attachment.storedName))) {
          byFeature['support-attachments'] += 1;
        }
      }

      const total = Object.values(byFeature).reduce((sum, value) => sum + value, 0);
      return { total, byFeature };
    } catch (err) {
      this.logger.warn(
        `Could not check restored asset references: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { total: 0, byFeature: {} };
    }
  }

  /**
   * Restore database from a .sql.gz backup file.
   * Spawns gunzip | psql pipeline.
   *
   * `--single-transaction` makes the restore all or nothing: the first failing
   * statement aborts the transaction and the COMMIT at the end completes as a
   * ROLLBACK. Without `ON_ERROR_STOP` psql still exits 0 after that, so a
   * restore that changed nothing — an archive older than a migration that
   * added a foreign key to `users`, say — resolved `true` and the job reported
   * "Database restored" with the ERROR lines thrown away. With it set, psql
   * stops at the first error and exits 3, and the stderr it printed reaches
   * the rejection below. It changes what is reported, never what is applied:
   * inside one transaction every statement after a failure was refused anyway.
   *
   * Stopping at the first error also means psql stops READING, usually in the
   * DROP section at the top of the dump with megabytes still to come, so the
   * next write into its stdin fails with EPIPE. Every stream here therefore has
   * an error listener: `pipe` re-emits an error on a destination nobody else
   * listens to, and that uncaught exception took the whole API or worker
   * process down before this promise could reject. The verdict is psql's own
   * status, read on 'close' (its stderr is complete by then); see
   * `restoreOutcome` for how that status and a broken input combine.
   */
  public async runRestore(filename: string, options: RestoreOptions = {}): Promise<boolean> {
    const fullPath = path.resolve(this.getBackupLocation(), filename);
    try {
      await fsp.access(fullPath);
    } catch {
      throw new NotFoundException('Backup file not found for restore');
    }

    // Checked again here, and not only at admission, because this is the last
    // point before the file becomes SQL running as the database owner. The job
    // may have been queued minutes ago against a file that has since changed;
    // an acknowledgement the operator did give travels in the job payload, and
    // its absence means the archive must still verify on its own.
    await this.admitArchiveForRestore(fullPath, options.allowForeignArchive === true);

    return new Promise<boolean>((resolve, reject) => {
      const env = {
        ...process.env,
        PGPASSWORD: this.databaseConfiguration.password,
      };
      const psqlArgs = [
        '-h', this.databaseConfiguration.host,
        '-p', String(this.databaseConfiguration.port),
        '-U', this.databaseConfiguration.user,
        '-d', this.databaseConfiguration.name,
        '--single-transaction',
        '-v', 'ON_ERROR_STOP=1',
      ];

      const gunzip = zlib.createGunzip();
      // stdout is not piped: nothing reads psql's command tags ("ALTER TABLE",
      // "COPY 42" — one per statement), and once an unread pipe is full psql
      // blocks mid-restore, inside its transaction, and the job never settles.
      const psql = spawn('psql', psqlArgs, { env, stdio: ['pipe', 'ignore', 'pipe'] });
      const fileStream = createReadStream(fullPath);

      let stderr = '';
      psql.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
      // A read error here costs some of the ERROR text; psql's status still decides.
      psql.stderr.on('error', () => undefined);

      let archiveFailure: Error | null = null;
      let inputCutShort: Error | null = null;
      let psqlKilled = false;
      let settled = false;

      const stopFeeding = (): void => {
        fileStream.unpipe(gunzip);
        gunzip.unpipe(psql.stdin);
        fileStream.destroy();
        gunzip.destroy();
      };
      const settle = (error: Error | null): void => {
        stopFeeding();
        if (settled) return;
        settled = true;
        if (error === null) resolve(true);
        else reject(error);
      };
      // A stream that fails half-way has already fed psql part of the script.
      // An input that closes on psql while it runs ENDS the script, and psql
      // COMMITs the half it has run. Killing it first closes the connection
      // instead, and PostgreSQL rolls the transaction back — so the kill comes
      // before anything that could close its input. psql's stdin itself is
      // never ended or destroyed here; Node destroys it once psql has exited.
      const stopPsql = (): void => {
        if (!psqlKilled) {
          psqlKilled = true;
          psql.kill();
        }
        stopFeeding();
      };

      psql.on('error', (err) => settle(new Error(`psql spawn failed: ${err.message}`)));
      psql.on('close', (code, signal) => {
        settle(restoreOutcome({ code, signal, stderr, archiveFailure, inputCutShort }));
      });

      // EPIPE when psql has stopped reading (ON_ERROR_STOP, a crash, the kill
      // above). The kill is a no-op on a psql that has already exited, and one
      // that is still alive must not be left waiting for an input that stopped.
      psql.stdin.on('error', (err) => {
        inputCutShort ??= err;
        stopPsql();
      });
      fileStream.on('error', (err) => {
        archiveFailure ??= err;
        stopPsql();
      });
      gunzip.on('error', (err) => {
        archiveFailure ??= new Error(`Decompression failed: ${err.message}`);
        stopPsql();
      });
      fileStream.pipe(gunzip).pipe(psql.stdin);
    });
  }

  /**
   * Re-apply any Prisma migrations newer than the restored snapshot.
   *
   * A `.sql.gz` dump captures the schema **and** the `_prisma_migrations`
   * table exactly as they were when the backup was taken. Restoring an OLDER
   * backup therefore rolls the schema back to that version, while the running
   * build expects the latest migrations. We run `prisma migrate deploy` right
   * after a restore so the schema is brought forward to match the current
   * code — the same step the container entrypoint runs on boot, applied
   * immediately so the operator does NOT have to restart the container after
   * restoring a backup from an older version.
   *
   * Best-effort: a failure here does not undo the data restore (rows are
   * already loaded). It is surfaced to the caller so the restore event can
   * flag that the operator should reconcile the schema (restart / restore a
   * matching build).
   *
   * Runs the Prisma CLI from `node_modules` with the node binary running this
   * process — the CLI `docker-entrypoint.sh` runs as `./node_modules/.bin/prisma`.
   * It used to spawn `npx prisma`, and the production Dockerfile deletes npm
   * and npx from the runtime image, so in every published image this step
   * failed with ENOENT and a restored older schema stayed old until a restart.
   * Node needs no shell on any platform, so there is no Windows branch either.
   */
  public async runMigrateDeploy(): Promise<boolean> {
    let prismaCli: string;
    try {
      prismaCli = require.resolve('prisma/build/index.js');
    } catch (err: unknown) {
      this.logger.error(
        `Post-restore migrate deploy skipped: the Prisma CLI is not installed (${
          err instanceof Error ? err.message : String(err)
        })`,
      );
      return false;
    }
    return new Promise<boolean>((resolve) => {
      const child = spawn(process.execPath, [prismaCli, 'migrate', 'deploy'], {
        cwd: process.cwd(),
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stderr = '';
      child.stdout.on('data', (chunk) => {
        const line = chunk.toString().trim();
        if (line.length > 0) this.logger.log(`[migrate] ${line}`);
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString();
      });
      child.on('error', (err) => {
        this.logger.error(`migrate deploy spawn failed: ${err.message}`);
        resolve(false);
      });
      child.on('exit', (code) => {
        if (code === 0) {
          this.logger.log('Post-restore migrate deploy: schema up-to-date');
          resolve(true);
        } else {
          this.logger.error(
            `Post-restore migrate deploy failed (exit ${code}): ${stderr.trim().slice(0, 500) || 'unknown error'}`,
          );
          resolve(false);
        }
      });
    });
  }

  /**
   * Send a backup file to Telegram as a document.
   *
   * Kept as the boolean-returning entry point five years of callers expect;
   * `attemptTelegramDelivery` is the same work with the retry decision attached.
   */
  public async deliverToTelegram(recordId: string, filename: string): Promise<boolean> {
    const outcome = await this.attemptTelegramDelivery(recordId, filename);
    return outcome.delivered;
  }

  /**
   * Send a backup file to Telegram, reporting whether another attempt could
   * plausibly change the answer.
   *
   * `options.isFinalAttempt` governs the OPERATOR ALERT only, never the record:
   * a failure is written to the backup record every time, because "not
   * delivered" is true on each attempt that has not delivered it. The alert is
   * different — three attempts must produce one alert, not three — so on a
   * retryable failure it is held back until the last attempt. A terminal
   * failure alerts immediately whatever the flag says: nothing is coming after
   * it to do the alerting. Defaults to `true` so a direct call still behaves
   * exactly as it always has.
   */
  public async attemptTelegramDelivery(
    recordId: string,
    filename: string,
    options: { readonly isFinalAttempt?: boolean } = {},
  ): Promise<BackupDeliveryOutcome> {
    const outcome = await this.runTelegramDelivery(recordId, filename, options);

    // THE CARD OF LAST RESORT.
    //
    // The completion card is suppressed at creation whenever Telegram delivery
    // is CONFIGURED, on the understanding that the archive itself will carry
    // the news. Configured is not delivered: eight terminal outcomes below end
    // with no file and, before this, four of them ended with no message of any
    // kind either — an operator whose backups had quietly stopped arriving saw
    // exactly what an operator with no backups configured sees, which is
    // nothing.
    //
    // So every terminal non-delivery says so here, in one place rather than at
    // eight `return`s. Retryable failures are not terminal and keep their own
    // final-attempt alert; a delivered archive says nothing, because the
    // archive is the message.
    if (
      !outcome.delivered &&
      !outcome.retryable &&
      !alreadyReported(outcome.reason)
    ) {
      this.systemEventsService.warn(
        EVENT_TYPES.SYSTEM_BACKUP_COMPLETED,
        'SYSTEM',
        `Backup stored locally — not delivered to Telegram (${outcome.reason}): ${filename}`,
        {
          backupId: recordId,
          filename,
          deliveredToTelegram: false,
          relayStatus: outcome.reason,
        },
      );
    }
    return outcome;
  }

  /** The delivery itself. Wrapped by {@link attemptTelegramDelivery}. */
  private async runTelegramDelivery(
    recordId: string,
    filename: string,
    options: { readonly isFinalAttempt?: boolean } = {},
  ): Promise<BackupDeliveryOutcome> {
    const isFinalAttempt = options.isFinalAttempt ?? true;
    const tgConfig = await this.loadTelegramConfig();
    if (!tgConfig.enabled || !tgConfig.chatId) {
      this.logger.warn('Telegram delivery not configured — skipping');
      return terminalDelivery('not_configured');
    }

    const fullPath = path.resolve(this.getBackupLocation(), filename);
    try {
      await fsp.access(fullPath);
    } catch {
      this.logger.warn(`Backup file not found for Telegram delivery: ${filename}`);
      return terminalDelivery('file_missing');
    }

    const stat = await fsp.stat(fullPath);
    // Telegram upload cap: 50 MB on the cloud Bot API, up to 2 GB with a
    // self-hosted Local Bot API Server. Operators raise the limit via
    // BACKUP_MAX_DELIVERY_BYTES once their reiwa bot points at a local server.
    const maxDeliveryBytes = resolveMaxDeliveryBytes();
    if (stat.size > maxDeliveryBytes) {
      this.logger.warn(`Backup ${filename} too large for Telegram (${formatBytes(stat.size)})`);
      await this.prismaService.backupRecord.update({
        where: { id: recordId },
        data: { deliveryChannel: 'local', deliveryRecipient: 'too_large_for_telegram' },
      });
      this.systemEventsService.warn(
        EVENT_TYPES.SYSTEM_BACKUP_COMPLETED,
        'SYSTEM',
        `Backup stored locally (too large for Telegram): ${filename} (${formatBytes(stat.size)})`,
        {
          backupId: recordId,
          filename,
          sizeBytes: stat.size,
          deliveredToTelegram: false,
          // Named like every other non-delivery, so the card states this
          // reason from the same field it reads for all of them.
          relayStatus: TOO_LARGE_REASON,
        },
      );
      // Terminal: no number of retries shrinks the file.
      return terminalDelivery(TOO_LARGE_REASON);
    }

    // The caption IS the notification now, so it carries what the separate
    // card used to carry — and stops there. Telegram caps a caption at 1024
    // characters and this is nowhere near it, which is the point: the card had
    // room for Context and Build blocks that nobody reads on a backup, and
    // buying them cost a second message in a second topic.
    //
    // Plain text, no parse mode: a filename is operator-supplied and both send
    // paths below append this verbatim, so there is no markup here to get an
    // apostrophe or an angle bracket wrong.
    const record = await this.prismaService.backupRecord.findUnique({
      where: { id: recordId },
      select: { scope: true, checksum: true, createdAt: true },
    });
    const caption = [
      `🗄 Резервная копия создана`,
      `📁 ${filename}`,
      `🗃 Размер: ${formatBytes(stat.size)}`,
      ...(record?.scope ? [`📦 Объём: ${record.scope}`] : []),
      ...(record?.checksum ? [`🔒 Контрольная сумма: ${record.checksum.slice(0, 12)}`] : []),
      ...(record?.createdAt
        ? [`🕒 ${record.createdAt.toISOString().replace('T', ' ').slice(0, 19)} UTC`]
        : []),
    ].join('\n');

    // Direct path — only when rezeis has a local bot token (single-process
    // deployments). On the split deployment the token lives in reiwa.
    if (tgConfig.botToken) {
      const fileBuffer = await fsp.readFile(fullPath);
      const formData = new FormData();
      formData.append('chat_id', tgConfig.chatId);
      formData.append('document', new Blob([fileBuffer]), filename);
      formData.append('caption', caption);
      if (tgConfig.topicId) {
        formData.append('message_thread_id', String(tgConfig.topicId));
      }
      try {
        const response = await fetch(
          `https://api.telegram.org/bot${tgConfig.botToken}/sendDocument`,
          { method: 'POST', body: formData },
        );
        if (response.ok) {
          await this.prismaService.backupRecord.update({
            where: { id: recordId },
            data: {
              deliveryChannel: 'telegram',
              deliveryRecipient: tgConfig.chatId,
              deliveredAt: new Date(),
            },
          });
          this.logger.log(`Backup ${filename} delivered to Telegram`);
          return { delivered: true, retryable: false, reason: null };
        }
        const errorBody = await response.text();
        this.logger.warn(`Telegram delivery failed: ${errorBody.slice(0, 300)}`);
        // The direct path is left exactly as it was — no record write, no
        // alert, no retry. Its failures carry none of the evidence the relay's
        // `NotifyDeliveryResult` carries, so retrying here would mean inventing
        // a classification AND an alert this path has never had. Out of scope
        // for the relay defect; noted rather than half-fixed.
        return terminalDelivery('telegram_api_rejected');
      } catch (err) {
        this.logger.warn(`Telegram delivery threw: ${(err as Error).message}`);
        return terminalDelivery('telegram_api_threw');
      }
    }

    // Relay path — hand the reiwa bot a signed download URL token; the bot
    // fetches the file from rezeis (docker hop) and uploads it to Telegram.
    if (!this.botNotifier?.isEnabled) {
      this.logger.warn(
        'Backup Telegram delivery skipped: no local bot token and reiwa relay unavailable (set BOT_TOKEN or REIWA_URL + WEBHOOK_SECRET_HEADER)',
      );
      return terminalDelivery('relay_unavailable');
    }
    const secret = process.env.REZEIS_CRYPT_KEY ?? '';
    if (secret.length === 0) {
      this.logger.warn('Backup Telegram relay skipped: REZEIS_CRYPT_KEY is not set');
      return terminalDelivery('crypt_key_missing');
    }
    try {
      const token = signBackupDownloadToken(recordId, secret);
      const outcome = await this.botNotifier.relayBackupDocument({
        recordId,
        token,
        filename,
        caption,
        chatId: tgConfig.chatId,
        topicThreadId: tgConfig.topicId ?? undefined,
      });
      // `relayBackupDocument` reports failure by return value, never by
      // throwing — so this branch is the only thing standing between a failed
      // relay and a record that claims the file is safely off-site. The direct
      // path above gates on `response.ok` for the same reason; this is the
      // relay's equivalent, and it demands the same strength of evidence: a
      // Telegram message id, not merely a hop that accepted the instruction.
      if (outcome.status !== 'confirmed') {
        const retryable = isRetryableRelayOutcome(outcome);
        // The record is corrected on every attempt — "not delivered" is true
        // right now regardless of what attempt four might prove — but the
        // operator only hears about it when nothing further is coming.
        await this.recordRelayNotDelivered(recordId, filename, outcome, {
          alert: !retryable || isFinalAttempt,
        });
        return { delivered: false, retryable, reason: `telegram_relay_${outcome.status}` };
      }
      await this.prismaService.backupRecord.update({
        where: { id: recordId },
        data: {
          deliveryChannel: 'telegram-relay',
          deliveryRecipient: tgConfig.chatId,
          deliveredAt: new Date(),
        },
      });
      this.logger.log(`Backup ${filename} relayed to Telegram via reiwa`);
      return { delivered: true, retryable: false, reason: null };
    } catch (err) {
      // Reachable for real: `signBackupDownloadToken` and the Prisma write can
      // throw even though the relay call itself cannot.
      //
      // Terminal on purpose. A throwing `signBackupDownloadToken` is a bad key
      // and is deterministic; a throwing Prisma write here happens only on the
      // CONFIRMED branch above, meaning the file is already in Telegram and we
      // merely failed to write that down. Retrying would upload a second copy
      // of a backup that is already safely off-site, and most likely fail to
      // record that one too.
      this.logger.warn(`Backup Telegram relay threw: ${(err as Error).message}`);
      await this.recordRelayNotDelivered(
        recordId,
        filename,
        { status: 'failed', messageId: null, httpStatus: null, detail: (err as Error).message },
        { alert: true },
      );
      return terminalDelivery('telegram_relay_failed');
    }
  }

  /**
   * A relay attempt that did not prove delivery leaves the record saying what
   * is true: the file is still only local. Mirrors the "too large for Telegram"
   * bookkeeping above — `deliveryChannel: 'local'` plus a recipient marker
   * naming the reason — rather than setting `errorMessage`, which the operator
   * UI reads as "the backup itself failed". The dump is fine; only its trip
   * off-site is not.
   *
   * `alert` splits the two halves: the record is always corrected, the operator
   * event is emitted only when this attempt is the last word on the subject.
   */
  private async recordRelayNotDelivered(
    recordId: string,
    filename: string,
    outcome: NotifyDeliveryResult,
    options: { readonly alert: boolean },
  ): Promise<void> {
    const reason = `telegram_relay_${outcome.status}`;
    await this.prismaService.backupRecord
      .update({
        where: { id: recordId },
        data: { deliveryChannel: 'local', deliveryRecipient: reason },
      })
      .catch((err: unknown): void => {
        this.logger.warn(
          `Could not record failed Telegram relay for ${filename}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      });
    if (!options.alert) {
      this.logger.warn(
        `Backup Telegram relay ${outcome.status} for ${filename} — retrying; operator alert held for the final attempt`,
      );
      return;
    }
    this.systemEventsService.warn(
      EVENT_TYPES.SYSTEM_BACKUP_COMPLETED,
      'SYSTEM',
      `Backup stored locally — Telegram relay did not confirm delivery (${outcome.status}): ${filename}`,
      {
        backupId: recordId,
        filename,
        deliveredToTelegram: false,
        relayStatus: outcome.status,
        httpStatus: outcome.httpStatus,
        detail: outcome.detail,
      },
    );
  }

  /** Check if Telegram delivery is configured and enabled. */
  public async shouldDeliverToTelegram(): Promise<boolean> {
    const config = await this.loadTelegramConfig();
    // A local bot token is NOT required: the split deployment delivers via the
    // reiwa relay. The delivery job decides direct-vs-relay at run time.
    return config.enabled && !!config.chatId;
  }

  /**
   * Resolves a backup record to its on-disk file for the signed-download
   * endpoint. Returns `null` when the record or the file is missing.
   */
  public async resolveBackupFileForDownload(
    recordId: string,
  ): Promise<{ readonly fullPath: string; readonly filename: string } | null> {
    const record = await this.prismaService.backupRecord.findUnique({
      where: { id: recordId },
      select: { filename: true },
    });
    if (!record) return null;
    const fullPath = path.resolve(this.getBackupLocation(), record.filename);
    try {
      await fsp.access(fullPath);
    } catch {
      return null;
    }
    return { fullPath, filename: record.filename };
  }

  // ── Private helpers ────────────────────────────────────────────────────

  private getBackupLocation(): string {
    return process.env.BACKUP_LOCATION ?? DEFAULT_BACKUP_LOCATION;
  }

  /** Read + normalize the persisted backup config, falling back to env/defaults. */
  private async readBackupConfig(): Promise<{
    autoEnabled: boolean;
    intervalHours: number;
    maxKeep: number;
    telegram: { enabled: boolean; chatId: string | null; topicId: number | null };
  }> {
    const settings = await this.prismaService.settings.findFirst({
      select: { systemNotifications: true },
    });
    const sys =
      settings && typeof settings.systemNotifications === 'object' && settings.systemNotifications !== null
        ? (settings.systemNotifications as Record<string, unknown>)
        : {};
    return this.normalizeBackupConfig(sys.backup);
  }

  private normalizeBackupConfig(raw: unknown): {
    autoEnabled: boolean;
    intervalHours: number;
    maxKeep: number;
    telegram: { enabled: boolean; chatId: string | null; topicId: number | null };
  } {
    const b = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
    const tg = typeof b.telegram === 'object' && b.telegram !== null ? (b.telegram as Record<string, unknown>) : {};
    const envMaxKeep = Number.parseInt(process.env.BACKUP_MAX_KEEP ?? '', 10);
    // `BACKUP_INTERVAL_HOURS` is documented and validated in `env.schema.ts`,
    // and used to be read by nobody: the settings default fell to the hardcoded
    // 24 h whatever the operator set. It is the DEFAULT only — a value saved in
    // Settings still wins, so the field on the page remains the source of truth.
    const envIntervalHours = Number.parseInt(process.env.BACKUP_INTERVAL_HOURS ?? '', 10);
    return {
      autoEnabled:
        typeof b.autoEnabled === 'boolean' ? b.autoEnabled : process.env.BACKUP_AUTO_ENABLED !== 'false',
      intervalHours:
        typeof b.intervalHours === 'number' && b.intervalHours > 0
          ? clampInt(b.intervalHours, 1, 168)
          : Number.isFinite(envIntervalHours) && envIntervalHours > 0
            ? clampInt(envIntervalHours, 1, 168)
            : INTERVAL_HOURS_FALLBACK,
      maxKeep:
        typeof b.maxKeep === 'number' && b.maxKeep > 0
          ? clampInt(b.maxKeep, 1, 100)
          : Number.isFinite(envMaxKeep) && envMaxKeep > 0
            ? envMaxKeep
            : RETENTION_FALLBACK,
      telegram: {
        enabled: tg.enabled === true,
        chatId: normalizeNullableString(tg.chatId),
        topicId: normalizeNullableTopicId(tg.topicId),
      },
    };
  }

  /** Decrypt the admin bot token (settings) or fall back to env BOT_TOKEN. */
  private async resolveBotToken(): Promise<string | null> {
    const fromSettings = await this.settingsService.getDecryptedBotToken();
    if (fromSettings) return fromSettings;
    const env = process.env.BOT_TOKEN;
    return typeof env === 'string' && env.length > 0 ? env : null;
  }

  /**
   * `pg_dump | gzip > destination`, resolved with the file's size once BOTH
   * halves are done: every byte pg_dump wrote is in the file and the file is
   * closed, and pg_dump has exited 0. Its status is read on 'close', when its
   * stderr is complete, and it decides even when the file finished first.
   *
   * A failure on either half ends the other. The file half failing — the volume
   * full (ENOSPC), a quota (EDQUOT), an I/O error, gzip itself — used to end
   * only this promise. `pipe` unpiped the dead file stream, gzip filled up and
   * paused, the pipe to pg_dump filled, and pg_dump blocked in write() for good:
   * inside its REPEATABLE READ snapshot, holding an AccessShareLock on every
   * table it had reached and a connection, until the process restarted. Every
   * further failing backup left one more, and a restore's `--clean` DROPs
   * queued behind those locks. gzip had no error listener at all, so its error
   * was an uncaught exception that took the API or worker down, and the job
   * never settled.
   *
   * Now every stream has a listener, pg_dump is killed first, and the streams
   * are destroyed after it, its stdout included, so nothing is left waiting on
   * anything.
   */
  private spawnPgDumpToFile(destination: string): Promise<number> {
    return new Promise<number>((resolve, reject) => {
      const env = { ...process.env, PGPASSWORD: this.databaseConfiguration.password };
      const args = [
        '-h', this.databaseConfiguration.host,
        '-p', String(this.databaseConfiguration.port),
        '-U', this.databaseConfiguration.user,
        '-d', this.databaseConfiguration.name,
        '--clean', '--if-exists', '--no-owner', '--no-privileges',
        // Restore the workspace schema, never an in-flight browser transfer.
        '--exclude-table-data=public.extension_transfers80',
        '--exclude-table-data=public.extension_chunks80',
      ];
      const dump = spawn('pg_dump', args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
      const gzip = zlib.createGzip();
      // `mode` is masked by the process umask, so it can only ever be tighter
      // than 0600, never looser — but an inherited 0022 umask would leave a
      // requested 0644 world-readable, which is what it did. The explicit
      // chmod below closes the window for a pre-existing file, which
      // `createWriteStream` would open without changing its mode.
      const out = createWriteStream(destination, { mode: BACKUP_FILE_MODE });

      let stderr = '';
      dump.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
      // A read error here costs some of the message; pg_dump's status still decides.
      dump.stderr.on('error', () => undefined);

      let settled = false;
      let dumpKilled = false;
      let fileComplete = false;
      let dumpSucceeded = false;

      const fail = (error: Error): void => {
        // pg_dump first, while its pipe is still open: a pg_dump that nothing
        // reads from any more stays blocked in write(). Once, and only one that
        // is still running — its own exit and a spawn failure need no kill.
        if (!dumpKilled && dump.exitCode === null && dump.signalCode === null) {
          dumpKilled = true;
          dump.kill();
        }
        dump.stdout.destroy();
        gzip.destroy();
        out.destroy();
        if (settled) return;
        settled = true;
        // Not before the file stream has closed. Its open is asynchronous, and a
        // pg_dump that cannot start fails before it: settled then, the job's
        // clean-up unlinked a file that was not there yet, and the open created
        // it afterwards — an empty file in the backups directory that no record
        // points at. A destroyed stream still finishes its open, then closes; after
        // 'close' the file exists or never will.
        if (out.closed) reject(error);
        else out.once('close', () => reject(error));
      };
      const finish = async (): Promise<void> => {
        try {
          await fsp.chmod(destination, BACKUP_FILE_MODE);
          const stat = await fsp.stat(destination);
          resolve(stat.size);
        } catch (err) {
          reject(err);
        }
      };
      const succeedOnceBothAreDone = (): void => {
        if (settled || !fileComplete || !dumpSucceeded) return;
        settled = true;
        void finish();
      };

      dump.on('error', (err) => fail(new Error(`pg_dump spawn failed: ${err.message}`)));
      dump.on('close', (code, signal) => {
        if (code !== 0) {
          const status = code === null ? `was killed by ${signal ?? 'a signal'}` : `exited ${code}`;
          fail(new Error(`pg_dump ${status}: ${stderr.trim() || 'unknown error'}`));
          return;
        }
        dumpSucceeded = true;
        succeedOnceBothAreDone();
      });

      // Added before `pipeline` adds its own, so these run first on an error:
      // pg_dump is killed before the pipe it writes into is torn down under it.
      // They also stay for as long as the streams do.
      dump.stdout.on('error', fail);
      gzip.on('error', fail);
      out.on('error', fail);
      pipeline(dump.stdout, gzip, out, (err) => {
        if (err) {
          fail(err);
          return;
        }
        fileComplete = true;
        succeedOnceBothAreDone();
      });
    });
  }

  /**
   * Prune down to `maxKeep` local files.
   *
   * Retention keys on count and recency alone — it has no idea whether a file
   * it is about to delete exists anywhere else. When every backup is off-site
   * (or none is), that is harmless. When only some are, deleting the local copy
   * of one that never made it off-site destroys that backup outright, while a
   * copy Telegram is still holding survives in its place.
   *
   * So: the same number of files is kept, and the newest is always among them
   * (restoring the latest snapshot must not require a round trip to Telegram),
   * but when the count forces a choice the duplicated copies are spent before
   * the sole ones. Deleting a sole copy anyway is announced, because the
   * alternative is the operator finding out at restore time.
   */
  private async applyRetention(): Promise<void> {
    const cfg = await this.readBackupConfig();
    const keep = cfg.maxKeep;
    const all = await this.prismaService.backupRecord.findMany({
      orderBy: { createdAt: 'desc' },
      select: { id: true, filename: true, deliveryChannel: true },
    });
    if (all.length <= keep) return;

    // `all` is newest-first and `filter` is order-preserving, so each group
    // stays newest-first; the head keeps its place regardless of delivery.
    const [newest, ...rest] = all;
    const ordered = [
      ...(newest === undefined ? [] : [newest]),
      ...rest.filter((row) => !isDeliveredOffsite(row.deliveryChannel)),
      ...rest.filter((row) => isDeliveredOffsite(row.deliveryChannel)),
    ];
    const stale = ordered.slice(keep);

    for (const row of stale) {
      await this.removeArchiveArtifacts(row.filename);
      await this.prismaService.backupRecord.delete({ where: { id: row.id } }).catch((): void => undefined);
      if (cfg.telegram.enabled && !isDeliveredOffsite(row.deliveryChannel)) {
        // The operator asked for off-site copies and this one never got there.
        // Its local file was the whole backup, and it is now gone.
        this.systemEventsService.warn(
          EVENT_TYPES.SYSTEM_BACKUP_COMPLETED,
          'SYSTEM',
          `Retention deleted the only copy of ${row.filename} — it was never delivered off-site`,
          {
            backupId: row.id,
            filename: row.filename,
            deliveredToTelegram: false,
            deliveryChannel: row.deliveryChannel,
            maxKeep: keep,
            // The one non-delivery with no local copy left; the card must not
            // call it «только локально».
            deletedByRetention: true,
          },
        );
      }
    }
  }

  private async loadTelegramConfig(): Promise<{
    enabled: boolean;
    botToken: string | null;
    chatId: string | null;
    topicId: number | null;
  }> {
    const cfg = await this.readBackupConfig();
    const botToken = await this.resolveBotToken();
    return {
      enabled: cfg.telegram.enabled,
      botToken,
      chatId: cfg.telegram.chatId,
      topicId: cfg.telegram.topicId,
    };
  }
}

// ── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Whether a record's channel means a copy of the file exists somewhere other
 * than the local disk. `deliveredAt` deliberately plays no part: `runDump`
 * stamps it the moment the dump finishes (the admin UI reads it as "ready"),
 * long before any delivery is attempted, so it is true of every backup and
 * proves nothing about where the bytes are.
 */
function isDeliveredOffsite(deliveryChannel: string | null): boolean {
  return deliveryChannel === 'telegram' || deliveryChannel === 'telegram-relay';
}

/**
 * The sidecar file name that proves an assets archive is ours.
 *
 * `provenanceSidecarPath` takes a path; the directory sweep compares bare
 * `readdir` names, so this is the same suffix spelled for a name.
 */
function provenanceSidecarName(archiveFilename: string): string {
  return `${archiveFilename}.provenance`;
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(Math.max(Math.round(value), min), max);
}

function normalizeNullableString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Coerce a topic id from a number or numeric string; null/empty → null. */
function normalizeNullableTopicId(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? Math.trunc(value) : null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) return null;
    const n = Number.parseInt(trimmed, 10);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  return null;
}

function toDto(row: {
  readonly id: string;
  readonly filename: string;
  readonly scope: BackupScope;
  readonly sizeBytes: bigint;
  readonly checksum: string | null;
  readonly deliveryChannel: string;
  readonly deliveryRecipient: string | null;
  readonly deliveredAt: Date | null;
  readonly errorMessage: string | null;
  readonly createdAt: Date;
}): BackupRecordDto {
  return {
    id: row.id,
    filename: row.filename,
    scope: row.scope,
    sizeBytes: row.sizeBytes.toString(),
    checksum: row.checksum,
    deliveryChannel: row.deliveryChannel,
    deliveryRecipient: row.deliveryRecipient,
    deliveredAt: row.deliveredAt?.toISOString() ?? null,
    errorMessage: row.errorMessage,
    createdAt: row.createdAt.toISOString(),
  };
}

function isSafeFilename(name: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(name) && !name.includes('..');
}

/**
 * A stored `/uploads/<feature>/<file>` reference, as a path relative to the
 * uploads directory; `null` for anything else (an external https URL, a bad
 * value, a path trying to escape).
 */
function localUploadPath(url: string): string | null {
  const match = /^\/uploads\/([A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*)$/.exec(url.trim());
  if (match === null) return null;
  const relative = match[1] ?? '';
  return relative.split('/').some((segment) => segment === '..' || segment === '')
    ? null
    : relative;
}

async function fileExists(root: string, relative: string): Promise<boolean> {
  try {
    await fsp.access(path.join(root, relative));
    return true;
  } catch {
    return false;
  }
}

/**
 * What a finished `psql` run means for a restore: `null` when it restored the
 * archive, otherwise the error the job fails with.
 *
 *   - psql exited non-zero on its own: its status and stderr are the answer.
 *     The EPIPE of a write it never read is only the echo of that exit.
 *   - The archive broke (read or gunzip error): psql was killed for it, so the
 *     transaction rolled back, and the broken archive is the answer.
 *   - psql exited 0 but stopped reading first (`\q` in the script): part of it
 *     never ran, so that is not a restore either.
 *   - Stopped by a signal nobody here sent (OOM killer, container stop).
 */
function restoreOutcome(outcome: {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stderr: string;
  readonly archiveFailure: Error | null;
  readonly inputCutShort: Error | null;
}): Error | null {
  const detail = outcome.stderr.trim();
  if (outcome.code !== null && outcome.code !== 0) {
    return new Error(`psql exited ${outcome.code}: ${detail || 'unknown error'}`);
  }
  if (outcome.archiveFailure !== null) return outcome.archiveFailure;
  if (outcome.code === 0) {
    if (outcome.inputCutShort === null) return null;
    return new Error(
      `psql exited 0 before it had read the whole archive (${outcome.inputCutShort.message})`
        + (detail ? `: ${detail}` : ''),
    );
  }
  return new Error(
    `psql was stopped by ${outcome.signal ?? 'an unknown signal'}: ${
      detail || outcome.inputCutShort?.message || 'unknown error'
    }`,
  );
}

/** Read the first two bytes of a file and check the gzip magic (1f 8b). */
async function firstBytesAreGzip(filePath: string): Promise<boolean> {
  const fd = await fsp.open(filePath, 'r');
  try {
    const buf = Buffer.alloc(2);
    await fd.read(buf, 0, 2, 0);
    return buf[0] === 0x1f && buf[1] === 0x8b;
  } finally {
    await fd.close();
  }
}

async function sha256OfFile(filePath: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const stream = createReadStream(filePath);
    const hash = createHash('sha256');
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
