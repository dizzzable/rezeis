import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { unzipSync, zipSync } from 'fflate';
import { build, inspect, maxPackage } from '../src/contract.mjs';
import { applyEvent } from '../src/studio.ts';
import { entryLimit33, limits33, parsePackage33 } from '../src/package33.ts';

const examples = fileURLToPath(new URL('../examples', import.meta.url));
const gallery = join(examples, 'studio-gallery');
const original = build(gallery);
const image = 'assets/art/hills.png';
const png = readFileSync(join(gallery, image));
const issue = code => e => !!e.issue?.ru && !!e.issue.en && e.issue.code === code;
const json = value => Buffer.from(JSON.stringify(value));
function pack(change, base = original) {
  const data = Object.fromEntries(Object.entries(unzipSync(base)).map(([key, value]) =>
    [key, key.endsWith('.json') ? JSON.parse(Buffer.from(value).toString()) : Buffer.from(value)]));
  change(data, data['manifest.json'], data['ui.json']);
  const names = ['manifest.json', 'ui.json', ...Object.keys(data).filter(name => name.includes('/')).sort()];
  return Buffer.from(zipSync(Object.fromEntries(names.map(name =>
    [name, Buffer.isBuffer(data[name]) ? data[name] : json(data[name])])), { level: 0, mtime: new Date(2000, 0, 1) }));
}
function cli(...args) {
  const child = spawnSync(process.execPath, ['src/cli.mjs', ...args], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), encoding: 'utf8', timeout: 15000,
  });
  assert.equal(child.stderr, '');
  assert.equal(child.status, 0, child.stdout);
  return JSON.parse(child.stdout);
}

test('3.3 create / build / inspect / validate / preview resolve reusable components without copying assets into UI', () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'rzx33-'));
  const root = join(tmp.path, 'project');
  cli('create', root, 'studio-gallery');
  const built = cli('build', root);
  assert.deepEqual(readFileSync(built.file), original);
  assert.equal(cli('validate', built.file).sha256, built.sha256);
  const pkg = cli('inspect', built.file);
  assert.equal(pkg.publisherVerified, false);
  assert.equal(pkg.packageStats.kind, 'page');
  assert.equal(pkg.packageStats.assets, 1);
  assert.equal(pkg.packageStats.files, 6);
  assert.equal(pkg.packageStats.unpackedBytes, pkg.packageStats.entries.reduce((n, file) => n + file.bytes, 0));
  const parsed = parsePackage33(original);
  assert.deepEqual(original.subarray(parsed.assets[0].offset, parsed.assets[0].offset + png.length), png);
  const cards = cli('preview', built.file).simulation;
  assert.equal(cards.ru[0].app.pages[0].items[0].asset, image);
  assert.equal(cards.en[0].app.pages[1].items[0].asset, image);
  assert(!JSON.stringify(cards).includes('base64'));
  for (const [file, input, code] of [
    ['ui.json', '{"a":1,"\u005Cu0061":2}', 'JSON'],
    ['assets/run.js', 'script', 'PATH'],
  ]) {
    writeFileSync(join(root, file), input);
    assert.throws(() => build(root), issue(code));
    if (file === 'ui.json') writeFileSync(join(root, file), readFileSync(join(gallery, file)));
  }
});

test('3.3 uses the same compute-v1 sandbox and exact explicit grants', () => {
  const dir = join(examples, 'compute-example');
  assert.deepEqual(cli('simulate', dir, '5').simulation, { results: [35] });
  const wasm = build(dir);
  assert.throws(() => inspect(pack((_, m) => m.permissions.pop(), wasm)), issue('GRANTS'));
  assert.throws(() => inspect(pack((_, m, ui) => { ui.compute.wasm = 'A'.repeat(68); }, wasm)), issue('ABI'));
  assert.throws(() => inspect(pack((_, m) => { m.kind = 'page'; }, wasm)), issue('KIND'));
  assert.throws(() => inspect(pack((_, m) => m.permissions.push('open.host'))), issue('GRANTS'));
  assert.throws(() => inspect(pack((_, m) => m.permissions.push('premium.status'))), issue('SCHEMA_ENUM'));
});

test('3.3 entry banner, game, fix and pre-3.3 formats keep distinct size and capability limits', () => {
  const legacy = name => build(join(examples, name));
  const entry = legacy('studio-entry');
  const banner = pack((d, m, ui) => {
    Object.assign(m, { apiVersion: '3.3', kind: 'theme' });
    ui.skin.bannerAsset = image;
    d[image] = png;
  }, entry);
  assert.equal(inspect(banner).ui.skin.bannerAsset, image);
  assert.throws(() => inspect(pack((_, m) => { m.kind = 'page'; }, banner)), issue('KIND'));
  assert.throws(() => inspect(pack((_, m, ui) => { ui.skin.bannerAsset = image; }, entry)), issue('BINDING'));
  for (const [name, kind] of [['signal-station', 'game'], ['search-fix', 'fix']]) {
    const bytes = legacy(name);
    assert.equal(parsePackage33(bytes), null);
    assert.equal(inspect(pack((_, m) => Object.assign(m, { apiVersion: '3.3', kind }), bytes)).manifest.kind, kind);
  }
  assert.equal(maxPackage, 18432);
  assert.deepEqual(Object.values(limits33).map(n => n / 1024), [256, 10240, 20480, 51200, 51200]);
  assert.equal(entryLimit33(image), 8 * 1024 ** 2);
  assert.equal(entryLimit33('assets/main.woff2'), 1024 ** 2);
  const huge = pack((d, m) => {
    Object.assign(m, { apiVersion: '3.3', kind: 'fix' });
    d['components/big.json'] = 'x'.repeat(256 * 1024);
  }, legacy('search-fix'));
  assert.throws(() => inspect(huge), issue('SIZE'));
  assert.throws(() => inspect(pack(d => {
    for (let i = 0; i < 251; i++) d['components/a' + i + '.json'] = 1;
  })), issue('SIZE'));
});

test('only reachable Studio controls unlock the game and module budgets', () => {
  for (const kind of ['game', 'module']) {
    const make = reachable => pack((d, m, ui) => {
      m.kind = kind;
      ui.studio.cabinet.initial = [0];
      const label = { ru: 'Счёт', en: 'Score' };
      d['pages/info.json'].items.push({ type: 'range', label, target: 0, min: 0, max: 10 });
      if (!reachable) d['pages/home.json'].items[2] = { type: 'reset', label };
    });
    assert.throws(() => inspect(pack((_, m) => { m.kind = kind; })), issue('KIND'));
    assert.throws(() => inspect(make(false)), issue('KIND'));
    assert.equal(inspect(make(true)).manifest.kind, kind);
  }
});

test('a large source page builds past the legacy ceiling and reuses assets, with a bound of 32 items', () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'rzx33-large-'));
  cpSync(gallery, tmp.path, { recursive: true, filter: path => !path.endsWith('dist') });
  const file = join(tmp.path, 'pages/home.json');
  const page = JSON.parse(readFileSync(file, 'utf8'));
  const item = { type: 'text', label: { ru: 'я'.repeat(240), en: 'x'.repeat(240) } };
  while (page.items.length < 32) page.items.push(item);
  writeFileSync(file, json(page));
  const bytes = build(tmp.path);
  assert(bytes.length > maxPackage);
  assert.equal(inspect(bytes).ui.studio.cabinet.pages[0].items.length, 32);
  page.items.push(item);
  writeFileSync(file, json(page));
  assert.throws(() => build(tmp.path), issue('SCHEMA_MAXITEMS'));
});

test('archive integrity includes the directory, ordering, CRCs, attributes, method and exact EOF', () => {
  const central = original.readUInt32LE(original.length - 6);
  for (const index of [14, 18, 22, 28, original.indexOf(png), central + 10, central + 38, central + 42,
    central + 46, original.length - 14, original.length - 1]) {
    const edited = Buffer.from(original);
    edited[index] ^= 1;
    assert.throws(() => inspect(edited));
  }
  assert.throws(() => inspect(Buffer.concat([original, Buffer.of(0)])), issue('PACKAGE'));
  assert.throws(() => inspect(zipSync(unzipSync(original), { level: 6 })), issue('PACKAGE'));
  const entries = Object.entries(unzipSync(original));
  [entries[3], entries[4]] = [entries[4], entries[3]];
  assert.throws(() => inspect(zipSync(Object.fromEntries(entries), { level: 0, mtime: new Date(2000, 0, 1) })), issue('PATH'));
  assert.throws(() => inspect(pack(d => { d['ui.json'] = Buffer.from('{"a":1,"a":2}'); })), issue('JSON'));
});

test('archive paths, references, cycles and expanded size fail closed', () => {
  for (const name of ['../foo', '/root/a.png', 'assets/../file.png', 'assets/C:\\file.png', 'assets/CON.png',
    'assets/art/HILLS.png', 'assets/one/two/three/four/file.png', 'assets/a.svg', 'pages/hello.js']) {
    assert.throws(() => inspect(pack(d => { d[name] = png; })), issue('PATH'), name);
  }
  for (const ref of ['pages/unknown.json', '../pages/home.json', 'https://x/a', 'components/hero.json']) {
    assert.throws(() => inspect(pack(d => { d['components/hero.json'] = { $ref: ref }; })), issue('REFERENCE'));
  }
  assert.throws(() => inspect(pack(d => { d['pages/unused.json'] = {}; })), issue('REFERENCE'));
  assert.throws(() => inspect(pack(d => { d['assets/extra.png'] = png; })), issue('REFERENCE'));
  assert.throws(() => inspect(pack(d => { delete d[image]; })), issue('ASSET'));
  assert.throws(() => inspect(pack(d => { d['components/hero.json'].label.en = 'x'.repeat(270000); })), issue('SIZE'));
  assert.throws(() => inspect(pack(d => {
    for (let i = 0; i < 13; i++) {
      d['components/p' + i + '.json'] = i ? Array(2).fill({ $ref: 'components/p' + (i - 1) + '.json' }) : 0;
    }
    d['ui.json'].expansion = { $ref: 'components/p12.json' };
  })), issue('REFERENCE'));
});

// Solid 4x3 JPEG and WebP fixtures.
const jpeg = Buffer.from('/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAADAAQDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABQb/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCGAW4V/9k=', 'base64');
const webp = Buffer.from('UklGRjYAAABXRUJQVlA4ICoAAACQAQCdASoEAAMAAUAmJaACdLoAA5gA/vDXA/89M/QL7A+xn+LaR0KTwAA=', 'base64');
test('asset dimensions, signatures, media types, invalid fonts and appended payloads are checked', () => {
  for (const [name, bytes] of [['a.jpg', jpeg], ['b.webp', webp], ['c.png', png]]) {
    const asset = 'assets/' + name;
    const replace = value => pack(d => {
      delete d[image];
      d[asset] = value;
      d['components/hero.json'].asset = asset;
    });
    assert.equal(inspect(replace(bytes)).packageStats.assets, 1);
    assert.throws(() => inspect(replace(Buffer.concat([bytes, Buffer.of(0)]))), issue('ASSET'));
    assert.throws(() => inspect(replace(Buffer.from('<svg></svg>'))), issue('ASSET'));
  }
  assert.throws(() => inspect(pack((d, m, ui) => {
    ui.studio.cabinet.theme = { fontAsset: image };
  })), issue('ASSET'));
  assert.throws(() => inspect(pack((d, m, ui) => {
    ui.studio.cabinet.theme = { fontAsset: 'assets/bad.woff2' };
    d['assets/bad.woff2'] = Buffer.from('wOF2');
  })), issue('ASSET'));
  assert.throws(() => inspect(pack(d => d[image].writeUInt32BE(4097, 16))), issue('ASSET'));
});

test('individually bounded image headers cannot exceed the combined pixel budget', () => {
  const large = Buffer.from(webp);
  large.writeUInt16LE(4096, 26);
  large.writeUInt16LE(4096, 28);
  const bytes = pack((d, m, ui) => {
    ui.studio.cabinet.theme = { backgroundAsset: 'assets/a.webp' };
    d['pages/home.json'].items[1].iconAsset = 'assets/b.webp';
    d['assets/a.webp'] = large;
    d['assets/b.webp'] = large;
  });
  assert.throws(() => inspect(bytes), e => issue('ASSET')(e) && e.issue.path === 'assets/b.webp');
});

test('trail-game packages both hosts and runs the same bounded game, replay and reset', () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'trail-'));
  const root = join(tmp.path, 'game');
  cli('create', root, 'trail-game');
  const { ui } = inspect(build(root));
  assert.deepEqual(ui.studio.cabinet, ui.studio.admin);
  const app = ui.studio.cabinet;
  assert.equal(app.pages.length, 4);
  let state = { sequence: 0, values: app.initial };
  for (const [page, item] of [[0, 4], [1, 5], [2, 4]]) {
    state = applyEvent(app, state, { sequence: state.sequence, page, item }, {}, () => 0.9);
  }
  assert.deepEqual(state.values, [5]);
  assert.deepEqual(applyEvent(app, state, { sequence: 3, page: 0, item: 4 }, {}).values, [1]);
  assert.deepEqual(applyEvent(app, state, { sequence: 3, page: 3, item: 4 }, {}), { sequence: 4, values: [0] });
});

test('entry-theme requests only the shared public entry slot and contains one local banner', () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'entry-'));
  const root = join(tmp.path, 'entry');
  cli('create', root, 'entry-theme');
  const bytes = build(root);
  const { manifest, ui } = inspect(bytes);
  assert.deepEqual(manifest.permissions, ['ui.cabinet.auth']);
  assert.equal(manifest.kind, 'theme');
  assert.equal(ui.skin.bannerAsset, image);
  assert.equal(parsePackage33(bytes).assets.length, 1);
});
