import { promises as fsp } from 'node:fs';
import * as path from 'node:path';

import type { SystemLogEntryInterface } from '../services/system-logs.service';

/**
 * On-disk copy of the panel's log stream.
 *
 * The ring buffer is in-memory per process (`SYSTEM_LOG_SERVICE` deliberately
 * keeps it that way), so it is lost on restart AND — more importantly — the
 * worker process's lines never reached the admin page at all: `worker.ts` never
 * installed the Nest logger, and even if it had, its buffer lives in another
 * container. Two processes write one file on the shared `rezeis-data` volume,
 * which is what makes the worker's log readable from the panel.
 *
 * Off unless the deployment is production or a path is named explicitly, so a
 * unit test or a developer run never litters the filesystem.
 */
export function resolveSystemLogFilePath(env: NodeJS.ProcessEnv = process.env): string | null {
  const explicit = (env.SYSTEM_LOG_FILE ?? '').trim();
  if (explicit.length > 0) {
    return explicit.toLowerCase() === 'off' ? null : path.resolve(explicit);
  }
  const dir = (env.SYSTEM_LOG_DIR ?? '').trim();
  if (dir.length > 0) return path.join(path.resolve(dir), 'panel.log');
  return env.NODE_ENV === 'production' ? path.join('/app/data/logs', 'panel.log') : null;
}

/** Rotate at 10 MB; the buffer is 5 000 lines, so one rotated file is enough history for support. */
export const SYSTEM_LOG_FILE_MAX_BYTES = 10 * 1024 * 1024;

/** How much of the tail a single read may pull back. */
export const SYSTEM_LOG_FILE_TAIL_BYTES = 256 * 1024;

/** One line, as the file and the export both spell it. */
export function formatSystemLogLine(entry: SystemLogEntryInterface): string {
  const context = entry.context ?? '-';
  const base = `${entry.timestamp} ${entry.level.toUpperCase().padEnd(7)} ${context} ${entry.message}`;
  return entry.stack ? `${base}\n${entry.stack}` : base;
}

/**
 * Append one line, serialised through a module-level chain.
 *
 * `appendFile` calls issued in parallel interleave at the OS boundary for large
 * writes; chaining is what keeps a multi-line stack contiguous. A write failure
 * is swallowed: the API page must keep working when the volume is read-only, and
 * logging about logging is how a logger takes the process down.
 */
let writeChain: Promise<void> = Promise.resolve();

export function appendSystemLogLine(filePath: string | null, line: string): void {
  if (filePath === null) return;
  writeChain = writeChain
    .then(() => appendWithRotation(filePath, `${line}\n`))
    .catch((): void => undefined);
}

async function appendWithRotation(filePath: string, payload: string): Promise<void> {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  let size = 0;
  try {
    size = (await fsp.stat(filePath)).size;
  } catch {
    size = 0;
  }
  if (size > 0 && size + Buffer.byteLength(payload) > SYSTEM_LOG_FILE_MAX_BYTES) {
    const rotated = `${filePath}.1`;
    await fsp.unlink(rotated).catch((): void => undefined);
    await fsp.rename(filePath, rotated).catch((): void => undefined);
  }
  await fsp.appendFile(filePath, payload, { mode: 0o600 });
}

export interface SystemLogFileTail {
  /** The file that was read, for the operator to find on the server. */
  readonly path: string | null;
  /** Whether the file could be read at all. */
  readonly available: boolean;
  readonly lines: readonly string[];
}

/**
 * The last `maxLines` non-empty lines of the shared log file.
 *
 * Reads a bounded tail rather than the whole file: this is called from the admin
 * page's polling loop, and a 10 MB read per poll is a denial of service on
 * itself.
 */
export async function readSystemLogFileTail(
  filePath: string | null,
  maxLines = 200,
): Promise<SystemLogFileTail> {
  if (filePath === null) return { path: null, available: false, lines: [] };
  const limit = Math.min(Math.max(Math.trunc(maxLines), 1), 2_000);
  try {
    const handle = await fsp.open(filePath, 'r');
    try {
      const stat = await handle.stat();
      const start = Math.max(0, stat.size - SYSTEM_LOG_FILE_TAIL_BYTES);
      const length = stat.size - start;
      if (length === 0) return { path: filePath, available: true, lines: [] };
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, start);
      const text = buffer.toString('utf8');
      // A tail that starts mid-line would show a truncated first record.
      const parts = text.split(/\r?\n/u).filter((line) => line.length > 0);
      const lines = start > 0 ? parts.slice(1) : parts;
      return { path: filePath, available: true, lines: lines.slice(-limit) };
    } finally {
      await handle.close();
    }
  } catch {
    return { path: filePath, available: false, lines: [] };
  }
}
