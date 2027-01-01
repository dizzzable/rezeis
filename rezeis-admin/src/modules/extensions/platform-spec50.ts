// Canonical SDK 5.0 / 6.0 / 7.0 / 8.0 / 9.0 declarations. Keep the validator pure for the CLI and host copies.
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
// Larger quotas are a separate contract. Never lift limits on existing packages.
export const storage60 = storage50.safeExtend({
  tables: z.array(table.safeExtend({ columns: z.array(column).min(1).max(64).refine(distinct) }))
    .min(1).max(64).refine(distinct),
  maxRows: z.int().min(1).max(1_000_000), maxBytes: z.int().min(1024).max(256 * 1024 * 1024),
});
export type Storage50 = z.infer<typeof storage50>;

const scalar = z.union([
  z.string().max(1024).refine(value => !value.includes('\0') && !/[\uD800-\uDFFF]/u.test(value)),
  z.int32(), z.boolean(), z.null(),
]);
const values = z.record(field, scalar).refine(row => Object.keys(row).length >= 1 && Object.keys(row).length <= 16);
const where = z.record(name, scalar).refine(row => Object.keys(row).length <= 5);
function operations(values: z.ZodType<Record<string, z.infer<typeof scalar>>>) {
  return z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('get'), table: name, id }),
    z.strictObject({ op: z.literal('delete'), table: name, id }),
    z.strictObject({ op: z.literal('put'), table: name, id, values }),
    z.strictObject({ op: z.literal('patch'), table: name, id, values }),
    z.strictObject({ op: z.literal('list'), table: name, where: where.optional(),
      orderBy: name.optional(), desc: z.boolean().optional(), limit: z.int().min(1).max(100).optional() }),
  ]);
}
export const operation50 = operations(values);
export const operations60 = z.array(operations(z.record(field, scalar).refine(row =>
  Object.keys(row).length >= 1 && Object.keys(row).length <= 64))).min(1).max(32);
const column90 = field.optional();
const metric90 = z.enum(['count','sum','min','max','avg']);
const limit90 = z.int().min(1).max(100);
const cursor90 = z.union([z.literal(''),id]);
const revision90 = z.strictObject({ op:z.literal('revision') });
const aggregate90 = z.strictObject({ op:z.literal('aggregate'), table:name, fn:metric90, column:column90, where:where.optional() });
const page90 = z.strictObject({ op:z.literal('page'), table:name, after:cursor90, limit:limit90, where:where.optional() });
const expect90 = z.strictObject({ op:z.literal('expect'), revision:z.uuid() });
const operation90 = z.discriminatedUnion('op', [...operations60.element.options, page90, aggregate90, revision90, expect90]);
export type Operation50 = z.infer<typeof operation50>;
export type Operation90 = z.infer<typeof operation90>;
export const operations90 = z.array(operation90).min(1).max(32);
export type Operations90 = z.infer<typeof operations90>;
export const operations50 = z.array(operation50).min(1).max(32);
export type Operations50 = z.infer<typeof operations50>;

// Validate the parsed request against the package schema. No user-supplied scope,
// table identifiers, raw expressions or guest index plans reach the DB driver.
export function validOperations50(spec: Storage50, ops: Operations90): boolean {
  return ops.every(op => {
    if (op.op === 'revision' || op.op === 'expect') return true;
    if (op.op === 'page' || op.op === 'aggregate') {
      if (op.op === 'aggregate' && !validMetric90(spec,op)) return false;
      return validOperations50(spec,[{op:'list',table:op.table,where:op.where}]);
    }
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

export const placements60 = ['plans', 'support', 'referrals', 'transactions', 'notifications', 'faq', 'promo', 'events'] as const;
export const replacePlacements60: readonly string[] = ['home', 'subscriptions', ...placements60];
export const platformPermissions60 = [
  'fullstack.ui', 'fullstack.hooks', 'fullstack.service', 'fullstack.replace', ...placements60.map(slot => `runtime.${slot}` as const),
] as const;

export const platformPermissions70 = [
  'catalog.launch', 'app.runtime', 'app.audio', 'fullstack.integrations', 'fullstack.events', 'fullstack.calendar',
] as const;

export const platformPermissions80 = ['fullstack.forms'] as const;
export const platformPermissions90 = ['platform.query','platform.cas','fullstack.receipts','fullstack.connector'] as const;

const alias = z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/)
  .refine(key => key !== 'constructor' && key !== 'prototype');
export const checkoutHook60 = z.strictObject({
  id: alias, on: z.enum(['purchase','renewal']),
  planIds: z.array(id).min(1).max(32).refine(ids => new Set(ids).size === ids.length).optional(),
  minAmount: z.int().min(0).optional(), maxAmount: z.int().positive().optional(),
  currency: z.enum(['RUB', 'USD']), discountBps: z.int().min(1).max(5000),
}).refine(rule => (rule.minAmount ?? 0) <= (rule.maxAmount ?? Number.MAX_SAFE_INTEGER));
export type CheckoutHook60 = z.infer<typeof checkoutHook60>;
export const fullstack60 = z.strictObject({
  trust: z.enum(['standard', 'extended', 'server', 'trusted']),
  replace: z.literal(true).optional(),
  service: z.strictObject({
    id: alias, version: z.string().regex(/^(?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){2}$/),
  }).optional(),
  hooks: z.array(checkoutHook60).min(1).max(16).refine(rules =>
    new Set(rules.map(rule => rule.id)).size === rules.length).optional(),
}).refine(spec => (!spec.service || spec.trust === 'server' || spec.trust === 'trusted') &&
  (!spec.hooks || spec.trust !== 'standard') && (!spec.replace || spec.trust === 'trusted'));
export type Fullstack60 = z.infer<typeof fullstack60>;

// Accept only pre-authorized hooks. Autopay and existing discounts are handled
// by the caller. Use integer arithmetic even for large minor-unit amounts.
export function selectCheckout60(hooks: readonly CheckoutHook60[], input: {
  on: 'purchase'|'renewal'; amountMinor: number; currency: string; planId: string;
}) {
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0 ||
      (input.currency !== 'USD' && input.currency !== 'RUB') ||
      (input.currency === 'RUB' && input.amountMinor % 100 !== 0)) return null;
  // Round the benefit down to the actual billing quantum, never round the
  // discounted price. A one-ruble purchase must remain payable.
  const unit = BigInt(input.currency === 'RUB' ? 100 : 1);
  const denominator = BigInt(10000) * unit;
  let best: { id: string; discountMinor: number; discountBps: number } | null = null;
  for (const rule of hooks) {
    if (rule.on !== input.on || rule.currency !== input.currency ||
        (rule.planIds && !rule.planIds.includes(input.planId)) ||
        (rule.minAmount !== undefined && input.amountMinor < rule.minAmount) ||
        (rule.maxAmount !== undefined && input.amountMinor > rule.maxAmount)) continue;
    const discountMinor = Number(BigInt(input.amountMinor) * BigInt(rule.discountBps) / denominator * unit);
    if (discountMinor > (best?.discountMinor ?? 0)) best = { id: rule.id, discountMinor, discountBps: rule.discountBps };
  }
  return best;
}

const routeName = z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/)
  .refine(key => key !== 'constructor' && key !== 'prototype');
const keys70 = z.array(name).max(8).refine(keys => keys.length === new Set(keys).size);
export const integration70 = z.strictObject({
  route: routeName, fields: keys70, result: keys70.min(1),
});
export type Integration70 = z.infer<typeof integration70>;
export const integrations70 = z.array(integration70).min(1).max(8)
  .refine(rows => rows.length === new Set(rows.map(item => item.route)).size);

export const serviceEventKinds70 = ['purchaseConfirmed','planChanged','supportReply','paymentReversed'] as const;
export type ServiceEvent70 = typeof serviceEventKinds70[number];
export const serviceEvents70 = z.strictObject({
  alias: routeName,
  kinds: z.array(z.enum(serviceEventKinds70)).min(1).max(serviceEventKinds70.length),
}).refine(({ kinds }) => {
  const purchase = kinds.includes('purchaseConfirmed');
  return new Set(kinds).size === kinds.length && purchase === kinds.includes('paymentReversed') &&
    (!kinds.includes('planChanged') || purchase);
});
function supportedZone70(value: string) {
  // Do not allow implementation-defined abbreviations, fixed offsets or the
  // operator's implicit local zone. A schedule must be portable and explicit.
  if (!/^(?:UTC|[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){1,2})$/.test(value)) return false;
  try { new Intl.DateTimeFormat('en', { timeZone: value }); return true; } catch { return false; }
}
export const schedule70 = z.strictObject({
  id: routeName, time: z.string().regex(/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/),
  timeZone: z.string().min(1).max(64).refine(supportedZone70),
  days: z.array(z.int().min(1).max(7)).min(1).max(7).refine(ids => ids.length === new Set(ids).size),
  ttlMinutes: z.int().min(5).max(1440),
});
export type Schedule70 = z.infer<typeof schedule70>;
export const calendar70 = z.strictObject({
  alias: routeName,
  schedules: z.array(schedule70).min(1).max(8).refine(rows => rows.length === new Set(rows.map(r => r.id)).size),
});
export const fullstack70 = fullstack60.safeExtend({
  integrations: integrations70.optional(), events: serviceEvents70.optional(), calendar: calendar70.optional(),
}).refine(spec => (!spec.integrations || spec.trust !== 'standard') &&
  (!(spec.events || spec.calendar) || !!spec.service));
export type Fullstack70 = z.infer<typeof fullstack70>;

// The host owns the form, consent, submission and any external handoff.
// Application code never receives the submitted fields or upload handles.
function publicName80(key: string) {
  const lower = key.toLowerCase();
  const compact = lower.replaceAll('_','');
  return !['id','constructor','prototype','principal','userid','accountid','subscriptionid',
    'installationid','generation','ownerid','telegramid','role','admin','state','status',
    'createdat','updatedat','deletedat','formid','requestid','sessionid','system','key','pin'].includes(compact) &&
    !/(?:password|passwd|passphrase|passcode|credential|secret|token|apikey|privatekey|accesskey|auth|otp|mfa|2fa|cookie|session|login|username|email|telephone|phone|cardnumber|creditcard|cvv|cvc|passwordhash|pincode)/.test(compact);
}
const human80 = (max: number) => z.string().min(1).max(max).refine(value =>
  !!value.trim() && !/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(value));
const label80 = z.strictObject({ ru:human80(80), en:human80(80) });
export const formField80 = z.strictObject({
  name: name.refine(publicName80), label:label80,
  type:z.enum(['text','integer','select','checkbox','image']), required:z.boolean(),
  options:z.array(human80(64)).min(2).max(12).refine(values =>
    new Set(values.map(value => value.trim().normalize('NFC'))).size === values.length).optional(),
}).refine(field => (field.type === 'select') === !!field.options);
export type FormField80 = z.infer<typeof formField80>;
export const form80 = z.strictObject({
  id:z.string().regex(/^[a-z][a-zA-Z0-9]{0,31}$/).refine(publicName80),
  title:label80, fields:z.array(formField80).min(1).max(8).refine(distinct), route:routeName.optional(),
}).refine(form => !form.route || !form.fields.some(field => field.type === 'image'));
export type Form80 = z.infer<typeof form80>;
export const forms80 = z.array(form80).min(1).max(4)
  .refine(forms => new Set(forms.map(form => form.id)).size === forms.length);
export const fullstack80 = fullstack70.safeExtend({ forms:forms80.optional() }).refine(spec =>
  !spec.forms || ((spec.trust === 'server' || spec.trust === 'trusted') &&
    spec.forms.every(form => {
      if (!form.route) return true;
      const integration = spec.integrations?.find(method => method.route === form.route);
      return !!integration && integration.fields.length === form.fields.length &&
        integration.fields.every((name,index) => name === form.fields[index].name);
    })));
export type Fullstack80 = z.infer<typeof fullstack80>;
export const fullstack90 = fullstack80.safeExtend({
  receipts:z.literal(true).optional(),
  connector:z.strictObject({ route:routeName, ttlMinutes:z.int().min(5).max(1440) }).optional(),
}).refine(spec => (!spec.receipts || !!spec.forms) && (!spec.connector ||
  ((spec.trust === 'server' || spec.trust === 'trusted') &&
    !!spec.integrations?.some(i => i.route === spec.connector?.route) &&
    !spec.forms?.some(f => f.route === spec.connector?.route))));
export type Fullstack90 = z.infer<typeof fullstack90>;

const fact = z.enum(['principal', 'day', 'score', 'sequence', 'move', 'ageDays', 'daysLeft', 'planId', 'points']);
const placeholder = z.union([
  z.strictObject({ arg: z.int().min(0).max(7) }),
  z.strictObject({ fact }),
]);
const templateId = z.union([id, placeholder]);
const input = z.union([scalar, placeholder]);
const fields = z.record(field, input).refine(row => Object.keys(row).length >= 1 && Object.keys(row).length <= 16);
function templates(fields: z.ZodType<Record<string, z.infer<typeof input>>>) {
  return z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('get'), table: name, id: templateId }),
    z.strictObject({ op: z.literal('delete'), table: name, id: templateId }),
    z.strictObject({ op: z.literal('put'), table: name, id: templateId, values: fields }),
    z.strictObject({ op: z.literal('patch'), table: name, id: templateId, values: fields }),
    z.strictObject({ op: z.literal('list'), table: name,
      where: z.record(name, input).refine(row => Object.keys(row).length <= 5).optional(),
      orderBy: name.optional(), desc: z.boolean().optional(), limit: z.int().min(1).max(100).optional() }),
  ]);
}
export const template50 = templates(fields);
export const template60 = templates(z.record(field, input).refine(row =>
  Object.keys(row).length >= 1 && Object.keys(row).length <= 64));
const arg90 = z.strictObject({arg:z.int().min(0).max(7)});
const filter90 = z.record(name,input).refine(row => Object.keys(row).length <= 5).optional();
export const template90 = z.discriminatedUnion('op', [
  ...template60.options,
  page90.extend({ after:z.union([cursor90,arg90]), where:filter90 }),
  aggregate90.extend({ where:filter90 }), revision90, expect90.extend({revision:arg90}),
]);
export type Template50 = z.infer<typeof template90>;
export const checkout50 = ['beforePurchase', 'beforeRenewal'] as const;
export const route50 = z.strictObject({
  name: routeName, trigger: z.enum(['api', 'move', ...events35, ...checkout50]), scope: z.enum(['personal','shared']),
  operations: z.array(template50).min(1).max(32), webhook: routeName.optional(),
});
export const route60 = route50.extend({ operations: z.array(template60).min(1).max(32) });
export const route90 = route50.extend({operations:z.array(template90).min(1).max(32)});
export type Route50 = z.infer<typeof route90>;
export function isNewOp90(op: {op:string}) {
  return ['revision','expect','page','aggregate'].includes(op.op);
}
export function writes90(op: {op:string}) {
  return ['put','patch','delete'].includes(op.op);
}
export function isRead50(route: Route50): boolean {
  return route.operations.every(op => !writes90(op) && op.op !== 'expect');
}

// The generator and the SDK 8 import checks must infer the same types.
// A single positional value may occur in multiple operations of a route.
// A move supplies only i32 values, even if a template asks for a string ID.
type BoundArgument80 = { key: string; type: 'text' | 'bool' | 'int' };
export function routeBindings80(route: Route50, tables: ReadonlyMap<string, Storage50['tables'][number]>) {
  const args: BoundArgument80[] = [];
  let conflict: number | null = null;
  for (const op of route.operations) {
    const table = 'table' in op ? tables.get(op.table) : undefined;
    function record(value: Input, key: string) {
      if (!value || typeof value !== 'object' || !('arg' in value)) return;
      const type = key === 'id' ? 'text' : table?.columns.find(c => c.name === key)?.type;
      const i = value.arg;
      if (!type || (args[i] && args[i].type !== type) || (route.trigger === 'move' && type !== 'int')) {
        conflict ??= i;
        return;
      }
      args[i] ??= { key, type };
    }
    if ('id' in op) record(op.id,'id');
    if (op.op === 'page') record(op.after,'id');
    if (op.op === 'expect') record(op.revision,'id');
    const fields = 'where' in op ? op.where : 'values' in op ? op.values : undefined;
    if (fields) for (const [key,value] of Object.entries(fields)) record(value,key);
  }
  return { args, conflict };
}

export function invalidRoute80(spec: Platform50) {
  const tables = new Map(spec.storage.tables.map(table => [table.name,table]));
  for (const route of spec.routes) {
    if (route.trigger !== 'api' && route.trigger !== 'move') continue;
    const { conflict } = routeBindings80(route,tables);
    if (conflict !== null) return { route:route.name, index:conflict };
  }
  return null;
}

type Input = z.infer<typeof input>;
type Atom = z.infer<typeof scalar>;
function bindRoute(route: Route50, args: (string | number | boolean)[],
  facts: Record<string, string | number | boolean>) {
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
  return route.operations.map(op => {
    if (op.op === 'revision') return op;
    if (op.op === 'expect') return { ...op, revision:bind(op.revision) };
    if ('id' in op) return { ...op, id:bind(op.id), ...('values' in op && {values:fill(op.values)}) };
    return { ...op, ...(op.op === 'page' && {after:bind(op.after)}), ...(op.where && {where:fill(op.where)}) };
  });
}

export function bind50(route: Route50, args: (string | number | boolean)[],
  facts: Record<string, string | number | boolean>): Operations50 {
  return operations50.parse(bindRoute(route, args, facts));
}
export function bind60(route: Route50, args: (string | number | boolean)[],
  facts: Record<string, string | number | boolean>): Operations50 {
  return operations60.parse(bindRoute(route, args, facts));
}

export function bind90(route: Route50, args: (string | number | boolean)[],
  facts: Record<string, string | number | boolean>): Operations90 {
  return operations90.parse(bindRoute(route,args,facts));
}

function validMetric90(storage: Storage50, op: Extract<Template50,{op:'aggregate'}>) {
  if (op.fn === 'count') return op.column === undefined;
  return !!storage.tables.find(t => t.name === op.table)?.columns.some(c => c.name === op.column && c.type === 'int');
}

// Static checks include all literal fields, filter indices and possible fact
// types. Arguments are still untrusted until the bound operation is checked.
function validTemplate(storage: Storage50, op: Template50): boolean {
  if (op.op === 'revision' || op.op === 'expect') return true;
  if (op.op === 'page' || op.op === 'aggregate') {
    if (op.op === 'aggregate' && !validMetric90(storage,op)) return false;
    return validTemplate(storage,{ op:'list',table:op.table,where:op.where });
  }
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
    if (!('id' in op) || op.op === 'get') return true;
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
export const platform60 = platform50.safeExtend({
  storage: storage60, routes: z.array(route60).min(1).max(96).refine(distinct).refine(boundedFanout),
  fullstack: fullstack60,
});
export const platform70 = platform60.safeExtend({
  fullstack: fullstack70, routes: z.array(route60).max(96).refine(distinct).refine(boundedFanout),
}).refine(({ routes, fullstack }) => {
  const integrations = fullstack.integrations ?? [];
  const count = routes.length + integrations.length;
  return !!(count || fullstack.events || fullstack.calendar) && count <= 96 &&
    integrations.every(item => !routes.some(route => route.name === item.route));
});
export type Platform70 = z.infer<typeof platform70>;
export const platform80 = platform60.safeExtend({
  fullstack: fullstack80, routes: z.array(route60).max(96).refine(distinct).refine(boundedFanout),
}).refine(({ routes, fullstack }) => {
  const integrations = fullstack.integrations ?? [];
  const count = routes.length + integrations.length;
  return !!(count || fullstack.events || fullstack.calendar || fullstack.forms) && count <= 96 &&
    integrations.every(item => !routes.some(route => route.name === item.route));
});
export type Platform80 = z.infer<typeof platform80>;
export const platform90 = z.strictObject({
  storage:storage60, ui:platform50.shape.ui, fullstack:fullstack90,
  routes:z.array(route90).max(96).refine(distinct).refine(boundedFanout),
}).refine(spec => {
  const { routes,fullstack }=spec;
  const integrations = fullstack.integrations ?? [];
  const count = routes.length + integrations.length;
  if ((!count && !fullstack.events && !fullstack.calendar && !fullstack.forms) || count > 96 ||
      integrations.some(i => routes.some(r => r.name === i.route))) return false;
  const cas = routes.some(route => route.operations.some(op => op.op === 'expect'));
  if (cas && !routes.some(r => r.scope === 'personal' && isRead50(r) && r.operations.some(op => op.op === 'revision'))) return false;
  return routes.every(route => {
    const ops = route.operations;
    if (!validShared50(route) || !ops.every(op => validTemplate(spec.storage,op))) return false;
    if (route.trigger !== 'api') return !ops.some(isNewOp90);
    if (route.webhook || ops.filter(op => op.op === 'aggregate').length > 4) return false;
    if (route.scope !== 'personal' && ops.some(op => op.op === 'expect' || op.op === 'revision')) return false;
    if (ops.some((op,i) => op.op === 'expect' && i !== 0)) return false;
    return (ops[0].op === 'expect') === (cas && ops.some(writes90));
  });
});
export type Platform90 = z.infer<typeof platform90>;
export type Platform50 = {storage:Storage50;routes:Route50[];ui:'dom'|'canvas'|'hybrid';fullstack?: Fullstack90};

export function platformGrants50(spec: Platform50): string[] {
  return [
    'platform.storage',
    ...(spec.fullstack ? ['fullstack.ui'] : []),
    ...(spec.fullstack?.replace ? ['fullstack.replace'] : []),
    ...(spec.fullstack?.service ? ['fullstack.service'] : []),
    ...(spec.fullstack?.hooks ? ['fullstack.hooks'] : []),
    ...(spec.fullstack?.events ? ['fullstack.events'] : []),
    ...(spec.fullstack?.forms ? ['fullstack.forms'] : []),
    ...(spec.fullstack?.receipts ? ['fullstack.receipts'] : []),
    ...(spec.fullstack?.connector ? ['fullstack.connector'] : []),
    ...(spec.routes.some(r => r.operations.some(op => op.op === 'aggregate' || op.op === 'page')) ? ['platform.query'] : []),
    ...(spec.routes.some(r => r.operations.some(op => op.op === 'revision' || op.op === 'expect')) ? ['platform.cas'] : []),
    ...(spec.fullstack?.calendar ? ['fullstack.calendar'] : []),
    ...(spec.fullstack?.integrations ? ['fullstack.integrations'] : []),
    ...(spec.ui !== 'canvas' ? ['platform.ui'] : []),
    ...(spec.fullstack?.integrations || spec.routes.some(r => r.trigger === 'api') ? ['platform.api'] : []),
    ...(spec.routes.some(r => r.scope === 'shared') ? ['platform.shared'] : []),
    ...(spec.routes.some(r => checkout50.some(trigger => r.trigger === trigger)) ? ['platform.checkout'] : []),
    ...(spec.fullstack?.events || spec.fullstack?.calendar || spec.routes.some(r => r.webhook) ? ['platform.webhook'] : []),
  ];
}

// Decimal output follows PostgreSQL round(avg(integer),6), including
// negative half-way values. Use the same calculation in both dry runs.
export function metric90Value(fn:'count'|'sum'|'min'|'max'|'avg', values:(number|null)[]) {
  if (fn === 'count') return values.length;
  const items = values.filter((x):x is number => x !== null);
  if (!items.length) return null;
  if (fn === 'min') return items.reduce((x,y) => Math.min(x,y));
  if (fn === 'max') return items.reduce((x,y) => Math.max(x,y));
  const sum = items.reduce((s,n) => s+BigInt(n),BigInt(0));
  if (fn === 'sum') return sum.toString();
  const scale = BigInt(1_000_000);
  const count = BigInt(items.length);
  const absolute = ((sum < 0 ? -sum : sum)*scale + count/BigInt(2))/count;
  const sign = sum < 0 && absolute > 0 ? '-' : '';
  return sign + String(absolute/scale) + '.' + String(absolute%scale).padStart(6,'0');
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
      const row = 'where' in op ? op.where : 'values' in op ? op.values : undefined;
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
