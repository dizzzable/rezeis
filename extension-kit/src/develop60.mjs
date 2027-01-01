// Offline development. Never open a listener or execute guest JS. Preview
// artifacts live in a new private directory, apart from versioned builds.
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, opendirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod/v4';
import { isDeepStrictEqual } from 'node:util';
import { build, ContractError, inspect } from './contract.mjs';
import { MAX_PACKAGE33, MAX_JSON33, MAX_JSON60, json33, limitOf33 } from './package33.ts';
import { isRead50, replacePlacements60 } from './platform-spec50.ts';
import { Preview, runtimeSummary40 } from './preview.mjs';

const invalid = () => { throw new ContractError('PATH', 'input', 'Проверьте папку проекта', 'Check the project directory'); };
const safeStat = path => lstatSync(path, { throwIfNoEntry:false, bigint:true });

function readProject(path) {
  const stat = safeStat(path);
  if (stat?.isDirectory()) return build(path);
  if (!stat?.isFile() || stat.nlink !== 1n || stat.size > MAX_PACKAGE33) invalid();
  return readFileSync(path);
}
const minus = (a,b) => a.filter(v => !b.includes(v)).sort();
function schemaImpact(a,b) {
  if (!a || !b) return a ? 'removed' : b ? 'added' : 'none';
  const normalized = spec => ({ ...spec, tables: spec.tables.map(t => ({
    ...t, indexes: [...(t.indexes ?? [])].sort(), columns: [...t.columns].sort(byName),
  })).sort(byName) });
  function byName(x,y) { return x.name < y.name ? -1 : x.name > y.name ? 1 : 0; }
  if (isDeepStrictEqual(normalized(a), normalized(b))) return 'unchanged';
  if (a.version === b.version) return 'version-conflict';
  if (a.version > b.version) return 'check-history';
  for (const table of a.tables) {
    const next = b.tables.find(t => t.name === table.name);
    if (!next || minus(table.indexes ?? [], next.indexes ?? []).length ||
        table.columns.some(c => !next.columns.some(item => isDeepStrictEqual(c,item)))) return 'incompatible';
  }
  return (a.maxRows > b.maxRows || a.maxBytes > b.maxBytes) ? 'check-quota' : 'additive';
}

export function compare60(fromPath, toPath) {
  const from = inspect(readProject(fromPath), { includeModules:true });
  const to = inspect(readProject(toPath), { includeModules:true });
  const a = from.manifest, b = to.manifest;
  if (a.id !== b.id || a.publisher !== b.publisher || a.type !== b.type) {
    throw new ContractError('IDENTITY','manifest.json','Сравнивайте версии одного пакета','Compare revisions of the same package');
  }
  const summary = pkg => ({
    apiVersion:pkg.manifest.apiVersion, version:pkg.manifest.version, sha256:pkg.sha256,
    trust:pkg.ui.business?.platform?.fullstack?.trust ?? null,
    replace:pkg.ui.business?.platform?.fullstack?.replace === true,
    service:pkg.ui.business?.platform?.fullstack?.service ?? null,
    integrations:pkg.ui.business?.platform?.fullstack?.integrations ?? [],
    events:pkg.ui.business?.platform?.fullstack?.events ?? null,
    calendar:pkg.ui.business?.platform?.fullstack?.calendar ?? null,
    forms:pkg.ui.business?.platform?.fullstack?.forms ?? [],
    hooks:pkg.ui.business?.platform?.fullstack?.hooks ?? [],
    storageVersion:pkg.ui.business?.platform?.storage.version ?? null,
  });
  const left = from.ui.business, right = to.ui.business;
  const before = left?.runtime?.placements ?? [], after = right?.runtime?.placements ?? [];
  const changed = !isDeepStrictEqual(from.ui,to.ui);
  const permissions = { added:minus(b.permissions,a.permissions), removed:minus(a.permissions,b.permissions) };
  return {
    id:a.id, publisher:a.publisher, publisherVerified:false, from:summary(from), to:summary(to),
    identical:from.sha256 === to.sha256,
    versionConflict:a.version === b.version && from.sha256 !== to.sha256,
    permissions, placements:{ added:minus(after,before), removed:minus(before,after) },
    changes:{ ui:changed, runtime:!isDeepStrictEqual(left?.runtime,right?.runtime),
      modules:!isDeepStrictEqual(from.binaries,to.binaries),
      routes:!isDeepStrictEqual(left?.platform?.routes,right?.platform?.routes),
      fullstack:!isDeepStrictEqual(left?.platform?.fullstack,right?.platform?.fullstack),
      storage:schemaImpact(left?.platform?.storage,right?.platform?.storage) },
  };
}

function readScenario(input) {
  // A diagnostic scenario must be an explicit, regular UTF-8 JSON file.
  // Never search a project for credentials or use production account state.
  try {
    if (!input.startsWith('@') || !input.toLowerCase().endsWith('.json')) throw Error();
    const path = input.slice(1);
    const stat = safeStat(path);
    if (!stat?.isFile() || stat.nlink !== 1n || stat.size > 65536n) throw Error();
    const bytes = readFileSync(path);
    if (bytes.length > 65536) throw Error();
    return json33(bytes,'ui.json',true);
  } catch {
    throw new ContractError('SCENARIO','scenario',
      'Укажите @путь к обычному JSON до 64 КиБ без повторов ключей',
      'Use @path to a regular JSON file up to 64 KiB with unique keys');
  }
}

// A strict, non-interactive check for CI. Keep trace data, source text and
// literal values out of the report, including on an invalid scenario.
const hostList = z.array(z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/)).max(1024);
const host = z.strictObject({
  version:z.string().regex(/^\d{1,8}(?:\.\d{1,8}){1,3}$/),capabilities:hostList,
});
const snapshot = z.strictObject({ panel:host, cabinet:host, permissions:hostList.optional(),
  disabled:hostList.optional(), hidden:hostList.optional() });
function hostReport(path, cabinet, pkg) {
  let profile;
  try { profile=snapshot.parse(readScenario(path)); }
  catch {
    throw new ContractError('HOSTS','hosts',
      'Нужен обезличенный JSON возможностей панели и кабинета','Use a sanitized host capability JSON');
  }
  const panel=cabinet.filter(c=>['web.extension-cards','web.extension-placements','web.extension-catalog-v70',
    'web.extension-forms-v80','web.extension-sdk-v90'].includes(c)).map(c=>c.replace(/^web\./,'panel.'));
  const missing={
    panel:minus(panel,profile.panel.capabilities), cabinet:minus(cabinet,profile.cabinet.capabilities),
    permissions:profile.permissions?minus(pkg.manifest.permissions,profile.permissions):null,
  };
  const supported=!missing.panel.length&&!missing.cabinet.length;
  const app=pkg.ui.business;
  const methods=[...app.platform?.routes.map(r=>r.name)??[],...app.platform?.fullstack?.integrations?.map(i=>i.route)??[]];
  return { compatible:supported&&!missing.permissions?.length,
    permissionsChecked:profile.permissions!==undefined, panelVersion:profile.panel.version, cabinetVersion:profile.cabinet.version,
    missing, hidden:app.runtime.placements.filter(p=>profile.hidden?.includes(p)),
    disabled:methods.filter(m=>profile.disabled?.includes(m)),
    ...(supported && !missing.permissions?.length ? {} : {
      ru:'Проверьте недостающие возможности хостов и разрешения установки',
      en:'Check missing host capabilities and installation permissions',
    }),
  };
}

export function doctor60(bytes, pkg, input, hosts) {
  const { manifest, ui, packageStats: stats } = pkg;
  const game = ui.business;
  if (!game?.runtime || !stats) {
    throw new ContractError('RUNTIME','doctor',
      'Выберите приложение с runtime SDK 4.0–9.0',
      'Choose a runtime app built with SDK 4.0–9.0');
  }
  const { runtime, platform } = game;
  const full = platform?.fullstack;
  const caps = [
    'web.extension-packages-v33','web.extension-cards',...(game.app ? [] : ['web.extension-compute']),
    'web.extension-business-v35','web.extension-canvas-v1','web.extension-runtime-v40',
    ...(platform ? ['web.extension-platform-v50'] : []),
    ...(full ? ['web.extension-fullstack-v60'] : []),
    ...(game.sdk70 ? ['web.extension-catalog-v70'] : []),
    ...(full?.forms ? ['web.extension-forms-v80'] : []),
    ...(game.sdk90 ? ['web.extension-sdk-v90'] : []),
    ...(runtime.placements.some(p => p !== 'profile' && p !== 'admin') ? ['web.extension-placements'] : []),
  ];
  const formRoutes = new Set(full?.forms?.map(form => form.route));
  const integrations = full?.integrations?.filter(method => !formRoutes.has(method.route)) ?? [];
  const reviewed = new Set();
  const matched = new Set(), events = new Set(), schedules = new Set(), forms = new Set();
  let simulation = null;
  if (input !== undefined) {
    const scenario = readScenario(input);
    const policy = { grants:manifest.permissions, supported:ui.slots };
    const preview = new Preview(bytes);
    preview.enable(policy);
    const debug = preview.debug(scenario,policy);
    if (!debug?.completed) {
      const field = debug?.failure?.field;
      const path = typeof field === 'string' && /^steps\/[0-9]+(?:\/[a-zA-Z0-9]+)*$/.test(field)
        ? 'scenario/' + field : 'scenario';
      throw new ContractError('SCENARIO',path,
        'Сценарий не прошёл. Подробности доступны в debug', 'Scenario failed. Run debug for details');
    }
    for (const step of debug.trace) {
      if (step.form) forms.add(step.form);
      if (step.eventId) events.add(step.trigger);
      if (step.schedule && step.due) schedules.add(step.schedule);
      if (step.matched) matched.add(step.matched.id);
      for (const call of step.calls ?? []) reviewed.add(call.route);
    }
    simulation = {
      completed:true, steps:debug.trace.length, coveredRoutes:[...reviewed], matchedOffers:[...matched],
      untestedRoutes:[...(platform?.routes.map(r => r.name) ?? []),...integrations.map(item => item.route)]
        .filter(route => !reviewed.has(route)),
      ...(full?.forms && { untestedForms:full.forms.filter(f => !forms.has(f.id)).map(f => f.id) }),
      unmatchedOffers:full?.hooks?.filter(rule => !matched.has(rule.id)).map(rule => rule.id) ?? [],
      ...(game.sdk70 && {
        untestedEvents:full.events?.kinds.filter(kind => !events.has(kind)) ?? [],
        untestedSchedules:full.calendar?.schedules.filter(s => !schedules.has(s.id)).map(s => s.id) ?? [],
      }),
    };
  }
  const meter = (used, limit) => ({ used,limit,remaining:limit-used });
  const sizes = runtimeSummary40(runtime).bytes;
  const declarations = platform?.storage;
  const routes = platform?.routes ?? [];
  const json = stats.entries.reduce((n, file) => n + (file.path.endsWith('.json') ? file.bytes : 0),0);
  return {
    apiVersion:manifest.apiVersion, kind:manifest.kind, modules:stats.modules?.length ?? 0, publisherVerified:false, guestJsExecuted:false, sent:false, charged:false,
    ...(hosts && {hostCheck:hostReport(hosts,caps,pkg)}),
    requiredCapabilities:caps, placements:runtime.placements,
    layoutCandidates:full ? runtime.placements.filter(p => replacePlacements60.includes(p)) : [],
    replacementCandidates:full?.replace ? runtime.placements.filter(p => replacePlacements60.includes(p)) : [],
    budgets:{
      archive:meter(bytes.length,limitOf33(manifest.kind)), json:meter(json,full ? MAX_JSON60 : MAX_JSON33),
      js:meter(sizes.js,full ? 1048576 : 262144), html:meter(sizes.html,16384), css:meter(sizes.css,16384),
    },
    approval: {
      trust:full?.trust ?? null,
      ...(game.sdk90 && {receipts:!!full.receipts,connector:full.connector??null}),
      storage: declarations ? {
        version:declarations.version, maxRows:declarations.maxRows, maxBytes:declarations.maxBytes,
        tables:declarations.tables.length, columns:Math.max(...declarations.tables.map(t => t.columns.length)),
        routes:routes.length + (full?.integrations?.length ?? 0),
      } : null,
      reads:routes.filter(r => r.trigger === 'api' && isRead50(r)).map(r => r.name),
      writes:routes.filter(r => r.trigger === 'api' && !isRead50(r)).map(r => r.name),
      shared:routes.filter(r => r.scope === 'shared').map(r => r.name),
      webhooks:[...new Set(routes.filter(r => r.webhook).map(r => r.webhook))],
      service:full?.service ?? null,
      ...(game.sdk70 && { integrations, calendar:full.calendar ?? null, events:full.events ?? null }),
      ...(full?.forms && { forms:full.forms.map(form => ({id:form.id,route:form.route ?? null,
        fields:form.fields.map(field => ({ name:field.name, type:field.type, required:field.required }))})) }),
      pricing:full?.hooks?.map(rule => ({
        id:rule.id, on:rule.on, currency:rule.currency, discountBps:rule.discountBps,
        allPlans:!rule.planIds, planCount:rule.planIds?.length ?? null,
      })) ?? [],
      ...(!game.app && {
        rewards:game.rewards.map(({kind,amount}) => ({kind,amount})),
        moveCosts:game.moves.map(move => move.cost),
      }),
    },
    simulation,
  };
}

// Scan only known package inputs and never follow directory links. Watching
// source folders recursively could include dist/, private notes and symlinks.
function stamp(root) {
  const hash = createHash('sha256');
  let budget = 1100;
  function scan(path, depth) {
    if (--budget < 0 || depth > 4) invalid();
    const stat = safeStat(path);
    if (!stat) return;
    if (stat.isSymbolicLink()) invalid();
    if (stat.isDirectory()) {
      const dir = opendirSync(path);
      try {
        for (let item; (item = dir.readSync());) scan(join(path,item.name), depth + 1);
      } finally { dir.closeSync(); }
    } else {
      if (!stat.isFile() || stat.nlink !== 1n) invalid();
      hash.update([path,stat.ino,stat.ctimeNs,stat.mtimeNs,stat.size].join('\0') + '\0');
    }
  }
  // The encoder reads exactly these three runtime source files. A project's
  // own node_modules/ or build cache can be much larger than the archive.
  const runtime = join(root,'runtime');
  const folder = safeStat(runtime);
  if (folder && !folder.isDirectory()) invalid();
  if (folder) for (const name of ['main.js','view.html','style.css']) scan(join(runtime,name),0);
  for (const key of ['manifest.json','ui.json','logic.wat','assets','pages','components','modules']) {
    scan(join(root,key),0);
  }
  return hash.digest('hex');
}

export function develop60(root, emit) {
  if (!safeStat(root)?.isDirectory()) invalid();
  const dist = join(root,'dist');
  if (!safeStat(dist)) mkdirSync(dist, { mode:0o700 });
  if (!safeStat(dist)?.isDirectory()) invalid();
  const folder = join(dist,'dev-' + randomUUID());
  mkdirSync(folder, { mode:0o700 });
  const targets = [root, dist, folder].map(path => ({ path, stat:safeStat(path) }));
  const file = join(folder,'preview.rzx');
  let signature, published, outputStamp, previousError;
  const output = () => {
    const stat = safeStat(file);
    if (!stat) return null;
    if (!stat.isFile() || stat.nlink !== 1n) invalid();
    return [stat.ino,stat.ctimeNs,stat.mtimeNs,stat.size].join('/');
  };
  let revision = 0;
  function poll() {
    try {
      for (const { path, stat } of targets) {
        const current = safeStat(path);
        if (!current?.isDirectory() || current.ino !== stat.ino || current.dev !== stat.dev) invalid();
      }
      const next = stamp(root);
      const currentOutput = output();
      const intact = published && outputStamp === currentOutput;
      if (next === signature && intact && !previousError) return;
      if (next === signature && previousError?.code && previousError.code !== 'IO') return;
      signature = next;
      const bytes = build(root);
      const { sha256, manifest } = inspect(bytes);
      if (stamp(root) !== next) { signature = undefined; return; }
      if (!intact || published.sha256 !== sha256) {
        const temp = join(folder, randomUUID() + '.tmp');
        writeFileSync(temp, bytes, { flag:'wx', mode:0o600 });
        renameSync(temp,file);
        outputStamp = output();
        published = { file, sha256, id:manifest.id, version:manifest.version, revision:++revision };
      }
      previousError = undefined;
      emit({ ok:true, event:'preview', ...published });
    } catch (error) {
      const issue = error instanceof ContractError ? error.issue : {
        code:'IO', path:'input', ru:'Проверьте путь и доступ к файлам', en:'Check path and file access',
      };
      if (issue.code === 'PATH' || issue.code === 'IO') signature = undefined;
      if (!isDeepStrictEqual(previousError,issue)) {
        let retained = null;
        try { if (published && outputStamp === output()) retained = published; } catch { /* No safe output. */ }
        emit({ ok:false, event:'invalid', error:issue, retained });
      }
      previousError = issue;
    }
  }
  poll();
  const timer = setInterval(poll, 400);
  return () => clearInterval(timer);
}
