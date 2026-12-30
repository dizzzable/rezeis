import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempDisposableSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { unzipSync, zipSync } from 'fflate';
import { compileBinary } from '../src/compute.mjs';
import { build, inspect } from '../src/contract.mjs';
import { MAX_MODULE34, MAX_MODULES34, parsePackage33 } from '../src/package33.ts';
import { Preview } from '../src/preview.mjs';

const example = fileURLToPath(new URL('../examples/compute-chain/', import.meta.url));
const initial = build(example);
const policy = { grants: inspect(initial).manifest.permissions, supported: ['admin.dashboard', 'cabinet.profile'] };
const issue = code => e => e.issue?.code === code;
const weeks = 'modules/weeks.wasm';
const bonus = 'modules/bonus.wasm';

function pack(change) {
  const entries = unzipSync(initial);
  const manifest = JSON.parse(Buffer.from(entries['manifest.json']));
  const ui = JSON.parse(Buffer.from(entries['ui.json']));
  change(entries, manifest, ui);
  const sorted = { 'manifest.json': Buffer.from(JSON.stringify(manifest)), 'ui.json': Buffer.from(JSON.stringify(ui)) };
  for (const path of Object.keys(entries).sort()) if (path.includes('/')) sorted[path] = entries[path];
  return Buffer.from(zipSync(sorted, { level: 0, mtime: new Date(2000, 0, 1) }));
}

function cli(...args) {
  const child = spawnSync(process.execPath, ['src/cli.mjs', ...args], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), encoding: 'utf8', timeout: 20000,
  });
  assert.equal(child.stderr, '');
  assert.equal(child.status, 0, child.stdout);
  return JSON.parse(child.stdout);
}

test('3.4 CLI creates a reproducible chain, inspects public metadata and runs in declared order', () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'rzx34-'));
  const root = join(dir.path, 'chain');
  cli('create', root, 'compute-chain');
  const { file, sha256 } = cli('build', root);
  assert.deepEqual(readFileSync(file), initial);
  assert.equal(cli('validate', file).sha256, sha256);
  const details = cli('inspect', file);
  assert.equal(details.packageStats.assets, 0);
  assert.equal(details.packageStats.files, 4);
  assert.equal(details.packageStats.memoryPages, 4);
  const parsed = parsePackage33(initial);
  assert.deepEqual(parsed.modules.map(m => m.path), [weeks, bonus]);
  assert.deepEqual(details.packageStats.modules, parsed.modules.map(m => ({ path: m.path, bytes: m.bytes.length })));
  for (const m of parsed.modules) assert.ok(initial.subarray(m.offset, m.offset + m.bytes.length).equals(m.bytes));
  assert.deepEqual(cli('simulate', file, '5').simulation, { results: [37] });
  const cards = cli('preview', file).simulation;
  assert.deepEqual(cards.ru.map(c => c.slot), policy.supported);
  assert.doesNotMatch(JSON.stringify(cards), /wasm|binaries/);
  assert.doesNotMatch(JSON.stringify(inspect(initial)), /AGFzbQ|binaries/);
});

test('3.4 WAT and precompiled wasm reproduce the same binary and reject duplicate or unused files', () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'chain-'));
  cpSync(example, dir.path, { recursive: true });
  writeFileSync(join(dir.path, weeks), unzipSync(initial)[weeks]);
  assert.throws(() => build(dir.path), issue('PATH'));
  unlinkSync(join(dir.path, 'modules/weeks.wat'));
  assert.deepEqual(build(dir.path), initial);
  writeFileSync(join(dir.path, 'modules/unused.wasm'), unzipSync(initial)[weeks]);
  assert.throws(() => build(dir.path), issue('REFERENCE'));
  writeFileSync(join(dir.path, 'modules/local.js'), '');
  assert.throws(() => build(dir.path), issue('PATH'));
});

test('3.4 chain respects exact roles, controls, version transitions and disabled state', () => {
  const demo = new Preview(initial);
  assert.equal(demo.simulate([5], policy), null);
  assert.throws(() => demo.enable({ ...policy, grants: policy.grants.slice(0, 2) }), issue('DENIED'));
  for (const grants of [policy.grants.join(','), [...policy.grants, 'run.studio'], [...policy.grants, policy.grants[0]]]) {
    assert.throws(() => demo.enable({ ...policy, grants }), issue('DENIED'));
  }
  assert.throws(() => demo.enable({ ...policy, supported: policy.supported.join(',') }), issue('UNSUPPORTED'));
  demo.configure({ ...inspect(initial).ui.defaults, parameters: [{ key: 'bonus-days', value: 3 }] });
  demo.enable(policy);
  assert.equal(demo.simulate([0], policy), null);
  assert.deepEqual(demo.simulate([5], policy), { results: [38] });
  const reversed = pack((_, manifest, ui) => {
    manifest.version = '1.0.1';
    ui.compute.modules.reverse();
  });
  assert.throws(() => demo.update(reversed, policy), issue('DISABLE'));
  demo.disable();
  demo.update(reversed, policy);
  demo.enable(policy);
  assert.deepEqual(demo.simulate([5], policy), { results: [56] });
  demo.disable();
  demo.rollback(policy);
  demo.enable(policy);
  assert.deepEqual(demo.simulate([5], policy), { results: [38] });
});

test('3.4 accepts up to sixteen stages and rejects extra files or references and legacy path confusion', () => {
  const chain = n => pack((files, _, ui) => {
    for (let i = 2; i < n; i++) {
      const path = 'modules/step' + i + '.wasm';
      ui.compute.modules.push(path);
      files[path] = files[bonus];
    }
  });
  const demo = new Preview(chain(MAX_MODULES34));
  demo.enable(policy);
  assert.deepEqual(demo.simulate([5], policy), { results: [65] });
  assert.throws(() => inspect(chain(MAX_MODULES34 + 1)), issue('SIZE'));
  for (const refs of [[], [bonus], [weeks, weeks], [bonus, 'modules/Weeks.wasm'], [bonus, '../weeks.wasm']]) {
    assert.throws(() => inspect(pack((_, m, ui) => ui.compute.modules = refs)), issue('REFERENCE'));
  }
  assert.throws(() => inspect(pack((d, m) => m.apiVersion = '3.3')), issue('PATH'));
  assert.throws(() => inspect(pack((d, m) => m.kind = 'game')), issue('KIND'));
  assert.throws(() => inspect(pack((d, m) => m.type = 'declarative')), issue('KIND'));
  assert.throws(() => inspect(pack((d, m) => m.permissions.pop())), issue('GRANTS'));
  assert.throws(() => inspect(pack((d, m, ui) => ui.compute.wasm = 'x')), issue('REFERENCE'));
  assert.throws(() => inspect(pack(d => d['modules/aux.wasm'] = d[weeks])), issue('PATH'));
  assert.throws(() => inspect(pack(d => d['modules/AUX.wasm'] = d[weeks])), issue('PATH'));
});

test('3.4 validates all binary stages in the restricted worker and enforces combined memory', () => {
  const fn = '(func (export "compute") (param i32 i32 i32 i32 i32 i32 i32 i32 i32) (result i32) local.get 1)';
  const program = section => compileBinary('(module ' + section + ' ' + fn + ')', 'test.wat');
  for (const section of ['(import "env" "fn" (func))', '(memory (export "memory") 1)',
    '(func (export "memory"))', '(func $f) (start $f)']) {
    assert.throws(() => inspect(pack(files => files[bonus] = program(section))), issue('ABI'));
  }
  assert.throws(() => inspect(pack(files => files[bonus] = program('(memory (export "memory") 1 2048)'))), issue('MEMORY'));
  assert.throws(() => inspect(pack(files => files[weeks] = Buffer.from('invalid'))), issue('ABI'));
});

test('3.4 accepts exactly 10 MiB per binary with a valid custom section and rejects one byte more', () => {
  const raw = Buffer.from(unzipSync(initial)[weeks]);
  const size = MAX_MODULE34 - raw.length - 5;
  const header = Buffer.of(0, 128 | (size & 127), 128 | ((size >>> 7) & 127), 128 | ((size >>> 14) & 127), size >>> 21);
  const binary = Buffer.concat([raw, header, Buffer.alloc(size)]);
  assert.equal(binary.length, MAX_MODULE34);
  assert.equal(inspect(pack(d => d[weeks] = binary)).packageStats.modules[0].bytes, MAX_MODULE34);
  assert.throws(() => inspect(pack(d => d[weeks] = Buffer.alloc(MAX_MODULE34 + 1))), issue('SIZE'));
});
