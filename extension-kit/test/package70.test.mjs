import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { unzipSync, zipSync } from 'fflate';
import { build, inspect } from '../src/contract.mjs';
import { businessGrants35 } from '../src/business35.ts';
import { calendar70, platform70 } from '../src/platform-spec50.ts';
import { Preview } from '../src/preview.mjs';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const dir = name => join(cwd,'examples',name);
const guide = build(dir('app-guide'));
const service = build(dir('app-service'));
const legacy = build(dir('fullstack-guide'));
const game = build(dir('game-diary'));
const policy = bytes => ({ supported:['cabinet.profile'], grants:inspect(bytes).manifest.permissions });
const demo = (bytes,steps) => {
  const view = new Preview(bytes);
  const permissions = policy(bytes);
  view.enable(permissions);
  return view.debug({steps},permissions);
};
function change(bytes,patch,grants = true) {
  const parts = unzipSync(bytes);
  const manifest = JSON.parse(Buffer.from(parts['manifest.json']));
  const ui = JSON.parse(Buffer.from(parts['ui.json']));
  patch(ui.business.platform.fullstack,ui.business,manifest,ui,parts);
  if (grants) manifest.permissions = ['ui.cabinet.profile',...(ui.compute ? ['run.module.compute'] : []),...businessGrants35(ui.business)];
  parts['manifest.json'] = Buffer.from(JSON.stringify(manifest));
  parts['ui.json'] = Buffer.from(JSON.stringify(ui));
  return Buffer.from(zipSync(parts,{level:0,mtime:new Date(2000,0,1)}));
}
function cli(ok,...args) {
  const child = spawnSync(process.execPath,['src/cli.mjs',...args],{ cwd, encoding:'utf8',timeout:30000,windowsHide:true });
  assert.equal(child.status,ok ? 0 : 1,child.stdout + child.stderr);
  const result = JSON.parse(child.stdout);
  assert.equal(result.ok,ok);
  return result;
}

test('7.0 apps are two-entry packages with no game, compute, WASM or prize authority', () => {
  for (const bytes of [guide,service]) {
    const {manifest,ui,packageStats,binaries} = inspect(bytes,{includeModules:true});
    assert.equal(manifest.apiVersion,'7.0');
    assert.equal(manifest.kind,'app');
    assert.equal(ui.component,'app');
    assert.equal(ui.business.app,true);
    assert.ok(ui.business.sdk70);
    assert.ok(!ui.compute && !packageStats.modules && !binaries);
    assert.deepEqual(packageStats.entries.map(e => e.path),['manifest.json','ui.json']);
    assert.ok(!manifest.permissions.some(key => /^(?:game\.|run\.|points\.|subscription\.|promocode\.)/.test(key)));
    assert.ok(manifest.permissions.includes('app.runtime') && manifest.permissions.includes('catalog.launch'));
    assert.deepEqual(ui.business.moves,[]);
    const view = new Preview(bytes);
    view.enable(policy(bytes));
    const app = view.cards('ru',policy(bytes))[0].business;
    assert.equal(app.app,true);
    assert.ok(!app.moves && !app.rewards && !app.labels);
    assert.equal(view.debug({steps:[{move:1}]},policy(bytes)).completed,false);
    view.disable();
    assert.equal(view.debug({steps:[{route:'load'}]},policy(bytes)),null);
  }
  const real = inspect(game);
  assert.equal(real.manifest.kind,'game');
  assert.equal(real.packageStats.modules.length,1);
  assert.ok(real.manifest.permissions.includes('catalog.launch'));
  assert.ok(real.manifest.permissions.includes('run.module.compute'));
  assert.ok(!real.manifest.permissions.includes('app.runtime'));
  assert.deepEqual(demo(game,JSON.parse(readFileSync(join(dir('game-diary'),'scenario.json'))).steps)
    .trace.at(-1).calls[0].rows,[[{id:'fixture',score:1}]]);
});

test('7.0 starter workflows reproduce bytes, report synthetic coverage and hide raw data', () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(),'rzx70-'));
  for (const [name,bytes] of [['app-guide',guide],['app-service',service],['game-diary',game]]) {
    const project = join(tmp.path,name);
    cli(true,'create',project,name);
    assert.ok(existsSync(join(project,'runtime/sdk70.d.ts')));
    assert.equal(existsSync(join(project,'runtime/sdk70-game.d.ts')),name==='game-diary');
    assert.equal(existsSync(join(project,'modules')),name==='game-diary');
    const {file} = cli(true,'build',project);
    assert.deepEqual(readFileSync(file),bytes);
    const scenario = '@' + join(project,'scenario.json');
    const report = cli(true,'doctor',file,scenario);
    assert.equal(report.simulation.completed,true);
    assert.ok(report.requiredCapabilities.includes('web.extension-catalog-v70'));
    assert.equal(report.requiredCapabilities.includes('web.extension-compute'),name==='game-diary');
    assert.doesNotMatch(JSON.stringify(report),/sdk\.api|ignored|01234567-89ab/);
    const output = cli(true,'simulate',file,scenario).simulation;
    assert.equal(output.delivered,0);
    if (name!=='game-diary') {
      assert.equal(output.app,true);
      assert.ok(!output.state && output.attempts===undefined);
      assert.ok(!report.approval.rewards && !report.approval.moveCosts);
    }
    if (name==='app-service') {
      assert.equal(report.approval.storage.routes,3);
      assert.deepEqual(report.simulation.untestedEvents,[]);
      assert.deepEqual(report.simulation.untestedSchedules,[]);
      assert.deepEqual(report.simulation.untestedRoutes,[]);
      assert.equal(output.steps[3].calls[0].rows[0][0].status,'ok');
      assert.ok(!Object.hasOwn(output.steps[3].calls[0].rows[0][0],'ignored'));
      assert.equal(output.steps[4].calls[0].unavailable,true);
      assert.equal(output.steps[6].duplicate,true);
      assert.equal(output.steps[10].due,true);
      assert.equal(output.steps[11].duplicate,true);
    }
  }
  const project = join(tmp.path,'app-guide');
  mkdirSync(join(project,'modules'));
  writeFileSync(join(project,'modules/hidden.wat'),'(module)');
  assert.equal(cli(false,'build',project).error.code,'KIND');
});

test('7.0 rejects mixed wire formats, malformed app controls and excessive or missing grants', () => {
  const wat = unzipSync(game)['modules/diary.wasm'];
  for (const patch of [
    (_,b,m) => { m.apiVersion='6.0'; },
    (_,b,m) => { m.kind='game'; },
    (_,b,m) => { m.type='declarative'; },
    (_,b) => { delete b.sdk70; },
    (_,b) => { delete b.app; },
    (_,b) => { b.readUser=true; },
    (_,b) => { b.readSubscription=true; },
    (_,b) => { b.leaderboard=true; },
    (_,b) => { b.events=['login']; },
    (_,b) => { b.runtime.inputs=[{min:0,max:1}]; },
    (_,b) => { b.runtime.inventory=1; },
    (_,b) => { b.runtime.rooms=1; },
    (_,b) => { b.moves=[{cost:0,label:{ru:'Действие',en:'Action'}}]; },
    (_,b) => { b.platform.routes[0].trigger='move'; },
    (_,b) => { b.rewards=[{kind:'points.credit',amount:1,label:{ru:'Баллы',en:'Points'}}]; },
    (_,b,m,u) => { u.compute=inspect(game).ui.compute; },
    (_,b,m,u,parts) => { parts['modules/diary.wasm']=wat; },
  ]) assert.throws(() => inspect(change(guide,patch)));
  for (const grant of inspect(service).manifest.permissions) {
    assert.throws(() => inspect(change(service,(_,b,m) => { m.permissions=m.permissions.filter(p => p !== grant); },false)));
  }
  for (const grant of ['game.runtime','game.audio','run.module.compute','points.credit','fullstack.hooks']) {
    assert.throws(() => inspect(change(guide,(_,b,m) => m.permissions.push(grant),false)));
  }
  assert.throws(() => inspect(change(game,(_,b,m) => { m.apiVersion='6.0'; })));
  assert.throws(() => inspect(change(legacy,(f) => { f.trust='extended'; f.integrations=[{route:'demo',fields:[],result:['value']}]; })));
  const withAudio=inspect(change(guide,(_,b) => { b.runtime.audio=true; }));
  assert.ok(withAudio.manifest.permissions.includes('app.audio'));
  assert.ok(!withAudio.manifest.permissions.includes('game.audio'));
});

test('7.0 integration contract is scoped, bounded and only exposes selected external fields', () => {
  const spec = inspect(guide).ui.business.platform;
  const integration = { route:'status',fields:[],result:['value'] };
  const fullstack = { trust:'extended',integrations:[integration] };
  assert.ok(platform70.safeParse({...spec,fullstack,routes:[]}).success);
  assert.ok(!platform70.safeParse({...spec,routes:[]}).success);
  for (const entry of [
    {...integration,route:'save'}, {...integration,route:'https://example.test'},
    {...integration,method:'GET'}, {...integration,secret:'key'}, {...integration,fields:['constructor']},
    {...integration,fields:['v','v']}, {...integration,result:[]}, {...integration,result:['principal']},
    {...integration,result:['key','key']}, {...integration,result:Array.from({length:9},(_,i) => 'f'+i)},
  ]) assert.ok(!platform70.safeParse({...spec,fullstack:{...fullstack,integrations:[entry]}}).success);
  assert.ok(!platform70.safeParse({...spec,fullstack:{...fullstack,trust:'standard'}}).success);
  assert.ok(!platform70.safeParse({...spec,fullstack:{...fullstack,integrations:[integration,integration]}}).success);
  const result = {status:'ok',message:'safe',extra:'redacted'};
  const call = {route:'lookup',args:['device'],mockResult:result};
  const trace = demo(service,[call]).trace[0];
  assert.deepEqual(trace.calls[0].rows,[[{status:'ok',message:'safe'}]]);
  assert.equal(trace.calls[0].sent,false);
  const keyed = change(service,f => { f.integrations[0].result=['id']; });
  const reply = id => demo(keyed,[{...call,mockResult:{id}}]);
  assert.equal(reply('topic-123').completed,true);
  for (const id of ['', 'x'.repeat(97), 'unexpected spaces', 'customer@example.test']) {
    assert.equal(reply(id).failure.reason,'REPLY');
  }
  for (const patch of [
    {mockResult:undefined},{args:[]},{args:['ok','extra']},{args:[true]},{args:['a\nb']},{args:['a'.repeat(257)]},
    {readonly:true},{url:'http://example.test'},{unavailable:true},{mockResult:{status:'ok'}},
    {mockResult:{...result,message:42}},{mockResult:{...result,message:'a'.repeat(257)}},
    {mockResult:{...result,extra:'a'.repeat(16384)}},
  ]) assert.equal(demo(service,[{...call,...patch}]).completed,false);
});

test('7.0 purchase and reversal declarations stay paired, synthetic replays distinguish conflicts', () => {
  const full = inspect(service).ui.business.platform.fullstack;
  for (const kinds of [
    ['purchaseConfirmed'], ['paymentReversed'], ['planChanged'], ['supportReply','supportReply'], ['madeUp'],
  ]) assert.throws(() => inspect(change(service,f => { f.events.kinds=kinds; })));
  assert.throws(() => inspect(change(service,f => { delete f.service; })));
  assert.throws(() => inspect(change(service,f => { f.events.url='https://example.test'; })));
  assert.ok(full.events.kinds.includes('supportReply'));
  const purchase = {serviceEvent:'purchaseConfirmed',id:'4de70d26-f9ff-4cc7-9008-7d95178666cf'};
  const reversal = {serviceEvent:'paymentReversed',id:'3a1cffa4-3849-4092-9247-034172c0357a',reverses:purchase.id,reversal:'full'};
  assert.equal(demo(service,[purchase,purchase,reversal,reversal]).trace[3].duplicate,true);
  assert.equal(demo(service,[purchase,{...purchase,serviceEvent:'supportReply'}]).completed,false);
  const early = demo(service,[reversal,purchase]);
  assert.equal(early.completed,true);
  assert.equal(early.trace[0].originalSeen,false);
  assert.equal(early.trace[1].alreadyReversed,true);
  assert.equal(demo(service,[reversal,{...purchase,serviceEvent:'supportReply'}]).completed,false);
  assert.equal(demo(service,[{...purchase,serviceEvent:'supportReply'},reversal]).completed,false);
  assert.equal(demo(service,[purchase,{...reversal,reversal:'invalid'}]).completed,false);
  assert.equal(demo(guide,[purchase]).completed,false);
});

test('7.0 schedule bounds, time zone and fallback hour are deterministic', () => {
  const calendar = inspect(service).ui.business.platform.fullstack.calendar;
  const [rule] = calendar.schedules;
  for (const patch of [
    {days:[]},{days:[0]},{days:[8]},{days:[1,1]},{ttlMinutes:4},{ttlMinutes:1441},
    {time:'25:00'},{time:'1:00'},{timeZone:'Example/Unknown'},{timeZone:'+03:00'},
  ]) assert.equal(calendar70.safeParse({...calendar,schedules:[{...rule,...patch}]}).success,false);
  assert.equal(calendar70.safeParse({...calendar,schedules:[rule,rule]}).success,false);
  const berlin = change(service,f => {
    Object.assign(f.calendar.schedules[0],{days:[7],time:'02:30',timeZone:'Europe/Berlin'});
  });
  const tick = time => ({calendar:'weekdays',now:Date.parse(time)});
  const trace = demo(berlin,[
    tick('2026-03-29T00:30:00Z'),tick('2026-03-29T01:30:00Z'),
    tick('2026-10-25T00:30:00Z'),tick('2026-10-25T01:30:00Z'),
  ]).trace;
  assert.deepEqual(trace.map(s => s.due),[false,false,true,true]);
  assert.equal(trace[2].duplicate,false);
  assert.equal(trace[3].duplicate,true);
  assert.equal(trace[2].expiresAt-trace[2].at,1800000);
});

test('7.0 links accept only a concrete installation, exact generation and local route', () => {
  const id = 'c375fea5-052f-45e0-8efb-a2f018f5b2ce';
  const route = '/help/ios';
  assert.equal(cli(true,'link',id,'2',route).path,'/settings?app='+id+'.2&route='+route);
  for (const args of [
    ['org.example.app-guide','2',route],[id,'0',route],[id,'2147483648',route],
    [id,'2','//example.org'],[id,'2','/ok?access=value'],[id,'2','/unsafe//path'],
  ]) assert.equal(cli(false,'link',...args).error.code,'LINK');
});
