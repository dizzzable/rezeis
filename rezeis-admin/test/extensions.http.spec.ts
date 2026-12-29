import 'reflect-metadata';

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';

import { ExecutionContext, INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { UserRole } from '@prisma/client';
import request from 'supertest';

import { AdminSafeExceptionFilter } from '../src/common/filters/admin-safe-exception.filter';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { AdminJwtAuthGuard } from '../src/modules/auth/guards/admin-jwt-auth.guard';
import { AdminExtensionsController, ExtensionPreviewGuard } from '../src/modules/extensions/admin-extensions.controller';
import { verifyProgram, runCompute } from '../src/modules/extensions/extension-compute';
import { inspectPackage, MAX_RZX_BYTES } from '../src/modules/extensions/extension-package';
import { ExtensionRegistryService } from '../src/modules/extensions/extension-registry.service';
import { RbacService } from '../src/modules/rbac/services/rbac.service';
import { ReiwaPeerRegistry } from '../src/modules/reiwa-peers/reiwa-peer-registry.service';
import { noticeArchive, runtimeArchive } from './helpers/extension-fixture';
import { bundleArchive } from './helpers/extension-bundle-fixture';
import { defaultWasm } from '../src/modules/extensions/extension-storage';
import { limits33 } from '../src/modules/extensions/package33';

it('rejects ambiguous targets, executable fields, mixed package types and invalid flow edges', () => {
  const id = 'org.example.runtime';
  const { hotfix } = inspectPackage(runtimeArchive('search-fix', id)).ui;
  const { flow } = inspectPackage(runtimeArchive('signal-station', id)).ui;
  assert.ok(hotfix?.target === 'users.search' && flow);
  for (const change of [{ panelVersion: '*' }, { target: 'other' }, { script: 'custom' }, { rules: [] },
    { rules: [hotfix.rules[0], hotfix.rules[0]] }, { rules: [{ ...hotfix.rules[0], prefix: '' }] }]) {
    assert.throws(() => inspectPackage(runtimeArchive('search-fix', id, { ui: { hotfix: { ...hotfix, ...change } } })));
  }
  for (const change of [{ ui: { flow } }, { ui: { slots: ['admin.dashboard'] } },
    { manifest: { permissions: [] } }, { manifest: { type: 'declarative' } }]) {
    assert.throws(() => inspectPackage(runtimeArchive('search-fix', id, change)));
  }
  for (const next of [0, 2, 5]) {
    const bad = structuredClone(flow);
    bad[0].choices[0].next = next;
    assert.throws(() => inspectPackage(runtimeArchive('signal-station', id, { ui: { flow: bad } })));
  }
});

it('accepts only unique built-in actions with matching profile permissions', () => {
  const grant = ['ui.cabinet.profile', 'open.plans'];
  const inspect = (actions: unknown, permissions = grant, slots = ['cabinet.profile']) =>
    inspectPackage(noticeArchive(undefined, undefined, slots, permissions, undefined, undefined, undefined, actions));
  assert.deepEqual(inspect(['plans']).ui.actions, ['plans']);
  for (const actions of [undefined, [], ['plans', 'plans'], ['exchange'], ['quests'], ['https://example.org'],
    ['/plans'], [{ type: 'plans', label: 'custom' }], ['plans', 'exchange', 'quests', 'plans']]) {
    assert.throws(() => inspect(actions), /Invalid extension/);
  }
  assert.throws(() => inspect(['plans'], ['ui.cabinet.profile']), /Invalid extension/);
  assert.throws(() => inspect(['plans'], ['ui.admin.dashboard', 'open.plans'], ['admin.dashboard']), /Invalid extension/);
  assert.throws(() => inspect(['plans'], [...grant, 'ui.admin.dashboard'], ['admin.dashboard', 'cabinet.profile']),
    /Invalid extension/);
});

it('pairs the points display grant with one profile-only goal and no other data bindings', () => {
  const below = { en: 'Keep going', ru: 'Продолжайте' };
  const goal = { target: 100, below, reached: below };
  const grants = ['ui.cabinet.profile', 'display.self.points'];
  const inspect = (data?: unknown, permissions = grants, slots = ['cabinet.profile']) =>
    inspectPackage(noticeArchive(undefined, undefined, slots, permissions, undefined, undefined, data));
  assert.deepEqual(inspect(goal).ui.pointsGoal, goal);
  for (const bad of [undefined, { ...goal, target: 0 }, { ...goal, target: 1.5 },
    { ...goal, target: 1_000_001 }, { ...goal, accountId: 'other' }, { ...goal, reached: { ru: 'Да' } }]) {
    assert.throws(() => inspect(bad), /Invalid extension/);
  }
  assert.throws(() => inspect(goal, grants.slice(0, 1)), /Invalid extension/);
  assert.throws(() => inspect(goal, ['ui.admin.dashboard', grants[1]], ['admin.dashboard']), /Invalid extension/);
});

it('accepts localized display blocks only within the package limits', () => {
  const title = { ru: 'Цель', en: 'Goal' };
  const progress = { type: 'progress', label: title, percent: 0 };
  const inspect = (blocks: unknown) => inspectPackage(noticeArchive(undefined, undefined, undefined, undefined, blocks));
  const valid = [progress, { type: 'list', items: [title] },
    { type: 'metric', label: title, value: title }, { type: 'details', label: title, body: title }];
  assert.deepEqual(inspect(valid).ui.blocks, valid);
  for (const bad of [[], [...valid, progress], [{ ...progress, percent: 101 }], [{ ...progress, percent: 0.3 }],
    [{ ...progress, label: { en: 'Goal' } }], [{ ...progress, url: 'external' }], [{ type: 'script' }]]) {
    assert.throws(() => inspect(bad), /Invalid extension/);
  }
});

it('accepts a bounded page with a static PNG and excludes arbitrary actions and links', () => {
  const { page } = JSON.parse(readFileSync(join(__dirname, '../../extension-kit/examples/summit-club/ui.json'), 'utf8'));
  const inspect = (data: unknown) =>
    inspectPackage(noticeArchive(undefined, undefined, undefined, undefined, undefined, data));
  assert.deepEqual(inspect(page).ui.page, page);
  for (const change of [
    { href: 'outside' }, { action: 'submit' }, { code: 'two lines\nhere' }, { code: 'x'.repeat(49) },
    { title: { en: 'Only English' } }, { blocks: [{ type: 'page' }] },
    { image: { ...page.image, png: 'data:image/svg+xml,test' } },
    { image: { ...page.image, png: page.image.png.slice(0, -4) } },
    { image: { ...page.image, png: page.image.png.slice(0, 68) + 'AAAA' + page.image.png.slice(72) } },
  ]) assert.throws(() => inspect({ ...page, ...change }), /Invalid extension/);
});

describe('extension preview HTTP contract', () => {
  let app: INestApplication;
  const flags = { REZEIS_CRYPT_KEY: 'test-only-key', REZEIS_EXTENSIONS_PREVIEW: false };
  const config = new ConfigService(flags);
  const actor = { id: 'dev', role: UserRole.DEV as UserRole, isActive: true, tokenVersion: 0 };
  const path = '/admin/extensions/inspect';
  let permission = true;

  before(async () => {
    const module = await Test.createTestingModule({
      controllers: [AdminExtensionsController],
      providers: [
        ExtensionRegistryService, ExtensionPreviewGuard,
        { provide: ReiwaPeerRegistry, useValue: { surfaceStatus: async () => ({ state: 'quiet' }) } },
        { provide: ConfigService, useValue: config },
        { provide: PrismaService, useValue: {
          extensionInstallation: { findUnique: async () => null, findMany: async () => [] },
          extensionPackageLimits: { findUniqueOrThrow: async () => ({ ...limits33, revision: 1 }) },
        } },
        { provide: RbacService, useValue: { hasPermission: async () => permission } },
      ],
    }).overrideGuard(AdminJwtAuthGuard).useValue({
      canActivate(ctx: ExecutionContext) {
        ctx.switchToHttp().getRequest().user = actor;
        return true;
      },
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
    app.useGlobalFilters(new AdminSafeExceptionFilter());
    await app.init();
  });
  after(async () => { await app?.close(); });
  beforeEach(() => {
    flags.REZEIS_EXTENSIONS_PREVIEW = true;
    actor.role = UserRole.DEV;
    permission = true;
  });

  it('checks the flag, owner and RBAC before processing any file', async () => {
    const post = () => request(app.getHttpServer()).post(path);
    flags.REZEIS_EXTENSIONS_PREVIEW = false;
    await post().expect(404);
    await request(app.getHttpServer()).get('/admin/extensions/diagnostics').expect(404);
    flags.REZEIS_EXTENSIONS_PREVIEW = true;
    actor.role = UserRole.ADMIN;
    await post().expect(403);
    actor.role = UserRole.DEV;
    permission = false;
    await post().expect(403);
    await request(app.getHttpServer()).get('/admin/extensions/diagnostics').expect(403);
    await request(app.getHttpServer()).get('/admin/extensions/limits').expect(403);
    await request(app.getHttpServer()).post('/admin/extensions/limits').send({}).expect(403);
  });

  it('accepts a multi-part SDK 3.3 archive with a small response and rejects excess operator limits', async () => {
    const { body: limits } = await request(app.getHttpServer()).get('/admin/extensions/limits').expect(200);
    assert.deepEqual(limits, { limits: limits33, maximum: limits33, revision: 1, wasm: defaultWasm });
    await request(app.getHttpServer()).post('/admin/extensions/limits')
      .send({ revision: 1, limits: { ...limits33, game: limits33.game + 1 } }).expect(422);
    const bytes = bundleArchive('org.test.bundle');
    const { body, text } = await request(app.getHttpServer()).post(path).attach('file', bytes, 'bundle.rzx').expect(200);
    assert.equal(body.packageStats.bytes, bytes.length);
    assert.ok(!('index' in body) && text.length < 4096);
    assert.deepEqual(body.unsupported, ['cabinet.tabs']);
  });

  it('returns the real kit digest, but does not report support for a missing Reiwa renderer', async () => {
    const bytes = noticeArchive(undefined, undefined, ['admin.dashboard', 'cabinet.profile']);
    const { body } = await request(app.getHttpServer()).post(path).attach('file', bytes, 'notice.rzx').expect(200);
    assert.equal(body.sha256, '78eb7eacf56c862644453b8081fe41d70f4a119d425304b0259ecdff7aa72280');
    assert.equal(body.publisherVerified, false);
    assert.deepEqual(body.unsupported, ['cabinet.profile']);
    assert.equal(body.operation, 'install');
    assert.equal(body.archive, undefined);
  });

  it('limits multipart size, rejects altered archives and exposes only safe issue paths', async () => {
    const post = (bytes: Buffer) => request(app.getHttpServer()).post(path).attach('file', bytes, 'notice.rzx');
    await post(Buffer.alloc(MAX_RZX_BYTES + 1)).expect(413);
    await post(Buffer.from('not a package')).expect(422);
    await post(Buffer.concat([noticeArchive(), Buffer.of(1)])).expect(422);
    const bad = noticeArchive(undefined, undefined, ['cabinet.profile'], ['ui.admin.dashboard']);
    const { body } = await post(bad).expect(422);
    assert.equal(body.code, 'EXTENSION_INVALID');
    assert.deepEqual(body.issues, [{ path: 'manifest.json/permissions', message: 'GRANTS' }]);
    assert.ok(!JSON.stringify(body).includes('org.example'));
  });
});

it('validates field bindings, alternative graphs and the exact grant for each fix', () => {
  const id = 'org.example.fields';
  const label = { ru: 'Тест', en: 'Test' };
  const csv = inspectPackage(runtimeArchive('csv-header', id));
  assert.equal(csv.ui.hotfix?.target, 'users.csv');
  assert.throws(() => inspectPackage(runtimeArchive('csv-header', id, { manifest: { permissions: ['fix.users.search'] } })));
  assert.throws(() => inspectPackage(runtimeArchive('csv-header', id, { ui: { fields: { title: label } } })));
  const pkg = inspectPackage(runtimeArchive('station-modes', id));
  const scenario = pkg.ui.fields!.scenario!;
  for (const fields of [{ pageCode: label }, { goal: label }, { arbitrary: label }, {},
    { scenario: { ...scenario, options: [...scenario.options, ...scenario.options] } },
    { scenario: { ...scenario, options: [{ id: 'broken', label, flow: [] }] } }]) {
    assert.throws(() => inspectPackage(runtimeArchive('station-modes', id, { ui: { fields } })));
  }
});

it('runs only the compute ABI with bounded numeric inputs and matching SDK helper', async () => {
  const worker = 'compute-worker.cjs';
  assert.deepEqual(readFileSync(join(__dirname, '../src/modules/extensions', worker)),
    readFileSync(join(__dirname, '../../extension-kit/src', worker)));
  const pkg = inspectPackage(runtimeArchive('data-planner', 'org.example.form'));
  const program = pkg.ui.compute!;
  assert.ok('wasm' in program);
  await verifyProgram(program.wasm);
  await assert.rejects(verifyProgram('A'.repeat(80)));
  assert.equal(await runCompute(program, [60, 2], [750, 50]), null);
  assert.equal(await runCompute(program, [60, 30, 2], [0, 50]), null);
  assert.deepEqual(await runCompute(program, [60, 30, 2], [750, 50]), [45, 0]);
  assert.throws(() => inspectPackage(runtimeArchive('data-planner', 'org.example.form', {
    ui: { compute: { ...program, parameters: [...program.parameters, ...program.parameters] } },
  })));
  assert.throws(() => inspectPackage(runtimeArchive('partner-links', 'org.example.fix', {
    ui: { hotfix: { target: 'partners.search', panelVersion: '0.9.7.86',
      rules: [{ prefix: '#', field: 'id', stripTrailingSlash: false }] } },
  })));
});

it('requires explicit entry grants and separates layouts, generic notices and executable modules', () => {
  const id = 'org.example.form';
  const { auth } = inspectPackage(runtimeArchive('entry-layout', id)).ui;
  assert.ok(auth);
  for (const change of [{ auth: undefined }, { auth: { ...auth, url: 'custom' } },
    { auth: { ...auth, order: ['GOOGLE', 'GOOGLE'] } }, { auth: { ...auth, layout: 'form-first' } },
    { placement: { position: 'before', order: 0 } }]) {
    assert.throws(() => inspectPackage(runtimeArchive('entry-layout', id, { ui: change })));
  }
  assert.throws(() => inspectPackage(noticeArchive(id, '1.0.0', ['cabinet.login'])));
  assert.throws(() => inspectPackage(noticeArchive(id, '1.0.0', ['admin.users'], ['ui.cabinet.profile'])));
  assert.throws(() => inspectPackage(runtimeArchive('data-planner', id, {
    ui: { slots: ['admin.users'] }, manifest: { permissions: ['ui.admin.users', 'run.module.compute'] },
  })));
});

it('recognizes SDK 2, keeps auth cosmetic and rejects undeclared commands or host data', () => {
  const id = 'org.example.studio';
  for (const name of ['studio-home', 'studio-club', 'studio-entry', 'studio-calculator'] as const) {
    const { manifest, ui } = inspectPackage(runtimeArchive(name, id));
    assert.equal(manifest.apiVersion, '2.0');
    assert.throws(() => inspectPackage(runtimeArchive(name, id, { manifest: { apiVersion: '1-preview.1' } })));
    assert.throws(() => inspectPackage(runtimeArchive(name, id, { manifest: { permissions: manifest.permissions.slice(1) } })));
    if (ui.skin) {
      assert.throws(() => inspectPackage(runtimeArchive(name, id, { ui: { skin: { ...ui.skin, duration: 501 } } })));
    } else {
      const cabinet = ui.studio!.cabinet!;
      const extra = { ...cabinet, theme: { ...cabinet.theme, script: 'unsupported' } };
      assert.throws(() => inspectPackage(runtimeArchive(name, id, { ui: { studio: { ...ui.studio, cabinet: extra } } })));
    }
  }
});
