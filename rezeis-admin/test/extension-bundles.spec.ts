import 'reflect-metadata';

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { it } from 'node:test';
import { NotFoundException, PayloadTooLargeException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { inspectPackage, readRegistered, registryBytes } from '../src/modules/extensions/extension-package';
import { ExtensionRegistryService } from '../src/modules/extensions/extension-registry.service';
import { checkLimits, inspectUpload, referencesAsset, validationMemory } from '../src/modules/extensions/extension-storage';
import { limits33 } from '../src/modules/extensions/package33';
import { CabinetView } from '../src/modules/reiwa-peers/cabinet-capabilities';
import { bundleArchive, bundleHeaders, testPng } from './helpers/extension-bundle-fixture';

const key = randomUUID();
const extensionId = 'org.test.multi';

it('does not trust an uploaded index, altered metadata, a substituted hash or a different key', () => {
  const bytes = bundleArchive(extensionId);
  const pkg = inspectUpload(bytes);
  const stored = Buffer.from(registryBytes(pkg, bytes, key));
  assert.ok(stored.length < 4096 && bytes.length > 1024 * 1024);
  assert.equal(stored.length, pkg.packageStats?.metadataBytes);
  assert.equal(pkg.packageStats?.files, 6);
  assert.equal(pkg.packageStats?.assets, 2);
  assert.deepEqual(readRegistered(stored, pkg.sha256, key), pkg);
  assert.throws(() => inspectPackage(stored));
  assert.throws(() => readRegistered(stored, pkg.sha256, 'other'));
  assert.throws(() => readRegistered(stored, 'f'.repeat(64), key));
  stored[stored.length - 4] ^= 1;
  assert.throws(() => readRegistered(stored, pkg.sha256, key));
  assert.ok(validationMemory().peakUploadBytes >= bytes.length);
  assert.ok(validationMemory().peakValidationRss > 0);
});

it('limits apply by kind, and a valid reference on the other surface is still denied', async () => {
  const pkg = inspectPackage(bundleArchive(extensionId));
  const read = (page: number) => checkLimits({
    extensionPackageLimits: { findUniqueOrThrow: async () => ({ ...limits33, page, revision: 1 }) },
  } as never, pkg);
  await read(pkg.packageStats!.bytes);
  await assert.rejects(read(pkg.packageStats!.bytes - 1), PayloadTooLargeException);
  assert.ok(referencesAsset(pkg, 'admin.tabs', 'assets/admin.png'));
  assert.ok(!referencesAsset(pkg, 'cabinet.tabs', 'assets/admin.png'));
  assert.ok(referencesAsset(pkg, 'cabinet.tabs', 'assets/user.png'));
  assert.ok(!referencesAsset(pkg, 'admin.tabs', 'assets/user.png'));
  assert.ok(!referencesAsset(pkg, 'cabinet.login', 'assets/user.png'));
});

it('withholds only stale cabinet tabs after revocation or reactivation during package reads', async () => {
  const bytes = bundleArchive(extensionId, false, '1.0.0', testPng(8));
  const pkg = inspectPackage(bytes);
  const { manifest, sha256 } = pkg;
  const row = {
    id: randomUUID(), extensionId, currentVersion: manifest.version, publisher: manifest.publisher,
    generation: 1, grants: manifest.permissions, enabled: true, removed: false, settings: null,
  };
  const saved = { installationId: row.id, version: manifest.version, sha256, archive: registryBytes(pkg, bytes, key) };
  let live: typeof row | null = row;
  let change = () => { live = row; };
  const tx = {
    extensionInstallation: { findMany: async () => live ? [{ ...live }] : [] },
    extensionPackage: { findUnique: async () => { change(); return saved; } },
    user: { findFirst: async () => ({ id: 'guest', subscriptions: [] }) },
  };
  const db = { $transaction: (fn: (db: typeof tx) => unknown) => fn(tx) };
  const registry = new ExtensionRegistryService(db as never, new ConfigService({
    REZEIS_EXTENSIONS_PREVIEW: true, REZEIS_CRYPT_KEY: key,
  }), { surfaceStatus: async () => ({ state: 'live', view: CabinetView.all() }) } as never);
  const read = () => registry.tabs(bundleHeaders, { identity: { userId: 'guest' } });
  assert.equal((await read())?.cards[0].revision, 1);
  change = () => { live = { ...row, generation: 3 }; };
  assert.deepEqual((await read())?.cards, []);
  assert.equal((await read())?.cards[0].revision, 3);
  change = () => { live = null; };
  assert.deepEqual((await read())?.cards, []);
  assert.equal(await read(), null);
});

it('checks guest generation, digest, peer capability, file integrity and final revocation', async () => {
  const image = testPng();
  const bytes = bundleArchive(extensionId, true, '1.0.0', image);
  const pkg = inspectPackage(bytes);
  const { manifest, sha256 } = pkg;
  const row = {
    id: randomUUID(), extensionId, currentVersion: manifest.version, publisher: manifest.publisher,
    generation: 1, grants: manifest.permissions, enabled: true, removed: false, settings: null,
  };
  const saved = { installationId: row.id, version: manifest.version, sha256, archive: registryBytes(pkg, bytes, key) };
  let reads = 0;
  let revoke = false;
  const db = {
    extensionInstallation: {
      findMany: async () => row.enabled ? [row] : [], findFirst: async () => row.enabled ? row : null,
    },
    extensionPackage: { findMany: async () => [saved], findUnique: async () => saved },
    extensionPackagePart: { findMany: async () => {
      reads++;
      if (revoke) row.enabled = false;
      return [0, 1].map(part => ({ part, data: bytes.subarray(part * 1048576, (part + 1) * 1048576) }));
    } },
  };
  const registry = new ExtensionRegistryService(db as never, new ConfigService({
    REZEIS_EXTENSIONS_PREVIEW: true, REZEIS_CRYPT_KEY: key,
  }), { surfaceStatus: async () => ({ state: 'live', view: CabinetView.all() }) } as never);
  const request = { slot: 'cabinet.login', path: 'assets/public.png', revision: 1, sha256 };
  const get = (change = {}) => registry.cabinetAsset(bundleHeaders, { ...request, ...change });
  const old = { ...bundleHeaders, 'x-reiwa-capabilities': 'web.extension-placements,web.extension-studio-v2' };
  assert.deepEqual(await registry.placement(request.slot, old), []);
  await assert.rejects(registry.cabinetAsset(old, request), NotFoundException);
  const [card] = await registry.placement(request.slot, bundleHeaders);
  assert.equal(card.sha256, sha256);
  assert.equal(card.revision, row.generation);
  await assert.rejects(get({ revision: 2 }), NotFoundException);
  await assert.rejects(get({ slot: 'cabinet.auth' }));
  await assert.rejects(get({ sha256: '0'.repeat(64) }), NotFoundException);
  await assert.rejects(get({ path: '../manifest.json' }), NotFoundException);
  await assert.rejects(get({ id: row.id }));
  assert.equal(reads, 0);
  assert.deepEqual(await get(), { mime: 'image/png', base64: image.toString('base64') });
  assert.equal((await get({ slot: 'cabinet.register' })).mime, 'image/png');
  bytes[1048577] ^= 1;
  await assert.rejects(get(), NotFoundException);
  bytes[1048577] ^= 1;
  revoke = true;
  await assert.rejects(get(), NotFoundException);
});
