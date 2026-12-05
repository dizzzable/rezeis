import { promises as fsp } from 'node:fs';

/**
 * Free/total space of the filesystem a path lives on.
 *
 * The dashboard used to read `df -B1 /` — the CONTAINER's root overlay, not the
 * `rezeis-data` volume where backups are written (`docker-compose.yml`:
 * `rezeis-data:/app/data`). A backup volume that filled up was therefore
 * invisible: the one gauge an operator watched never moved, and the first sign
 * of trouble was a `pg_dump`/`tar` failing with ENOSPC. `statfs` answers for a
 * path, so the same numbers can be read for `/app/data` and for the backup
 * directory inside it.
 *
 * `fsp.statfs` is available since Node 18.15 and on Windows since 19.6; the
 * function is looked for rather than assumed, and `null` means "cannot tell"
 * instead of a fabricated zero. Every caller treats `null` as "say nothing"
 * rather than as an alarm.
 */
export interface DiskSpaceSnapshot {
  /** The path the numbers belong to (as given). */
  readonly path: string;
  /** Size of the filesystem in bytes. */
  readonly totalBytes: number;
  /** Bytes an unprivileged process may still write (`bavail`). */
  readonly freeBytes: number;
  /** Bytes the filesystem reports as in use (`blocks - bfree`). */
  readonly usedBytes: number;
  /** Used share of the filesystem, 0–100 with one decimal. */
  readonly usagePercent: number;
}

/** The subset of Node's `StatFs` this module reads. */
interface StatFsLike {
  readonly bsize: number;
  readonly blocks: number;
  readonly bfree: number;
  readonly bavail: number;
}

/**
 * Read free/total space for `target`.
 *
 * `null` when the platform has no `statfs`, the path does not exist, or the
 * answer is nonsense — never throws, because it is called from health and
 * cron paths where a failure to measure must not become a failure of the
 * feature that measures.
 */
export async function readDiskSpace(target: string): Promise<DiskSpaceSnapshot | null> {
  const statfs = (fsp as typeof fsp & { statfs?: (path: string) => Promise<StatFsLike> }).statfs;
  if (typeof statfs !== 'function') return null;
  let stats: StatFsLike;
  try {
    stats = await statfs(target);
  } catch {
    return null;
  }
  const bsize = Number(stats.bsize);
  const blocks = Number(stats.blocks);
  const bfree = Number(stats.bfree);
  const bavail = Number(stats.bavail);
  if (
    ![bsize, blocks, bfree, bavail].every((value) => Number.isFinite(value) && value >= 0) ||
    bsize === 0 ||
    blocks === 0
  ) {
    return null;
  }
  const totalBytes = bsize * blocks;
  const freeBytes = Math.min(bsize * bavail, totalBytes);
  const usedBytes = Math.min(Math.max(bsize * (blocks - bfree), 0), totalBytes);
  return {
    path: target,
    totalBytes,
    freeBytes,
    usedBytes,
    usagePercent: Math.round((usedBytes / totalBytes) * 1000) / 10,
  };
}

/**
 * When a backup volume is "running out".
 *
 * Two thresholds, because one number cannot describe both a small disk and a
 * large one: a 20 GB volume at 12 % free has 2.4 GB left and is perfectly fine,
 * while a 60 GB volume at the same share is nearly out. The share catches the
 * small disk, the absolute floor catches the big one. Both are overridable for
 * a deployment whose uploads volume really is huge.
 */
export const DEFAULT_MIN_FREE_PERCENT = 10;
export const DEFAULT_MIN_FREE_BYTES = 512 * 1024 * 1024;

export interface DiskThresholds {
  readonly minFreePercent: number;
  readonly minFreeBytes: number;
}

/** Thresholds from `BACKUP_MIN_FREE_PERCENT` / `BACKUP_MIN_FREE_BYTES`, clamped to sane ranges. */
export function resolveDiskThresholds(env: NodeJS.ProcessEnv = process.env): DiskThresholds {
  const percent = Number.parseInt(env.BACKUP_MIN_FREE_PERCENT ?? '', 10);
  const bytes = Number.parseInt(env.BACKUP_MIN_FREE_BYTES ?? '', 10);
  return {
    minFreePercent:
      Number.isFinite(percent) && percent >= 0 && percent <= 100
        ? percent
        : DEFAULT_MIN_FREE_PERCENT,
    minFreeBytes:
      Number.isFinite(bytes) && bytes >= 0 ? bytes : DEFAULT_MIN_FREE_BYTES,
  };
}

/** Whether the filesystem behind `snapshot` is below either threshold. */
export function diskSpaceIsLow(
  snapshot: DiskSpaceSnapshot,
  thresholds: DiskThresholds = resolveDiskThresholds(),
): boolean {
  if (snapshot.totalBytes <= 0) return false;
  const freePercent = (snapshot.freeBytes / snapshot.totalBytes) * 100;
  return freePercent < thresholds.minFreePercent || snapshot.freeBytes < thresholds.minFreeBytes;
}
