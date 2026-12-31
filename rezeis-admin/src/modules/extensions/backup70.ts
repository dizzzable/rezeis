import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { type FileHandle, open, statfs, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Prisma } from '@prisma/client';
import { destination } from './storage50';
import { rowBytes50 } from './storage50-query';
import { type Storage50 } from './platform-spec50';
import {
  type Tx50, checkLinks50, destroy50, ident50, lockedCatalog50, migrate50, parseCatalog50,
  reject50, saveCatalog50, schema50, table50,
} from './storage50-schema';

export const chunk70 = 512 * 1024;
export const maximum70 = 300 * 1024 * 1024;
const frame = 2 * 1024 * 1024;
const magic = Buffer.from('RZX70DB1');
const prefix = magic.length + 16;

// Each record is authenticated before parsing, bound to the installation,
// random archive ID and position. Only encrypted records touch scratch space.
function archiveKey(key: string, id: string, header: Buffer) {
  if (key.length < 16 || header.length !== prefix || !header.subarray(0, magic.length).equals(magic)) reject50();
  return createHmac('sha256', key).update('rezeis/backup70\0').update(id).update(header).digest();
}
function nonce(index: number) {
  const b = Buffer.alloc(12);
  b.writeUInt32BE(index, 8);
  return b;
}

export async function export70(tx: Tx50, id: string, key: string, file: {writeFile(data:Buffer):Promise<void>}) {
  const meta = await lockedCatalog50(tx, id, 'offline');
  if (!meta) reject50();
  const header = Buffer.concat([magic, randomBytes(16)]);
  const secret = archiveKey(key, id, header);
  let bytes = 0, index = 0, rows = 0;
  async function write(data: Buffer) {
    bytes += data.length;
    if (bytes > maximum70) reject50();
    await file.writeFile(data);
  }
  async function encode(data: string) {
    const cipher = createCipheriv('aes-256-gcm', secret, nonce(index++));
    const value = Buffer.concat([cipher.update(data), cipher.final()]);
    if (value.length > frame) reject50();
    const length = Buffer.alloc(4);
    length.writeUInt32BE(value.length);
    await write(Buffer.concat([length, value, cipher.getAuthTag()]));
  }
  await write(header);
  await encode(JSON.stringify(meta));
  for (const [i, table] of meta.ceiling.tables.entries()) {
    // Limit both count and payload. The C-collated PK is the seek cursor.
    const ref = table50(id, table.name);
    let principal = '', cursor = '';
    for (;;) {
      const records = await tx.$queryRaw<{ value: string; principal: string; id: string }[]>(Prisma.sql`
        SELECT jsonb_strip_nulls(to_jsonb(t))::text AS value, principal, id FROM ${ref} AS t
        WHERE (principal, id) > (${principal}, ${cursor}) ORDER BY principal, id
        LIMIT ${Math.max(4, Math.floor(1024 / table.columns.length))}`);
      if (!records.length) break;
      const last = records[records.length - 1];
      principal = last.principal;
      cursor = last.id;
      let group: string[] = [], size = 0;
      for (const record of records) {
        const n = Buffer.byteLength(record.value) + 1;
        if (size + n > frame - 64) {
          await encode('[' + i + ',[' + group.join(',') + ']]');
          group = [];
          size = 0;
        }
        size += n;
        group.push(record.value);
      }
      await encode('[' + i + ',[' + group.join(',') + ']]');
      rows += records.length;
    }
  }
  if (rows !== meta.rows) reject50();
  await encode('end');
  return bytes;
}

export async function restore70(tx: Tx50, id: string, spec: Storage50, key: string, file: {
  stat(): Promise<{ size: number }>;
  read(bytes: Buffer, start: number, length: number, offset: number): Promise<{ bytesRead: number }>;
}) {
  const { size } = await file.stat();
  if (size > maximum70) reject50();
  let offset = 0, index = 0;
  async function take(length: number) {
    if (length > frame || offset + length > size) reject50();
    const bytes = Buffer.alloc(length);
    if ((await file.read(bytes, 0, length, offset)).bytesRead !== length) reject50();
    offset += length;
    return bytes;
  }
  const secret = archiveKey(key, id, await take(prefix));
  async function decode() {
    const length = (await take(4)).readUInt32BE();
    const data = await take(length);
    const cipher = createDecipheriv('aes-256-gcm', secret, nonce(index++));
    cipher.setAuthTag(await take(16));
    return Buffer.concat([cipher.update(data), cipher.final()]).toString('utf8');
  }
  const source = parseCatalog50(JSON.parse(await decode()));
  const prior = await lockedCatalog50(tx, id, 'offline');
  const target = destination(prior, source, spec);
  if (target.rows > target.ceiling.maxRows || target.bytes > target.ceiling.maxBytes) reject50();
  const stage = 'stage:' + randomUUID();
  await migrate50(tx, stage, undefined, target.ceiling);
  let count = 0, bytes = 0;
  for (;;) {
    const text = await decode();
    if (text === 'end') break;
    const [i, rows] = JSON.parse(text);
    if (!Number.isInteger(i) || !Array.isArray(rows) || !rows.length || rows.length > 1024) reject50();
    const ref = table50(stage, source.ceiling.tables[i].name);
    const [added] = await tx.$queryRaw<{ rows: number; bytes: number }[]>(Prisma.sql`
      WITH loaded AS (INSERT INTO ${ref} AS t SELECT * FROM jsonb_populate_recordset(NULL::${ref}, ${JSON.stringify(rows)}::jsonb)
        RETURNING ${rowBytes50} AS bytes)
      SELECT count(*)::int AS rows, sum(bytes)::int AS bytes FROM loaded`);
    count += added.rows;
    bytes += added.bytes;
    if (count > target.rows || bytes > target.bytes) reject50();
  }
  if (offset !== size || count !== target.rows || bytes !== target.bytes) reject50();
  await checkLinks50(tx, stage, target.ceiling);
  if (prior) await destroy50(tx, id, prior.ceiling);
  await tx.$executeRaw(Prisma.sql`ALTER SCHEMA ${ident50(schema50(stage))} RENAME TO ${ident50(schema50(id))}`);
  await saveCatalog50(tx, id, target);
}

// One in-flight file per API process. No caller-supplied path. A new
// transfer from the same owner supersedes their abandoned upload.
type Transfer = { owner: string; token: string; total: number; written: number; file: FileHandle; path: string; busy: boolean; idle?: NodeJS.Timeout };
let current: Transfer | undefined;
let opening = false;
let closing: Promise<void> | undefined;
function close(job: Transfer) {
  if (current !== job) return Promise.resolve();
  if (closing) return closing;
  job.busy = true;
  clearTimeout(job.idle);
  closing = job.file.close().then(() => job.path ? unlink(job.path) : undefined)
    .finally(() => { current = undefined; closing = undefined; });
  return closing;
}
async function create(owner: string, total: number) {
  // A fully consumed stream may have emitted close while the OS is still
  // unlinking its file. Wait only for this cleanup, never for a live transfer.
  if (closing) await closing;
  if (opening || current?.busy || (current && current.owner !== owner)) reject50();
  opening = true;
  try {
    if (current) await close(current);
    const space = await statfs(tmpdir());
    if (space.bavail * space.bsize < total + 128 * 1024 * 1024) reject50();
    const path = join(tmpdir(), 'rzx70-' + randomUUID());
    const file = await open(path, 'wx+', 0o600);
    // On Linux keep only the open descriptor, even a process crash leaves
    // no archive behind. Windows removes the private temp file on close.
    const windows = process.platform === 'win32';
    if (!windows) {
      try { await unlink(path); }
      catch (error) { await file.close(); throw error; }
    }
    const job: Transfer = { owner, total, file, path: windows ? path : '', token: randomUUID(), written: 0, busy: true };
    current = job;
    return job;
  } finally { opening = false; }
}

export async function download70(owner: string, write: (file: FileHandle) => Promise<number>) {
  const job = await create(owner, maximum70);
  try {
    const length = await write(job.file);
    const stream = job.file.createReadStream({ start: 0, autoClose: true });
    const timeout = setTimeout(() => stream.destroy(), 5 * 60_000).unref();
    stream.once('close', () => {
      clearTimeout(timeout);
      void close(job).catch(() => undefined);
    });
    return { stream, length };
  } catch (error) { await close(job); throw error; }
}

export async function upload70(owner: string, input: { token?: string; total: number; offset: number },
  data: Buffer, restore: (file: FileHandle) => Promise<void>) {
  const { total, offset, token } = input;
  if (total <= offset || total > maximum70 || offset < 0 || !data.length ||
      data.length !== Math.min(chunk70, total - offset) || (!!token !== !!offset)) reject50();
  const job = token ? current : await create(owner, total);
  if (!job || job.owner !== owner || job.total !== total || job.written !== offset ||
      (token && (job.token !== token || job.busy || opening))) reject50();
  job.busy = true;
  clearTimeout(job.idle);
  try {
    await job.file.writeFile(data);
    job.written += data.length;
    if (job.written === total) {
      await restore(job.file);
      await close(job);
      return { complete: true, offset: total };
    }
    const position = job.written;
    job.busy = false;
    job.idle = setTimeout(() => {
      if (current === job && !job.busy && job.written === position) void close(job).catch(() => undefined);
    }, 120_000).unref();
    return { complete: false, token: job.token, offset: position };
  } catch (error) { await close(job); throw error; }
}
