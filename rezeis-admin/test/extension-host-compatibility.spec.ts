import 'reflect-metadata';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { ConfigService } from '@nestjs/config';
import { CompatibleExtensionRegistry } from '../src/modules/extensions/extensions.module';
import { ExtensionRegistryService } from '../src/modules/extensions/extension-registry.service';

it('quarantines unsupported grants on downgrade without changing storage or hiding ordinary rows', async () => {
  const ordinary = { id: 'local', extensionId:'org.example.local', grants: ['ui.admin.dashboard'] };
  const unknown = { id: 'newer', extensionId:'org.example.future', grants: ['ui.admin.dashboard', 'host.example.foreign'] };
  const rows = [unknown, ordinary];
  const service = new CompatibleExtensionRegistry({
    extensionInstallation: { findMany: async () => rows },
    extensionPackage: { findMany: async () => [] },
  } as never, new ConfigService(), { surfaceStatus: async () => ({ state: 'quiet' }) } as never, { available: () => false } as never);
  assert.deepEqual((await service.list()).map(row => row.id), ['local']);
  assert.deepEqual(unknown.grants, ['ui.admin.dashboard', 'host.example.foreign']);
  assert.deepEqual(Reflect.getMetadata('design:paramtypes', CompatibleExtensionRegistry).slice(0,3),
    Reflect.getMetadata('design:paramtypes', ExtensionRegistryService));
});
