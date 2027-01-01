import { Prisma } from '@prisma/client';
import type { Operation90 } from './platform-spec50';
import { column50, ident50, indexKey50, reject50, table50, type Table50, type Tx50 } from './storage50-schema';

type Value50 = string | number | boolean | null;
export type Row50 = Record<string, Value50>;
type Count = { bytes: number };
type Write = Count & { result: Row50 };
export const rowBytes50 = Prisma.sql`octet_length(jsonb_strip_nulls(to_jsonb(t))::text)::integer`;

function projection(table: Table50) {
  // SELECT * would leak principal and fields added after the active version.
  return Prisma.join([Prisma.sql`id`, ...table.columns.map(c => Prisma.sql`${column50(c.name)} AS ${ident50(c.name)}`)]);
}
function compare(table: Table50, key: string, value: Value50) {
  const field = column50(key);
  if (value === null) return Prisma.sql`${field} IS NULL`;
  const col = table.columns.find(c => c.name === key);
  if (col?.type === 'text' && !col.references) {
    return Prisma.sql`${indexKey50(key, table)} = left(${value}::text,256) AND ${field} = ${value}`;
  }
  return Prisma.sql`${field} = ${value}`;
}

// Only called with a validated declaration and a bound operation. SQL
// structure is fixed here; the Kit's authoring syntax is never executed.
export async function query50(tx: Tx50, id: string, principal: string, table: Table50, op: Exclude<Operation90,{op:'revision'|'expect'}>) {
  const ref = table50(id, table.name);
  if (op.op === 'page' || op.op === 'aggregate') {
    const where = Object.entries(op.where ?? {}).map(([key, value]) => compare(table,key,value));
    const filters = where.length ? Prisma.sql`AND ${Prisma.join(where,' AND ')}` : Prisma.empty;
    if (op.op === 'page') {
      const result = await tx.$queryRaw<Row50[]>(Prisma.sql`
        SELECT ${projection(table)} FROM ${ref} AS t WHERE principal=${principal}
          AND t.id > ${op.after} ${filters} ORDER BY t.id LIMIT ${op.limit}::int`);
      return { result, rows:0, bytes:0 };
    }
    const col = op.column ? column50(op.column) : Prisma.empty;
    const metric = {
      count: Prisma.sql`count(*)::int`, min: Prisma.sql`min(${col})`, max: Prisma.sql`max(${col})`,
      sum: Prisma.sql`sum(${col})::text`,
      // avg(int) may round a large mean to eight places before the final
      // rounding. Keep 16 fractional places for up to 1M i32 values.
      avg: Prisma.sql`round(sum(${col})::numeric(32,16) / nullif(count(${col}),0),6)::text`,
    }[op.fn];
    const result = await tx.$queryRaw<Row50[]>(Prisma.sql`
      SELECT ${metric} AS value FROM ${ref} AS t WHERE principal=${principal} ${filters}`);
    return { result, rows:0, bytes:0 };
  }
  if (op.op === 'list' || op.op === 'get') {
    const filter = op.op === 'list' ? op.where : { id: op.id };
    const conditions = Object.entries(filter ?? {}).map(([key, value]) => compare(table, key, value));
    const sort = op.op === 'list' ? op.orderBy ?? 'id' : 'id';
    const direction = op.op === 'list' && op.desc ? Prisma.sql`DESC` : Prisma.sql`ASC`;
    // An output alias named c_xp may coexist with the physical column c_xp
    // of field xp. ORDER BY must never resolve to the output alias instead.
    const indexedText = table.columns.some(c => c.name === sort && c.type === 'text' && !c.references);
    const prefix = indexedText ? Prisma.sql`left(t.${column50(sort)},256) ${direction},` : Prisma.empty;
    const order = sort === 'id' ? Prisma.sql`t.id ${direction}`
      : Prisma.sql`${prefix} t.${column50(sort)} ${direction}, t.id`;
    const limit = op.op === 'list' ? op.limit ?? 20 : 1;
    const result = await tx.$queryRaw<Row50[]>(Prisma.sql`
      SELECT ${projection(table)} FROM ${ref} AS t WHERE principal = ${principal}
      ${conditions.length ? Prisma.sql`AND ${Prisma.join(conditions, ' AND ')}` : Prisma.empty}
      ORDER BY ${order} LIMIT ${limit}::int`);
    return { result, rows: 0, bytes: 0 };
  }
  const key = Prisma.sql`principal = ${principal} AND id = ${op.id}`;
  if (op.op === 'delete') {
    const [old] = await tx.$queryRaw<Count[]>(Prisma.sql`
      DELETE FROM ${ref} AS t WHERE ${key} RETURNING ${rowBytes50} AS bytes`);
    return { result: old ? [{ id: op.id }] : [], rows: old ? -1 : 0, bytes: -(old?.bytes ?? 0) };
  }
  const [before] = await tx.$queryRaw<Count[]>(Prisma.sql`
    SELECT ${rowBytes50} AS bytes FROM ${ref} AS t WHERE ${key}`);
  const fields = Object.keys(op.values).map(column50);
  const values = Object.values(op.values);
  const statement = op.op === 'put'
    ? Prisma.sql`INSERT INTO ${ref} AS t (principal, id, ${Prisma.join(fields)})
        VALUES (${principal}, ${op.id}, ${Prisma.join(values)})
        ON CONFLICT (principal,id) DO UPDATE SET
        ${Prisma.join(fields.map(field => Prisma.sql`${field} = excluded.${field}`))}`
    : Prisma.sql`UPDATE ${ref} AS t SET
        ${Prisma.join(fields.map((field, i) => Prisma.sql`${field} = ${values[i]}`))} WHERE ${key}`;
  const [after] = await tx.$queryRaw<Write[]>(Prisma.sql`
    WITH written AS (${statement} RETURNING ${projection(table)}, ${rowBytes50} AS "_bytes")
    SELECT "_bytes" AS bytes, (to_jsonb(written) - '_bytes') AS result FROM written`);
  if (!after) {
    if (op.op !== 'patch' || before) reject50();
    return { result: [], rows: 0, bytes: 0 };
  }
  return { result: [after.result], rows: before ? 0 : 1, bytes: after.bytes - (before?.bytes ?? 0) };
}
