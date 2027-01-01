import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { operations90, storage60, writes90, validOperations50, type Storage50 } from './platform-spec50';
import { query50, rowBytes50, type Row50 } from './storage50-query';
import {
  checkLinks50, destroy50, evolve50, fingerprint50, hash50, lockedCatalog50, migrate50,
  parseCatalog50, reject50, saveCatalog50, table50, type Catalog50, type Tx50,
} from './storage50-schema';

export type StorageStats50 = { version: number; rows: number; bytes: number; tables: number;
  maxRows: number; maxBytes: number };
const maxBackup = 16 * 1024 * 1024;
const header = Buffer.from('RZX50DB1\n');

// Require the host's interactive transaction. Failure of even the last
// operation (including constraints or result limits) cancels the entire
// batch. Never expose DB detail, parameters or raw identifiers to a guest.
async function atomic<T>(tx: Tx50, fn: () => Promise<T>): Promise<T> {
  await tx.$executeRaw`SAVEPOINT extension_storage50`;
  try {
    const result = await fn();
    await tx.$executeRaw`RELEASE SAVEPOINT extension_storage50`;
    return result;
  } catch {
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT extension_storage50`;
    await tx.$executeRaw`RELEASE SAVEPOINT extension_storage50`;
    return reject50();
  }
}

export async function ensureStorage50(tx: Tx50, installationId: string, spec: Storage50): Promise<void> {
  return atomic(tx, async () => {
    const requested = storage60.parse(spec);
    const prior = await lockedCatalog50(tx, installationId, 'ensure');
    const current = evolve50(prior, requested);
    await migrate50(tx, installationId, prior?.ceiling, current.ceiling);
    await saveCatalog50(tx, installationId, current);
  });
}

export async function executeStorage50(tx: Tx50, installationId: string, spec: Storage50,
  principal: string, operations: unknown, caps?: { maxRows: number; maxBytes: number }, membership = ''): Promise<Row50[][]> {
  return atomic(tx, async () => {
    const requested = storage60.parse(spec);
    const ops = operations90.parse(operations);
    if (typeof principal !== 'string' || !principal.trim() || principal.length > 256 ||
        !validOperations50(requested, ops)) reject50();
    const meta = await lockedCatalog50(tx, installationId, 'online', principal === 'shared:all');
    if (!meta || meta.active !== requested.version || meta.history[requested.version] !== fingerprint50(requested)) reject50();
    const scope = hash50(JSON.stringify(['storage50', installationId, principal]));
    const subject = hash50(membership);
    const compare = ops.some(op => op.op === 'expect');
    const cas = compare || ops.some(op => op.op === 'revision');
    const query = ops.some(op => op.op === 'page' || op.op === 'aggregate');
    if ((compare && (!ops.some(writes90) || ops.some((op,i) => op.op === 'expect' && i !== 0))) ||
        (cas && principal === 'shared:all') || ops.filter(op=>op.op==='aggregate').length>4) reject50();
    // The host row above stays locked through the whole transaction. All
    // writers, including event handlers without CAS, invalidate a prior read.
    let generation = 0;
    let revision: string | null = null;
    if (cas || query) {
      const [host] = await tx.$queryRaw<{generation:number; grants:string[]}[]>`
        SELECT generation, grants FROM extension_installations WHERE id=${installationId}`;
      if (!host || (cas && !host.grants.includes('platform.cas')) ||
          (query && !host.grants.includes('platform.query'))) reject50();
      generation = host.generation;
      if (cas) {
        const [record] = await tx.$queryRaw<{ revision:string }[]>`
          SELECT revision::text FROM extension_revisions90 WHERE installation_id=${installationId}
            AND generation=${generation} AND scope=${scope} AND membership=${subject}`;
        if (compare && !record) reject50();
        revision = record?.revision ?? randomUUID();
      }
    }
    let rows = meta.rows, bytes = meta.bytes, writes = false, size = 10;
    const reply: Row50[][] = [];
    for (const op of ops) {
      if (op.op === 'expect' || op.op === 'revision') {
        if (!revision || (op.op === 'expect' && op.revision !== revision)) reject50();
        const result = [{revision}];
        size += Buffer.byteLength(JSON.stringify(result)) + 1;
        if (size > 65536) reject50();
        reply.push(result);
        continue;
      }
      const table = requested.tables.find(t => t.name === op.table) ?? reject50();
      const delta = await query50(tx, installationId, scope, table, op);
      if (writes90(op) && !writes) {
        writes = true;
        if (cas) revision = randomUUID();
      }
      rows += delta.rows;
      bytes += delta.bytes;
      size += Buffer.byteLength(JSON.stringify(delta.result)) + 1;
      if (size > 65536 || rows < 0 || bytes < 0) reject50();
      reply.push(delta.result);
    }
    if (writes) {
      // Old revisions can read and reduce a retained over-quota store, but
      // cannot grow it or bypass a tighter quota on the latest revision.
      if (rows > Math.max(meta.rows, Math.min(caps?.maxRows ?? requested.maxRows, requested.maxRows, meta.ceiling.maxRows)) ||
          bytes > Math.max(meta.bytes, Math.min(caps?.maxBytes ?? requested.maxBytes, requested.maxBytes, meta.ceiling.maxBytes))) reject50();
      await checkLinks50(tx, installationId, meta.ceiling);
      await saveCatalog50(tx, installationId, { ...meta, rows, bytes });
    }
    if (cas) {
      if (!revision || !generation) reject50();
      await tx.$executeRaw`INSERT INTO extension_revisions90 (installation_id,generation,scope,revision,membership)
        VALUES (${installationId},${generation},${scope},${revision}::uuid,${subject})
        ON CONFLICT (installation_id,scope) DO UPDATE SET revision=EXCLUDED.revision,generation=EXCLUDED.generation,membership=EXCLUDED.membership
        WHERE extension_revisions90.revision <> EXCLUDED.revision OR extension_revisions90.generation <> EXCLUDED.generation`;
    } else if (writes) {
      await tx.$executeRaw`UPDATE extension_revisions90 SET revision=${randomUUID()}::uuid
        WHERE installation_id=${installationId} AND scope=${scope}`;
    }
    if (Buffer.byteLength(JSON.stringify({rows:reply})) > 65536) reject50();
    return reply;
  });
}

export async function statsStorage50(tx: Tx50, installationId: string): Promise<StorageStats50> {
  return atomic(tx, async () => {
    const meta = await lockedCatalog50(tx, installationId, 'read');
    if (!meta) return { version: 0, rows: 0, bytes: 0, tables: 0, maxRows: 0, maxBytes: 0 };
    const { version, tables, maxRows, maxBytes } = meta.ceiling;
    return { version, rows: meta.rows, bytes: meta.bytes, tables: tables.length, maxRows, maxBytes };
  });
}

export async function dropStorage50(tx: Tx50, installationId: string): Promise<void> {
  return atomic(tx, async () => {
    const meta = await lockedCatalog50(tx, installationId, 'drop');
    if (meta) await destroy50(tx, installationId, meta.ceiling);
  });
}

function seal(installationId: string, key: string, payload: Buffer) {
  if (typeof key !== 'string' || key.length < 16) reject50();
  return createHmac('sha256', key).update('rezeis/extension-storage50/v1\0')
    .update(JSON.stringify(installationId)).update('\0').update(payload).digest();
}

export async function exportStorage50(tx: Tx50, installationId: string, key: string): Promise<Buffer> {
  return atomic(tx, async () => {
    const meta = await lockedCatalog50(tx, installationId, 'offline');
    if (!meta) reject50();
    // Large installations use the operator's streaming PostgreSQL backup.
    if (meta.bytes > maxBackup) reject50();
    const tables: unknown[][] = [];
    for (const table of meta.ceiling.tables) {
      const rows = await tx.$queryRaw<{ value: unknown }[]>(Prisma.sql`
        SELECT jsonb_strip_nulls(to_jsonb(t)) AS value FROM ${table50(installationId, table.name)} AS t
        ORDER BY principal, id`);
      tables.push(rows.map(r => r.value));
    }
    const payload = Buffer.from(JSON.stringify({ meta, tables }));
    if (payload.length + header.length + 32 > maxBackup) reject50();
    return Buffer.concat([header, seal(installationId, key, payload), payload]);
  });
}

function unpack(installationId: string, key: string, archive: Buffer) {
  if (!Buffer.isBuffer(archive) || archive.length <= header.length + 32 || archive.length > maxBackup ||
      !archive.subarray(0, header.length).equals(header)) reject50();
  const payload = archive.subarray(header.length + 32);
  if (!timingSafeEqual(archive.subarray(header.length, header.length + 32), seal(installationId, key, payload))) reject50();
  const { meta, tables } = JSON.parse(payload.toString()) as { meta: unknown; tables: unknown[][] };
  const source = parseCatalog50(meta);
  if (!Array.isArray(tables) || tables.length !== source.ceiling.tables.length ||
      !tables.every(Array.isArray) || tables.reduce((n, table) => n + table.length, 0) !== source.rows) reject50();
  return { source, tables };
}

export function destination(previous: Catalog50 | null, source: Catalog50, requested: Storage50) {
  if (!previous) return evolve50(source, requested);
  const [newer, older] = previous.ceiling.version > source.ceiling.version ? [previous, source] : [source, previous];
  if (Object.entries(older.history).some(([v, digest]) => newer.history[v] !== digest)) reject50();
  return evolve50({ ...newer, rows: source.rows, bytes: source.bytes }, requested);
}

export async function restoreStorage50(tx: Tx50, installationId: string, spec: Storage50,
  archive: Buffer, key: string): Promise<void> {
  return atomic(tx, async () => {
    const { source, tables } = unpack(installationId, key, archive);
    const prior = await lockedCatalog50(tx, installationId, 'offline');
    const target = destination(prior, source, storage60.parse(spec));
    if (target.rows > target.ceiling.maxRows || target.bytes > target.ceiling.maxBytes) reject50();
    // Keep all physical columns from the newest known version. The operator
    // has explicitly chosen to replace data, including rows absent in backup.
    if (prior) await destroy50(tx, installationId, prior.ceiling);
    await migrate50(tx, installationId, undefined, target.ceiling);
    let count = 0, bytes = 0;
    for (const [i, table] of source.ceiling.tables.entries()) {
      const ref = table50(installationId, table.name);
      for (let offset = 0; offset < tables[i].length; offset += 256) {
        const batch = JSON.stringify(tables[i].slice(offset, offset + 256));
        const [added] = await tx.$queryRaw<{ rows: number; bytes: number }[]>(Prisma.sql`
          WITH loaded AS (INSERT INTO ${ref} AS t SELECT * FROM jsonb_populate_recordset(NULL::${ref}, ${batch}::jsonb)
            RETURNING ${rowBytes50} AS bytes)
          SELECT count(*)::int AS rows, sum(bytes)::int AS bytes FROM loaded`);
        count += added.rows;
        bytes += added.bytes;
      }
    }
    if (count !== target.rows || bytes !== target.bytes) reject50();
    await checkLinks50(tx, installationId, target.ceiling);
    await saveCatalog50(tx, installationId, target);
  });
}
