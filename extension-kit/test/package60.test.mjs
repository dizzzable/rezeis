import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempDisposableSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { unzipSync, zipSync } from 'fflate';
import { build, inspect } from '../src/contract.mjs';
import { parseMarkup } from '../src/markup.ts';
import { businessGrants35, business35 } from '../src/business35.ts';
import { bind50, bind60, fullstack60, operations50, operations60, platform50, platform60,
  selectCheckout60, storage50, storage60, validOperations50 } from '../src/platform-spec50.ts';
import { parseSql50 } from '../src/sql50.ts';
import { Preview } from '../src/preview.mjs';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const dir = name => join(cwd,'examples',name);
const guide = build(dir('fullstack-guide'));
const offers = build(dir('fullstack-offers'));
const tasks = build(dir('platform-tasks'));
function edit(bytes, patch, permissions = false) {
  const zip = unzipSync(bytes);
  const manifest = JSON.parse(Buffer.from(zip['manifest.json']));
  const ui = JSON.parse(Buffer.from(zip['ui.json']));
  patch(ui.business, manifest);
  if (permissions) manifest.permissions = ['ui.cabinet.profile','run.module.compute',...businessGrants35(ui.business)];
  zip['manifest.json'] = Buffer.from(JSON.stringify(manifest));
  zip['ui.json'] = Buffer.from(JSON.stringify(ui));
  return Buffer.from(zipSync(zip, { level:0, mtime:new Date(2000,0,1) }));
}
function cli(ok, ...args) {
  const child = spawnSync(process.execPath,['src/cli.mjs',...args],{ cwd, encoding:'utf8',timeout:30000,windowsHide:true });
  assert.equal(child.status, ok ? 0 : 1, child.stdout + child.stderr);
  const result = JSON.parse(child.stdout);
  assert.equal(result.ok,ok);
  return result;
}

test('6.0 templates reproduce archives, expose bilingual preview, types and simulated traces without guest execution', () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(),'rzx60-'));
  for (const [name,bytes] of [['fullstack-guide',guide],['fullstack-offers',offers]]) {
    const project = join(tmp.path,name);
    cli(true,'create',project,name);
    const { file } = cli(true,'build',project);
    assert.deepEqual(readFileSync(file),bytes);
    assert.match(readFileSync(join(project,'runtime/sdk60.d.ts'),'utf8'), /readonly router:/);
    const info = cli(true,'inspect',file);
    assert.equal(info.manifest.apiVersion,'6.0');
    assert.equal(info.publisherVerified,false);
    assert.doesNotMatch(JSON.stringify(info),/sdk\.router|sdk\.api|\.wat|UPSERT/);
    const { simulation } = cli(true,'preview',file);
    assert.deepEqual(simulation.ru[0].business.platform.fullstack,info.business.platform.fullstack);
    assert.deepEqual(simulation.en[0].business.platform,simulation.ru[0].business.platform);
    const path = '@' + join(project,'scenario.json');
    const sim = cli(true,'simulate',file,path).simulation;
    const debug = cli(true,'debug',project,path).debug;
    assert.equal(debug.completed,true);
    assert.deepEqual(sim.steps,debug.trace);
    assert.equal(sim.delivered,0);
    if (name === 'fullstack-guide') assert.equal(sim.steps[2].calls[0].rows[0][0].device,'ios');
    else {
      assert.deepEqual(sim.steps.slice(0,7).map(step => step.matched?.discountMinor ?? null),
        [5000,12500,10000,null,5000,null,null]);
      assert.ok(sim.steps.slice(0,7).every(step => step.charged === false));
      assert.equal(sim.steps[1].payableMinor,87600);
      assert.deepEqual(sim.steps[7].calls[0].webhook,{ alias:'offers',sent:false });
      assert.equal(sim.steps[8].calls[0].rows[0][0].day,2);
    }
  }
});

test('6.0 strict archive and grant boundaries, old SDK cannot smuggle routes, UI or expanded storage', () => {
  for (const patch of [
    (_,m) => { m.apiVersion = '5.0'; },
    (b) => { delete b.platform.fullstack; },
    (b) => { b.runtime.placements.push('login'); },
    (b) => { b.runtime.placements.push('home'); },
    (b) => { b.platform.fullstack.docker = true; },
    (b) => { b.platform.fullstack.service = { id:'offers',version:'1.0.0' }; },
    (b) => { b.platform.routes[0].operations[0] = { sql:'SELECT * FROM guide' }; },
    (_,m) => { m.permissions.push('fullstack.hooks'); },
    ...inspect(guide).manifest.permissions.map(grant => (_,m) => {
      m.permissions = m.permissions.filter(value => value !== grant);
    }),
  ]) assert.throws(() => inspect(edit(guide,patch)));
  for (const patch of [
    (b) => { b.platform.fullstack = { trust:'standard' }; },
    (b) => { b.platform.storage.maxRows = 10_001; },
    (b) => { b.runtime.placements.push('plans'); },
    (b) => { b.runtime.html = '<article></article>'; },
    (b) => { b.runtime.js = 'x'.repeat(262145); },
  ]) {
    const candidate = edit(tasks,patch,true);
    assert.throws(() => inspect(candidate));
  }
  const upgraded = edit(tasks,(b,m) => {
    b.platform.fullstack = { trust:'standard' };
    m.apiVersion = '6.0';
    m.version = '1.0.1';
  },true);
  const preview = new Preview(tasks);
  const policy = bytes => ({ supported:['cabinet.profile'], grants:inspect(bytes).manifest.permissions });
  preview.enable(policy(tasks));
  assert.throws(() => preview.update(upgraded,policy(upgraded)));
  preview.disable();
  assert.throws(() => preview.update(upgraded,policy(tasks)));
  preview.update(upgraded,policy(upgraded));
  preview.enable(policy(upgraded));
  assert.equal(preview.cards('en',policy(upgraded))[0].business.platform.fullstack.trust,'standard');
  preview.disable();
  preview.rollback(policy(tasks));
  preview.enable(policy(tasks));
  assert.equal(preview.cards('en',policy(tasks))[0].business.platform.fullstack,undefined);
});

test('6.0 checkout caps and exact integer arithmetic, deny arbitrary service versions and duplicate aliases', () => {
  const config = inspect(offers).ui.business.platform.fullstack;
  const [rule] = config.hooks;
  for (const patch of [
    { trust:'standard' },{ trust:'extended' },{ trust:'root' },{ hooks:[] },{ hooks:[rule,rule] },
    { service:{ ...config.service, url:'https://example.test' } },
    { service:{ ...config.service, version:'latest' } },{ service:{ ...config.service, id:'../offers' } },
    ...[{ discountBps:0 },{ discountBps:5001 },{ discountBps:500.5 },{ minAmount:10,maxAmount:9 },
      { currency:'rub' },{ currency:'EUR' },{ on:'refund' },{ id:'constructor' },{ planIds:['a','a'] },{ planIds:[] },
      { planIds:['*'] },{ amount:100 }].map(patch => ({ hooks:[{ ...rule,...patch }] })),
  ]) assert.equal(fullstack60.safeParse({ ...config,...patch }).success,false);
  const input = { on:'purchase', amountMinor:10000, planId:'demo-plan', currency:'RUB' };
  const lookup = patch => selectCheckout60(config.hooks,{ ...input,...patch });
  assert.equal(lookup({}).discountMinor,500);
  assert.equal(lookup({ amountMinor:Number.MAX_SAFE_INTEGER }),null);
  assert.equal(lookup({ amountMinor:9_007_199_254_740_900 }).discountMinor,450359962737000);
  for (const patch of [{ amountMinor:9999 },{ amountMinor:-1 },{ amountMinor:0 },{ amountMinor:0.1 },
    { amountMinor:1e28 },{ planId:'other' },{ currency:'USD' }]) assert.equal(lookup(patch),null);
  const preview = new Preview(offers);
  const policy = { supported:['cabinet.profile'],grants:inspect(offers).manifest.permissions };
  preview.enable(policy);
  const { on, ...quote } = input;
  const fractional = preview.simulate({ steps:[{ ...quote,quote:on,amountMinor:10005,approved:['intro'] }] },policy);
  assert.equal(fractional.steps[0].matched,null);
  assert.equal(fractional.steps[0].payableMinor,10005);
  const debug = preview.debug({ steps:[{ ...quote,quote:on,approved:['fake'] }] },policy);
  assert.equal(debug.failure.reason,'APPROVAL');
  assert.equal(debug.completed,false);
});

test('6.0 rounds the benefit down to whole rubles or cents and keeps every purchase payable', () => {
  const discount = (amountMinor,currency) => selectCheckout60([
    { id:'half',on:'purchase',currency,discountBps:5000 },
  ],{ on:'purchase',planId:'demo-plan',amountMinor,currency });
  assert.equal(discount(100,'RUB'),null);
  assert.equal(discount(10099,'RUB'),null);
  assert.equal(discount(10100,'RUB').discountMinor,5000);
  assert.equal(discount(10000,'RUB').discountMinor,5000);
  assert.equal(discount(1,'USD'),null);
  assert.equal(discount(101,'USD').discountMinor,50);
  for (const currency of ['RUB','USD']) {
    const unit = currency === 'RUB' ? 100 : 1;
    for (let amount = 1; amount <= 10_400; amount++) {
      const result = discount(amount,currency)?.discountMinor ?? 0;
      assert.ok(result >= 0 && result * 2 <= amount && result < amount);
      assert.equal(result % unit,0);
      if (currency === 'RUB' && amount % unit) assert.equal(result,0);
    }
  }
});

test('6.0 accepts 64x64 typed storage, 96 routes, extended SQL and 64-field binding while preserving 5.0 limits', () => {
  const platform = inspect(guide).ui.business.platform;
  const names = Array.from({length:64},(_,i) => 'c' + i);
  const params = ['row',...names.map(() => ({ arg:0 }))];
  const sql = 'UPSERT INTO t0 (id,' + names.join(',') + ') VALUES (' + params.map((_,i) => '$' + (i+1)).join(',') + ')';
  assert.throws(() => parseSql50(sql,params));
  const operation = parseSql50(sql,params,true);
  const columns = names.map(name => ({ name,type:'int' }));
  const storage = { version:1,maxRows:1_000_000,maxBytes:268435456,
    tables:names.map((_,i) => ({ name:'t'+i,columns })) };
  const routes = Array.from({length:96},(_,i) => ({
    name:'save'+i,trigger:'api',scope:'personal',operations:[operation],
  }));
  assert.equal(storage60.safeParse(storage).success,true);
  assert.equal(storage50.safeParse(storage).success,false);
  assert.equal(platform60.safeParse({ ...platform,storage,routes }).success,true);
  assert.equal(platform50.safeParse({ ...platform,storage,routes }).success,false);
  assert.equal(platform60.safeParse({ ...platform,storage,routes:[...routes,{...routes[0],name:'extra'}] }).success,false);
  for (const patch of [{maxRows:1000001},{maxBytes:268435457},{tables:[...storage.tables,{name:'extra',columns}]},
    {tables:[{ name:'bad',columns:[...columns,{name:'extra',type:'text'}] }]},
    {tables:[{ name:'bad',columns:[{name:'bad',type:'text',references:'missing'}] }]}]) {
    assert.equal(storage60.safeParse({ ...storage,...patch }).success,false);
  }
  assert.throws(() => bind50(routes[0],[123],{}));
  const result = bind60(routes[0],[123],{});
  assert.equal(validOperations50(storage,result),true);
  assert.equal(validOperations50(storage,bind60(routes[0],['wrong'],{})),false);
  assert.equal(operations60.safeParse(result).success,true);
  assert.equal(operations50.safeParse(result).success,false);
  assert.equal(Object.keys(result[0].values).length,64);
});

test('6.0 replacement requires trusted, an eligible placement and its own explicit permission', () => {
  const change = b => { b.platform.fullstack = { trust:'trusted',replace:true }; };
  const replaced = edit(guide,change,true);
  assert.ok(inspect(replaced).manifest.permissions.includes('fullstack.replace'));
  assert.throws(() => inspect(edit(guide,change)));
  for (const trust of ['standard','extended','server']) assert.throws(() => inspect(edit(guide,b => {
    b.platform.fullstack = { trust,replace:true };
  },true)));
  assert.throws(() => inspect(edit(replaced,b => {
    b.runtime.placements = ['profile','admin','bonuses'];
  },true)));
  assert.throws(() => inspect(edit(replaced,b => { b.platform.fullstack.replace = false; },true)));
});

test('CLI validates and simulates a 64-field source UPSERT on 6.0 only, with all eight API inputs', () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(),'rzx60-wide-'));
  const keys = Array.from({length:64},(_,i) => 'value' + i);
  const params = ['row',...keys.map((_,i) => ({arg:i%8}))];
  const sql = 'UPSERT INTO wide (id,' + keys.join(',') + ') VALUES (' + params.map((_,i) => '$' + (i+1)).join(',') + ')';
  assert.equal(Object.keys(cli(true,'sql60',sql,JSON.stringify(params)).operation.values).length,64);
  assert.equal(cli(false,'sql',sql,JSON.stringify(params)).error.code,'SQL');
  for (const [name,fullstack] of [['platform-tasks',false],['fullstack-guide',true]]) {
    const project = join(tmp.path,name);
    cli(true,'create',project,name);
    const file = join(project,'ui.json');
    const ui = JSON.parse(readFileSync(file,'utf8'));
    const spec = ui.business.platform;
    spec.storage.tables = [{ name:'wide',columns:keys.map(key => ({name:key,type:'int'})) }];
    spec.routes = [{ name:'save',trigger:'api',scope:'personal',operations:[
      {sql,params},{sql:'SELECT * FROM wide WHERE id = $1',params:['row']},
    ] }];
    writeFileSync(file,JSON.stringify(ui));
    if (!fullstack) {
      assert.equal(cli(false,'validate',project).error.code,'SQL');
      continue;
    }
    const candidate = cli(true,'build',project).file;
    const steps = [{route:'save',args:[11,22,33,44,55,66,77,88]}];
    const { simulation } = cli(true,'simulate',candidate,JSON.stringify({steps}));
    const row = simulation.steps[0].calls[0].rows[1][0];
    assert.equal(row.value63,88);
    assert.equal(row.value0,11);
    assert.equal(Object.keys(row).length,65);
    steps[0].args[1] = 'wrong';
    assert.equal(cli(false,'simulate',candidate,JSON.stringify({steps})).error.code,'GAME');
  }
});

test('6.0 compatible markup and script limits are opt-in and retain closed HTML and CSS allowlists', () => {
  assert.throws(() => parseMarkup('<header></header>','',true));
  const tree = '<article></article>'.repeat(384);
  assert.equal(parseMarkup(tree,'.grid {display:grid;grid-template-columns:repeat(3,minmax(0,1fr))}',true,true).nodes.length,384);
  assert.throws(() => parseMarkup(tree+'<b></b>','',true,true));
  for (const css of ['position:fixed','background:url(test)','display:none','transition:all 2ms','grid-template-columns:repeat(900,1fr)']) {
    assert.throws(() => parseMarkup('<p></p>','.grid {'+css+'}',true,true));
  }
  for (const html of ['<iframe></iframe>','<input></input>','<form></form>','<b onclick="x"></b>','<script></script>']) {
    assert.throws(() => parseMarkup(html,'',true,true));
  }
  const big = edit(guide,b => { b.runtime.js = 'x'.repeat(1048576); });
  assert.equal(inspect(big).ui.business.runtime.js.length,1048576);
  assert.throws(() => inspect(edit(guide,b => { b.runtime.js = 'x'.repeat(1048577); })));
  const game = inspect(guide).ui.business;
  assert.equal(business35.safeParse(game).success,true);
});

test('compare identifies 5-to-6 additions, quota changes and conflicting versions without printing guest code', () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(),'rzx60-compare-'));
  const path = join(tmp.path,'test.rzx');
  const next = edit(tasks,(b,m) => {
    b.platform.fullstack = { trust:'standard' };
    b.runtime.placements.push('faq');
    b.platform.storage.maxRows = 20000;
    m.apiVersion = '6.0';
  },true);
  writeFileSync(path,next);
  const report = cli(true,'compare',dir('platform-tasks'),path);
  assert.equal(report.versionConflict,true);
  assert.equal(report.changes.storage,'version-conflict');
  assert.deepEqual(report.permissions.added,['fullstack.ui','runtime.faq']);
  assert.deepEqual(report.placements.added,['faq']);
  assert.doesNotMatch(JSON.stringify(report),/sdk.document/);
  writeFileSync(path,edit(next,(b,m) => { b.platform.storage.version++; m.version = '1.0.1'; }));
  assert.equal(cli(true,'compare',dir('platform-tasks'),path).changes.storage,'additive');
  assert.equal(cli(false,'compare',dir('fullstack-guide'),path).error.code,'IDENTITY');
});

test('dev atomically updates only valid 5.0/6.0 archives without replacing versioned builds', { timeout:90000 }, async () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(),'rzx60-dev-'));
  for (const name of ['platform-tasks','fullstack-guide']) {
    const project = join(tmp.path,name);
    cli(true,'create',project,name);
    const { file } = cli(true,'build',project);
    const versioned = readFileSync(file);
    // The development server ignores build outputs and toolchains under runtime.
    mkdirSync(join(project,'runtime/node_modules/a/b/c/d/e'),{recursive:true});
    const child = spawn(process.execPath,['src/cli.mjs','dev',project],{cwd,windowsHide:true});
    const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]();
    const exit = once(child,'close');
    const timeout = setTimeout(() => child.kill(),35000);
    try {
      const first = JSON.parse((await lines.next()).value);
      assert.equal(first.event,'preview');
      assert.equal(first.revision,1);
      assert.deepEqual(readFileSync(first.file),versioned);
      const input = join(project,'runtime/main.js');
      const code = readFileSync(input,'utf8');
      writeFileSync(input,'{ invalid');
      const error = JSON.parse((await lines.next()).value);
      assert.equal(error.event,'invalid');
      assert.equal(error.retained.sha256,first.sha256);
      assert.deepEqual(readFileSync(first.file),versioned);
      writeFileSync(input,code+'\n// updated\n');
      const updated = JSON.parse((await lines.next()).value);
      assert.equal(updated.event,'preview');
      assert.equal(updated.revision,2);
      assert.equal(updated.file,first.file);
      assert.notEqual(updated.sha256,first.sha256);
      assert.equal(inspect(readFileSync(updated.file)).sha256,updated.sha256);
      unlinkSync(updated.file);
      const restored = JSON.parse((await lines.next()).value);
      assert.equal(restored.event,'preview');
      assert.equal(restored.revision,3);
      assert.equal(restored.sha256,updated.sha256);
      assert.equal(inspect(readFileSync(restored.file)).sha256,updated.sha256);
      assert.deepEqual(readFileSync(file),versioned);
    } finally { clearTimeout(timeout); child.kill(); await exit; }
  }
});

test('worker syntax is validated for imported archives and source without executing guest JS', () => {
  for (const archive of [build(dir('runtime-pulse')),tasks,guide]) {
    const broken = edit(archive,b => { b.runtime.js = '{ incomplete'; });
    assert.throws(() => inspect(broken),error => error.issue?.code === 'SYNTAX');
    const guest = edit(archive,b => { b.runtime.js = 'throw Error("guest must not execute")'; });
    assert.match(inspect(guest).ui.business.runtime.js,/must not execute/);
  }
  using tmp = mkdtempDisposableSync(join(tmpdir(),'rzx60-syntax-'));
  const file = join(tmp.path,'invalid.rzx');
  writeFileSync(file,edit(guide,b => { b.runtime.js = 'const ='; }));
  for (const command of ['inspect','validate','doctor']) {
    assert.equal(cli(false,command,file).error.code,'SYNTAX');
  }
});

test('templates lists available examples and doctor reports quotas, prices and route coverage with no raw values', () => {
  const {templates} = cli(true,'templates');
  assert.equal(templates.length,new Set(templates.map(t => t.template)).size);
  assert.ok(templates.find(t => t.template === 'fullstack-guide' && t.scenario && t.apiVersion === '6.0'));
  assert.ok(templates.find(t => t.template === 'platform-tasks' && t.scenario && t.apiVersion === '5.0'));
  for (const spec of templates) {
    const m = JSON.parse(readFileSync(join(dir(spec.template),'manifest.json'),'utf8'));
    assert.equal(spec.apiVersion,m.apiVersion);
    assert.deepEqual(spec.permissions,m.permissions);
  }
  const app = dir('fullstack-offers');
  const report = cli(true,'doctor',app,'@' + join(app,'scenario.json'));
  assert.equal(report.approval.trust,'server');
  assert.deepEqual(report.layoutCandidates,['subscriptions','plans']);
  assert.deepEqual(report.replacementCandidates,[]);
  assert.equal(report.approval.storage.columns,1);
  assert.equal(report.approval.storage.routes,2);
  assert.deepEqual(report.approval.webhooks,['offers']);
  assert.ok(report.approval.pricing.every(p => p.planCount === 1 && !p.allPlans));
  assert.deepEqual(report.simulation.matchedOffers,['intro','annual','renew','international']);
  assert.deepEqual(report.simulation.untestedRoutes,[]);
  assert.deepEqual(report.simulation.unmatchedOffers,[]);
  assert.deepEqual(report.simulation.coveredRoutes,['purchase_complete','last']);
  assert.equal(report.simulation.steps,9);
  assert.equal(report.publisherVerified,false);
  assert.equal(report.guestJsExecuted,false);
  assert.equal(report.sent,false);
  assert.equal(report.charged,false);
  assert.doesNotMatch(JSON.stringify(report),/demo-plan|sdk\.api|UPSERT|payableMinor|trace/);
  assert.ok(report.requiredCapabilities.includes('web.extension-fullstack-v60'));
  assert.equal(report.budgets.js.limit,1048576);
  assert.equal(report.budgets.js.used,Buffer.byteLength(inspect(offers).ui.business.runtime.js));
  const old = cli(true,'doctor',dir('platform-tasks'));
  assert.equal(old.budgets.js.limit,262144);
  assert.equal(old.simulation,null);
  assert.ok(!old.requiredCapabilities.includes('web.extension-fullstack-v60'));
  const base = cli(true,'doctor',dir('runtime-pulse'));
  assert.equal(base.approval.storage,null);
  assert.ok(!base.requiredCapabilities.includes('web.extension-platform-v50'));
});

test('doctor CI exits nonzero for invalid fixture, missing, oversized or duplicate inputs and redacts traces', () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(),'rzx60-doctor-'));
  const fixture = join(tmp.path,'check.json');
  const file = join(tmp.path,'guide.rzx');
  writeFileSync(file,guide);
  const check = () => cli(false,'doctor',file,'@'+fixture).error;
  assert.equal(check().code,'SCENARIO');
  writeFileSync(fixture,JSON.stringify({steps:[{route:'save',args:['fixture-secret']},{route:'invalid'}]}));
  const failure = check();
  assert.equal(failure.path,'scenario/steps/1');
  assert.doesNotMatch(JSON.stringify(failure),/fixture-secret/);
  writeFileSync(fixture,'{"steps":[],"steps":[{"route":"load"}]}');
  assert.equal(check().code,'SCENARIO');
  writeFileSync(fixture,' '.repeat(65536)+'{"steps":[{"route":"load"}]}');
  assert.equal(check().code,'SCENARIO');
  writeFileSync(fixture,'{"steps":[{"route":"load"}]}');
  const report = cli(true,'doctor',file,'@'+fixture);
  assert.deepEqual(report.simulation.untestedRoutes,['save']);
  assert.deepEqual(report.simulation.coveredRoutes,['load']);
});
