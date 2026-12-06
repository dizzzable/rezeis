import { spawn } from 'node:child_process';
import { createReadStream, promises as fsp } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';

/**
 * Asset (uploads) half of a backup.
 *
 * A `.sql.gz` dump is the database and nothing else: the panel's images,
 * support attachments and branding files live on the same `rezeis-data` volume
 * (`data/uploads/<feature>/…`, `data/support-attachments`) and used to be
 * outside every backup. Restoring an archive therefore left rows pointing at
 * files that no longer existed — the page rendered broken images and nothing
 * said why.
 *
 * The archive format is a plain `tar.gz` with exactly two top-level members:
 *
 *     uploads/…
 *     support-attachments/…
 *
 * `tar` is used rather than a library so the bytes match what any operator can
 * inspect with `tar -tzf`, on the same principle as `pg_dump`/`psql` in
 * `backup.service.ts`. Both sides of the archive are validated: creation only
 * names existing directories, and extraction refuses a member that is not one
 * of those two prefixes (or the empty-marker file) — a tarball is otherwise a
 * write-anywhere primitive, because `tar` happily stores `../../etc/…`.
 */

/** Top-level member names an assets archive may contain. */
export const ASSET_DIRECTORY_NAMES = ['uploads', 'support-attachments'] as const;

export type AssetDirectoryName = (typeof ASSET_DIRECTORY_NAMES)[number];

/**
 * Member written when there is nothing to archive (a fresh install with no
 * uploads yet). `tar` refuses to write an archive with no members, and an empty
 * gzip file is not a valid tarball, so the marker keeps every archive
 * structurally identical.
 */
export const ASSETS_ARCHIVE_MARKER = '.rezeis-assets-empty';

/** Result of one `tar` invocation. */
export interface TarResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Swappable runner so tests never need a real `tar` binary. */
export type TarRunner = (args: readonly string[]) => Promise<TarResult>;

/** Default runner: spawn `tar` and collect its output. */
export const spawnTar: TarRunner = (args) =>
  new Promise<TarResult>((resolve, reject) => {
    const child = spawn('tar', [...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.stdout.on('error', () => undefined);
    child.stderr.on('error', () => undefined);
    child.on('error', (error) => reject(new Error(`tar spawn failed: ${error.message}`)));
    child.on('close', (code, signal) => {
      resolve({
        code: code ?? (signal ? 1 : 0),
        stdout,
        stderr,
      });
    });
  });

/** A missing/invalid tar executable or a failed run, with tar's own message. */
export class AssetsArchiveError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'AssetsArchiveError';
  }
}

/** The data root the two asset directories live under. */
export function resolveAssetsDataRoot(): string {
  const override = (process.env.REZEIS_DATA_DIR ?? '').trim();
  if (override.length > 0) return path.resolve(override);
  return path.resolve(process.cwd(), 'data');
}

/** `data/uploads`, or `ADMIN_UPLOADS_DIR` when the operator moved it. */
export function resolveUploadsDirectory(): string {
  const override = (process.env.ADMIN_UPLOADS_DIR ?? '').trim();
  if (override.length > 0) return path.resolve(override);
  return path.resolve(process.cwd(), 'data', 'uploads');
}

/** `data/support-attachments`, or `SUPPORT_ATTACHMENTS_DIR`. */
export function resolveSupportAttachmentsDirectory(): string {
  const override = (process.env.SUPPORT_ATTACHMENTS_DIR ?? '').trim();
  if (override.length > 0) return path.resolve(override);
  return path.resolve(process.cwd(), 'data', 'support-attachments');
}

/** Directory name → absolute path on this host. */
export function resolveAssetDirectory(name: AssetDirectoryName): string {
  return name === 'uploads' ? resolveUploadsDirectory() : resolveSupportAttachmentsDirectory();
}

/**
 * Companion assets file for a `FULL` dump.
 *
 * `rezeis-full-2026.sql.gz` → `rezeis-full-2026.assets.tar.gz`. The record's
 * `filename` stays the SQL file (that is what restore feeds `psql` and what
 * Telegram receives), and the companion is derived, so an old record without
 * one simply has no assets to restore.
 */
export function assetsCompanionFilename(dumpFilename: string): string {
  return dumpFilename.replace(/\.sql\.gz$/i, '.assets.tar.gz');
}

/** Whether a stored filename is an assets archive rather than a SQL dump. */
export function isAssetsArchiveFilename(filename: string): boolean {
  return /\.tar\.gz$/i.test(filename);
}

/** Sidecar file carrying the provenance stamp for an assets archive. */
export function provenanceSidecarPath(archivePath: string): string {
  return `${archivePath}.provenance`;
}

/**
 * Whether one member is safe to write under the data root.
 *
 * Accepts the empty marker, or `<uploads|support-attachments>/…` with no empty
 * segment and no `..`. Absolute paths, drive letters, backslashes used as
 * separators and `./` prefixes are rejected rather than normalised into
 * something acceptable: `tar` already normalises too, in ways this code has no
 * business guessing at.
 */
export function isSafeAssetMember(rawMember: string): boolean {
  const member = rawMember.trim();
  if (member.length === 0) return false;
  if (member.includes('\\')) return false;
  if (member.includes('\0')) return false;
  if (member.startsWith('/') || /^[A-Za-z]:/.test(member)) return false;
  const withoutTrailingSlash = member.endsWith('/') ? member.slice(0, -1) : member;
  if (withoutTrailingSlash === ASSETS_ARCHIVE_MARKER) return true;
  const segments = withoutTrailingSlash.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return false;
  const top = segments[0];
  return top === 'uploads' || top === 'support-attachments';
}

/** Parse `tar -tzf` output into member names, dropping empty lines. */
export function parseTarListing(stdout: string): string[] {
  return stdout
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/**
 * Whether a file is gzip-compressed TAR (an assets archive), sniffed from the
 * first decompressed bytes rather than trusted from its name.
 *
 * The upload route gives every upload a generated `.sql.gz` name, so the
 * extension cannot answer this: an operator restoring the files half of a FULL
 * backup uploads a tarball through the same form, and feeding it to `psql` is
 * exactly the mistake this check exists to prevent. A tar header carries
 * `ustar` at offset 257; anything shorter or non-tar answers false.
 */
export async function isTarGzFile(filePath: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const input = createReadStream(filePath);
    const gunzip = zlib.createGunzip();
    let collected = Buffer.alloc(0);
    let settled = false;
    const finish = (value: boolean): void => {
      if (settled) return;
      settled = true;
      input.destroy();
      gunzip.destroy();
      resolve(value);
    };
    input.on('error', () => finish(false));
    gunzip.on('error', () => finish(false));
    gunzip.on('data', (chunk: Buffer) => {
      collected = Buffer.concat([collected, chunk]);
      if (collected.length >= 262) finish(collected.toString('latin1', 257, 262) === 'ustar');
    });
    gunzip.on('end', () => finish(false));
    input.pipe(gunzip);
  });
}

/** Thrown when an archive holds a member outside the two asset prefixes. */
export class UnsafeAssetsArchiveError extends Error {
  public constructor(public readonly member: string) {
    super(`Assets archive contains an unsafe member: ${member}`);
    this.name = 'UnsafeAssetsArchiveError';
  }
}

/** List the archive's members through `tar -tzf`. */
export async function listAssetsArchiveMembers(
  archivePath: string,
  runTar: TarRunner = spawnTar,
): Promise<string[]> {
  const result = await runTar(['-tzf', archivePath]);
  if (result.code !== 0) {
    throw new AssetsArchiveError(
      `Could not read the assets archive (tar exited ${result.code}): ${result.stderr.trim() || 'unknown error'}`,
    );
  }
  return parseTarListing(result.stdout);
}

/**
 * The type column of a `tar -tv` line: one type letter, then nine permission
 * characters. Only a line in that shape is read as a verbose entry.
 */
const VERBOSE_ENTRY = /^([-dlhcbpsCDMNSV])[rwxsStT-]{9}\s/u;

/**
 * Refuse every member that is not a plain file or a directory: a symlink or a
 * hard link (its target could point anywhere outside the asset directories and
 * the restore's recursive copy would carry it in), a device, a FIFO. Assets are
 * plain files, so nothing legitimate is lost. Read from `tar -tvzf`, whose
 * first character is the member's type; a run that fails is refused too.
 */
async function assertOnlyPlainMembers(archivePath: string, runTar: TarRunner): Promise<void> {
  const result = await runTar(['-tvzf', archivePath]);
  if (result.code !== 0) {
    throw new AssetsArchiveError(
      `Could not read the assets archive (tar exited ${result.code}): ${result.stderr.trim() || 'unknown error'}`,
    );
  }
  for (const line of parseTarListing(result.stdout)) {
    const entry = VERBOSE_ENTRY.exec(line);
    // A line we cannot read the type of is refused, not skipped: fail closed.
    if (entry === null) throw new UnsafeAssetsArchiveError(line);
    const type = entry[1];
    if (type !== '-' && type !== 'd') throw new UnsafeAssetsArchiveError(line);
  }
}

/**
 * Read the member list and refuse the archive outright if it is not a readable
 * archive with members, or if any member could escape the two asset
 * directories.
 *
 * An EMPTY listing is refused, not accepted. GNU tar reads a file that is not a
 * tar archive at all — a short text, a few hundred plain bytes, even after gzip —
 * as an empty archive and exits 0 with nothing on stdout, so "tar did not
 * complain" proves nothing. A real assets archive always has members: the
 * directories, or the marker file when there was nothing to archive.
 */
export async function inspectAssetsArchive(
  archivePath: string,
  runTar: TarRunner = spawnTar,
): Promise<readonly string[]> {
  const members = await listAssetsArchiveMembers(archivePath, runTar);
  if (members.length === 0) {
    throw new AssetsArchiveError('The file has no archive members, so it is not a tar archive');
  }
  for (const member of members) {
    if (!isSafeAssetMember(member)) throw new UnsafeAssetsArchiveError(member);
  }
  await assertOnlyPlainMembers(archivePath, runTar);
  return members;
}

/**
 * Write `destination` from the present asset directories.
 *
 * `-C <parent> <name>` for each directory, so the archive always stores
 * `uploads/…` / `support-attachments/…` regardless of where the operator
 * mounted those directories. A directory that does not exist is skipped, and
 * when none exist the marker file is archived instead.
 */
export async function createAssetsArchive(
  destination: string,
  runTar: TarRunner = spawnTar,
): Promise<void> {
  await fsp.mkdir(path.dirname(destination), { recursive: true });
  const present: Array<{ readonly name: AssetDirectoryName; readonly absolutePath: string }> = [];
  for (const name of ASSET_DIRECTORY_NAMES) {
    const absolutePath = resolveAssetDirectory(name);
    try {
      const stat = await fsp.stat(absolutePath);
      if (stat.isDirectory()) present.push({ name, absolutePath });
    } catch {
      // Missing directory: simply not part of this archive.
    }
  }

  const args: string[] = ['-czf', destination];
  let staging: string | null = null;
  if (present.length === 0) {
    staging = await fsp.mkdtemp(path.join(os.tmpdir(), 'rezeis-assets-'));
    await fsp.writeFile(path.join(staging, ASSETS_ARCHIVE_MARKER), '');
    args.push('-C', staging, ASSETS_ARCHIVE_MARKER);
  } else {
    for (const entry of present) {
      args.push('-C', path.dirname(entry.absolutePath), path.basename(entry.absolutePath));
    }
  }

  try {
    const result = await runTar(args);
    if (result.code !== 0) {
      throw new AssetsArchiveError(
        `Could not write the assets archive (tar exited ${result.code}): ${result.stderr.trim() || 'unknown error'}`,
      );
    }
  } finally {
    if (staging !== null) {
      await fsp.rm(staging, { recursive: true, force: true }).catch((): void => undefined);
    }
  }
}

/**
 * Extract a validated archive into a staging directory, then copy each
 * top-level asset directory into the location this deployment actually uses.
 *
 * Copying rather than extracting straight into the data root is what makes an
 * `ADMIN_UPLOADS_DIR` / `SUPPORT_ATTACHMENTS_DIR` override work: the archive's
 * member names describe the feature, not the mount point.
 *
 * Returns the number of files copied.
 */
export async function extractAssetsArchive(
  archivePath: string,
  runTar: TarRunner = spawnTar,
): Promise<{ readonly files: number }> {
  await inspectAssetsArchive(archivePath, runTar);

  const staging = await fsp.mkdtemp(path.join(os.tmpdir(), 'rezeis-assets-restore-'));
  try {
    const result = await runTar(['-xzf', archivePath, '-C', staging]);
    if (result.code !== 0) {
      throw new AssetsArchiveError(
        `Could not extract the assets archive (tar exited ${result.code}): ${result.stderr.trim() || 'unknown error'}`,
      );
    }

    let files = 0;
    for (const name of ASSET_DIRECTORY_NAMES) {
      const source = path.join(staging, name);
      try {
        const stat = await fsp.stat(source);
        if (!stat.isDirectory()) continue;
      } catch {
        continue;
      }
      const destination = resolveAssetDirectory(name);
      await fsp.mkdir(destination, { recursive: true });
      await fsp.cp(source, destination, { recursive: true, force: true });
      files += await countFiles(source);
    }
    return { files };
  } finally {
    await fsp.rm(staging, { recursive: true, force: true }).catch((): void => undefined);
  }
}

async function countFiles(directory: string): Promise<number> {
  let total = 0;
  const entries = await fsp.readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) total += await countFiles(entryPath);
    else total += 1;
  }
  return total;
}
