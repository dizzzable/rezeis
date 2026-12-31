import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdtempDisposableSync, readFileSync, writeFileSync, linkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync, zipSync } from 'fflate';
import { build, inspect } from '../src/contract.mjs';
import { businessGrants35 } from '../src/business35.ts';
import { parseMarkup } from '../src/markup.ts';
import { Preview } from '../src/preview.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const dir = join(root, 'examples/runtime-pulse');
const pkg = build(dir);
const { manifest, ui } = inspect(pkg);
const fixture = JSON.parse(readFileSync(join(dir, 'scenario.json')));
const [start, hit] = fixture.steps;
const policy = { grants: manifest.permissions, supported: ['cabinet.profile'] };

function changed(change) {
  const zip = unzipSync(pkg);
  const m = structuredClone(manifest);
  const u = structuredClone(ui);
  change(m, u.business, u.business.runtime);
  zip['manifest.json'] = Buffer.from(JSON.stringify(m));
  zip['ui.json'] = Buffer.from(JSON.stringify(u));
  return Buffer.from(zipSync(zip, { level: 0, mtime: new Date(2000,0,1) }));
}
function grants(m, b) {
  m.permissions = ['ui.cabinet.profile', 'run.module.compute', ...businessGrants35(b)];
}
function runner(archive = pkg) {
  const p = { ...policy, grants: inspect(archive).manifest.permissions };
  const host = new Preview(archive);
  host.enable(p);
  return (...steps) => host.simulate({ steps }, p);
}
function cli(pass, ...args) {
  const run = spawnSync(process.execPath, ['src/cli.mjs', ...args], { cwd: root, encoding:'utf8', timeout:30000 });
  assert.equal(run.status, pass ? 0 : 1, run.stdout + run.stderr);
  const json = JSON.parse(run.stdout);
  assert.equal(json.ok, pass);
  return json;
}

test('4.0 creates an offline reproducible package with exact input files and safe diagnostics', () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'rzx40-'));
  const local = join(tmp.path, 'game');
  cli(true, 'create', local, 'runtime-pulse');
  const js = join(local, 'runtime/main.js');
  const source = readFileSync(js, 'utf8').replaceAll('\r\n', '\n');
  writeFileSync(js, source.replaceAll('\n', '\r\n'));
  writeFileSync(join(local, 'runtime/extra.js'), 'throw new Error()');
  const { file } = cli(true, 'build', local);
  assert.deepEqual(readFileSync(file), pkg);
  assert.deepEqual(Object.keys(unzipSync(pkg)), ['manifest.json','ui.json','modules/pulse.wasm']);
  const info = cli(true, 'inspect', file);
  assert.equal(info.business.runtime.bytes.js, Buffer.byteLength(source));
  assert.equal(info.publisherVerified, false);
  assert.equal(cli(true, 'validate', file).sha256, info.sha256);
  const cards = cli(true, 'preview', file).simulation;
  assert.equal(cards.ru[0].business.moves[0].label, 'Старт');
  assert.equal(cards.en[0].business.runtime.rooms, 1);
  assert.doesNotMatch(JSON.stringify({ info, cards }), /sdk\.|<button|\.hud/);
  const run = cli(true, 'simulate', local, '@' + join(local, 'scenario.json')).simulation;
  assert.deepEqual(run.state, [1,1,1]);
  assert.equal(run.steps[1].reward.kind, 'points.credit');
  assert.deepEqual(run.steps[1].runtime.facts, [0,4000,3000,1,1,1,1,0]);
  assert.deepEqual(run.room.values, [1,0,0,0,0,0,0,0]);
  assert.ok(run.storage.slice(40).every(n => n === 0));
  const trace = cli(true, 'debug', file, JSON.stringify(fixture)).debug;
  assert.ok(trace.completed);
  assert.deepEqual(trace.trace[0].writes[0], { slot:0, from:0, to:1 });
  const err = cli(true, 'debug', file, JSON.stringify({ steps:[start,start] })).debug;
  assert.equal(err.completed, false);
  assert.equal(err.failure.field, 'steps/1/roomVersion');
  assert.equal(err.trace.length, 1);
  cli(false, 'simulate', file, '1');
});

test('4.0 only parses JS syntax, accepts regular UTF-8 files within bounds and refuses links or raw JSON scripts', () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'rzx40-'));
  const local = join(tmp.path, 'demo');
  cli(true, 'create', local, 'runtime-pulse');
  const file = join(local, 'runtime/main.js');
  // If the authoring tool runs guest JS this would fail the build.
  writeFileSync(file, 'throw new Error("never execute")');
  assert.ok(inspect(build(local)).ui.business.runtime.js.startsWith('throw'));
  for (const bad of [Buffer.from([0xff]), ' ', 'const )', 'a'.repeat(262145), '/*'+'ё'.repeat(131072)+'*/']) {
    writeFileSync(file, bad);
    assert.throws(() => build(local));
  }
  writeFileSync(file, 'sdk.frame(()=>{})');
  const link = join(local, 'duplicate');
  linkSync(file, link);
  assert.throws(() => build(local));
  unlinkSync(link);
  const uiPath = join(local, 'ui.json');
  const source = JSON.parse(readFileSync(uiPath));
  source.business.runtime.js = 'sdk.frame(()=>{})';
  writeFileSync(uiPath, JSON.stringify(source));
  assert.throws(() => build(local));
});

test('4.0 validates placement grants, room isolation, version, runtime shape and surface limits in hostile archives', () => {
  for (const update of [
    m => m.apiVersion = '3.7', m => m.apiVersion = '3.5', m => m.kind = 'module',
    (m, b) => delete b.runtime, (m, b) => b.studio = {}, (m, b) => b.arena = {},
    (m, b, r) => r.width = 1290, (m, b, r) => r.height = 65, (m, b, r) => r.rooms = 65,
    (m, b, r) => r.inventory = 17, (m, b, r) => r.surface = 'raw',
    (m, b, r) => r.placements.push('home'), (m, b, r) => r.placements = ['auth'],
    (m, b, r) => r.js = ' ', (m, b, r) => r.js = '\u0000',
    (m, b, r) => r.inputs[0].min = 1000, (m, b, r) => r.inputs[0].min = -2147483649,
    (m, b, r) => r.inputs = Array(9).fill({ min:0, max:1 }),
    (m, b, r) => r.html = '<a href="x">y</a>', (m, b, r) => r.css = '.hud{background:url(x)}',
    (m, b) => { b.readUser = true; grants(m, b); },
    (m, b) => { b.readSubscription = true; grants(m, b); },
    (m, b) => { b.events.push('renewal'); grants(m, b); },
    (m, b) => { b.events.push('schedule'); grants(m, b); },
    m => m.permissions.push('points.debit'), m => m.permissions.push('game.studio'),
    ...manifest.permissions.map(g => m => m.permissions.splice(m.permissions.indexOf(g), 1)),
  ]) assert.throws(() => inspect(changed(update)));
});

test('HUD is a strict vocabulary of structured nodes with bounded hierarchy, classes and local styles', () => {
  const { nodes, css } = parseMarkup('<div class="x"><button id="hit">A &amp; B</button></div>',
    '.x { color:var(--text); } #hit { padding:8px 10px; }');
  assert.deepEqual(nodes, [{ tag:'div', classes:['x'], children:[{ tag:'button', id:'hit', text:'A &amp; B' }] }]);
  assert.equal(css, '.x{color:var(--text)}\n#hit{padding:8px 10px}');
  for (const bad of [
    '<div style="background:red"></div>', '<script>1</script>', '<img src="x">',
    '<button>ok</button>', '<span id="a"></span><span id="a"></span>', '<button id="a" onclick="a">ok</button>',
    '<div></p>', '<div>', '<svg/>', '<input>', '<a>Click</a>',
    '<div>'.repeat(9) + '</div>'.repeat(9), '<span></span>'.repeat(97),
    '<p class="x x x x x"></p>', '<strong>line\u202e</strong>', '<button id="x"><div></div></button>',
  ]) assert.throws(() => parseMarkup(bad, ''));
  for (const bad of [
    '}#x{color:#fff}', '#x{color:#fff', '#x{color:#fff}}', '@import url(https://example.test)', '#x{background:url(x)}', '#x{color:var(--secret)}',
    'div{color:#fff}', '#other{color:#fff}', '#x{color:red!important}', '#x{position:fixed}',
    '#x{width:9999px}', '#x{display:none}', '#x{color:#fed;content:"hi"}', '#x{padding:1000px}',
    '#x{background:\\75rl(1)}', '#x{color:#123}</style>', '#x{background:url(//example.test/x)}',
    '#x{color:#fff}'.repeat(65),
  ]) assert.throws(() => parseMarkup('<p id="x">ok</p>', bad));
});

test('4.0 validates numeric gestures, host clock, attempts and room revision before running WASM', () => {
  const run = runner();
  for (const patch of [{ values:undefined }, { values:[0,1] }, { values:[0.5] }, { values:[-1] },
    { values:[1000] }, { roomVersion:1 }, { roomVersion:undefined }, { score:100 }, { elapsed:30 }]) {
    assert.equal(run({ ...start, ...patch }), null);
  }
  const launched = run(start);
  assert.deepEqual(launched.inventoryValues, [1,2]);
  launched.room.version = 100;
  assert.equal(run({ ...hit, roomVersion:100 }), null);
  assert.equal(run({ ...hit, now:10 }), null);
  const won = run(hit);
  assert.equal(won.attempts, 2);
  assert.deepEqual(won.state, [1,1,1]);
  assert.equal(run(hit), null);
  const repeat = run({ ...hit, roomVersion:2 });
  assert.equal(repeat.steps[0].reward, null);
  assert.deepEqual(repeat.state, [1,1,1]);
  assert.equal(repeat.room.values[0], 1);
  for (const [ms, ok] of [[249,false], [250,true], [30000,true], [30001,false]]) {
    const game = runner();
    const result = game(start, { ...hit, now:start.now + ms });
    assert.equal(result.steps[1].rewardIndex, ok ? 1 : 0);
  }
  const midnight = runner()({ ...start, now:86_399_000 }, { ...hit, now:86_401_000 });
  assert.deepEqual(midnight.steps[1].runtime.facts, [1,1000,2000,0,1,1,1,0]);
  assert.equal(midnight.attempts, 1);
});

test('personal runtime receives only subscribed events and confirms costs, without room or stale save crossover', () => {
  const personal = changed((m, b, r) => {
    m.version = '1.0.1';
    b.readUser = b.readSubscription = true;
    b.events = ['referral', 'renewal'];
    b.moves[0].cost = 10;
    r.rooms = 0;
    grants(m, b);
  });
  const host = new Preview(pkg);
  host.enable(policy);
  assert.deepEqual(host.simulate(fixture, policy).state, [1,1,1]);
  const next = { ...policy, grants: inspect(personal).manifest.permissions };
  assert.throws(() => host.update(personal, next));
  host.disable();
  host.update(personal, next);
  assert.throws(() => host.enable(policy));
  host.enable(next);
  const ref = host.simulate({ steps:[{ event:'referral' }] }, next);
  assert.deepEqual(ref.state, [0,0,0]);
  assert.equal(ref.room, null);
  assert.equal(ref.steps[0].runtime.facts[7], 1);
  assert.equal(ref.attempts, 0);
  assert.equal(host.simulate({ steps:[{ event:'refund' }] }, next), null);
  assert.equal(host.simulate({ steps:[{ event:'renewal', values:[5] }] }, next), null);
  const move = { move:1, values:[0], confirmCost:10 };
  assert.equal(host.simulate({ steps:[{ ...move, confirmCost:0 }] }, next), null);
  assert.equal(host.simulate({ steps:[{ ...move, roomVersion:0 }] }, next), null);
  assert.equal(host.simulate({ steps:[move] }, next).attempts, 1);
  host.disable();
  assert.equal(host.simulate({ steps:[move] }, next), null);
  host.rollback(policy);
  host.enable(policy);
  const after = host.simulate({ steps:[{ ...start, now:6000 }] }, policy);
  assert.deepEqual(after.state, [1,1,1]);
  assert.equal(after.room.version, 1);
  assert.equal(after.room.values[0], 0);
});

test('runtime-referral requests a personal 3-day code only for a server referral, never for a browser move', () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'rzx40-ref-'));
  const root = join(tmp.path, 'ref');
  cli(true, 'create', root, 'runtime-referral');
  const bytes = build(root);
  const { simulation } = cli(true, 'simulate', root, '@' + join(root, 'scenario.json'));
  assert.deepEqual(simulation.steps.map(step => step.rewardIndex), [0,1,0]);
  assert.deepEqual(simulation.steps.map(step => step.runtime.facts[7]), [0,1,0]);
  assert.equal(simulation.room, null);
  assert.equal(simulation.steps[1].reward.kind, 'promocode.issue');
  assert.equal(simulation.steps[1].reward.amount, 3);
  assert.deepEqual(simulation.inventoryValues, [1]);
  assert.equal(simulation.attempts, 2);
  assert.equal(runner(bytes)({ move:1, event:'referral' }), null);
  assert.equal(runner(bytes)({ move:1, values:[5] }), null);
  assert.equal(runner(bytes)({ event:'renewal' }), null);
  const local = new Preview(bytes);
  const p = { ...policy, grants:inspect(bytes).manifest.permissions };
  local.enable(p);
  const fabricated = local.simulate({ storage:Array(64).fill(1), steps:[{ move:1 }] }, p);
  assert.equal(fabricated.steps[0].rewardIndex, 0);
});

test('portal 4.0 renders two native dashboards, scopes actions and cannot carry worker code or WASM', () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'rzx40-portal-'));
  const root = join(tmp.path, 'portal');
  cli(true, 'create', root, 'runtime-portal');
  const bytes = build(root);
  const info = inspect(bytes);
  const p = { grants:info.manifest.permissions, supported:info.ui.slots };
  assert.deepEqual(p.supported, ['admin.dashboard','cabinet.dashboard']);
  const host = new Preview(bytes);
  for (const g of ['layout.admin.home','open.host','layout.cabinet.home']) {
    assert.throws(() => host.enable({ ...p, grants:p.grants.filter(key => key !== g) }));
  }
  host.enable(p);
  const cards = host.cards('en', p);
  assert.equal(cards.length, 2);
  for (const [i, side] of ['admin','cabinet'].entries()) {
    const { app } = cards[i];
    assert.equal(app.replaceActions, true);
    assert.ok(app.motion.duration > 0);
    assert.equal(app.pages[0].items[2].page, 1);
    assert.equal(app.pages[1].items[2].page, 0);
    assert.equal(app.pages[0].items[0].to, side === 'admin' ? 'users' : 'devices');
    assert.deepEqual(host.simulate({ side, events:[{ sequence:0, page:0, item:2 }] }, p),
      { sequence:1, values:[1] });
  }
  host.disable();
  assert.deepEqual(host.cards('ru', p), []);
  for (const change of [
    (m, u) => delete u.studio,
    (m, u) => u.business = ui.business,
    (m, u) => u.studio.cabinet.pages[0].items[0].to = 'users',
    (m, u) => u.studio.admin.pages[0].items[1].to = 'devices',
    (m, u) => u.studio.cabinet.pages[0].items[2].script = 'alert(1)',
    (m, u) => u.compute = ui.compute,
    m => m.kind = 'game', m => m.type = 'module', m => m.permissions.push('game.runtime'),
  ]) {
    const zip = unzipSync(bytes);
    const m = structuredClone(info.manifest);
    const u = structuredClone(info.ui);
    change(m, u);
    zip['manifest.json'] = Buffer.from(JSON.stringify(m));
    zip['ui.json'] = Buffer.from(JSON.stringify(u));
    assert.throws(() => inspect(Buffer.from(zipSync(zip, { level:0, mtime:new Date(2000,0,1) }))));
  }
  writeFileSync(join(root, 'logic.wat'), '(module)');
  assert.throws(() => build(root));
});

test('runtime-cup counts only score growth within the UTC period and leaves podium issuance to the host', () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'rzx40-cup-'));
  const root = join(tmp.path, 'cup');
  cli(true, 'create', root, 'runtime-cup');
  const bytes = build(root);
  const fixture = JSON.parse(readFileSync(join(root, 'scenario.json')));
  const { debug } = cli(true, 'debug', root, '@' + join(root, 'scenario.json'));
  assert.ok(debug.completed);
  assert.deepEqual(debug.trace.map(t => t.runtime.tournament.earned), [0,1,0,1]);
  assert.deepEqual(debug.trace.map(t => t.runtime.tournament.score), [0,1,1,2]);
  assert.ok(debug.trace.every(t => !t.reward));
  assert.deepEqual(inspect(bytes).ui.business.rewards.map(r => r.amount), [7,3,1]);
  const run = runner(bytes);
  const outcome = run(...fixture.steps);
  assert.equal(outcome.tournament.score, 2);
  assert.equal(outcome.room, null);
  const period = 7 * 86400000;
  const [start, hit] = fixture.steps;
  const next = run({ ...start, now:period }, { ...hit, now:period + 300 });
  assert.equal(next.tournament.score, 1);
  assert.equal(next.state[0], 3);
  assert.equal(run({ ...hit, now:period + 600 }).tournament.score, 1);
  const file = join(root, 'ui.json');
  const source = JSON.parse(readFileSync(file));
  source.business.runtime.tournament.scoring = 'best';
  source.business.runtime.tournament.startsOn = '1970-01-02';
  writeFileSync(file, JSON.stringify(source));
  const later = runner(build(root));
  assert.equal(later(start,hit).tournament.score, 0);
  const twoHits = later(...fixture.steps.map(s => ({ ...s, now:s.now+86400000 })));
  assert.equal(twoHits.tournament.score, 1);
  assert.equal(twoHits.state[0], 3);
  const watFile = join(root,'modules/cup.wat');
  const wat = readFileSync(watFile,'utf8');
  writeFileSync(watFile, wat.replace('local.get $score call $inc return', 'i32.const 0 return'));
  const falling = new Preview(build(root));
  const p = { ...policy, grants:inspect(bytes).manifest.permissions };
  falling.enable(p);
  assert.equal(falling.simulate({ state:[2,0,0], steps:[start,hit] }, p), null);
  writeFileSync(watFile, wat.replace('i32.const 0))', 'i32.const 1))'));
  assert.equal(runner(build(root))(start), null);
});

test('runtime tournament requires personal, free, event-free play and declared personal codes', () => {
  const league = { days:7, prizes:[1], scoring:'sum' };
  function withLeague(change) {
    return changed((m, b, r) => {
      r.rooms = 0;
      r.tournament = { ...league };
      b.rewards[0].kind = 'promocode.issue';
      change(b, r);
      grants(m, b);
    });
  }
  assert.ok(inspect(withLeague(() => {})));
  for (const change of [
    (b, r) => r.rooms = 1, b => b.events = ['schedule'], b => b.moves[1].cost = 1, b => b.leaderboard = false,
    b => b.rewards[0].kind = 'points.credit', (b, r) => r.tournament.prizes = [2],
    (b, r) => r.tournament.startsOn = '2027-02-29', (b, r) => r.tournament.sceneIds = ['sky'],
    (b, r) => r.tournament.days = 0, (b, r) => r.tournament.days = 91, (b, r) => r.tournament.prizes = [],
    (b, r) => r.tournament.scoring = 'total',
  ]) assert.throws(() => inspect(withLeague(change)));
});
