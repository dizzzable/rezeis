// Canonical SDK 5.0 declarations. Keep the validator pure for the CLI and host copies.
import { z } from 'zod/v4';

const name = z.string().regex(/^[a-z][a-z0-9_]{0,30}$/)
  .refine(value => !['constructor', 'prototype', 'principal'].includes(value));
const field = name.refine(key => key !== 'id');
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,96}$/);
const version = z.int().min(1).max(1_000_000);
const distinct = (items: { name: string }[]) => new Set(items.map(item => item.name)).size === items.length;

const column = z.strictObject({
  name: field, type: z.enum(['int', 'text', 'bool']), references: name.optional(),
}).refine(value => !value.references || value.type === 'text');
const table = z.strictObject({
  name,
  columns: z.array(column).min(1).max(16).refine(distinct),
  indexes: z.array(field).max(4).refine(items => new Set(items).size === items.length).optional(),
}).refine(value => !value.indexes || value.indexes.every(key => value.columns.some(c => c.name === key)));

export const storage50 = z.strictObject({
  version, tables: z.array(table).min(1).max(16).refine(distinct),
  maxRows: z.int().min(1).max(10000), maxBytes: z.int().min(1024).max(8 * 1024 * 1024),
}).refine(spec => spec.tables.every(t => t.columns.every(c =>
  !c.references || spec.tables.some(target => target.name === c.references))));
export type Storage50 = z.infer<typeof storage50>;

const scalar = z.union([
  z.string().max(1024).refine(value => !value.includes('\0') && !/[\uD800-\uDFFF]/u.test(value)),
  z.int32(), z.boolean(), z.null(),
]);
const values = z.record(field, scalar).refine(row => Object.keys(row).length >= 1 && Object.keys(row).length <= 16);
const where = z.record(name, scalar).refine(row => Object.keys(row).length <= 5);
export const operation50 = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('get'), table: name, id }),
  z.strictObject({ op: z.literal('delete'), table: name, id }),
  z.strictObject({ op: z.literal('put'), table: name, id, values }),
  z.strictObject({ op: z.literal('patch'), table: name, id, values }),
  z.strictObject({ op: z.literal('list'), table: name, where: where.optional(),
    orderBy: name.optional(), desc: z.boolean().optional(), limit: z.int().min(1).max(100).optional() }),
]);
export type Operation50 = z.infer<typeof operation50>;
export const operations50 = z.array(operation50).min(1).max(32);
export type Operations50 = z.infer<typeof operations50>;

// Validate the parsed request against the package schema. No user-supplied scope,
// table identifiers, raw expressions or guest index plans reach the DB driver.
export function validOperations50(spec: Storage50, ops: Operations50): boolean {
  return ops.every(op => {
    const target = spec.tables.find(entry => entry.name === op.table);
    if (!target) return false;
    const indexed = (key: string) => key === 'id' || !!target.indexes?.includes(key);
    if (op.op === 'list' && op.orderBy && !indexed(op.orderBy)) return false;
    const row = op.op === 'list' ? op.where : 'values' in op ? op.values : undefined;
    if (!row) return true;
    return Object.entries(row).every(([key, value]) => {
      if (op.op === 'list' && !indexed(key)) return false;
      if (key === 'id') return op.op === 'list' && id.safeParse(value).success;
      const col = target.columns.find(c => c.name === key);
      if (!col) return false;
      if (value === null) return true;
      if (col.references) return id.safeParse(value).success;
      return typeof value === (col.type === 'int' ? 'number' : col.type === 'bool' ? 'boolean' : 'string');
    });
  });
}

// These ids form the stable WASM event order. Append only.
export const events35 = [
  'registration', 'firstPurchase', 'renewal', 'addon', 'referral', 'login',
  'birthday', 'refund', 'chargeback', 'expiry', 'schedule',
] as const;
export const platformPermissions50 = [
  'platform.storage', 'platform.api', 'platform.ui', 'platform.shared', 'platform.webhook', 'platform.checkout',
] as const;

const routeName = z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/)
  .refine(key => key !== 'constructor' && key !== 'prototype');
const fact = z.enum(['principal', 'day', 'score', 'sequence', 'move', 'ageDays', 'daysLeft', 'planId', 'points']);
const placeholder = z.union([
  z.strictObject({ arg: z.int().min(0).max(7) }),
  z.strictObject({ fact }),
]);
const templateId = z.union([id, placeholder]);
const input = z.union([scalar, placeholder]);
const fields = z.record(field, input).refine(row => Object.keys(row).length >= 1 && Object.keys(row).length <= 16);
export const template50 = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('get'), table: name, id: templateId }),
  z.strictObject({ op: z.literal('delete'), table: name, id: templateId }),
  z.strictObject({ op: z.literal('put'), table: name, id: templateId, values: fields }),
  z.strictObject({ op: z.literal('patch'), table: name, id: templateId, values: fields }),
  z.strictObject({ op: z.literal('list'), table: name,
    where: z.record(name, input).refine(row => Object.keys(row).length <= 5).optional(),
    orderBy: name.optional(), desc: z.boolean().optional(), limit: z.int().min(1).max(100).optional() }),
]);
export type Template50 = z.infer<typeof template50>;
export const checkout50 = ['beforePurchase', 'beforeRenewal'] as const;
export const route50 = z.strictObject({
  name: routeName, trigger: z.enum(['api', 'move', ...events35, ...checkout50]), scope: z.enum(['personal','shared']),
  operations: z.array(template50).min(1).max(32), webhook: routeName.optional(),
});
export type Route50 = z.infer<typeof route50>;
export function isRead50(route: Route50): boolean {
  return route.operations.every(op => op.op === 'get' || op.op === 'list');
}

type Input = z.infer<typeof input>;
type Atom = z.infer<typeof scalar>;
export function bind50(route: Route50, args: (string | number | boolean)[],
  facts: Record<string, string | number | boolean>): Operations50 {
  if (args.length > 8 || args.some(v => v === null || !scalar.safeParse(v).success ||
      (typeof v === 'string' && v.length > 256))) throw new RangeError('args');
  function bind(v: Input): Atom {
    if (v === null || typeof v !== 'object') return v;
    if ('arg' in v) {
      if (v.arg >= args.length) throw new RangeError('arg');
      return args[v.arg];
    }
    if (!Object.prototype.hasOwnProperty.call(facts, v.fact)) throw new RangeError('fact');
    return facts[v.fact];
  }
  function fill(row: Record<string, Input>) {
    return Object.fromEntries(Object.entries(row).map(([key,v]) => [key, bind(v)]));
  }
  return operations50.parse(route.operations.map(op => op.op === 'list'
    ? { ...op, ...(op.where && { where: fill(op.where) }) }
    : { ...op, id: bind(op.id), ...('values' in op && { values: fill(op.values) }) }));
}

// Static checks include all literal fields, filter indices and possible fact
// types. Arguments are still untrusted until the bound operation is checked.
function validTemplate(storage: Storage50, op: Template50) {
  const target = storage.tables.find(t => t.name === op.table);
  if (!target || (op.op === 'list' && op.orderBy && op.orderBy !== 'id' && !target.indexes?.includes(op.orderBy))) return false;
  function accepts(value: Input, type: 'text'|'int'|'bool', ref = false) {
    if (value === null) return true;
    if (typeof value !== 'object') return ref ? id.safeParse(value).success :
      typeof value === (type === 'text' ? 'string' : type === 'int' ? 'number' : 'boolean');
    if ('arg' in value) return true;
    return type === (['principal','planId'].includes(value.fact) ? 'text' : 'int');
  }
  if ('id' in op && !accepts(op.id, 'text', true)) return false;
  const row = op.op === 'list' ? op.where : 'values' in op ? op.values : undefined;
  return !row || Object.entries(row).every(([key,v]) => {
    if (key === 'id') return op.op === 'list' && v !== null && accepts(v, 'text', true);
    if (op.op === 'list' && !target.indexes?.includes(key)) return false;
    const c = target.columns.find(c => c.name === key);
    return !!c && accepts(v, c.type, !!c.references);
  });
}

function validShared50(route: Route50) {
  if (route.scope !== 'shared' || isRead50(route)) return true;
  if (route.trigger === 'api') return false;
  return route.operations.every(op => {
    if (op.op === 'get' || op.op === 'list') return true;
    if (typeof op.id !== 'object' || !('fact' in op.id) || op.id.fact !== 'principal') return false;
    return op.op === 'delete' || Object.values(op.values).every(v =>
      v === null || typeof v !== 'object' || !('arg' in v));
  });
}

function boundedFanout(routes: Route50[]) {
  // All hooks for one fact share one transaction and one execution budget.
  const budget = new Map<string, number>();
  for (const route of routes) {
    if (route.trigger === 'api') continue;
    const count = (budget.get(route.trigger) ?? 0) + route.operations.length;
    if (count > 32) return false;
    budget.set(route.trigger, count);
  }
  return true;
}

export const platform50 = z.strictObject({
  storage: storage50, routes: z.array(route50).min(1).max(24).refine(distinct).refine(boundedFanout),
  ui: z.enum(['dom','canvas','hybrid']),
}).refine(spec => spec.routes.every(route => (
  (route.trigger !== 'api' || !route.webhook) && validShared50(route) &&
  route.operations.every(op => validTemplate(spec.storage, op))
)), { path: ['routes'] });
export type Platform50 = z.infer<typeof platform50>;

export function platformGrants50(spec: Platform50): string[] {
  return [
    'platform.storage',
    ...(spec.ui !== 'canvas' ? ['platform.ui'] : []),
    ...(spec.routes.some(r => r.trigger === 'api') ? ['platform.api'] : []),
    ...(spec.routes.some(r => r.scope === 'shared') ? ['platform.shared'] : []),
    ...(spec.routes.some(r => checkout50.some(trigger => r.trigger === trigger)) ? ['platform.checkout'] : []),
    ...(spec.routes.some(r => r.webhook) ? ['platform.webhook'] : []),
  ];
}

export function validRoutes50(spec: Platform50, game: {
  readUser: boolean; readSubscription: boolean; events: string[]; runtime?: { inputs: unknown[] };
}) {
  if (!game.runtime) return false;
  const total = game.runtime.inputs.length;
  return spec.routes.every(route => {
    if (route.scope === 'shared' && (game.readUser || game.readSubscription)) return false;
    if (checkout50.some(trigger => route.trigger === trigger)) {
      if (route.scope !== 'personal') return false;
    } else if (route.trigger !== 'api' && route.trigger !== 'move' && !game.events.includes(route.trigger)) return false;
    const arity = route.trigger === 'api' ? 8 : route.trigger === 'move' ? total : 0;
    return route.operations.every(op => {
      const row = op.op === 'list' ? op.where : 'values' in op ? op.values : undefined;
      const inputs = [...('id' in op ? [op.id] : []), ...Object.values(row ?? {})];
      return inputs.every(v => {
        if (typeof v !== 'object' || v === null) return true;
        if ('arg' in v) return v.arg < arity;
        if (v.fact === 'ageDays' || v.fact === 'points') return game.readUser;
        if (v.fact === 'daysLeft' || v.fact === 'planId') return game.readSubscription;
        return true;
      });
    });
  });
}
