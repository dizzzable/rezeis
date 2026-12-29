import 'reflect-metadata';

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { it } from 'node:test';
import { ConfigService } from '@nestjs/config';

import { inspectPackage } from '../src/modules/extensions/extension-package';
import { ExtensionRegistryService } from '../src/modules/extensions/extension-registry.service';
import { ReiwaPeerRegistry } from '../src/modules/reiwa-peers/reiwa-peer-registry.service';
import { runtimeArchive } from './helpers/extension-fixture';
import { memoryRawCache } from './helpers/memory-raw-cache';

const headers = {
  'x-reiwa-client': 'surface=api; version=0.9.7.72; instance=reiwa',
  'x-reiwa-capabilities': 'web.extension-placements',
};

async function entryRegistry() {
  const archive = runtimeArchive('entry-layout', 'org.example.entry');
  const { manifest, sha256, ui } = inspectPackage(archive);
  const row = {
    id: randomUUID(), extensionId: manifest.id, publisher: manifest.publisher,
    currentVersion: manifest.version, settings: ui.defaults, generation: 2,
    enabled: true, removed: false, grants: manifest.permissions,
  };
  const cache = memoryRawCache();
  const peers = new ReiwaPeerRegistry(cache.store);
  await peers.observePoll('api', headers);
  let reads = 0;
  const db = {
    extensionInstallation: {
      findMany: async ({ where }: { where: { enabled: boolean; removed: boolean;
        grants: { has?: string; hasSome?: string[] } } }) => {
        const { has, hasSome } = where.grants;
        const match = row.grants.some(grant => has === grant || hasSome?.includes(grant));
        return match && row.enabled === where.enabled && row.removed === where.removed ? [structuredClone(row)] : [];
      },
    },
    extensionPackage: {
      findMany: async () => {
        controls.onArchiveRead(++reads);
        return [{ installationId: row.id, version: manifest.version, archive, sha256 }];
      },
    },
  };
  const registry = new ExtensionRegistryService(db as never, new ConfigService({ REZEIS_EXTENSIONS_PREVIEW: true }), peers);
  const controls = {
    row, cache, peers, registry,
    onArchiveRead: (_read: number): void => { /* default: no concurrent edit */ },
  };
  return controls;
}

it('drops an entry layout revoked while the archive was loading and recovers on the same instance', async () => {
  const control = await entryRegistry();
  const { row, registry } = control;
  const load = () => registry.placement('cabinet.login', headers);
  control.onArchiveRead = read => {
    if (read === 1) Object.assign(row, { enabled: false, grants: [], generation: 3 });
  };
  assert.deepEqual(await load(), []);
  Object.assign(row, { enabled: true, grants: ['ui.cabinet.auth'], generation: 4 });
  assert.equal((await load())[0]?.id, row.id);
  assert.deepEqual(await registry.placement('cabinet.auth', headers), []);
});

it('rechecks the peer declaration and recovers after a temporary cache outage without restarting', async () => {
  const { registry, row, peers, cache } = await entryRegistry();
  const load = () => registry.placement('cabinet.login', headers);
  assert.equal((await load())[0]?.id, row.id);
  await peers.observePoll('api', { ...headers, 'x-reiwa-capabilities': '' });
  assert.deepEqual(await load(), []);
  await peers.observePoll('api', headers);
  assert.equal((await load())[0]?.id, row.id);
  cache.down();
  assert.deepEqual(await load(), []);
  cache.down(false);
  assert.equal((await load())[0]?.id, row.id);
});

it('renders the new settings when the same entry is disabled, configured and reactivated during a read', async () => {
  const control = await entryRegistry();
  const { row, registry } = control;
  control.onArchiveRead = read => {
    if (read === 1) {
      row.generation += 3;
      row.settings = { ...row.settings, auth: { layout: 'form-first', buttons: 'icons', collapse: false, order: [] } };
    }
  };
  assert.equal((await registry.placement('cabinet.register', headers))[0]?.auth?.buttons, 'icons');
});

it('retries at most once and never delivers a continuously changing entry generation', async () => {
  const control = await entryRegistry();
  const { row, registry } = control;
  control.onArchiveRead = read => {
    assert.ok(read <= 2);
    row.generation++;
  };
  assert.deepEqual(await registry.placement('cabinet.login', headers), []);
  assert.equal(row.generation, 4);
});
