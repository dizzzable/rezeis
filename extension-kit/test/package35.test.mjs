import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempDisposableSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { unzipSync, zipSync } from 'fflate';
import { build, inspect } from '../src/contract.mjs';
import { compileBinary } from '../src/compute.mjs';
import { platformPermissions60, platformPermissions70, platformPermissions80, platformPermissions90 } from '../src/platform-spec50.ts';
import { business35, businessGrants35, businessPermissions35, events35, rewardLimits35 } from '../src/business35.ts';
import { Preview } from '../src/preview.mjs';

const sample = build(fileURLToPath(new URL('../examples/treasure-island/', import.meta.url)));
const original = inspect(sample);
const policy = { grants: original.manifest.permissions, supported: ['cabinet.profile'] };
function changed(change) {
  const files = unzipSync(sample);
  const { manifest, ui } = structuredClone(original);
  change(manifest, ui, files);
  files['manifest.json'] = Buffer.from(JSON.stringify(manifest));
  files['ui.json'] = Buffer.from(JSON.stringify(ui));
  return Buffer.from(zipSync(files, { level: 0, mtime: new Date(2000, 0, 1) }));
}
function cli(...args) {
  const child = spawnSync(process.execPath, ['src/cli.mjs', ...args], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), encoding: 'utf8', timeout: 20000,
  });
  assert.equal(child.stderr, '');
  assert.equal(child.status, 0, child.stdout);
  return JSON.parse(child.stdout);
}

test('3.5 creates a reproducible island, previews both languages and simulates a sequence without awarding anything', () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'rzx35-'));
  const root = join(dir.path, 'game');
  cli('create', root, 'treasure-island');
  const { file } = cli('build', root);
  assert.deepEqual(readFileSync(file), sample);
  const details = cli('inspect', file);
  assert.deepEqual(details.business, original.ui.business);
  assert.equal(details.publisherVerified, false);
  const cards = cli('preview', file).simulation;
  assert.equal(cards.ru[0].business.moves[0].label, 'Исследовать бухту');
  assert.equal(cards.en[0].business.moves[1].label, 'Open a chest');
  assert.doesNotMatch(JSON.stringify(cards), /wasm|binaries/);
  const win = cli('simulate', file, '1', '77').simulation;
  assert.equal(win.simulated, true);
  assert.equal(win.steps[0].reward.amount, 3);
  assert.equal(win.steps[0].reward.kind, 'subscription.extend');
  const path = cli('simulate', file, JSON.stringify({ steps: [{ move: 1, roll: 500 }, { move: 2 }] })).simulation;
  assert.deepEqual(path.state, [6, 0, 1]);
  assert.equal(path.steps[0].reward, null);
  assert.equal(path.steps[1].reward.amount, 10);
});

test('3.5 guards version, UI shape, requested rights and exact slot', () => {
  for (const change of [
    m => { m.apiVersion = '3.4'; m.kind = 'module'; },
    m => { m.apiVersion = '3.3'; },
    m => { m.permissions.push('scheduler.run'); },
    m => { m.permissions.pop(); },
    m => { m.permissions.push('host.neix.connect'); },
    (_, u) => { delete u.business; },
    (_, u) => { u.slots.push('admin.dashboard'); },
    (_, u) => { u.compute.inputs[0].min = 0; },
    (_, u) => { u.compute.inputs[0].max = 3; },
    (_, u) => { u.compute.outputs[0].labels = [u.compute.action, u.compute.action]; },
    (_, u) => { u.compute.outputs.pop(); },
    (_, u) => { u.business.moves[0].cost = 5; },
    (_, u) => { u.business.moves[0].url = 'https://example.test/'; },
    (_, u) => { u.business.readUser = true; },
    (_, u) => { u.business.events.push('renewal'); },
    (_, u) => { u.business.events.push('schedule'); },
    (_, u) => { u.business.rewards[0].amount = 366; },
    (_, u) => { u.business.rewards[0].label.ru = '\u202e'; },
    (_, u) => { u.business.rewards[0].userId = 'other'; },
  ]) assert.throws(() => inspect(changed(change)));
});

test('3.5 derives only declared grants and enforces the ceiling of every effect', () => {
  const full = changed((m, u) => {
    const b = u.business;
    b.events = [...events35];
    b.moves[1].cost = 20;
    b.readUser = b.readSubscription = true;
    b.rewards = Object.entries(rewardLimits35).map(([kind, amount]) => ({ kind, amount, label: m.name }));
    b.rewards.push(b.rewards[0]);
    assert.deepEqual(new Set(businessGrants35(b)), new Set(businessPermissions35.filter(grant =>
      !platformPermissions90.includes(grant) && !platformPermissions80.includes(grant) && !platformPermissions70.includes(grant) && !platformPermissions60.includes(grant) && !grant.startsWith('platform.') && !['game.canvas', 'game.studio', 'game.runtime', 'game.rooms', 'game.inventory', 'game.audio',
        'runtime.home', 'runtime.subscriptions', 'runtime.bonuses', 'runtime.admin'].includes(grant))));
    m.permissions = ['ui.cabinet.profile', 'run.module.compute', ...businessGrants35(b)];
  });
  const b = inspect(full).ui.business;
  assert.equal(inspect(full).manifest.permissions.length, 16);
  for (const item of b.rewards) {
    item.amount++;
    assert.equal(business35.safeParse(b).success, false);
    item.amount--;
  }
  assert.equal(business35.safeParse({ ...b, events: ['login', 'login'] }).success, false);
  assert.ok(!businessGrants35({ ...b, events: ['schedule'] }).includes('events.subscribe'));
  assert.ok(!businessGrants35({ ...b, events: ['renewal'] }).includes('scheduler.run'));
});

test('3.5 preview isolates state, rechecks grants, bounds input and rejects stale or unconfirmed turns', () => {
  const paid = changed((m, u) => {
    u.business.moves[1].cost = 5;
    m.permissions.push('points.debit');
  });
  const rights = { ...policy, grants: inspect(paid).manifest.permissions };
  const demo = new Preview(paid);
  const take = step => demo.simulate({ steps: [step] }, rights);
  assert.equal(take({ move: 1 }), null);
  assert.throws(() => demo.enable(policy));
  demo.enable(rights);
  assert.throws(() => demo.simulate({ steps: [{ move: 1 }] }, policy));
  assert.deepEqual(take({ move: 1 }).state, [1, 1, 0]);
  for (const invalid of [{ move: 2 }, { move: 2, confirmCost: 6 }, { move: 3 },
    { move: 1, roll: 10000 }, { event: 'expiry' }, { move: 1, userId: 'other' }]) {
    assert.equal(take(invalid), null);
  }
  assert.deepEqual(take({ move: 2, confirmCost: 5 }).state, [6, 0, 1]);
  const other = new Preview(paid);
  other.enable(rights);
  assert.deepEqual(other.simulate({ steps: [{ move: 2, confirmCost: 5 }] }, rights).state, [0, 0, 0]);
  demo.disable();
  assert.equal(take({ move: 1 }), null);
});

test('3.5 passes server facts only with grants, validates outputs and blocks refund rewards', () => {
  const exercise = (reads, step, reward) => {
    const data = changed((m, u, files) => {
      Object.assign(u.business, { readUser: reads, readSubscription: reads, events: ['renewal', 'refund', 'chargeback'] });
      m.permissions = ['ui.cabinet.profile', 'run.module.compute', ...businessGrants35(u.business)];
      files['modules/island.wasm'] = compileBinary(`(module
        (func (export "compute") (param i32 i32 i32 i32 i32 i32 i32 i32 i32) (result i32)
          local.get 0 i32.eqz if local.get 6 return end
          local.get 0 i32.const 1 i32.eq if local.get 7 i32.const 1 i32.add return end
          local.get 0 i32.const 2 i32.eq if local.get 8 i32.const 1 i32.add return end
          i32.const ${reward}))`, 'demo.wat');
    });
    const demo = new Preview(data);
    const rights = { ...policy, grants: inspect(data).manifest.permissions };
    demo.enable(rights);
    return demo.simulate({ steps: [step] }, rights);
  };
  const step = { event: 'renewal', ageDays: 11, daysLeft: 3 };
  assert.deepEqual(exercise(false, step, 0).state, [3, 0, 0]);
  assert.deepEqual(exercise(true, step, 0).state, [3, 12, 4]);
  for (const event of ['refund', 'chargeback']) assert.equal(exercise(false, { event }, 1), null);
  assert.equal(exercise(false, step, 3), null);
  assert.equal(exercise(true, { ...step, daysLeft: 100001 }, 0), null);
});

test('3.5 private inventory is scoped to the preview and schema and survives modules without the optional export', () => {
  const demo = new Preview(sample);
  demo.enable(policy);
  const frame = { steps: [{ move: 1 }] };
  const first = demo.simulate(frame, policy);
  assert.deepEqual(first.storage, [1, ...Array(63).fill(0)]);
  first.storage[0] = 99;
  assert.equal(demo.simulate(frame, policy).storage[0], 2);
  assert.equal(demo.simulate({ steps: [{ move: 1 }, { move: 7 }] }, policy), null);
  const unchanged = demo.simulate({ steps: [{ move: 2 }] }, policy);
  assert.equal(unchanged.storage[0], 2);
  assert.deepEqual(unchanged.state, [7, 1, 1]);
  const upgraded = changed((m, u) => { m.version = '1.0.1'; u.business.schema = 2; });
  demo.disable();
  demo.update(upgraded, policy);
  demo.enable(policy);
  assert.equal(demo.simulate(frame, policy).storage[0], 1);
  demo.disable();
  demo.rollback(policy);
  demo.enable(policy);
  assert.equal(demo.simulate(frame, policy).storage[0], 3);
  const plain = changed((_, __, files) => {
    files['modules/island.wasm'] = compileBinary('(module (func (export "compute") (param i32 i32 i32 i32 i32 i32 i32 i32 i32) (result i32) i32.const 0))', 'empty.wat');
  });
  const guest = new Preview(plain);
  guest.enable(policy);
  const storage = Array(64).fill(-2147483648);
  storage[63] = 2147483647;
  const result = guest.simulate({ ...frame, storage }, policy);
  assert.deepEqual(result.storage, storage);
  assert.equal(guest.simulate({ ...frame, storage: storage.slice(1) }, policy), null);
  assert.equal(guest.simulate({ ...frame, storage: [...storage, 1] }, policy), null);
  assert.equal(guest.simulate({ ...frame, storage: Array(64).fill(2147483648) }, policy), null);
});

test('canvas example compiles and simulates hits with the matching verified move only', () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'rzx-canvas-'));
  const root = join(dir.path, 'game');
  cli('create', root, 'snow-delivery');
  const { file } = cli('build', root);
  const pkg = cli('inspect', file);
  assert.equal(pkg.business.arena.targets.length, 10);
  const result = cli('simulate', file, JSON.stringify({ steps: [
    { move: 1, hits: 9 }, { move: 2, hits: 17, streak: 12, elapsed: 23000 },
  ] })).simulation;
  assert.deepEqual(result.state, [26, 2, 17]);
  assert.equal(result.steps[0].rewardIndex, 0);
  assert.equal(result.steps[1].rewardIndex, 1);
});

test('200 taps are a gameplay action and never create referral or balance entries', () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'rzx-tap-'));
  const root = join(dir.path, 'game');
  cli('create', root, 'tap-star');
  const { file } = cli('build', root);
  const pkg = cli('inspect', file);
  assert.deepEqual(pkg.business.rewards, []);
  assert.deepEqual(pkg.business.events, []);
  const result = cli('simulate', file, JSON.stringify({ steps: [{ move: 2, hits: 200 }] })).simulation;
  assert.deepEqual(result.state, [200, 1, 200]);
  assert.equal(result.steps[0].rewardIndex, 0);
});

test('a visual board keeps existing moves, grants and timers and rejects locked moves', () => {
  const visual = changed((m, u) => {
    u.business.board = { columns: 2, actions: [
      { glyph: 'orb', meter: { counter: 1, goal: 1 }, blocked: [] },
      { glyph: 'gift', blocked: [{ counter: 1, value: 0 }] },
    ] };
    u.business.events = ['schedule'];
    m.permissions = ['ui.cabinet.profile', 'run.module.compute', ...businessGrants35(u.business)];
  });
  const spec = inspect(visual);
  const rights = { ...policy, grants: spec.manifest.permissions };
  const demo = new Preview(visual);
  assert.throws(() => demo.enable(policy));
  demo.enable(rights);
  const play = step => demo.simulate({ steps: [step] }, rights);
  assert.equal(play({ move: 2 }), null);
  assert.deepEqual(play({ move: 1 }).state, [1, 1, 0]);
  assert.equal(play({ move: 1 }), null);
  assert.deepEqual(play({ move: 2 }).state, [6, 0, 1]);
  assert.ok(play({ event: 'schedule' }));
});
