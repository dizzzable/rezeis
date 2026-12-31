import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { it } from 'node:test';
import { randomUUID } from 'node:crypto';
import { zipSync } from 'fflate';
import { ConfigService } from '@nestjs/config';
import { conflicts } from '../src/modules/extensions/extension-operations';
import { inspectPackage, registryBytes } from '../src/modules/extensions/extension-package';
import { ExtensionRegistryService } from '../src/modules/extensions/extension-registry.service';
import { CabinetView } from '../src/modules/reiwa-peers/cabinet-capabilities';
import { businessGrants35, type Business35 } from '../src/modules/extensions/business35';

const label = { ru: 'Волна', en: 'Wave' };
const business: Business35 = {
  schema: 1, leaderboard: false, events: [], readUser: false, readSubscription: false, rewards: [],
  moves: [{ label, cost: 0 }], runtime: {
    placements: ['profile', 'home', 'subscriptions'], width: 480, height: 320, rooms: 0, inventory: 3, inputs: [],
    html: '', css: '', audio: false, surface: '2d', js: '/* never send in a public slot */',
  },
};
const grants = ['ui.cabinet.profile', 'run.module.compute', ...businessGrants35(business)];
const manifest = { apiVersion: '4.0', manifestVersion: 1, type: 'module', kind: 'game', name: label,
  id: 'org.test.wave', publisher: 'test', version: '1.0.0', permissions: grants };
const defaults = { tone: 'info', message: label };
const ui = { slots: ['cabinet.profile'], business, defaults, component: 'compute',
  compute: { modules: ['modules/main.wasm'], action: label, inputs: [{ label, min: 1, max: 1, initial: 1 }],
    outputs: Array.from({ length: 4 }, () => ({ label })), parameters: [] } };
const json = (value: unknown) => Buffer.from(JSON.stringify(value));
function pack(change: object = {}, content: unknown = ui, module = true) {
  return Buffer.from(zipSync({
    'manifest.json': json({ ...manifest, ...change }), 'ui.json': json(content),
    ...(module && { 'modules/main.wasm': Buffer.from('0061736d01000000010e0160097f7f7f7f7f7f7f7f7f017f03020100070b0107636f6d7075746500000a0601040041000b', 'hex') }),
  }, { level: 0, mtime: new Date(2000, 0, 1) }));
}
it('validates the runtime as a strict function body without executing it or echoing its source', () => {
  const inspect = (js: string) => inspectPackage(pack({}, { ...ui, business: { ...business, runtime: { ...business.runtime, js } } }));
  assert.doesNotThrow(() => inspect('throw Error("must never run");'));
  assert.doesNotThrow(() => inspect('return sdk;'));
  for (const bad of ['const secretValue =;', 'with ({}) {}', '}); (()=>{']) {
    assert.throws(() => inspect(bad), (error: Error) => {
      assert.match(JSON.stringify(error), /SYNTAX/);
      assert.doesNotMatch(JSON.stringify(error), /secretValue/);
      return true;
    });
  }
});
it('pins the SDK 4.0 runtime to the exact manifest, kind and permissions', () => {
  assert.equal(inspectPackage(pack()).ui.business?.runtime?.width, 480);
  for (const permission of grants) {
    assert.throws(() => inspectPackage(pack({ permissions: grants.filter(v => v !== permission) })));
  }
  for (const change of [{ apiVersion: '3.7' }, { apiVersion: '3.5' }, { permissions: [...grants, 'game.rooms'] },
    { type: 'declarative', kind: 'page' }, { kind: 'module' }]) {
    assert.throws(() => inspectPackage(pack(change)));
  }
  assert.throws(() => inspectPackage(pack({}, { ...ui, business: { ...business, runtime: undefined } })));
})
it('renders dual-surface portals using host controls only, with exact layout permissions', () => {
  const permissions = ['ui.admin.dashboard', 'ui.cabinet.dashboard', 'run.studio', 'layout.admin.home', 'layout.cabinet.home'];
  const page = { type: 'declarative', kind: 'page', permissions };
  const app = { initial: [], replaceActions: true, pages: [{ title: label, items: [{ type: 'text', label }] }] };
  const portal = { slots: ['admin.dashboard', 'cabinet.dashboard'], defaults, component: 'notice',
    studio: { admin: app, cabinet: app } };
  const checked = inspectPackage(pack(page, portal, false));
  assert.equal(checked.ui.studio?.admin?.replaceActions, true);
  assert.throws(() => inspectPackage(pack(page, portal, true)));
  assert.throws(() => inspectPackage(pack({ ...page, permissions: permissions.slice(0, -1) }, portal, false)));
  assert.throws(() => inspectPackage(pack(page, { ...portal, business }, false)));
  assert.throws(() => inspectPackage(pack(page, { ...portal, studio: undefined }, false)));
});

it('shares the four-card budget with regular placements in either installation order', () => {
  const active = (grant: string) => Array.from({ length: 4 }, () => ({ id: randomUUID(), extensionId: 'org.test.demo', grants: [grant] }));
  for (const [a, b] of [['runtime.home', 'ui.cabinet.dashboard'], ['runtime.subscriptions', 'ui.cabinet.subscription']]) {
    assert.equal(conflicts([a], active(b))[0].limit, 4);
    assert.equal(conflicts([b], active(a))[0].used, 4);
    assert.deepEqual(conflicts([a], active(b).slice(1)), []);
  }
})
it('only projects a launch hint for compatible peers, withdrawing on grant loss or disable', async () => {
  const key = randomUUID();
  const bytes = pack();
  const pkg = inspectPackage(bytes);
  const row = { enabled: true, id: randomUUID(), generation: 1, grants, currentVersion: manifest.version,
    settings: defaults, extensionId: manifest.id, publisher: manifest.publisher };
  const db = {
    extensionInstallation: { findMany: async ({ where }: { where: { grants: { hasSome: string[] } } }) =>
      row.enabled && row.grants.some(g => where.grants.hasSome.includes(g)) ? [row] : [] },
    extensionPackage: { findMany: async () => [{ installationId: row.id, version: manifest.version,
      archive: registryBytes(pkg, bytes, key), sha256: pkg.sha256 }] },
  };
  const peers = { surfaceStatus: async () => ({ state: 'live', view: CabinetView.all() }) };
  const registry = new ExtensionRegistryService(db as never, new ConfigService({
    REZEIS_EXTENSIONS_PREVIEW: true, REZEIS_CRYPT_KEY: key,
  }), peers as never);
  const legacy = 'web.extension-placements,web.extension-cards,web.extension-compute,web.extension-packages-v33,web.extension-business-v35,web.extension-canvas-v1';
  const load = (name = 'dashboard', features = legacy + ',web.extension-runtime-v40') =>
    registry.placement('cabinet.' + name, { 'x-reiwa-client': 'surface=api; version=0.9.7.77; instance=test', 'x-reiwa-capabilities': features });
  assert.deepEqual(await load('dashboard', legacy), []);
  for (const [name, runtime] of [['dashboard', 'home'], ['subscription', 'subscriptions']]) {
    assert.deepEqual(await load(name), [{ id: row.id, title: label, ...defaults, revision: 1, runtime,
      placement: { position: 'after', order: 90 }, component: 'notice' }]);
  }
  assert.deepEqual(await load('login'), []);
  row.grants = grants.filter(g => g !== 'game.inventory');
  assert.deepEqual(await load(), []);
  row.grants = grants;
  row.enabled = false;
  assert.deepEqual(await load(), []);
});
