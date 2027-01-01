import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { storage60, type Storage50 } from './platform-spec50';

export type Tx50 = Prisma.TransactionClient;
export type Table50 = Storage50['tables'][number];
export const hash50 = (text: string) => createHash('sha256').update(text).digest('hex');
export function reject50(): never { throw new Error('EXTENSION_STORAGE_REJECTED'); }
export const schema50 = (id: string) => 'rzx50_' + hash50(id).slice(0, 48);

// SQL identifiers cannot be parameters. Keep every generated identifier in
// one ASCII namespace, well below PostgreSQL's truncation limit. All values
// come through bind variables, including IDs and installation metadata.
export function ident50(name: string) {
  if (!/^[a-z][a-z0-9_]{0,60}$/.test(name)) reject50();
  return Prisma.raw('"' + name + '"');
}
export const column50 = (name: string) => ident50(name === 'id' ? name : 'c_' + name);
export const table50 = (id: string, name: string) => Prisma.sql`${ident50(schema50(id))}.${ident50('t_' + name)}`;
const tag = (kind: string, table: string, field: string) =>
  ident50(kind + '_' + hash50(JSON.stringify([table, field])).slice(0, 32));
const catalog = (id: string) => Prisma.sql`${ident50(schema50(id))}.host_catalog`;

const record = z.strictObject({
  ceiling: storage60,
  active: z.int().positive(),
  history: z.record(z.string().regex(/^[1-9][0-9]{0,6}$/), z.hash('sha256')),
  rows: z.int().min(0).max(1_000_000),
  bytes: z.int().min(0).max(256 * 1024 * 1024),
});
export type Catalog50 = z.infer<typeof record>;
const byName = (a: {name: string}, b: {name: string}) => a.name < b.name ? -1 : a.name === b.name ? 0 : 1;
export function fingerprint50(spec: Storage50) {
  const sorted = [...spec.tables].sort(byName).map(t => ({
    name: t.name, columns: [...t.columns].sort(byName).map(c => [c.name, c.type, c.references ?? '']),
    indexes: [...(t.indexes ?? [])].sort(),
  }));
  return hash50(JSON.stringify([spec.version, spec.maxRows, spec.maxBytes, sorted]));
}
export function parseCatalog50(input: unknown) {
  const parsed = record.safeParse(input);
  if (!parsed.success) reject50();
  const { ceiling, active, history } = parsed.data;
  if (!history[active] || Object.keys(history).length > 256 ||
      Object.keys(history).some(v => Number(v) > ceiling.version) ||
      history[ceiling.version] !== fingerprint50(ceiling)) reject50();
  return parsed.data;
}

// Lock before namespace discovery to cover first install, activation, policy
// changes, revocation and uninstall. Never provision from an API request.
export async function lockedCatalog50(tx: Tx50, id: string, mode: 'online' | 'offline' | 'read' | 'ensure' | 'drop',
  shared = false) {
  if (typeof id !== 'string' || !id || id.length > 128) reject50();
  const [host] = await tx.$queryRaw<{ enabled: boolean; removed: boolean; granted: boolean }[]>`
    SELECT enabled, removed, 'platform.storage' = ANY(grants) AND
      (NOT ${shared} OR 'platform.shared' = ANY(grants)) AS granted
    FROM public.extension_installations WHERE id = ${id} FOR UPDATE`;
  if (!host || (host.removed && mode !== 'drop' && mode !== 'read' && mode !== 'offline') ||
      (mode === 'online' && (!host.enabled || !host.granted)) ||
      ((mode === 'offline' || mode === 'drop' || mode === 'ensure') && host.enabled)) reject50();
  const [exists] = await tx.$queryRaw<{ owned: boolean }[]>`
    SELECT nspowner = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = CURRENT_USER) AS owned
    FROM pg_catalog.pg_namespace WHERE nspname = ${schema50(id)}`;
  if (!exists) return null;
  if (!exists.owned) reject50();
  const [row] = await tx.$queryRaw<{ data: unknown }[]>(Prisma.sql`
    SELECT data FROM ${catalog(id)} WHERE installation_id = ${id}`);
  return parseCatalog50(row?.data);
}

export async function saveCatalog50(tx: Tx50, id: string, data: Catalog50) {
  const saved = await tx.$executeRaw(Prisma.sql`
    INSERT INTO ${catalog(id)}(installation_id, data) VALUES (${id},${JSON.stringify(data)}::jsonb)
    ON CONFLICT (installation_id) DO UPDATE SET data = excluded.data`);
  if (saved !== 1) reject50();
}

export function evolve50(prior: Catalog50 | null, spec: Storage50): Catalog50 {
  const digest = fingerprint50(spec);
  if (prior) {
    if (spec.version <= prior.ceiling.version) {
      // Roll back the logical projection, never the physical tables.
      if (prior.history[spec.version] !== digest) reject50();
      return { ...prior, active: spec.version };
    }
    if (Object.keys(prior.history).length >= 256 || prior.rows > spec.maxRows || prior.bytes > spec.maxBytes) reject50();
    for (const old of prior.ceiling.tables) {
      const current = spec.tables.find(t => t.name === old.name);
      if (!current || old.indexes?.some(key => !current.indexes?.includes(key))) reject50();
      for (const col of old.columns) {
        const next = current.columns.find(c => c.name === col.name);
        if (next?.type !== col.type || next.references !== col.references) reject50();
      }
    }
  }
  return { ceiling: spec, active: spec.version, history: { ...prior?.history, [spec.version]: digest },
    rows: prior?.rows ?? 0, bytes: prior?.bytes ?? 0 };
}

const types = { int: Prisma.sql`integer`, text: Prisma.sql`text COLLATE "C"`, bool: Prisma.sql`boolean` };
// Prefix indexing keeps UTF-8 strings below the B-tree entry limit even
// when 1024 multi-byte characters are used. Compare the full value too.
export function indexKey50(field: string, table: Table50) {
  const col = table.columns.find(c => c.name === field);
  const key = column50(field);
  return col?.type === 'text' && !col.references ? Prisma.sql`left(${key},256)` : key;
}

export async function migrate50(tx: Tx50, id: string, prior: Storage50 | undefined, target: Storage50) {
  if (prior && prior.version >= target.version) return;
  if (!prior) {
    const schema = ident50(schema50(id));
    await tx.$executeRaw(Prisma.sql`CREATE SCHEMA ${schema}`);
    await tx.$executeRaw(Prisma.sql`REVOKE ALL ON SCHEMA ${schema} FROM PUBLIC`);
    await tx.$executeRaw(Prisma.sql`CREATE TABLE ${catalog(id)} (installation_id text PRIMARY KEY, data jsonb NOT NULL)`);
  }
  // Create all tables and columns first, including mutually referencing ones.
  for (const table of target.tables) {
    const ref = table50(id, table.name);
    const old = prior?.tables.find(t => t.name === table.name);
    if (!old) await tx.$executeRaw(Prisma.sql`CREATE TABLE ${ref} (
      principal text COLLATE "C" NOT NULL CHECK (principal ~ '^[0-9a-f]{64}$'),
      id text COLLATE "C" NOT NULL CHECK (id ~ '^[A-Za-z0-9_-]{1,96}$'), PRIMARY KEY(principal,id))`);
    const added = table.columns.filter(c => !old?.columns.some(prev => prev.name === c.name));
    if (added.length) await tx.$executeRaw(Prisma.sql`ALTER TABLE ${ref} ${Prisma.join(added.map(c => {
      const field = column50(c.name);
      const cap = c.type === 'text' ? Prisma.sql`CHECK (length(${field}) <= 1024)` : Prisma.empty;
      return Prisma.sql`ADD COLUMN ${field} ${types[c.type]} ${cap}`;
    }))}`);
    for (const key of table.indexes ?? []) {
      if (!old?.indexes?.includes(key)) await tx.$executeRaw(Prisma.sql`
        CREATE INDEX ${tag('i', table.name, key)} ON ${ref} (principal,${indexKey50(key, table)},id)`);
    }
  }
  for (const t of target.tables) {
    const old = prior?.tables.find(o => o.name === t.name);
    const refs = t.columns.filter(c => c.references && !old?.columns.some(o => o.name === c.name));
    if (refs.length) await tx.$executeRaw(Prisma.sql`ALTER TABLE ${table50(id, t.name)} ${Prisma.join(refs.map(c =>
      Prisma.sql`ADD CONSTRAINT ${tag('fk', t.name, c.name)} FOREIGN KEY (principal,${column50(c.name)})
        REFERENCES ${table50(id, c.references!)}(principal,id) DEFERRABLE INITIALLY DEFERRED`))}`);
  }
}

export async function checkLinks50(tx: Tx50, id: string, spec: Storage50) {
  const names = spec.tables.flatMap(t => t.columns.filter(c => c.references).map(c =>
    Prisma.sql`${ident50(schema50(id))}.${tag('fk', t.name, c.name)}`));
  if (!names.length) return;
  await tx.$executeRaw(Prisma.sql`SET CONSTRAINTS ${Prisma.join(names)} IMMEDIATE`);
  await tx.$executeRaw(Prisma.sql`SET CONSTRAINTS ${Prisma.join(names)} DEFERRED`);
}

export async function destroy50(tx: Tx50, id: string, spec: Storage50) {
  // Drop mutually referencing tables in a single RESTRICT command. A foreign
  // object outside this namespace must roll the entire operation back.
  // The intent may be removal, import or an atomic schema replacement.
  // Never bring a participant's stale revision across those boundaries.
  await tx.$executeRaw`DELETE FROM extension_revisions90 WHERE installation_id=${id}`;
  const tables = spec.tables.map(t => table50(id, t.name));
  await tx.$executeRaw(Prisma.sql`DROP TABLE ${Prisma.join([...tables, catalog(id)])} RESTRICT`);
  await tx.$executeRaw(Prisma.sql`DROP SCHEMA ${ident50(schema50(id))} RESTRICT`);
}
