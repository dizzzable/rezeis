import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { RawCacheService } from '../../../common/cache/raw-cache.service';
import {
  checkOutboundUrl,
  describeOutboundUrlRefusal,
} from '../../../common/net/outbound-url';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { mutateSettingsRow } from '../../settings/utils/settings-row-write.util';
import {
  readBlocklistSyncSettings,
  type BlocklistSyncSettings,
  type BlocklistSyncSettingsPatch,
} from '../blocklist-sync-settings';
import {
  BlockedIdentityService,
  REMOTE_BLOCKLIST_SOURCE,
  type RemoteBlocklistReconcileResult,
} from './blocked-identity.service';
import {
  RemoteBlocklistClient,
  RemoteBlocklistError,
  type RemoteBlocklistEntry,
} from './remote-blocklist.client';

/**
 * The remote blocklist, fetched and applied.
 *
 * ── What it decides, and what it refuses to ────────────────────────────────
 *
 * The client fetches and parses; this decides whether the result is
 * BELIEVABLE and whether to write it. Two refusals stand between a broken
 * upstream and fifteen thousand people refused at sign-up:
 *
 *   AN EMPTY LIST is refused. A list with nothing in it means every remote
 *   entry is about to be removed — which is exactly what a failed or
 *   truncated download looks like.
 *
 *   A LIST THAT SHRANK is refused. Upstream grows; it does not lose half its
 *   entries in a day. A download that stopped halfway looks exactly like a
 *   list that shrank, and applying it would remove thousands of entries that
 *   were never withdrawn. The floor is half the entries the panel currently
 *   holds from this source, so a list that legitimately shrinks by a little
 *   still applies, and one that collapses does not.
 *
 * Either way NOTHING IS WRITTEN. A refused sync leaves the previous list
 * exactly as it was.
 *
 * ── Why there is no transaction around the write ───────────────────────────
 *
 * The reconciliation is CONVERGENT: it reads what the table holds now and
 * writes the difference. A run that dies halfway leaves the table in a state
 * the NEXT run computes the difference against and finishes — which is why
 * the write is allowed to be a few statements rather than one transaction
 * spanning fifteen thousand rows.
 *
 * ── The result is mirrored into Redis ──────────────────────────────────────
 *
 * The scheduled run happens in the worker and the manual run in the API, and
 * they are different containers. The panel asks ONE of them what the last
 * sync did, so the answer is written where both can read it — the same
 * arrangement the auto-renew cycle uses.
 */
@Injectable()
export class BlocklistSyncService {
  private readonly logger = new Logger(BlocklistSyncService.name);

  public constructor(
    private readonly prismaService: PrismaService,
    private readonly rawCacheService: RawCacheService,
    private readonly remoteBlocklistClient: RemoteBlocklistClient,
    private readonly blockedIdentityService: BlockedIdentityService,
  ) {}

  /**
   * Fetches the upstream list and reconciles the table against it.
   *
   * `dryRun` computes the same difference and writes none of it — the way an
   * operator sees what fifteen thousand entries would do before it happens.
   */
  public async run(input: { readonly dryRun?: boolean } = {}): Promise<BlocklistSyncResult> {
    const startedAt = Date.now();
    const settings = await this.readSettings();
    const dryRun = input.dryRun === true;

    let entries: readonly RemoteBlocklistEntry[];
    try {
      const parsed = await this.remoteBlocklistClient.fetchList(settings.url);
      entries = parsed.entries;
    } catch (error) {
      const reason =
        error instanceof RemoteBlocklistError
          ? error.message
          : `the blocklist could not be read: ${(error as Error).message}`;
      this.logger.warn(`Remote blocklist sync refused: ${reason}`);
      return this.refuse(settings.url, reason, startedAt);
    }

    const held = await this.prismaService.blockedIdentity.count({
      where: { source: REMOTE_BLOCKLIST_SOURCE },
    });

    if (entries.length === 0) {
      return this.refuse(
        settings.url,
        'the blocklist came back with no entries, so nothing was changed',
        startedAt,
      );
    }
    if (held > 0 && entries.length < Math.floor(held * SHRINK_FLOOR)) {
      return this.refuse(
        settings.url,
        `the blocklist carries ${entries.length} entries where ${held} are held, ` +
          'so nothing was changed',
        startedAt,
      );
    }

    let reconciliation: RemoteBlocklistReconcileResult;
    try {
      reconciliation = await this.blockedIdentityService.reconcileRemoteSet({
        entries: entries.map((entry) => ({
          kind: entry.kind,
          value: entry.value,
          reason: entry.reason,
        })),
        dryRun,
      });
    } catch (error) {
      const reason = `the blocklist could not be applied: ${(error as Error).message}`;
      this.logger.warn(`Remote blocklist sync failed: ${reason}`);
      return this.refuse(settings.url, reason, startedAt);
    }

    const result: BlocklistSyncResult = {
      status: dryRun ? 'preview' : 'applied',
      url: settings.url,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
      total: entries.length,
      added: reconciliation.added,
      removed: reconciliation.removed,
      unchanged: reconciliation.unchanged,
      skipped: reconciliation.skipped,
      rejected: reconciliation.rejected.length,
      reason:
        reconciliation.reasonUpdates > 0
          ? `${reconciliation.reasonUpdates} reasons updated`
          : undefined,
    };

    this.logger.log(
      `Remote blocklist sync ${result.status}: +${result.added}, -${result.removed}, ` +
        `=${result.unchanged}, skipped ${result.skipped}`,
    );
    await this.writeLastResult(result);
    return result;
  }

  /** The last run, from either container. */
  public async getLastResult(): Promise<BlocklistSyncResult | null> {
    return this.rawCacheService.get<BlocklistSyncResult>(LAST_RESULT_KEY);
  }

  /** The settings the next run will use, and what the panel holds now. */
  public async getStatus(): Promise<{
    readonly settings: BlocklistSyncSettings;
    readonly lastResult: BlocklistSyncResult | null;
    readonly heldEntries: number;
  }> {
    const [settings, lastResult, heldEntries] = await Promise.all([
      this.readSettings(),
      this.getLastResult(),
      this.prismaService.blockedIdentity.count({
        where: { source: REMOTE_BLOCKLIST_SOURCE },
      }),
    ]);
    return { settings, lastResult, heldEntries };
  }

  /**
   * The stored settings.
   *
   * A plain read of the row: the settings row is cached by `SettingsService`
   * for five seconds, and this value changes only when an operator saves it.
   */
  public async readSettings(): Promise<BlocklistSyncSettings> {
    const row = await this.prismaService.settings.findFirst({
      orderBy: { id: 'asc' },
      select: { blacklistSyncSettings: true },
    });
    return readBlocklistSyncSettings(row?.blacklistSyncSettings ?? null);
  }

  /**
   * Writes the settings.
   *
   * ONLY through `mutateSettingsRow`: the row's JSON columns are shared by
   * unrelated features, and a write that does not hold the row lock loses
   * somebody else's change (`test/settings-row-write-invariant.spec.ts`
   * enforces it). The merge starts from the row read under that lock and keeps
   * any key this build does not know.
   *
   * The URL is checked by the outbound policy HERE as well as at fetch time,
   * so a URL that can never work is refused at the moment it is saved rather
   * than at the moment the sync quietly fails.
   */
  public async updateSettings(patch: BlocklistSyncSettingsPatch): Promise<BlocklistSyncSettings> {
    if (patch.url !== undefined) {
      const trimmed = patch.url.trim();
      if (trimmed.length === 0) {
        throw new BlocklistSyncSettingsError('the blocklist URL cannot be empty');
      }
      // Checked HERE as well as at fetch time, so a URL that can never work
      // is refused at the moment it is saved rather than at the moment the
      // sync quietly fails every night.
      const target = checkOutboundUrl(trimmed);
      if (!target.ok) {
        throw new BlocklistSyncSettingsError(
          `the blocklist URL was refused: ${describeOutboundUrlRefusal(target.refusal)}`,
        );
      }
    }
    const stored = patch.enabled === undefined && patch.url === undefined
      ? {}
      : {
          ...(patch.enabled === undefined ? {} : { enabled: patch.enabled }),
          ...(patch.url === undefined ? {} : { url: patch.url.trim() }),
        };
    return mutateSettingsRow(this.prismaService, async ({ row, write }) => {
      const source =
        row.blacklistSyncSettings !== null &&
        typeof row.blacklistSyncSettings === 'object' &&
        !Array.isArray(row.blacklistSyncSettings)
          ? { ...(row.blacklistSyncSettings as Record<string, unknown>) }
          : {};
      const next = { ...source, ...stored };
      const settings = readBlocklistSyncSettings(next);
      await write({ blacklistSyncSettings: next as Prisma.InputJsonValue });
      return settings;
    });
  }

  private async refuse(
    url: string,
    reason: string,
    startedAt: number,
  ): Promise<BlocklistSyncResult> {
    const result: BlocklistSyncResult = {
      status: 'refused',
      url,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
      total: 0,
      added: 0,
      removed: 0,
      unchanged: 0,
      skipped: 0,
      rejected: 0,
      reason,
    };
    await this.writeLastResult(result);
    return result;
  }

  private async writeLastResult(result: BlocklistSyncResult): Promise<void> {
    try {
      await this.rawCacheService.set(LAST_RESULT_KEY, result);
    } catch (error) {
      // Best-effort: losing the report must not undo the sync it describes.
      this.logger.warn(
        `Could not mirror the sync result to the cache: ${(error as Error).message}`,
      );
    }
  }
}

/** Where the last run is mirrored, for both containers to read. */
const LAST_RESULT_KEY = 'rezeis:blocklist-sync:last-result';

/**
 * How much of the held list may disappear before the new one is refused.
 *
 * Half. A list that legitimately shrinks by a little still applies; one that
 * collapses does not.
 */
const SHRINK_FLOOR = 0.5;

/** What one run did. */
export interface BlocklistSyncResult {
  readonly status: 'applied' | 'preview' | 'refused';
  readonly url: string;
  readonly finishedAt: string;
  readonly durationMs: number;
  readonly total: number;
  readonly added: number;
  readonly removed: number;
  readonly unchanged: number;
  readonly skipped: number;
  readonly rejected: number;
  readonly reason?: string;
}

/** A setting that cannot be saved, named rather than left to a stack trace. */
export class BlocklistSyncSettingsError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'BlocklistSyncSettingsError';
  }
}
