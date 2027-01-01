// Offline application simulator. No host identities, network, guest JS or real
// storage. Restrict each simulation to a disposable, synthetic principal.
import { z } from 'zod/v4';
import { bind50, bind60, bind90, metric90Value, serviceEventKinds70, selectCheckout60, checkout50, isRead50, validOperations50 } from './platform-spec50.ts';
import { validAttachment80 } from './png.mjs';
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
const string70 = z.string().max(256).refine(value => !/[\p{Cc}\uD800-\uDFFF]/u.test(value));
const external70 = z.strictObject({
  route:z.string().min(1).max(32), args:z.array(string70).max(8).optional(), now:nowField,
  mockResult:z.record(z.string(),z.unknown()).optional(), unavailable:z.literal(true).optional(),
}).refine(value => !!value.mockResult !== !!value.unavailable);
const event70 = z.strictObject({
  serviceEvent:z.enum(serviceEventKinds70), id:z.uuid(), now:nowField,
  reverses:z.uuid().optional(), reversal:z.enum(['partial','full','chargeback']).optional(),
}).refine(row => row.serviceEvent === 'paymentReversed' ?
  !!row.reverses && !!row.reversal && row.id !== row.reverses : !row.reversal && !row.reverses);
const tick70 = z.strictObject({ calendar:z.string().min(1).max(32), now:nowField.unwrap() });

function externalCall70(step, schema) {
  const { args = [], mockResult, unavailable } = external70.parse(step);
  check(args.length === schema.fields.length, 'ARGUMENTS');
  const simulated = { route:schema.route, sent:false, readonly:false };
  if (unavailable) return { ...simulated, unavailable:true };
  check(Buffer.byteLength(JSON.stringify(mockResult)) <= 16384, 'REPLY');
  // Return only declared fields. Never expose a raw untrusted mock response.
  const row = {};
  for (const key of schema.result) {
    check(Object.hasOwn(mockResult,key) && string70.safeParse(mockResult[key]).success, 'REPLY');
    // The host and both cabinet validators reserve id for a short ASCII key.
    if (key === 'id') check(/^[A-Za-z0-9_-]{1,96}$/.test(mockResult[key]), 'REPLY');
    row[key] = mockResult[key];
  }
  return { ...simulated, rows:[[row]] };
}

function calendarTick70(step, schedule, emitted) {
  const { now } = tick70.parse(step);
  const local = new Intl.DateTimeFormat('en-GB', {
    timeZone:schedule.timeZone, year:'numeric', month:'2-digit', day:'2-digit',
    weekday:'short', hour:'2-digit', minute:'2-digit', hourCycle:'h23',
  });
  const slot = Math.floor(now/60000)*60000;
  const parts = Object.fromEntries(local.formatToParts(slot).map(p => [p.type,p.value]));
  const weekday = 1 + ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].indexOf(parts.weekday);
  const due = parts.hour + ':' + parts.minute === schedule.time && schedule.days.includes(weekday);
  const token = [schedule.id,parts.year,parts.month,parts.day].join(':');
  const duplicate = due && emitted.has(token);
  if (due) emitted.add(token);
  return { trigger:'calendar', schedule:schedule.id, now, due, duplicate, sent:false,
    ...(due && !duplicate && { at:slot, expiresAt:slot+schedule.ttlMinutes*60000 }) };
}

// Synthetic host action only. Values never enter a guest method, trace,
// database, webhook or the generated route declarations.
const receiptStep90 = z.strictObject({
  receipt:z.strictObject({form:z.string().min(1).max(32),state:z.enum(['accepted','declined','withdrawn'])}),
  now:nowField,
});
const formStep80 = z.strictObject({
  hostForm:z.string().min(1).max(32), confirm:z.literal(true), now:nowField,
  values:z.record(z.string().regex(/^[a-z][a-z0-9_]{0,30}$/),z.string().max(40960)),
});
function hostForm80(step, spec) {
  const { hostForm, values } = formStep80.parse(step);
  const form = spec?.forms?.find(item => item.id === hostForm);
  check(form && Object.keys(values).length === form.fields.length &&
    Buffer.byteLength(JSON.stringify(values)) <= 48000,'FORM');
  for (const field of form.fields) {
    check(Object.hasOwn(values,field.name),'FORM');
    const value = values[field.name];
    if (!value && !field.required) continue;
    check(value.trim(),'REQUIRED');
    if (field.type === 'image') {
      check(validAttachment80(value),'IMAGE');
      continue;
    }
    check(string70.safeParse(value).success && !/[\u202a-\u202e\u2066-\u2069]/u.test(value),'TEXT');
    if (field.type === 'integer') check(/^-?(0|[1-9]\d{0,8})$/.test(value) && value !== '-0','INTEGER');
    if (field.type === 'select') check(field.options.includes(value),'SELECT');
    if (field.type === 'checkbox') check(value === 'true' || (!field.required && value === 'false'),'CHECKBOX');
  }
  return { trigger:'hostForm', form:form.id, external:!!form.route, sent:false };
}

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
  if (op.op==='page' || op.op==='aggregate') {
    const rows=[...store.values()].filter(row=>Object.entries(op.where??{}).every(([key,v])=>row[key]===v));
    if (op.op==='aggregate') return [{value:metric90Value(op.fn,rows.map(row=>op.column?row[op.column]:null))}];
    return rows.filter(row=>row.id>op.after).sort((a,b)=>compare(a.id,b.id)).slice(0,op.limit);
  }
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

function execute(route, db, storage, args, facts, fullstack, revision) {
  const operations = (revision ? bind90 : fullstack ? bind60 : bind50)(route, args, facts);
  check(validOperations50(storage, operations), 'FIELD');
  let changed=false;
  const rows = operations.map(op => {
    if (op.op==='expect' || op.op==='revision') {
      if (op.op==='expect') check(revision[route.scope]>0,'STALE');
      else revision[route.scope] ||= 1;
      const token='00000000-0000-4000-8000-'+String(revision[route.scope]).padStart(12,'0');
      if (op.op==='expect') check(op.revision===token,'STALE');
      return [{revision:token}];
    }
    if (revision && !changed && ['put','patch','delete'].includes(op.op)) {
      changed=true;
      if (revision[route.scope]) revision[route.scope]++;
    }
    return query(db.get(route.scope).get(op.table),storage.tables.find(t => t.name === op.table),op);
  });
  check(Buffer.byteLength(JSON.stringify({ rows })) <= 65536, 'REPLY');
  const usage = checkStore(storage, db);
  return { route:route.name, scope:route.scope, readonly:isRead50(route), rows, usage,
    ...(route.webhook && { webhook: { alias: route.webhook, sent:false } }) };
}

// Each run begins empty. Failed steps are never applied to Preview or reused
// in another simulation. The debug output includes completed steps only.
export function simulate50(game, modules, fixture, debug = false) {
  const trace = [];
  const { storage, routes, fullstack } = game.platform;
  const events = new Map(), reversed = new Set(), emitted = new Set(), pendingForms=new Set();
  const db = new Map(scopes.map(scope => [scope, new Map(storage.tables.map(t => [t.name, new Map()]))]));
  const failure = (field, reason) => debug ? { completed:false, trace, failure:{
    field, reason, ru:'Проверьте входные данные и права маршрута', en:'Check inputs and route permissions',
  } } : null;
  const parsed = input50.safeParse(fixture);
  if (!parsed.success) return failure(parsed.error.issues[0].path.join('/'), 'SCENARIO');
  const facts = parsed.data.facts ?? {};
  const revision = game.sdk90 ? {personal:0,shared:0} : null;
  let sequence = 0;
  let previous;
  let now = 0;
  for (const [i, step] of parsed.data.steps.entries()) {
    try {
      check(step && typeof step === 'object', 'STEP');
      const at = step.now ?? now + 1000;
      check(Number.isSafeInteger(at) && at >= now && at <= 8_640_000_000_000_000, 'TIME');
      now = at;
      if ('hostForm' in step) {
        check(game.app && fullstack?.forms,'FORM');
        const result=hostForm80(step,fullstack);
        pendingForms.add(result.form);
        trace.push({ ...result, now:at });
        continue;
      }
      if ('receipt' in step) {
        const {receipt}=receiptStep90.parse(step);
        check(game.sdk90 && fullstack?.receipts && pendingForms.delete(receipt.form),'RECEIPT');
        trace.push({trigger:'receipt',receipt,now:at,sent:false});
        continue;
      }
      if ('serviceEvent' in step) {
        const { id, serviceEvent, reverses, reversal } = event70.parse(step);
        check(game.sdk70 && fullstack?.events?.kinds.includes(serviceEvent), 'EVENT');
        const prior = events.get(id);
        if (prior) check(prior.serviceEvent === serviceEvent && prior.reverses === reverses &&
          prior.reversal === reversal, 'DUPLICATE');
        // Delivery order is not guaranteed. A reversal can be the only event.
        // Never suggest applying a late confirmation after a reversal.
        if (reversed.has(id)) check(serviceEvent === 'purchaseConfirmed', 'ORIGINAL');
        if (reverses) {
          if (events.has(reverses)) check(events.get(reverses).serviceEvent === 'purchaseConfirmed', 'ORIGINAL');
          reversed.add(reverses);
        }
        events.set(id,{serviceEvent,reverses,reversal});
        trace.push({ trigger:serviceEvent, now, eventId:id, duplicate:!!prior, sent:false,
          ...(serviceEvent === 'purchaseConfirmed' && { alreadyReversed:reversed.has(id) }),
          ...(reverses && {reverses,reversal,originalSeen:events.has(reverses)}) });
        continue;
      }
      if ('calendar' in step) {
        const schedule = fullstack?.calendar?.schedules.find(s => s.id === step.calendar);
        check(game.sdk70 && schedule, 'CALENDAR');
        trace.push(calendarTick70(step,schedule,emitted));
        continue;
      }
      if ('quote' in step) {
        const input = quote60.parse(step);
        const rules = game.platform.fullstack?.hooks;
        check(rules && input.approved.every(id => rules.some(rule => rule.id === id)), 'APPROVAL');
        const matches = rules.filter(rule => input.approved.includes(rule.id));
        const matched = input.autopay || input.discounted ? null : selectCheckout60(matches, {
          on: input.quote, amountMinor: input.amountMinor, currency: input.currency, planId: input.planId,
        });
        trace.push({ trigger: input.quote, now: at, matched, payableMinor: input.amountMinor - (matched?.discountMinor ?? 0),
          simulated: true, charged: false });
        continue;
      }
      let trigger, args, gameStep;
      if ('route' in step) {
        const integration = fullstack?.integrations?.find(r => r.route === step.route);
        if (game.sdk70 && integration) {
          check(!fullstack.forms?.some(form => form.route === step.route), 'HOST_ONLY');
          trace.push({ trigger:'integration', now, calls:[externalCall70(step,integration)] });
          continue;
        }
        call50.parse(step);
        trigger = 'api';
        args = step.args ?? [];
      } else if ('checkout' in step) {
        checkoutInput50.parse(step);
        trigger = step.checkout;
        args = [];
      } else {
        check(!game.app, 'APP');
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
        return execute(route, db, storage, args, context, !!game.platform.fullstack,revision);
      });
      trace.push({ trigger, now:at, ...gameStep, calls });
    } catch (error) {
      const reason = error instanceof RangeError && /^[A-Z_]{1,16}$/.test(error.message) ? error.message : 'BIND';
      return failure('steps/' + i, reason);
    }
  }
  return debug ? { completed:true, trace } :
    { simulated:true, steps:trace,
      ...(game.app ? { app:true } : { state:previous?.state ?? [0,0,0], attempts:previous?.attempts ?? 0 }),
      usage:checkStore(storage, db), delivered:0 };
}
