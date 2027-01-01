import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { unzipSync, zipSync } from 'fflate';
import { build, inspect, maxPackage } from '../src/contract.mjs';
import { Preview, routeStats } from '../src/preview.mjs';

const example = fileURLToPath(new URL('../examples/service-status/', import.meta.url));
const original = build(example);
const policy = {
  supported: ['admin.dashboard', 'cabinet.profile'],
  grants: ['ui.admin.dashboard', 'ui.cabinet.profile'],
};
const operator = { tone: 'warning', message: { ru: 'Проверка в 14:30', en: 'Check at 14:30' } };
const issue = code => error => error.issue?.code === code;

function command(...args) {
  const child = spawnSync(process.execPath, ['src/cli.mjs', ...args], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), encoding: 'utf8', timeout: 10000,
  });
  assert.equal(child.stderr, '');
  const result = JSON.parse(child.stdout);
  assert.equal(child.status, result.ok ? 0 : 1);
  return result;
}

function generate(change) {
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'rzx-test-'));
  const { manifest, ui } = inspect(original);
  change(manifest, ui);
  writeFileSync(join(tmp.path, 'manifest.json'), JSON.stringify(manifest));
  writeFileSync(join(tmp.path, 'ui.json'), JSON.stringify(ui));
  return build(tmp.path);
}

function runtimeExample(folder) {
  const dir = fileURLToPath(new URL('../examples/' + folder + '/', import.meta.url));
  const bytes = build(dir);
  const { manifest, ui } = inspect(bytes);
  const policy = { grants: manifest.permissions, supported: ui.slots, panelVersion: ui.hotfix?.panelVersion };
  const change = mutate => generate((m, u) => {
    Object.assign(m, structuredClone(manifest));
    Object.assign(u, structuredClone(ui));
    mutate(m, u);
  });
  return { dir, policy, change, demo: new Preview(bytes), ui };
}

test('a search fix requires an exact version and grant and falls back on unmatched input', () => {
  const { dir, policy, demo, change, ui } = runtimeExample('search-fix');
  const other = { ...policy, panelVersion: '0.0.0.1' };
  assert.throws(() => demo.enable(other), issue('PANEL_VERSION'));
  assert.throws(() => demo.enable({ ...policy, grants: [] }), issue('DENIED'));
  demo.enable(policy);
  const expected = { field: 'username', value: 'Example' };
  assert.deepEqual(demo.simulate(' t.me/Example/ ', policy), expected);
  for (const raw of ['ordinary', 't.me/', 't.me/one/two', 'https://t.me/Example?q']) {
    assert.equal(demo.simulate(raw, policy), null);
  }
  assert.equal(demo.simulate('t.me/Example', other), null);
  assert.throws(() => demo.configure(ui.defaults), issue('SETTINGS'));
  assert.throws(() => demo.update(change(m => { m.version = '1.0.10'; }), policy), issue('DISABLE'));
  assert.throws(() => change((_, u) => { u.hotfix.rules[1].prefix = u.hotfix.rules[0].prefix; }), issue('DUPLICATE'));
  assert.throws(() => change(m => { m.type = 'declarative'; }), issue('KIND'));
  demo.disable();
  assert.equal(demo.simulate('t.me/Example', policy), null);
  assert.deepEqual(command('preview', dir).simulation.examples[0].result, expected);
  assert.deepEqual(command('simulate', dir, 'https://t.me/Example').simulation, expected);
});

test('a module replays forward paths, validates reachability and uses the configured pass mark', () => {
  const { dir, policy, demo, change } = runtimeExample('signal-station');
  assert.throws(() => demo.enable({ ...policy, grants: ['ui.cabinet.profile'] }), issue('DENIED'));
  demo.enable(policy);
  assert.match(demo.simulate([1], policy).text.en, /rover/);
  assert.match(demo.simulate([0], policy).text.en, /detour/);
  assert.equal(demo.simulate([0, 0, 1], policy).passed, false);
  assert.throws(() => demo.configure({ ...operator, passPercent: 60 }), issue('SETTINGS'));
  demo.disable();
  demo.configure({ ...operator, passPercent: 60 });
  demo.enable(policy);
  assert.equal(demo.simulate([0, 0, 1], policy).passed, true);
  assert.equal(demo.simulate([1, 0, 1, 0], policy), null);
  assert.equal(demo.simulate([3], policy), null);
  assert.throws(() => change((_, u) => { u.flow[1].choices[0].next = 1; }), issue('FLOW'));
  assert.throws(() => change((_, u) => { u.flow[0].choices[0].next = 2; }), issue('FLOW'));
  assert.throws(() => change(m => { m.permissions.pop(); }), issue('GRANTS'));
  assert.equal(command('preview', dir).simulation.ru[0].steps.length, 4);
  assert.equal(command('simulate', dir, 'start').simulation.done, false);
  assert.equal(command('simulate', dir, '1,,0').error.code, 'INPUT');
  assert.deepEqual(command('simulate', dir, '1,0,1').simulation, { done: true, score: 3, total: 3, passed: true });
  demo.disable();
  assert.equal(demo.simulate([], policy), null);
});

test('CLI creates an independent project, builds only the two entries and never replaces another build', () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'rzx-cli-'));
  const project = join(tmp.path, 'new project');
  assert.equal(command('create', project).ok, true);
  assert.equal(command('create', project).error.code, 'EXISTS');
  writeFileSync(join(project, 'note.txt'), 'Local notes');
  const first = command('build', project);
  assert.deepEqual(Object.keys(unzipSync(readFileSync(first.file))), ['manifest.json', 'ui.json']);
  assert.equal(command('build', project).sha256, first.sha256);
  assert.equal(command('validate', first.file).sha256, first.sha256);
  assert.equal(command('preview', first.file).simulation.en[1].title, 'Service status');
  const { ui } = inspect(original);
  ui.defaults = operator;
  writeFileSync(join(project, 'ui.json'), JSON.stringify(ui));
  assert.equal(command('build', project).error.code, 'CONFLICT');
  assert.deepEqual(readFileSync(first.file), original);
});

test('validation errors carry a bilingual diagnostic and the failing field, not the input', () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'rzx-error-'));
  assert.equal(command('validate', tmp.path).error.path, 'manifest.json');
  const { manifest, ui } = inspect(original);
  writeFileSync(join(tmp.path,'manifest.json'),JSON.stringify(manifest));
  delete ui.defaults.message.en;
  writeFileSync(join(tmp.path,'ui.json'),JSON.stringify(ui));
  const { error } = command('validate', tmp.path);
  assert.equal(error.path, 'ui.json/defaults/message/en');
  assert.ok(error.ru && error.en && error.code);
  assert(!JSON.stringify(error).includes(ui.defaults.message.ru));
});

test('unknown fields, capabilities, contradictory grants and invalid identifiers fail closed', () => {
  assert.throws(() => generate(m => { m.action = 'unsupported'; }), issue('SCHEMA_ADDITIONALPROPERTIES'));
  assert.throws(() => generate(m => { m.apiVersion = '2'; }), issue('SCHEMA_ENUM'));
  assert.throws(() => generate(m => { m.id = 'Service Status'; }), issue('SCHEMA_PATTERN'));
  assert.throws(() => generate(m => m.permissions.pop()), issue('GRANTS'));
  assert.throws(() => generate((m,u) => u.slots.pop()), issue('GRANTS'));
  assert.throws(() => generate((m,u) => { u.slots[0] = 'bot.menu'; }), issue('SCHEMA_ENUM'));
  assert.throws(() => generate((m,u) => { u.defaults.message.en = ' '; }), issue('SCHEMA_PATTERN'));
});

test('the archive must match the CLI format exactly', () => {
  const entries = unzipSync(original);
  assert.throws(() => inspect(zipSync({ ...entries, 'notes.txt': Buffer.alloc(0) }, { level: 0 })), issue('PACKAGE'));
  assert.throws(() => inspect(zipSync(entries, { level: 6 })), issue('PACKAGE'));
  assert.throws(() => inspect(original.subarray(0, 70)), issue('PACKAGE'));
  assert.throws(() => inspect(Buffer.concat([original, Buffer.of(1)])), issue('PACKAGE'));
  assert.throws(() => inspect(Buffer.alloc(maxPackage + 1)), issue('SIZE'));
  const edited = Buffer.from(original);
  edited[edited.indexOf('Service status')] = 65;
  assert.throws(() => inspect(edited), issue('PACKAGE'));
});

test('one panel-only extension runs without Reiwa; adding a profile slot needs compatibility and consent', () => {
  const admin = { supported: ['admin.dashboard'], grants: ['ui.admin.dashboard'] };
  const panelOnly = generate((m,u) => {
    m.version = '0.9.9';
    m.permissions.pop();
    u.slots.pop();
  });
  const host = new Preview(panelOnly);
  assert.deepEqual(host.cards('ru', admin), []);
  host.configure(operator);
  host.enable(admin);
  assert.throws(() => host.update(original, admin), issue('UNSUPPORTED'));
  assert.throws(() => host.update(original, { ...policy, grants: admin.grants }), issue('DENIED'));
  assert.throws(() => host.update(original, policy), issue('DISABLE'));
  assert.equal(host.cards('en', admin).length, 1);
  host.disable();
  host.update(original, policy);
  host.update(original, policy);
  assert.deepEqual(host.cards('en', policy), []);
  host.enable(policy);
  assert.deepEqual(host.cards('ru', policy)[1], {
    slot: 'cabinet.profile', component: 'notice', title: 'Состояние сервиса',
    tone: 'warning', message: 'Проверка в 14:30',
  });
  assert.throws(() => host.cards('ru', { ...policy, grants: [] }), issue('DENIED'));
  assert.throws(() => host.rollback(admin), issue('DISABLE'));
  host.disable();
  host.rollback(admin);
  host.enable(admin);
  assert.equal(host.cards('en', admin).length, 1);
  assert.equal(host.cards('en', admin)[0].message, operator.message.en);
  host.disable();
  assert.deepEqual(host.cards('en'), []);
});

test('a rollback cannot restore a revoked permission or silently change a published version', () => {
  const host = new Preview(original);
  host.enable(policy);
  assert.throws(() => host.update(generate(m => { m.publisher = 'someone'; }), policy), issue('IDENTITY'));
  assert.throws(() => host.update(generate(m => { m.version = '0.9.0'; }), policy), issue('VERSION'));
  assert.throws(() => host.configure({ ...operator, tone: 'other' }), issue('SCHEMA_ENUM'));
  host.update(generate(m => { m.version = '1.0.1'; }), policy);
  assert.throws(() => host.rollback(policy), issue('DISABLE'));
  host.disable();
  assert.throws(() => host.rollback({ ...policy, grants: [] }), issue('DENIED'));
  host.rollback(policy);
  assert.throws(() => host.update(generate((m,u) => {
    m.version = '1.0.1';
    u.defaults = operator;
  }), policy), issue('CONFLICT'));
});

test('loyalty demo projects localized blocks and rejects malformed display data', () => {
  const { simulation } = command('preview', join(example, '../loyalty-demo'));
  assert.equal(simulation.ru[0].blocks[0].value, '650 из 1 000');
  assert.equal(simulation.en[1].blocks[1].percent, 65);
  assert.equal(simulation.en[1].blocks[2].items[0], 'Priority support');
  assert.match(simulation.ru[1].blocks[3].body, /350/);
  const label = { ru: 'Цель', en: 'Goal' };
  const bar = { type: 'progress', percent: 100, label };
  assert.throws(() => generate((_, ui) => { ui.blocks = [{ ...bar, percent: 101 }]; }),
    error => error.issue?.path === 'ui.json/blocks/0/percent');
  for (const blocks of [[], Array(5).fill(bar), [{ ...bar, percent: -1 }], [{ ...bar, percent: 1.5 }],
    [{ ...bar, href: 'other' }], [{ type: 'details', label, body: { en: 'Missing' } }],
    [{ type: 'list', items: Array(6).fill(label) }], [{ type: 'metric', label, value: { ...label, ru: 'я'.repeat(41) } }]]) {
    assert.throws(() => generate((_, ui) => { ui.blocks = blocks; }), error => error.issue?.path.startsWith('ui.json/blocks'));
  }
});

test('static pages have a bilingual preview, a bounded image and no author-defined navigation', () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'rzx-image-'));
  const dir = join(example, '../summit-club');
  const { page } = inspect(build(dir)).ui;
  const file = join(tmp.path, 'image.png');
  writeFileSync(file, Buffer.from(page.image.png, 'base64'));
  assert.equal(command('image', file).png, page.image.png);
  const { simulation } = command('preview', dir);
  assert.equal(simulation.ru[0].page.title, page.title.ru);
  assert.equal(simulation.en[1].page.image.alt, page.image.alt.en);
  assert.equal(simulation.en[1].page.code, 'SUMMIT-DEMO');
  assert.equal(simulation.ru[0].page.blocks[0].value, page.blocks[0].value.ru);
  writeFileSync(file, Buffer.alloc(3073));
  assert.equal(command('image', file).error.code, 'PNG');
  for (const change of [{ code: 'with space' }, { href: 'other' }, { title: { en: 'One' } },
    { image: { ...page.image, png: page.image.png.slice(0, -4) } }, { action: 'open' }]) {
    assert.throws(() => generate((_, ui) => { ui.page = { ...page, ...change }; }),
      error => error.issue?.path.startsWith('ui.json/page'));
  }
});

test('personal goals require an exact profile grant and preview both outcomes with sample points', () => {
  const folder = fileURLToPath(new URL('../examples/personal-goal/', import.meta.url));
  const bytes = build(folder);
  const { manifest, ui } = inspect(bytes);
  const demo = new Preview(bytes);
  assert.throws(() => demo.enable(policy), issue('DENIED'));
  const { simulation } = command('preview', folder);
  for (const locale of ['ru', 'en']) {
    assert.deepEqual(simulation[locale][0].pointsGoal.examples, [
      { demoPoints: 250, message: ui.pointsGoal.below[locale] },
      { demoPoints: 500, message: ui.pointsGoal.reached[locale] },
    ]);
  }
  const attempt = (permissions, slots, pointsGoal) => generate((m, u) => {
    m.permissions = permissions;
    u.slots = slots;
    u.pointsGoal = pointsGoal;
  });
  assert.throws(() => attempt(manifest.permissions, ui.slots), issue('GRANTS'));
  assert.throws(() => attempt(['ui.cabinet.profile'], ui.slots, ui.pointsGoal), issue('GRANTS'));
  assert.throws(() => attempt(manifest.permissions, policy.supported, ui.pointsGoal), issue('AUDIENCE'));
  for (const change of [{ target: 0 }, { target: 1.5 }, { target: 1000001 }, { points: 90 }, { below: operator }]) {
    assert.throws(() => attempt(manifest.permissions, ui.slots, { ...ui.pointsGoal, ...change }));
  }
});

test('built-in profile actions use fixed labels, exact grants and no package-supplied routes', () => {
  const folder = fileURLToPath(new URL('../examples/club-actions/', import.meta.url));
  const bytes = build(folder);
  const { manifest, ui } = inspect(bytes);
  const demo = new Preview(bytes);
  assert.throws(() => demo.enable({ ...policy, grants: manifest.permissions.slice(0, -1) }), issue('DENIED'));
  const { simulation } = command('preview', folder);
  assert.deepEqual(simulation.ru[0].actions.map(item => item.label),
    ['Открыть задания', 'К обмену баллов', 'Смотреть тарифы']);
  assert.deepEqual(simulation.en[0].actions.map(item => item.id), ui.actions);
  const attempt = (actions, permissions = ['ui.cabinet.profile', 'open.plans'], slots = ui.slots) =>
    generate((m, u) => {
      m.permissions = permissions;
      u.slots = slots;
      u.actions = actions;
    });
  assert.deepEqual(inspect(attempt(['plans'])).ui.actions, ['plans']);
  assert.throws(() => attempt(['plans'], ['ui.cabinet.profile']), issue('GRANTS'));
  assert.throws(() => attempt(undefined), issue('GRANTS'));
  assert.throws(() => attempt(['quests']), issue('GRANTS'));
  assert.throws(() => attempt(['plans'], policy.grants, policy.supported), issue('AUDIENCE'));
  for (const bad of [[], ['plans', 'plans'], ['buy'], ['/plans'], [{ id: 'plans', label: 'custom' }]]) {
    assert.throws(() => attempt(bad));
  }
});

test('CSV headers and search have distinct targets and exact grants', () => {
  const { dir, policy, demo, change } = runtimeExample('csv-header');
  assert.throws(() => demo.enable({ ...policy, grants: ['fix.users.search'] }), issue('DENIED'));
  demo.enable(policy);
  assert.deepEqual(demo.simulate(null, policy), { bom: false, firstLine: 'username,email' });
  assert.equal(demo.simulate(null, { ...policy, panelVersion: '0.0.0.1' }), null);
  assert.throws(() => change(m => { m.permissions = ['fix.users.search']; }), issue('GRANTS'));
  assert.throws(() => change((_, u) => { u.fields = { title: u.defaults.message }; }));
  assert.equal(command('preview', dir).simulation.example.bom, false);
});

test('scenario choices, validator and simulator agree, and updates cannot drop an override', () => {
  const { dir, policy, change, demo, ui } = runtimeExample('station-modes');
  const title = { ru: 'Квест', en: 'Mission' };
  const draft = { ...ui.defaults, values: { scenario: 'ice', title } };
  demo.configure(draft);
  demo.enable(policy);
  assert.match(demo.simulate([], policy).text.en, /sleds/);
  assert.deepEqual(demo.simulate([0, 1], policy), { done: true, score: 2, total: 2, passed: true });
  assert.equal(demo.cards('en', policy)[0].title, title.en);
  assert.throws(() => demo.configure({ ...ui.defaults, values: { scenario: 'unknown' } }), issue('SETTINGS'));
  assert.throws(() => change((_, u) => { u.fields.scenario.options.push(u.fields.scenario.options[0]); }), issue('DUPLICATE'));
  assert.throws(() => change((_, u) => { u.fields.scenario.options[0].flow[1].choices[0].next = 1; }), issue('FLOW'));
  const next = change((m, u) => { m.version = '1.0.1'; delete u.fields; });
  demo.disable();
  assert.throws(() => demo.update(next, policy), issue('SETTINGS'));
  demo.configure(ui.defaults);
  demo.update(next, policy);
  demo.rollback(policy);
  demo.enable(policy);
  assert.match(demo.simulate([], policy).text.en, /beacon/);
  assert.equal(command('simulate', dir, '0,1', 'ice').simulation.score, 2);
  assert.equal(command('simulate', dir, 'start', 'other').error.code, 'SETTINGS');
});

test('only declared page and goal overrides are published', () => {
  const { policy, change, demo, ui } = runtimeExample('club-settings');
  const pageTitle = { ru: 'Новый сезон', en: 'New season' };
  demo.configure({ ...ui.defaults, values: { pageTitle, goal: 850, pageCode: 'WINTER' } });
  demo.enable(policy);
  const [card] = demo.cards('en', policy);
  assert.equal(card.pointsGoal.target, 850);
  assert.equal(card.page.title, pageTitle.en);
  assert.equal(card.page.code, 'WINTER');
  assert.equal(card.values, undefined);
  assert.throws(() => change((_, u) => { delete u.page.code; }), issue('BINDING'));
  assert.throws(() => change((_, u) => { u.defaults.values = { goal: 15 }; }), issue('BINDING'));
  for (const values of [{ goal: 0 }, { goal: 1.5 }, { pageCode: 'not valid' }, { title: { en: '' } }, { scenario: 'ice' }]) {
    assert.throws(() => demo.configure({ ...ui.defaults, values }));
  }
});

test('starts a new project from a named template and counts all distinct winning paths', () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'rzx-routes-'));
  const dir = join(tmp.path, 'new');
  assert.equal(command('create', dir, 'unknown').error.code, 'TEMPLATE');
  assert.equal(command('create', dir, 'station-modes').template, 'station-modes');
  const result = command('preview', dir);
  assert.deepEqual(result.simulation.routes, [
    { id: null, paths: 8, wins: 1 }, { id: 'ice', paths: 4, wins: 1 },
  ]);
  assert.equal(command('create', dir, 'csv-header').error.code, 'EXISTS');
  const flow = Array.from({ length: 12 }, (_, i) => ({
    choices: [0, 0, 0, 1].map(score => ({ score, next: i + 1 })),
  }));
  assert.deepEqual(routeStats(flow, 100), { paths: 4 ** 12, wins: 1 });
});

test('authors can build, configure, replace and roll back their own pure formula', () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'rzx-program-'));
  const dir = join(tmp.path, 'formula');
  assert.ok(command('create', dir, 'data-planner').ok);
  const bytes = build(dir);
  const { manifest, ui } = inspect(bytes);
  const grants = { supported: ui.slots, grants: manifest.permissions };
  const demo = new Preview(bytes);
  const inputs = [60, 30, 2];
  assert.deepEqual(command('simulate', dir, inputs.join(',')).simulation.results, [45, 0]);
  assert.throws(() => demo.enable(policy), issue('DENIED'));
  assert.throws(() => demo.configure({ ...operator, parameters: [{ key: 'rate', value: 2501 }] }), issue('SETTINGS'));
  demo.configure({ ...operator, parameters: [{ key: 'rate', value: 1000 }] });
  demo.enable(grants);
  assert.throws(() => demo.configure(operator), issue('SETTINGS'));
  assert.deepEqual(demo.simulate(inputs, grants).results, [60, 1]);
  assert.equal(demo.simulate([60, 0, 2], grants), null);
  const cards = demo.cards('en', grants);
  assert.equal(cards.length, 2);
  assert.equal(cards[0].compute.outputs[1].labels[1], 'Above allowance');
  assert.doesNotMatch(JSON.stringify(cards), /wasm|parameters/);
  const source = join(dir, 'logic.wat');
  const formula = readFileSync(source, 'utf8');
  writeFileSync(source, formula.replace('local.get $minutes', 'i32.const 30'));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...manifest, version: '1.0.1' }));
  const next = build(dir);
  assert.throws(() => demo.update(next, grants), issue('DISABLE'));
  demo.disable();
  assert.equal(demo.simulate(inputs, grants), null);
  demo.update(next, grants);
  demo.enable(grants);
  assert.deepEqual(demo.simulate(inputs, grants).results, [30, 0]);
  assert.throws(() => demo.rollback(grants), issue('DISABLE'));
  demo.disable();
  demo.rollback(grants);
  demo.enable(grants);
  assert.deepEqual(demo.simulate(inputs, grants).results, [60, 1]);
  writeFileSync(source, formula.replace('(module', '(module (memory 1)'));
  assert.throws(() => build(dir), issue('ABI'));
  writeFileSync(source, '(module');
  assert.throws(() => build(dir), issue('WAT'));
});

test('traps and expired calculations produce no results and do not prevent the next run', () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'rzx-time-'));
  const dir = join(tmp.path, 'formula');
  assert.ok(command('create', dir, 'data-planner').ok);
  for (const body of ['unreachable', 'loop br 0 end i32.const 0', 'i32.const 9', 'i32.const 1']) {
    writeFileSync(join(dir, 'logic.wat'), '(module (func (export "compute") ' +
      '(param i32 i32 i32 i32 i32 i32 i32 i32 i32) (result i32) ' + body + '))');
    const demo = new Preview(build(dir));
    const permissions = { ...policy, grants: [...policy.grants, 'run.module.compute'] };
    demo.enable(permissions);
    assert.deepEqual(demo.simulate([60, 30, 2], permissions), body === 'i32.const 1' ? { results: [1, 1] } : null);
  }
});

test('dashboard-only program and independent username search targets', () => {
  assert.deepEqual(command('simulate', 'examples/capacity-planner', '1200,35').simulation.results, [420, 6]);
  assert.equal(command('simulate', 'examples/capacity-planner', '1200,').ok, false);
  for (const name of ['partner-links', 'withdrawal-links']) {
    assert.deepEqual(command('simulate', 'examples/' + name, 'https://t.me/Example/').simulation,
      { field: 'username', value: 'Example' });
  }
});

test('guest layouts are exclusive, validated and scoped to their exact destination', () => {
  const catalog = command('slots').placements;
  assert.equal(new Set(catalog.map(place => place.slot)).size, 49);
  assert.deepEqual(catalog.find(place => place.slot === 'cabinet.auth').supports, ['auth']);
  const { policy, demo, change, ui } = runtimeExample('entry-layout');
  assert.throws(() => change((m, u) => { u.auth.url = 'unsupported'; }));
  assert.throws(() => change((m, u) => { u.auth.order = ['GOOGLE', 'GOOGLE']; }));
  assert.throws(() => change((m, u) => { u.auth.layout = 'form-first'; }));
  assert.throws(() => change((m, u) => { u.slots.push('admin.dashboard'); m.permissions.push('ui.admin.dashboard'); }));
  assert.throws(() => demo.enable({ ...policy, supported: ['cabinet.profile'] }));
  demo.configure({ ...operator, auth: { ...ui.auth, buttons: 'icons' } });
  demo.enable(policy);
  assert.equal(demo.cards('ru', policy)[0].auth.buttons, 'icons');
  const sections = runtimeExample('renewal-guide');
  sections.demo.enable(sections.policy);
  assert.equal(sections.demo.cards('en', sections.policy).length, 3);
  assert.equal(sections.demo.cards('en', sections.policy)[0].placement.order, 20);
});

test('adaptive entry and private tab permissions stay separate', () => {
  const { demo, change, policy } = runtimeExample('club-tab');
  assert.throws(() => change(m => { m.permissions = m.permissions.filter(p => p !== 'store.self.answers'); }));
  assert.throws(() => change((_, ui) => { ui.tab.questions[0].correct = 3; }));
  assert.throws(() => change((_, ui) => { ui.tab.questions[0].input = 'password'; }));
  assert.throws(() => change((_, ui) => { ui.slots = ['cabinet.login']; }));
  assert.throws(() => change((_, ui) => { ui.tab.destination = 'payment'; }));
  demo.enable(policy);
  assert.equal(demo.cards('ru', policy)[0].tab.questions.length, 2);
  assert.deepEqual(demo.simulate([1, 0], policy), { done: true, scored: 1, score: 1 });
  assert.equal(demo.simulate([1, 2], policy), null);
  demo.disable();
  demo.configure({ ...operator, tabStyle: { icon: 'gift', order: 50 }, audience: { language: 'RU', subscription: 'active', users: [] } });
  demo.enable(policy);
  assert.equal(demo.cards('ru', policy)[0].tab.icon, 'gift');
  assert.equal(runtimeExample('adaptive-entry').ui.auth.buttons, 'adaptive');
});

test('split entry survives reactivation, supports independent registration copy and rejects external decoration', () => {
  const { demo, policy, ui, change } = runtimeExample('split-entry');
  for (let cycle = 0; cycle < 3; cycle++) {
    demo.enable(policy);
    assert.deepEqual(demo.cards('en', policy)[0].auth, ui.auth);
    demo.disable();
    assert.deepEqual(demo.cards('en', policy), []);
  }
  for (const patch of [{ format: 'html' }, { side: 'top' }, { visual: 'media' }, { providerShape: 'url()' },
    { registerTitle: { ru: 'Title' } }, { registerTitle: { ru: 'x'.repeat(65), en: 'Title' } }]) {
    assert.throws(() => change((_, entry) => Object.assign(entry.auth, patch)));
  }
});

test('native controls stay complete, unique and scoped to the home screens', () => {
  const { change } = runtimeExample('home-layout');
  assert.throws(() => change((_, ui) => { ui.home.cabinet.order[1] = 'connect'; }));
  assert.throws(() => change((_, ui) => { ui.home.admin.pop(); }));
  assert.throws(() => change((_, ui) => { ui.home.cabinet.columns = 0; }));
  assert.throws(() => change(m => { m.permissions.pop(); }));
  assert.throws(() => change((_,ui) => { ui.slots[0] = 'admin.settings'; }));
  const tx = runtimeExample('transaction-links');
  assert.throws(() => tx.change((_,ui) => { ui.hotfix.rules[0].field = 'username'; }));
});

test('SDK 2 validates surface, grants, state references and version separately from v1', () => {
  const { dir, policy, demo, change } = runtimeExample('studio-club');
  assert.throws(() => change(m => { m.apiVersion = '1-preview.1'; }), issue('BINDING'));
  assert.throws(() => change(m => { m.permissions.pop(); }), issue('GRANTS'));
  assert.throws(() => change((m,u) => { u.studio.admin.pages[0].items[0].source = 'points'; }), issue('BINDING'));
  assert.throws(() => change((m,u) => { u.studio.cabinet.pages[0].items[3].run[0].target = 12; }), issue('BINDING'));
  assert.throws(() => change((m,u) => { u.studio.admin.theme.accent = 'not a color'; }));
  assert.throws(() => change((m,u) => { u.studio.cabinet.replaceActions = true; }), issue('BINDING'));
  assert.throws(() => change((m,u) => { u.studio.cabinet.pages[0].items[5].page = 6; }), issue('BINDING'));
  assert.throws(() => change((m,u) => { u.studio.admin.pages[0].items[3].to = 'devices'; }), issue('BINDING'));
  assert.throws(() => demo.enable({ ...policy, grants: policy.grants.slice(1) }), issue('DENIED'));
  demo.enable(policy);
  const event = { sequence: 0, page: 0, item: 1 };
  const input = { side: 'admin', events: [event] };
  assert.deepEqual(demo.simulate(input, policy), { sequence: 1, values: [1] });
  assert.equal(demo.simulate({ ...input, events: [event,event] }, policy), null);
  assert.equal(demo.simulate({ ...input, events: [{...event, item: 2}] }, policy), null);
  assert.deepEqual(command('simulate', dir, JSON.stringify(input)).simulation, { sequence: 1, values: [1] });
  demo.disable();
  assert.equal(demo.simulate(input, policy), null);
});

test('SDK 2 calculator bounds input, runs a conditional formula and renders both surfaces', () => {
  const { demo, policy } = runtimeExample('studio-calculator');
  demo.enable(policy);
  const inputs = [
    { page: 0, sequence: 0, item: 0, value: 4 },
    { page: 0, sequence: 1, item: 1, value: 1 },
    { page: 0, sequence: 2, item: 2 },
  ];
  for (const side of ['admin','cabinet']) {
    assert.equal(demo.simulate({ side, events: [{ ...inputs[0], value: 100 }] }, policy), null);
    assert.deepEqual(demo.simulate({ side, events: inputs }, policy), { sequence: 3, values: [4,1,600] });
  }
  assert.equal(runtimeExample('studio-home').ui.studio.admin.replaceActions, true);
});

test('SDK 2 entry supports only cosmetic settings on native auth', () => {
  const { change, ui } = runtimeExample('studio-entry');
  assert.equal(ui.skin.duration, 260);
  assert.throws(() => change((m,u) => { u.skin.easing = 'unsupported'; }));
  assert.throws(() => change((m,u) => { u.skin.gradient = 'red'; }));
  assert.throws(() => change((m,u) => { u.skin.duration = 501; }));
  assert.throws(() => change(m => { m.apiVersion = '1-preview.1'; }), issue('BINDING'));
});
