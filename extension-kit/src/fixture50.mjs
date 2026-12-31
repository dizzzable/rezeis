// Offline application simulator. No host identities, network, guest JS or real
// storage. Restrict each simulation to a disposable, synthetic principal.
import { z } from 'zod/v4';
import { bind50, bind60, selectCheckout60, checkout50, isRead50, validOperations50 } from './platform-spec50.ts';
import { simulateGame35 } from './game35.mjs';

const nowField = z.int().min(0).max(8_640_000_000_000_000).optional();
const args50 = z.array(z.union([z.int32(), z.boolean(), z.string().max(256)])).max(8);
const input50 = z.strictObject({
  steps: z.array(z.unknown()).min(1).max(32),
  facts: z.strictObject({
    points: z.int32().min(0).optional(), planId: z.string().max(96).optional(),
    ageDays: z.int32().min(0).optional(), daysLeft: z.int32().min(-1).optional(),
  }).optional(),
});
const call50 = z.strictObject({
  route: z.string().min(1).max(32), args: args50.optional(), now: nowField, readonly: z.literal(true).optional(),
});
const checkoutInput50 = z.strictObject({ checkout: z.enum(checkout50), now: nowField });
const quote60 = z.strictObject({
  quote: z.enum(['purchase','renewal']), now: nowField,
  amountMinor: z.int().positive(), currency: z.enum(['RUB','USD']),
  planId: z.string().regex(/^[A-Za-z0-9_-]{1,96}$/),
  approved: z.array(z.string().max(48)).max(16).refine(ids => new Set(ids).size === ids.length),
  autopay: z.boolean().optional(), discounted: z.boolean().optional(),
});
const check = (v, msg) => { if (!v) throw new RangeError(msg); };
const scopes = ['personal','shared'];
const day = 86400000;
function compare(a,b) {
  if (a === b) return 0;
  if (a === null || b === null) return a === null ? 1 : -1;
  if (typeof a === 'string') return Buffer.compare(Buffer.from(a), Buffer.from(b));
  return a > b ? 1 : -1;
}
function query(store, table, op) {
  const prior = store.get(op.id);
  if (op.op === 'get') return prior ? [prior] : [];
  if (op.op === 'delete') return store.delete(op.id) ? [{ id: op.id }] : [];
  if (op.op === 'list') {
    const key = op.orderBy ?? 'id';
    return [...store.values()]
      .filter(row => Object.entries(op.where ?? {}).every(([k,v]) => row[k] === v))
      .sort((a,b) => compare(a[key], b[key]) * (op.desc ? -1 : 1) || compare(a.id, b.id))
      .slice(0, op.limit ?? 20);
  }
  if (op.op === 'patch' && !prior) return [];
  const row = { id:op.id, ...Object.fromEntries(table.columns.map(c => [c.name, null])), ...prior, ...op.values };
  store.set(op.id, row);
  return [row];
}

function checkStore(storage, db) {
  let total = 0, bytes = 0;
  for (const scope of scopes) {
    for (const table of storage.tables) {
      const rows = db.get(scope).get(table.name);
      for (const row of rows.values()) {
        total++;
        // Estimate only. PostgreSQL also accounts for the protected scope and
        // physical column names, including retained fields after a rollback.
        bytes += Buffer.byteLength(JSON.stringify(row));
        for (const c of table.columns) {
          if (c.references && row[c.name] !== null) {
            check(db.get(scope).get(c.references).has(row[c.name]), 'REFERENCE');
          }
        }
      }
    }
  }
  check(total <= storage.maxRows && bytes <= storage.maxBytes, 'QUOTA');
  return { rows: total, estimatedBytes: bytes };
}

function execute(route, db, storage, args, facts, fullstack) {
  const operations = (fullstack ? bind60 : bind50)(route, args, facts);
  check(validOperations50(storage, operations), 'FIELD');
  const rows = operations.map(op => query(db.get(route.scope).get(op.table),
    storage.tables.find(t => t.name === op.table), op));
  check(Buffer.byteLength(JSON.stringify({ rows })) <= 65536, 'REPLY');
  const usage = checkStore(storage, db);
  return { route:route.name, scope:route.scope, readonly:isRead50(route), rows, usage,
    ...(route.webhook && { webhook: { alias: route.webhook, sent:false } }) };
}

// Each run begins empty. Failed steps are never applied to Preview or reused
// in another simulation. The debug output includes completed steps only.
export function simulate50(game, modules, fixture, debug = false) {
  const trace = [];
  const { storage, routes } = game.platform;
  const db = new Map(scopes.map(scope => [scope, new Map(storage.tables.map(t => [t.name, new Map()]))]));
  const failure = (field, reason) => debug ? { completed:false, trace, failure:{
    field, reason, ru:'Проверьте входные данные и права маршрута', en:'Check inputs and route permissions',
  } } : null;
  const parsed = input50.safeParse(fixture);
  if (!parsed.success) return failure(parsed.error.issues[0].path.join('/'), 'SCENARIO');
  const facts = parsed.data.facts ?? {};
  let sequence = 0;
  let previous;
  let now = 0;
  for (const [i, step] of parsed.data.steps.entries()) {
    try {
      check(step && typeof step === 'object', 'STEP');
      const at = step.now ?? now + 1000;
      check(Number.isSafeInteger(at) && at >= now && at <= 8_640_000_000_000_000, 'TIME');
      now = at;
      if ('quote' in step) {
        const input = quote60.parse(step);
        const rules = game.platform.fullstack?.hooks;
        check(rules && input.approved.every(id => rules.some(rule => rule.id === id)), 'APPROVAL');
        const matches = rules.filter(rule => input.approved.includes(rule.id));
        const eligible = !input.autopay && !input.discounted &&
          (input.currency !== 'RUB' || input.amountMinor % 100 === 0);
        const matched = !eligible ? null : selectCheckout60(matches, {
          on: input.quote, amountMinor: input.amountMinor, currency: input.currency, planId: input.planId,
        });
        trace.push({ trigger: input.quote, now: at, matched, payableMinor: input.amountMinor - (matched?.discountMinor ?? 0),
          simulated: true, charged: false });
        continue;
      }
      let trigger, args, gameStep;
      if ('route' in step) {
        call50.parse(step);
        trigger = 'api';
        args = step.args ?? [];
      } else if ('checkout' in step) {
        checkoutInput50.parse(step);
        trigger = step.checkout;
        args = [];
      } else {
        trigger = step.event ?? 'move';
        args = step.values ?? [];
        const input = {
          ...(facts.ageDays !== undefined && { ageDays: facts.ageDays }),
          ...(facts.daysLeft !== undefined && { daysLeft: facts.daysLeft }),
          ...step, now,
        };
        const run = simulateGame35(game, modules, { steps:[input] }, previous);
        check(run, 'MOVE');
        previous = run;
        gameStep = run.steps[0];
        sequence++;
      }
      const selected = routes.filter(r => r.trigger === trigger && (trigger !== 'api' || r.name === step.route));
      if (!gameStep) check(selected.length, 'ROUTE');
      const context = {
        principal: 'fixture', score:previous?.state[0] ?? 0, day:Math.floor(at/day),
        move:gameStep?.move ?? 0, sequence,
        ...(game.readUser && { ageDays:step.ageDays ?? facts.ageDays ?? 0, points:facts.points ?? 0 }),
        ...(game.readSubscription && { daysLeft:step.daysLeft ?? facts.daysLeft ?? -1, planId:facts.planId ?? '' }),
      };
      const calls = selected.map(route => {
        if (step.readonly) check(isRead50(route), 'READONLY');
        return execute(route, db, storage, args, context, !!game.platform.fullstack);
      });
      trace.push({ trigger, now:at, ...gameStep, calls });
    } catch (error) {
      const reason = error instanceof RangeError && /^[A-Z_]{1,16}$/.test(error.message) ? error.message : 'BIND';
      return failure('steps/' + i, reason);
    }
  }
  return debug ? { completed:true, trace } :
    { simulated:true, steps:trace, state:previous?.state ?? [0,0,0], attempts:previous?.attempts ?? 0,
      usage:checkStore(storage, db), delivered:0 };
}
