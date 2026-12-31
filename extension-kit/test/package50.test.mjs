import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync, zipSync } from 'fflate';
import { build, inspect } from '../src/contract.mjs';
import { businessGrants35 } from '../src/business35.ts';
import { bind50, operations50, storage50, validOperations50 } from '../src/platform-spec50.ts';
import { Preview } from '../src/preview.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const projects = name => join(root, 'examples', 'platform-' + name);
const tasks = build(projects('tasks'));
const diary = build(projects('diary'));
const policy = bytes => ({ supported:['cabinet.profile'], grants: inspect(bytes).manifest.permissions });
function changed(bytes, change, updateGrants = true) {
  const zip = unzipSync(bytes);
  const m = JSON.parse(Buffer.from(zip['manifest.json']));
  const u = JSON.parse(Buffer.from(zip['ui.json']));
  change(u.business.platform, u.business, m, u);
  if (updateGrants) m.permissions = ['ui.cabinet.profile','run.module.compute',...businessGrants35(u.business)];
  zip['manifest.json'] = Buffer.from(JSON.stringify(m));
  zip['ui.json'] = Buffer.from(JSON.stringify(u));
  return Buffer.from(zipSync(zip, { level:0, mtime:new Date(2000,0,1) }));
}
function run(bytes, steps, debug = false) {
  const p = policy(bytes);
  const demo = new Preview(bytes);
  demo.enable(p);
  return demo[debug ? 'debug' : 'simulate']({ steps }, p);
}
function cli(pass, ...args) {
  const run = spawnSync(process.execPath, ['src/cli.mjs', ...args], { cwd:root, encoding:'utf8', timeout:30000 });
  assert.equal(run.status, pass ? 0 : 1, run.stdout + run.stderr);
  const json = JSON.parse(run.stdout);
  assert.equal(json.ok, pass);
  return json;
}

test('5.0 reproducible templates, declarations, SQL compilation and trace from a built archive', () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'rzx50-'));
  for (const [name, expected] of [['tasks',tasks],['diary',diary]]) {
    const local = join(tmp.path, name);
    cli(true, 'create', local, 'platform-' + name);
    const { file } = cli(true, 'build', local);
    assert.deepEqual(readFileSync(file), expected);
    assert.match(readFileSync(join(local, 'runtime/sdk50.d.ts'), 'utf8'), /watch\(/);
    const info = cli(true, 'inspect', file);
    assert.equal(info.manifest.apiVersion, '5.0');
    assert.equal(info.publisherVerified, false);
    assert.doesNotMatch(JSON.stringify(info), /SELECT \*|UPSERT|"sql"|sdk\.document/);
    const preview = cli(true, 'preview', file).simulation;
    assert.equal(preview.ru[0].business.platform.ui, name === 'tasks' ? 'dom' : 'hybrid');
    assert.deepEqual(preview.en[0].business.platform, preview.ru[0].business.platform);
    const scenario = '@' + join(local, 'scenario.json');
    const sim = cli(true, 'simulate', file, scenario).simulation;
    const debug = cli(true, 'debug', file, scenario).debug;
    assert.equal(debug.completed, true);
    assert.deepEqual(debug.trace, sim.steps);
    assert.equal(sim.delivered, 0);
    if (name === 'tasks') {
      assert.equal(sim.steps[3].calls[0].rows[0][0].done, true);
      assert.deepEqual(sim.steps[4].calls[0].rows, [[{id:'install'}],[]]);
      assert.equal(sim.usage.rows, 0);
    } else {
      assert.deepEqual(sim.state, [1,2,1]);
      assert.deepEqual(sim.steps[2].calls[0].webhook, { alias:'progress', sent:false });
      assert.deepEqual(sim.steps.at(-1).calls[0].rows, [[{id:'fixture',score:1}]]);
      assert.equal(sim.steps[4].calls[0].rows[0][0].pinned, true);
    }
  }
});

test('5.0 rejects mismatched SDK, missing or surplus rights and executable page injections', () => {
  for (const update of [
    (a,b,m) => m.apiVersion = '4.0', (a,b,m) => m.apiVersion = '3.5',
    (a,b,m) => m.kind = 'page', (a,b,m) => m.type = 'declarative',
    (a,b) => delete b.platform, (a,b) => delete b.runtime, a => a.ui = 'native',
    a => a.routes[0].secret = 'x', a => a.routes[0].webhook = 'https://example.test',
    a => a.routes[0].operations[0] = { sql:'SELECT * FROM tasks' },
    (a,b,m) => m.permissions.push('platform.webhook'),
    ...policy(tasks).grants.map(g => (a,b,m) => m.permissions.splice(m.permissions.indexOf(g),1)),
  ]) assert.throws(() => inspect(changed(tasks, update, false)));
  assert.throws(() => inspect(changed(tasks, a => a.ui = 'canvas'))); // dynamic-only CSS
  const p = policy(tasks);
  const host = new Preview(tasks);
  assert.throws(() => host.enable({ ...p, grants:p.grants.filter(g => g !== 'platform.storage') }));
  host.enable(p);
  host.disable();
  assert.equal(host.simulate({ steps:[{ route:'list' }] }, p), null);
  assert.equal(host.debug({ steps:[{ route:'list' }] }, p), null);
});

test('5.0 validates storage names, quotas, nulls, references, filter keys and typed bindings', () => {
  const { storage, routes } = inspect(tasks).ui.business.platform;
  const { tables:[table] } = storage;
  assert.ok(storage50.safeParse(storage).success);
  for (const patch of [
    { version:0 }, { tables:[] }, { maxRows:10001 }, { maxBytes:1023 }, { tables:[table,table] },
    { tables:[{ ...table, columns:[{ name:'id',type:'text' }] }] },
    { tables:[{ ...table, columns:[{ name:'principal',type:'int' }] }] },
    { tables:[{ ...table, columns:[{ name:'constructor',type:'int' }] }] },
    { tables:[{ ...table, columns:[{ name:'done',type:'text',references:'missing' }] }] },
    { tables:[{ ...table, indexes:['other'] }] }, { tables:[{ ...table, indexes:['done','done'] }] },
  ]) assert.equal(storage50.safeParse({ ...storage, ...patch }).success, false);
  assert.throws(() => bind50(routes[1], ['hello'], { day:0 }));
  assert.throws(() => bind50(routes[1], ['hello', true], {}));
  assert.throws(() => bind50(routes[1], ['a'.repeat(257),true], { day:0 }));
  const ops = bind50(routes[1], ['hello', true], { day:0 });
  assert.ok(validOperations50(storage, ops));
  for (const raw of [
    { op:'list',table:'tasks',where:{day:0} }, { op:'list',table:'tasks',orderBy:'day' },
    { op:'put',table:'tasks',id:'hello',values:{done:42} }, { op:'get',table:'foreign',id:'x' },
    { op:'patch',table:'tasks',id:'hello',values:{day:true} },
  ]) assert.equal(validOperations50(storage, operations50.parse([raw])),false);
  assert.ok(validOperations50(storage, operations50.parse([{ op:'put',table:'tasks',id:'test',values:{ done:null } }])));
  assert.throws(() => operations50.parse([{ op:'delete',table:'tasks',id:'../test' }]));
  assert.throws(() => operations50.parse([{ op:'put',table:'tasks',id:'test',values:{ principal:'other' } }]));
});

test('5.0 rejects hidden access, shared raw arguments, payload webhooks and excessive automatic fan-out', () => {
  for (const edit of [
    a => a.routes.push(a.routes[0]),
    a => a.routes[1].scope = 'shared',
    a => a.routes[1].webhook = 'update',
    a => a.routes[4].operations[0].id = 'target',
    a => a.routes[4].operations[0].id = { arg:0 },
    (a,b) => { b.runtime.inputs = [{min:0,max:10}]; a.routes[4].operations[0].values.score = {arg:0}; },
    (a,b) => b.readUser = true, (a,b) => b.readSubscription = true,
    a => a.routes[3].operations[0].values.day = { fact:'ageDays' },
    a => a.routes[3].operations[0].values.day = { fact:'daysLeft' },
    a => a.routes[3].operations[0].values.score = { fact:'points' },
    a => a.routes[3].webhook = 'https://example.invalid',
    a => a.routes[5].trigger = 'referral',
    a => a.routes[5].operations[0].values.day = { arg:0 },
    a => a.routes[3].operations = Array(32).fill(a.routes[3].operations[0]),
    a => a.routes[1].operations[0].values.pinned = { fact:'move' },
    a => a.routes[2].operations[0].orderBy = 'absent',
  ]) assert.throws(() => inspect(changed(diary, edit)));
});

test('5.0 API cannot synthesize hooks, inject a clock fact, use a watch for mutations or bypass quotas', () => {
  const denied = [
    { route:'checkin' }, { route:'scoreboard', args:[5] }, { route:'pin',args:[true],readonly:true },
    { route:'pin', args:['boolean'] }, { route:'pin', args:[] }, { route:'pin',args:[true],day:15 },
    { route:'pin',args:[true],principal:'other' }, { route:'pin',args:[true],event:'login' },
  ];
  for (const step of denied) assert.equal(run(diary,[step]), null);
  const limited = changed(tasks, a => a.storage.maxRows = 1);
  const save = id => ({ route:'save', args:[id,false] });
  const result = run(limited, [save('one'),save('two')], true);
  assert.equal(result.completed, false);
  assert.equal(result.failure.reason, 'QUOTA');
  assert.equal(result.failure.field, 'steps/1');
  assert.equal(result.trace.length, 1);
  assert.equal(run(limited,[{ route:'list' }]).usage.rows, 0);
});

test('5.0 checkout notices have separate grants, personal scope and no economic or WASM side effects', () => {
  function add(a) {
    for (const trigger of ['beforePurchase','beforeRenewal']) {
      a.routes.push({ name:trigger.toLowerCase(), trigger, scope:'personal', operations:[
        { op:'put',table:'tasks',id:trigger,values:{done:false,day:{fact:'day'}} },
      ] });
    }
  }
  const bytes = changed(tasks, add);
  assert.ok(policy(bytes).grants.includes('platform.checkout'));
  assert.throws(() => inspect(changed(tasks, add, false)));
  assert.throws(() => inspect(changed(tasks, a => { add(a); a.routes.at(-1).scope = 'shared'; })));
  const result = run(bytes,[{ checkout:'beforePurchase' },{ checkout:'beforeRenewal' },{ route:'list' }]);
  assert.deepEqual(result.state,[0,0,0]);
  assert.equal(result.attempts,0);
  assert.deepEqual(result.steps[2].calls[0].rows[0].map(row => row.id),['beforePurchase','beforeRenewal']);
  assert.equal(run(bytes,[{ route:'beforerenewal' }]), null);
  assert.equal(run(bytes,[{ event:'beforePurchase' }]), null);
  assert.equal(run(bytes,[{ checkout:'beforePurchase', amount:1 }]), null);
});

test('5.0 SQL is an authoring-only parameterized grammar with one action per statement', () => {
  const sql = 'SELECT * FROM tasks WHERE done = $1';
  const params = JSON.stringify([{arg:0}]);
  assert.deepEqual(cli(true,'sql',sql,params).operation,{op:'list',table:'tasks',where:{done:{arg:0}}});
  cli(false,'sql',sql+';',params);
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'rzx50-'));
  const local = join(tmp.path,'game');
  cli(true,'create',local,'platform-tasks');
  const file = join(local,'ui.json');
  const u = JSON.parse(readFileSync(file));
  for (const declaration of [{sql,params:[{arg:0}],secret:true},{sql:'DELETE FROM tasks'},{sql:'SELECT * FROM tasks;'}]) {
    u.business.platform.routes[0].operations = [declaration];
    writeFileSync(file, JSON.stringify(u));
    assert.throws(() => build(local),error => error.issue?.code === 'SQL');
  }
});
