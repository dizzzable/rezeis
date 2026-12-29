import 'reflect-metadata';

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import { ConflictException, ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { zipSync } from 'fflate';
import { UserRole } from '@prisma/client';

import { PrismaService } from '../src/common/prisma/prisma.service';
import { ExtensionRegistryService } from '../src/modules/extensions/extension-registry.service';
import { PartnersService } from '../src/modules/partners/services/partners.service';
import { CabinetView } from '../src/modules/reiwa-peers/cabinet-capabilities';
import type { ReiwaPeerRegistry } from '../src/modules/reiwa-peers/reiwa-peer-registry.service';
import { PANEL_VERSION } from '../src/modules/reiwa-peers/panel-capabilities';
import { buildUserListWhere } from '../src/modules/users/services/admin-users.service';
import { noticeArchive, runtimeArchive } from './helpers/extension-fixture';
import { bundleArchive, bundleHeaders, testPng } from './helpers/extension-bundle-fixture';

const url = process.env.TEST_DATABASE_URL;
const run = url ? describe : describe.skip;

run('extensions registry on PostgreSQL', () => {
  const prefix = `org.example.p${randomUUID()}`;
  const owner = { id: randomUUID(), tokenVersion: 0 };
  const other = { id: randomUUID(), tokenVersion: 0 };
  const grants = ['ui.admin.dashboard'];
  const settings = { tone: 'warning', message: { ru: 'Только операторам', en: 'Operators only' } };
  let db: PrismaService;
  let registry: ExtensionRegistryService;
  const flags = { REZEIS_CRYPT_KEY: randomUUID(), REZEIS_EXTENSIONS_PREVIEW: true };
  const status = { state: 'quiet', view: CabinetView.all() };

  before(async () => {
    process.env.DATABASE_URL = url;
    db = new PrismaService();
    await db.$connect();
    await db.adminUser.createMany({
      data: [owner, other].map(({ id }) => ({
        id, login: id, loginNormalized: id, passwordHash: 'unused', role: UserRole.DEV,
      })),
    });
    registry = new ExtensionRegistryService(db, new ConfigService(flags),
      { surfaceStatus: async () => status } as unknown as ReiwaPeerRegistry);
  });
  after(async () => {
    const ids = [owner.id, other.id];
    await db.extensionInstallation.deleteMany({ where: { extensionId: { startsWith: prefix } } });
    await db.adminAuditLog.deleteMany({ where: { adminUserId: { in: ids } } });
    await db.adminUser.deleteMany({ where: { id: { in: ids } } });
    await db.$disconnect();
  });

  async function confirmation(bytes: Buffer) {
    const { review } = await registry.inspect(owner, bytes);
    return { requestId: randomUUID(), review };
  }

  it('binds review to the actor and exact package, serializes installs and rejects stale writes', async () => {
    const bytes = noticeArchive(prefix);
    const ticket = await confirmation(bytes);
    await assert.rejects(registry.confirm(other, bytes, ticket), ConflictException);
    await assert.rejects(registry.confirm(owner, noticeArchive(prefix, '1.0.1'), ticket), ConflictException);
    const [one, two] = await Promise.all([registry.confirm(owner, bytes, ticket), registry.confirm(owner, bytes, ticket)]);
    assert.deepEqual(one, two);
    assert.equal(one.generation, 1);
    assert.equal((await registry.detail(one.id)).enabled, false);
    const listed = (await registry.list()).find(row => row.id === one.id);
    assert.deepEqual(listed?.slots, ['admin.dashboard']);
    assert.equal(listed?.name?.en, 'Service status');
    assert.ok(listed && !('archive' in listed) && !('settings' in listed));
    await assert.rejects(registry.confirm(owner, bytes, { ...ticket, requestId: randomUUID() }), ConflictException);
    const edits = await Promise.allSettled([owner, other].map(actor => registry.command(actor, one.id, {
      generation: 1, requestId: randomUUID(), action: 'configure', settings,
    })));
    assert.equal(edits.filter(result => result.status === 'fulfilled').length, 1);
    assert.ok(edits.some(result => result.status === 'rejected' && result.reason instanceof ConflictException));
    const logs = await db.adminAuditLog.findMany({
      where: { adminUserId: { in: [owner.id, other.id] }, action: { startsWith: 'extensions.' } },
    });
    assert.equal(logs.length, 2);
    assert.ok(!JSON.stringify(logs).includes(settings.message.en));
  });

  it('failed updates leave delivery unchanged, rollback retains settings, removal revokes grants', async () => {
    const key = `${prefix}-update`;
    const bytes = noticeArchive(key);
    const { id } = await registry.confirm(owner, bytes, await confirmation(bytes));
    const command = (generation: number, action: string, fields = {}) => registry.command(owner, id, {
      requestId: randomUUID(), generation, action, ...fields,
    });
    const { sha256 } = (await registry.detail(id)).current;
    await command(1, 'configure', { settings });
    await assert.rejects(command(2, 'activate', { sha256, grants: [] }), ConflictException);
    await command(2, 'activate', { sha256, grants });
    const card = async () => (await registry.dashboard()).find(item => item.id === id);
    assert.deepEqual((await card())?.message, settings.message);
    const changed = noticeArchive(key, '2.0.0', ['admin.dashboard', 'cabinet.profile']);
    const review = await registry.inspect(owner, changed);
    assert.deepEqual(review.previousAudience?.settings, settings);
    assert.equal(review.previousAudience?.enabled, true);
    assert.deepEqual(review.effectiveSettings, settings);
    await assert.rejects(registry.confirm(owner, changed, await confirmation(changed)), ConflictException);
    assert.deepEqual((await card())?.message, settings.message);
    assert.equal((await registry.detail(id)).generation, 3);
    const next = noticeArchive(key, '1.1.0');
    await registry.confirm(owner, next, await confirmation(next));
    await command(4, 'rollback');
    assert.equal((await registry.detail(id)).currentVersion, '1.0.0');
    assert.deepEqual((await card())?.message, settings.message);
    await command(5, 'disable');
    assert.equal(await card(), undefined);
    await command(6, 'uninstall');
    assert.deepEqual((await registry.detail(id)).grants, []);
    await registry.confirm(owner, bytes, await confirmation(bytes));
    const restored = await registry.detail(id);
    assert.equal(restored.enabled, false);
    assert.deepEqual(restored.settings, settings);
  });

  it('rechecks the operator inside the transaction and cannot enable an unsupported profile', async () => {
    const bytes = noticeArchive(`${prefix}-profile`, '1.0.0', ['cabinet.profile']);
    const ticket = await confirmation(bytes);
    const { id } = await registry.confirm(owner, bytes, ticket);
    const { current } = await registry.detail(id);
    await assert.rejects(registry.command(owner, id, {
      requestId: randomUUID(), action: 'activate', generation: 1,
      grants: current.manifest.permissions, sha256: current.sha256,
    }), ConflictException);
    await db.adminUser.update({ where: { id: other.id }, data: { role: UserRole.ADMIN } });
    await assert.rejects(registry.command(other, id, {
      requestId: randomUUID(), action: 'uninstall', generation: 1,
    }), ForbiddenException);
    assert.equal((await registry.detail(id)).generation, 1);
    status.state = 'live';
    const headers = {
      'x-reiwa-client': 'surface=api; version=0.9.7.69; instance=reiwa',
      'x-reiwa-capabilities': 'web.extension-cards',
    };
    await registry.command(owner, id, {
      requestId: randomUUID(), action: 'activate', generation: 1,
      grants: current.manifest.permissions, sha256: current.sha256,
    });
    assert.deepEqual(await registry.profile(headers), [
      { id, component: 'notice', title: current.manifest.name, ...current.ui.defaults },
    ]);
    assert.deepEqual(await registry.dashboard(), []);
    assert.deepEqual(await registry.profile({}), []);
    assert.deepEqual(await registry.profile({ ...headers, 'x-reiwa-capabilities': '' }), []);
    status.view = CabinetView.floor();
    assert.deepEqual(await registry.profile(headers), []);
    status.view = CabinetView.all();
    flags.REZEIS_EXTENSIONS_PREVIEW = false;
    assert.deepEqual(await registry.profile(headers), []);
    flags.REZEIS_EXTENSIONS_PREVIEW = true;
    await registry.command(owner, id, { action: 'disable', generation: 2, requestId: randomUUID() });
    assert.deepEqual(await registry.profile(headers), []);
  });

  it('requires explicit consent and isolates balances across accounts and capability changes', async () => {
    const goal = { target: 100, below: settings.message, reached: settings.message };
    const permissions = ['ui.cabinet.profile', 'display.self.points'];
    const key = prefix + '-points';
    const old = noticeArchive(key, '1.0.0', ['cabinet.profile']);
    const bytes = noticeArchive(key, '1.1.0', ['cabinet.profile'], permissions, undefined, undefined, goal);
    const { id } = await registry.confirm(owner, old, await confirmation(old));
    const command = (generation: number, action: string, data = {}) => registry.command(owner, id, {
      requestId: randomUUID(), generation, action, ...data,
    });
    status.state = 'live';
    await command(1, 'activate', { grants: [permissions[0]], sha256: (await registry.detail(id)).current.sha256 });
    await assert.rejects(registry.confirm(owner, bytes, await confirmation(bytes)), ConflictException);
    await command(2, 'disable');
    await registry.confirm(owner, bytes, await confirmation(bytes));
    const { sha256 } = (await registry.detail(id)).current;
    await assert.rejects(command(4, 'activate', { grants: [permissions[0]], sha256 }), ConflictException);
    status.view = CabinetView.of(['web.extension-cards'], 'old');
    await assert.rejects(command(4, 'activate', { grants: permissions, sha256 }), ConflictException);
    status.view = CabinetView.all();
    await command(4, 'activate', { grants: permissions, sha256 });
    const headers = {
      'x-reiwa-client': 'surface=api; version=0.9.7.69; instance=reiwa',
      'x-reiwa-capabilities': 'web.extension-cards,web.extension-points',
    };
    const a = await db.user.create({ data: { points: 32 } });
    const b = await db.user.create({ data: { points: 127, telegramId: 8157230987654n } });
    const read = () => registry.profilePoints(headers, { userId: a.id });
    try {
      assert.deepEqual((await registry.profile(headers)).map(card => card.pointsGoal), [goal]);
      assert.deepEqual(await registry.dashboard(), []);
      assert.deepEqual(await Promise.all([read(), registry.profilePoints(headers, { telegramId: String(b.telegramId) })]),
        [{ accountId: a.id, points: 32, ids: [id] }, { accountId: b.id, points: 127, ids: [id] }]);
      assert.equal(await registry.profilePoints({ ...headers, 'x-reiwa-capabilities': 'web.extension-cards' },
        { userId: a.id }), null);
      status.view = CabinetView.of(['web.extension-cards'], 'mixed');
      assert.equal(await read(), null);
      status.view = CabinetView.all();
      await db.user.update({ where: { id: b.id }, data: { isBlocked: true } });
      assert.equal(await registry.profilePoints(headers, { userId: b.id }), null);
      await command(5, 'disable');
      assert.equal(await read(), null);
    } finally {
      status.view = CabinetView.all();
      await db.user.deleteMany({ where: { id: { in: [a.id, b.id] } } });
    }
  });

  it('applies only the exact-version search fix and restores core behavior when disabled', async () => {
    const key = prefix + '-fix';
    const make = (name: string, panelVersion = PANEL_VERSION) => runtimeArchive('search-fix', name, {
      ui: { hotfix: { target: 'users.search', panelVersion, rules: [
        { prefix: 'https://t.me/', field: 'username', stripTrailingSlash: true },
      ] } },
    });
    const install = async (archive: Buffer) => registry.confirm(owner, archive, await confirmation(archive));
    const activate = async (id: string) => {
      const row = await registry.detail(id);
      return registry.command(owner, id, {
        requestId: randomUUID(), generation: row.generation, action: 'activate',
        sha256: row.current.sha256, grants: row.current.manifest.permissions,
      });
    };
    const legacy = await install(make(key + '-old', '0.0.0.1'));
    await assert.rejects(activate(legacy.id), ConflictException);
    assert.ok((await registry.list()).find(row => row.id === legacy.id && 'incompatible' in row && row.incompatible));
    const { id } = await install(make(key));
    const otherFix = await install(make(key + '-second'));
    const csv = await install(runtimeArchive('csv-header', key + '-csv', {
      ui: { hotfix: { target: 'users.csv', panelVersion: PANEL_VERSION, bom: false } },
    }));
    const user = await db.user.create({ data: { username: 'test_' + randomUUID().slice(0, 8) } });
    const search = 'https://t.me/' + user.username!.toUpperCase() + '/';
    const count = async (isBlocked = false) => db.user.count({
      where: buildUserListWhere({ search, isBlocked } as never, new Date(), await registry.userSearch(search)),
    });
    try {
      assert.equal(await count(), 0);
      const results = await Promise.allSettled([activate(id), activate(otherFix.id)]);
      assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
      const active = results[0].status === 'fulfilled' ? id : otherFix.id;
      const competitor = await registry.inspect(owner, make(key + '-third'));
      assert.equal(competitor.preflight.conflicts[0].slot, 'fix.users.search');
      const report = await registry.diagnostics('88.9.9.9');
      const blocked = report.items.find(item => item.id === active);
      assert.ok(blocked && 'incompatible' in blocked && blocked.incompatible);
      assert.equal(blocked.required, PANEL_VERSION);
      assert.equal(await count(), 1);
      assert.equal(await count(true), 0);
      assert.equal(await registry.userCsvHeader(), undefined);
      await activate(csv.id);
      assert.deepEqual(await registry.userCsvHeader(), { bom: false });
      assert.equal(await count(), 1);
      const retargeted = runtimeArchive('search-fix', key + '-csv', { manifest: { version: '2.0.0' } });
      await assert.rejects(install(retargeted), ConflictException);
      assert.equal(await registry.userSearch('https://t.me/'), null);
      assert.equal(await registry.userSearch('https://t.me/x/y'), null);
      assert.equal(await registry.userSearch('ordinary text'), null);
      assert.deepEqual(await registry.dashboard(), []);
      flags.REZEIS_EXTENSIONS_PREVIEW = false;
      assert.equal(await registry.userCsvHeader(), undefined);
      assert.equal(await count(), 0);
      flags.REZEIS_EXTENSIONS_PREVIEW = true;
      const upgrade = runtimeArchive('search-fix', active === id ? key : key + '-second', {
        manifest: { version: '2.0.0' },
      });
      await assert.rejects(install(upgrade), ConflictException);
      // Emulate an enabled installation carried forward by an image upgrade.
      await db.extensionInstallation.update({ where: { id: active }, data: { enabled: false } });
      await db.extensionInstallation.update({ where: { id: legacy.id }, data: { enabled: true, grants: ['fix.users.search'] } });
      assert.equal(await count(), 0);
      assert.deepEqual((await registry.inspect(owner, make(key+'-third'))).preflight.conflicts, []);
      await db.extensionInstallation.update({ where: { id: active }, data: { enabled: true } });
      assert.equal(await count(), 1);
      await registry.command(owner, active, { requestId: randomUUID(), generation: 2, action: 'disable' });
      assert.equal(await count(), 0);
      assert.deepEqual(await registry.userCsvHeader(), { bom: false });
      await registry.command(owner, csv.id, { requestId: randomUUID(), generation: 2, action: 'disable' });
      assert.equal(await registry.userCsvHeader(), undefined);
    } finally {
      flags.REZEIS_EXTENSIONS_PREVIEW = true;
      await db.extensionInstallation.updateMany({ where: { id: { in: [id, otherFix.id, legacy.id, csv.id] } },
        data: { enabled: false, grants: [] } });
      await db.user.delete({ where: { id: user.id } });
    }
  });

  it('isolates authored computations, projects only public controls and binds every result to a revision', async () => {
    status.state = 'live';
    status.view = CabinetView.all();
    const key = prefix + '-compute';
    const bytes = runtimeArchive('data-planner', key);
    const { id } = await registry.confirm(owner, bytes, await confirmation(bytes));
    const { current } = await registry.detail(id);
    const headers = {
      'x-reiwa-client': 'surface=api; version=0.9.7.69; instance=reiwa',
      'x-reiwa-capabilities': 'web.extension-cards,web.extension-compute',
    };
    const inputs = [60, 30, 2];
    const command = (generation: number, action: string, extra = {}) => registry.command(owner, id,
      { generation, action, requestId: randomUUID(), ...extra });
    const activate = (generation: number) => command(generation, 'activate',
      { grants: current.manifest.permissions, sha256: current.sha256 });
    const compute = (revision: number) => registry.profileCompute(headers, { id, revision, inputs });
    const configure = (key: string, value: number) => command(1, 'configure',
      { settings: { ...current.ui.defaults, parameters: [{ key, value }] } });
    assert.equal(await compute(1), null);
    assert.deepEqual(await registry.calculate(id, { revision: 1, inputs }, 'preview'), { revision: 1, results: [45, 0] });
    await assert.rejects(configure('other', 100), ConflictException);
    await assert.rejects(configure('rate', 9999), ConflictException);
    await configure('rate', 1000);
    await assert.rejects(command(2, 'activate', {
      grants: ['ui.admin.dashboard', 'ui.cabinet.profile'], sha256: current.sha256,
    }), ConflictException);
    status.view = CabinetView.of(['web.extension-cards'], 'mixed');
    await assert.rejects(activate(2), ConflictException);
    status.view = CabinetView.all();
    await activate(2);
    const [card] = await registry.profile(headers);
    assert.equal(card.component, 'compute');
    assert.deepEqual(Object.keys(card.compute!).sort(), ['action', 'inputs', 'outputs']);
    assert.ok(!('parameters' in card) && !('values' in card));
    assert.deepEqual(await registry.dashboard(), [card]);
    assert.deepEqual(await compute(3), { revision: 3, results: [60, 1] });
    assert.deepEqual(await registry.calculate(id, { revision: 3, inputs }, 'dashboard'), { revision: 3, results: [60, 1] });
    assert.equal(await registry.calculate(id, { revision: 3, inputs }, 'preview'), null);
    assert.equal(await registry.profileCompute(headers, { id, revision: 3, inputs: [60, 30, 9] }), null);
    assert.equal(await registry.profileCompute({ ...headers, 'x-reiwa-capabilities': 'web.extension-cards' },
      { id, revision: 3, inputs }), null);
    assert.equal(await compute(2), null);
    const upgrade = runtimeArchive('data-planner', key, { manifest: { version: '1.0.1' } });
    await assert.rejects(registry.confirm(owner, upgrade, await confirmation(upgrade)), ConflictException);
    await command(3, 'disable');
    assert.equal(await compute(3), null);
    await registry.confirm(owner, upgrade, await confirmation(upgrade));
    await command(5, 'rollback');
    await activate(6);
    assert.deepEqual(await compute(7), { revision: 7, results: [60, 1] });
    await command(7, 'uninstall');
    assert.equal(await compute(7), null);
  });

  it('keeps an operator-only tool off the cabinet even without Reiwa', async () => {
    status.state = 'quiet';
    const bytes = runtimeArchive('capacity-planner', prefix + '-admin-tool');
    const { id } = await registry.confirm(owner, bytes, await confirmation(bytes));
    const { current } = await registry.detail(id);
    await registry.command(owner, id, { generation: 1, requestId: randomUUID(), action: 'activate',
      grants: current.manifest.permissions, sha256: current.sha256 });
    const args = { revision: 2, inputs: [1200, 35] };
    assert.deepEqual(await registry.calculate(id, args, 'dashboard'), { revision: 2, results: [420, 6] });
    assert.equal(await registry.calculate(id, args, 'profile'), null);
    await registry.command(owner, id, { generation: 2, requestId: randomUUID(), action: 'disable' });
    status.state = 'live';
  });

  it('keeps partner and withdrawal filters independent while interpreting profile links', async () => {
    const seen: unknown[] = [];
    const capture = async ({ where }: { where: unknown }) => { seen.push(where); return []; };
    const service = new PartnersService({ partner: { findMany: capture }, partnerWithdrawal: { findMany: capture } } as never,
      {} as never, {} as never, registry);
    const query = { search: 't.me/Example/' };
    const exact = { username: { equals: 'Example', mode: 'insensitive' } };
    for (const [example, target] of [['partner-links', 'partners.search'], ['withdrawal-links', 'withdrawals.search']] as const) {
      const bytes = runtimeArchive(example, prefix + '-' + example, {
        ui: { hotfix: { panelVersion: PANEL_VERSION, target,
          rules: [{ prefix: 't.me/', field: 'username', stripTrailingSlash: true }] } },
      });
      const { id } = await registry.confirm(owner, bytes, await confirmation(bytes));
      const { current } = await registry.detail(id);
      await registry.command(owner, id, { generation: 1, requestId: randomUUID(), action: 'activate',
        grants: current.manifest.permissions, sha256: current.sha256 });
      await service.listPartners({ ...query, isActive: 'true' } as never);
      await service.listWithdrawals({ ...query, partnerId: 'partner', status: 'PENDING' } as never);
      const [partners, withdrawals] = seen.splice(0);
      if (target === 'partners.search') {
        assert.deepEqual(partners, { isActive: true, user: exact });
        assert.match(JSON.stringify(withdrawals), /contains/);
      } else {
        assert.deepEqual(withdrawals, { partnerId: 'partner', status: 'PENDING', partner: { user: exact } });
        assert.match(JSON.stringify(partners), /contains/);
      }
      await registry.command(owner, id, { generation: 2, requestId: randomUUID(), action: 'disable' });
    }
  });

  it('uses only declared settings and keeps alternative routes private and revision-bound', async () => {
    status.state = 'live';
    status.view = CabinetView.all();
    const key = prefix + '-routes';
    const bytes = runtimeArchive('station-modes', key);
    const { id } = await registry.confirm(owner, bytes, await confirmation(bytes));
    const { current } = await registry.detail(id);
    const headers = {
      'x-reiwa-client': 'surface=api; version=0.9.7.69; instance=reiwa',
      'x-reiwa-capabilities': 'web.extension-cards,web.extension-flows',
    };
    const command = (generation: number, action: string, extra = {}) => registry.command(owner, id,
      { generation, action, requestId: randomUUID(), ...extra });
    const configure = (generation: number, values: object) => command(generation, 'configure',
      { settings: { ...current.ui.defaults, values } });
    const title = { ru: 'Маршрут', en: 'Route' };
    await assert.rejects(configure(1, { goal: 9 }), ConflictException);
    await assert.rejects(configure(1, { scenario: 'unknown' }), ConflictException);
    await configure(1, { title, scenario: 'ice' });
    await command(2, 'activate', { grants: current.manifest.permissions, sha256: current.sha256 });
    const [card] = await registry.profile(headers);
    assert.deepEqual(card.title, title);
    assert.ok(!('values' in card) && !('fields' in card) && !('flow' in card));
    const play = (path: number[]) => registry.flow(headers, { id, revision: 3, path });
    const first = await play([]);
    assert.ok(first && 'text' in first && first.text?.en.includes('sleds'));
    assert.deepEqual(await play([0, 1]), { done: true, score: 2, total: 2, passed: true });
    await command(3, 'disable');
    assert.equal(await play([0]), null);
    const replacement = runtimeArchive('signal-station', key, { manifest: { version: '2.0.0' } });
    await assert.rejects(registry.inspect(owner, replacement), ConflictException);
    await command(4, 'configure', { settings: current.ui.defaults });
    await registry.confirm(owner, replacement, await confirmation(replacement));
    assert.equal((await registry.detail(id)).currentVersion, '2.0.0');
  });

  it('projects declared goal and page settings without exposing the operator form', async () => {
    status.state = 'live';
    status.view = CabinetView.all();
    const bytes = runtimeArchive('club-settings', prefix + '-meeting');
    const { id } = await registry.confirm(owner, bytes, await confirmation(bytes));
    const { current } = await registry.detail(id);
    const values = { goal: 750, pageTitle: { ru: 'Зима', en: 'Winter' },
      pageMessage: { ru: 'В пятницу', en: 'On Friday' }, pageCode: 'WINTER' };
    await registry.command(owner, id, { action: 'configure', generation: 1, requestId: randomUUID(),
      settings: { ...current.ui.defaults, values } });
    await registry.command(owner, id, { action: 'activate', generation: 2, requestId: randomUUID(),
      grants: current.manifest.permissions, sha256: current.sha256 });
    const [card] = await registry.profile({
      'x-reiwa-client': 'surface=api; version=0.9.7.69; instance=reiwa',
      'x-reiwa-capabilities': 'web.extension-cards,web.extension-points',
    });
    assert.equal(card.pointsGoal?.target, 750);
    assert.deepEqual(card.page, { ...current.ui.page, title: values.pageTitle, message: values.pageMessage, code: 'WINTER' });
    assert.ok(!('values' in card) && !('fields' in card));
    await registry.command(owner, id, { action: 'disable', generation: 3, requestId: randomUUID() });
  });

  it('replays a module on the panel, rejects impossible choices and invalidates old runs', async () => {
    status.state = 'live';
    const bytes = runtimeArchive('signal-station', prefix + '-game');
    const { id } = await registry.confirm(owner, bytes, await confirmation(bytes));
    const { current } = await registry.detail(id);
    const headers = {
      'x-reiwa-client': 'surface=api; version=0.9.7.69; instance=reiwa',
      'x-reiwa-capabilities': 'web.extension-cards,web.extension-flows',
    };
    const play = (path: number[], revision = 2) => registry.flow(headers, { id, revision, path });
    const activate = (generation: number) => registry.command(owner, id, {
      requestId: randomUUID(), generation, action: 'activate',
      grants: current.manifest.permissions, sha256: current.sha256,
    });
    await activate(1);
    const cards = await registry.profile(headers);
    assert.equal(cards[0].revision, 2);
    assert.ok(!('flow' in cards[0]));
    assert.deepEqual(await registry.profile({ ...headers, 'x-reiwa-capabilities': 'web.extension-cards' }), []);
    assert.deepEqual(await registry.dashboard(), []);
    assert.deepEqual(await play([]), { done: false, text: current.ui.flow![0].text,
      choices: current.ui.flow![0].choices.map(choice => choice.label) });
    assert.equal(await play([2]), null);
    assert.equal(await play([1, 0, 1, 0]), null);
    assert.deepEqual(await play([1, 0, 1]), { done: true, score: 3, total: 3, passed: true });
    assert.deepEqual(await play([0, 0, 1]), { done: true, score: 2, total: 3, passed: false });
    await registry.command(owner, id, { requestId: randomUUID(), generation: 2, action: 'disable' });
    assert.equal(await play([]), null);
    await registry.command(owner, id, { requestId: randomUUID(), generation: 3, action: 'configure',
      settings: { ...current.ui.defaults, passPercent: 60 } });
    await activate(4);
    assert.equal(await play([]), null);
    assert.deepEqual(await play([0, 0, 1], 5), { done: true, score: 2, total: 3, passed: true });
    await registry.command(owner, id, { requestId: randomUUID(), generation: 5, action: 'disable' });
  });

  it('requires each action grant and hides only unsupported packages during a rolling update', async () => {
    status.state = 'live';
    const slots = ['cabinet.profile'];
    const actions = ['plans', 'quests', 'exchange'];
    const permissions = ['ui.cabinet.profile', 'display.self.points', ...actions.map(name => 'open.' + name)];
    const goal = { target: 200, below: settings.message, reached: settings.message };
    const key = prefix + '-actions';
    const bytes = noticeArchive(key, '1.0.0', slots, permissions, undefined, undefined, goal, actions);
    const plain = noticeArchive(prefix + '-basic', '1.0.0', slots);
    const { id } = await registry.confirm(owner, bytes, await confirmation(bytes));
    const basic = await registry.confirm(owner, plain, await confirmation(plain));
    const { sha256 } = (await registry.detail(id)).current;
    const activate = (grants: string[]) => registry.command(owner, id, {
      requestId: randomUUID(), generation: 1, action: 'activate', sha256, grants,
    });
    const old = {
      'x-reiwa-client': 'surface=api; version=0.9.7.69; instance=reiwa',
      'x-reiwa-capabilities': 'web.extension-cards,web.extension-points',
    };
    const current = { ...old, 'x-reiwa-capabilities': old['x-reiwa-capabilities'] + ',web.extension-actions' };
    const mixed = CabinetView.of(old['x-reiwa-capabilities'].split(','), 'mixed');
    try {
      status.view = mixed;
      await assert.rejects(activate(permissions), ConflictException);
      status.view = CabinetView.all();
      await assert.rejects(activate(permissions.slice(0, -1)), ConflictException);
      await activate(permissions);
      await registry.command(owner, basic.id, {
        requestId: randomUUID(), generation: 1, action: 'activate',
        grants: ['ui.cabinet.profile'], sha256: (await registry.detail(basic.id)).current.sha256,
      });
      assert.deepEqual((await registry.profile(current)).find(card => card.id === id)?.actions, actions);
      assert.deepEqual((await registry.profile(old)).map(card => card.id), [basic.id]);
      assert.deepEqual(await registry.dashboard(), []);
      status.view = mixed;
      assert.deepEqual((await registry.profile(current)).map(card => card.id), [basic.id]);
      assert.deepEqual((await registry.detail(id)).current.unsupported, slots);
      const listed = (await registry.list()).find(row => row.id === id);
      assert.ok(listed && 'waiting' in listed && listed.waiting);
    } finally {
      status.view = CabinetView.all();
      for (const installation of [id, basic.id]) {
        await registry.command(owner, installation, { requestId: randomUUID(), generation: 2, action: 'disable' });
      }
    }
  });

  it('separates blocks by audience and keeps overrides across package updates', async () => {
    const key = prefix + '-blocks';
    const internal = [{ type: 'list', items: [settings.message] }];
    const published = [{ type: 'progress', percent: 65, label: { ru: 'Демо', en: 'Demo' } }];
    const oldPage = { label: settings.message, title: settings.message, message: settings.message };
    const first = noticeArchive(key, '1.0.0', ['admin.dashboard'], undefined, internal, oldPage);
    const { id } = await registry.confirm(owner, first, await confirmation(first));
    const override = { tone: 'info', message: { ru: 'Пример', en: 'Example' } };
    await registry.command(owner, id, { requestId: randomUUID(), generation: 1, action: 'configure', settings: override });
    const page = { label: override.message, title: override.message, message: override.message, code: 'DEMO_25' };
    const next = noticeArchive(key, '1.1.0', ['cabinet.profile'], undefined, published, page);
    status.state = 'live';
    const review = await registry.inspect(owner, next);
    assert.deepEqual(review.previousAudience?.page, oldPage);
    assert.deepEqual(review.ui.page, page);
    assert.deepEqual(review.previousAudience?.blocks, internal);
    assert.deepEqual(review.ui.blocks, published);
    await registry.confirm(owner, next, { requestId: randomUUID(), review: review.review });
    await registry.command(owner, id, {
      requestId: randomUUID(), action: 'activate', generation: 3,
      grants: review.manifest.permissions, sha256: review.sha256,
    });
    const headers = {
      'x-reiwa-client': 'surface=api; version=0.9.7.69; instance=reiwa',
      'x-reiwa-capabilities': 'web.extension-cards',
    };
    assert.deepEqual(await registry.profile(headers), [
      { id, component: 'notice', title: review.manifest.name, ...override, blocks: published, page },
    ]);
    await registry.command(owner, id, { requestId: randomUUID(), action: 'disable', generation: 4 });
    assert.deepEqual(await registry.profile(headers), []);
  });

  it('never publishes an unseen rollback on the profile', async () => {
    const key = `${prefix}-public`;
    status.state = 'live';
    const first = noticeArchive(key, '1.0.0', ['admin.dashboard', 'cabinet.profile']);
    const next = noticeArchive(key, '1.1.0', ['admin.dashboard', 'cabinet.profile']);
    const { id } = await registry.confirm(owner, first, await confirmation(first));
    await registry.confirm(owner, next, await confirmation(next));
    const { current } = await registry.detail(id);
    await registry.command(owner, id, {
      requestId: randomUUID(), action: 'activate', generation: 2,
      grants: current.manifest.permissions, sha256: current.sha256,
    });
    await assert.rejects(registry.command(owner, id, {
      requestId: randomUUID(), action: 'rollback', generation: 3,
    }), ConflictException);
    await registry.command(owner, id, { requestId: randomUUID(), action: 'disable', generation: 3 });
    await registry.command(owner, id, { requestId: randomUUID(), action: 'rollback', generation: 4 });
    const restored = await registry.detail(id);
    assert.equal(restored.enabled, false);
    assert.equal(restored.currentVersion, '1.0.0');
  });
  it('scopes guest layouts, coordinates overlapping activations and revokes across sections', async () => {
    const headers = {
      'x-reiwa-client': 'surface=api; version=0.9.7.72; instance=reiwa',
      'x-reiwa-capabilities': 'web.extension-placements',
    };
    status.state = 'live';
    const install = async (slot: string) => {
      const bytes = slot === 'sections' ? runtimeArchive('renewal-guide', prefix + '-sections')
        : runtimeArchive('entry-layout', prefix + '-' + slot.split('.')[1], {
          manifest: { permissions: ['ui.' + slot] }, ui: { slots: [slot] },
        });
      const { id } = await registry.confirm(owner, bytes, await confirmation(bytes));
      const { sha256, manifest } = (await registry.detail(id)).current;
      return {
        id,
        activate: (generation = 1) => registry.command(owner, id, { action: 'activate', generation,
          grants: manifest.permissions, sha256, requestId: randomUUID() }),
        disable: (generation = 2) => registry.command(owner, id, { action: 'disable', generation, requestId: randomUUID() }),
      };
    };
    const general = await install('cabinet.auth');
    const login = await install('cabinet.login');
    const register = await install('cabinet.register');
    const sections = await install('sections');
    await general.activate();
    await assert.rejects(login.activate(), ConflictException);
    assert.deepEqual(await registry.placement('cabinet.login', { ...headers, 'x-reiwa-capabilities': '' }), []);
    assert.deepEqual(await registry.placement('cabinet.login'), []);
    assert.equal((await registry.placement('cabinet.login', headers))[0]?.auth?.buttons, 'rows');
    assert.equal((await registry.placement('cabinet.register', headers))[0]?.id, general.id);
    await general.disable();
    const presentation = { format: 'split', side: 'right', visual: 'globe-mesh', providerShape: 'soft',
      registerTitle: { ru: 'Создать аккаунт', en: 'Create account' } };
    const legacy = { layout: 'providers-first', buttons: 'rows', order: [], collapse: true };
    await registry.command(owner, general.id, { action: 'configure', generation: 3, requestId: randomUUID(),
      settings: { ...settings, auth: { ...legacy, ...presentation } } });
    for (const generation of [4, 6, 8]) {
      await general.activate(generation);
      for (const slot of ['cabinet.login', 'cabinet.register']) {
        const [card] = await registry.placement(slot, headers);
        assert.deepEqual(card?.auth, legacy);
        assert.deepEqual(card?.presentation, presentation);
      }
      await general.disable(generation + 1);
      assert.deepEqual(await registry.placement('cabinet.login', headers), []);
      assert.deepEqual(await registry.placement('cabinet.register', headers), []);
    }
    await registry.command(owner, login.id, { action: 'configure', generation: 1, requestId: randomUUID(),
      settings: { ...settings, auth: { layout: 'form-first', collapse: false, buttons: 'icons', order: [] } } });
    await Promise.all([login.activate(2), register.activate(), sections.activate()]);
    await assert.rejects(general.activate(10), ConflictException);
    assert.equal((await registry.placement('cabinet.login', headers))[0]?.auth?.buttons, 'icons');
    assert.equal((await registry.placement('cabinet.register', headers))[0]?.id, register.id);
    assert.deepEqual(await registry.placement('admin.subscriptions', headers), []);
    assert.equal((await registry.placement('admin.subscriptions'))[0]?.id, sections.id);
    assert.equal((await registry.placement('cabinet.renew', headers))[0]?.placement?.order, 20);
    await Promise.all([login.disable(3), register.disable(), sections.disable()]);
    assert.deepEqual(await registry.placement('cabinet.renew', headers), []);
    assert.deepEqual(await registry.placement('cabinet.register', headers), []);
  });
  it('requires explicit non-overlapping layout permissions and projects only the relevant controls', async () => {
    status.state = 'live';
    const headers = {
      'x-reiwa-client': 'surface=api; version=0.9.7.72; instance=reiwa',
      'x-reiwa-capabilities': 'web.extension-placements',
    };
    const prepare = async (suffix: string) => {
      const bytes = runtimeArchive('home-layout', prefix + suffix);
      const { id } = await registry.confirm(owner, bytes, await confirmation(bytes));
      const { current } = await registry.detail(id);
      const activate = () => registry.command(owner, id, {
        generation: 1, action: 'activate', requestId: randomUUID(), grants: current.manifest.permissions, sha256: current.sha256,
      });
      return { id, activate };
    };
    const a = await prepare('-home-a');
    const b = await prepare('-home-b');
    await a.activate();
    await assert.rejects(b.activate(), ConflictException);
    const card = (await registry.placement('cabinet.dashboard', headers)).find(item => item.id === a.id);
    assert.deepEqual(card?.home, { cabinet: { columns: 2, order: ['connect','renew','upgrade','topUp'] } });
    assert.ok((await registry.dashboard()).find(item => item.id === a.id)?.home?.admin);
    await registry.command(owner, a.id, { generation: 2, action: 'disable', requestId: randomUUID() });
    assert.ok(!(await registry.dashboard()).some(item => item.id === a.id));
    status.state = 'quiet';
  });

  it('normalizes exact transaction references only for the installed panel version', async () => {
    const bytes = runtimeArchive('transaction-links', prefix + '-tx', { ui: {
      hotfix: { target: 'transactions.search', panelVersion: PANEL_VERSION, rules: [
        { prefix: 'tx:', field: 'id', stripTrailingSlash: false },
      ] },
    } });
    const { id } = await registry.confirm(owner, bytes, await confirmation(bytes));
    const { current } = await registry.detail(id);
    await registry.command(owner, id, { generation: 1, action: 'activate', requestId: randomUUID(),
      grants: current.manifest.permissions, sha256: current.sha256 });
    assert.equal(await registry.transactionSearch('tx:Example'), 'Example');
    assert.equal(await registry.transactionSearch('tx:Example/'), undefined);
    assert.equal(await registry.transactionSearch('Example'), undefined);
    await registry.command(owner, id, { generation: 2, action: 'disable', requestId: randomUUID() });
    assert.equal(await registry.transactionSearch('tx:Example'), undefined);
  });

  it('isolates tab audiences, serializes answers and revokes even a stale open page', async () => {
    status.state = 'live';
    const headers = {
      'x-reiwa-client': 'surface=api; version=0.9.7.72; instance=reiwa',
      'x-reiwa-capabilities': 'web.extension-placements,web.extension-tabs',
    };
    const a = await db.user.create({ data: { language: 'RU' } });
    const b = await db.user.create({ data: { language: 'EN' } });
    const bytes = runtimeArchive('club-tab', prefix + '-club');
    const { id } = await registry.confirm(owner, bytes, await confirmation(bytes));
    const { current } = await registry.detail(id);
    const command = (generation: number, action: string, more = {}) => registry.command(owner, id, {
      requestId: randomUUID(), generation, action, ...more,
    });
    const activate = (generation: number) => command(generation, 'activate', {
      grants: current.manifest.permissions, sha256: current.sha256,
    });
    const tabs = (userId: string, answer?: object) => registry.tabs(headers, { identity: { userId }, answer });
    try {
      await command(1, 'configure', { settings: { ...settings, audience: { language: 'RU', subscription: 'inactive', users: [a.id] } } });
      await activate(2);
      assert.equal((await tabs(b.id))?.cards.length, 0);
      assert.deepEqual(await registry.placement('cabinet.tabs', headers), []);
      assert.ok((await registry.placement('admin.tabs')).some(card => card.id === id));
      const first = (await tabs(a.id))!.cards[0];
      assert.equal(first.step, 0);
      assert.ok(first.prompt);
      assert.equal(JSON.stringify(first).includes('correct'), false);
      assert.equal(JSON.stringify(first).includes(a.id), false);
      const answer = { id, revision: first.revision, accountId: a.id, step: 0, choice: 1 };
      assert.equal(await tabs(b.id, answer), null);
      assert.equal(await tabs(a.id, { ...answer, step: 1 }), null);
      assert.equal(await tabs(a.id, { ...answer, choice: 3 }), null);
      const results = await Promise.all([tabs(a.id, answer), tabs(a.id, { ...answer, choice: 0 })]);
      assert.equal(results.filter(Boolean).length, 1);
      const winner = results[0] ? answer : { ...answer, choice: 0 };
      assert.equal((await tabs(a.id, winner))?.cards[0].step, 1);
      const last = { ...answer, step: 1, choice: 0 };
      const both = await Promise.all([tabs(a.id, last), tabs(a.id, last)]);
      assert.equal(both[0]?.cards[0].score, 1);
      assert.deepEqual(both[0], both[1]);
      assert.deepEqual((await registry.tabReport(id)).totals[1], [1, 0]);
      await command(3, 'disable');
      assert.equal(await tabs(a.id, last), null);
      await command(4, 'configure', { settings });
      await activate(5);
      assert.equal(await tabs(a.id, last), null);
      assert.equal((await tabs(a.id))?.cards[0].step, 2);
      assert.equal((await tabs(b.id))?.cards[0].step, 0);
      await command(6, 'disable');
    } finally {
      await db.user.deleteMany({ where: { id: { in: [a.id, b.id] } } });
      status.state = 'quiet';
    }
  });
  it('runs SDK 2 with scoped state, revision checks, host facts and atomic commands', async () => {
    status.state = 'live';
    status.view = CabinetView.all();
    const headers = {
      'x-reiwa-client': 'surface=api; version=0.9.7.72; instance=reiwa',
      'x-reiwa-capabilities': 'web.extension-placements,web.extension-tabs,web.extension-studio-v2',
    };
    const user = await db.user.create({ data: { language: 'RU', points: 15 } });
    const second = await db.user.create({ data: { language: 'EN' } });
    const bytes = runtimeArchive('studio-club', prefix + '-studio');
    const { id } = await registry.confirm(owner, bytes, await confirmation(bytes));
    const { current } = await registry.detail(id);
    const command = (generation: number, action: string, more = {}) => registry.command(owner, id, {
      requestId: randomUUID(), generation, action, ...more,
    });
    const activate = (generation: number) => command(generation, 'activate', {
      grants: current.manifest.permissions, sha256: current.sha256,
    });
    const tabs = (userId: string, answer?: object) => registry.tabs(headers, { identity: { userId }, answer });
    try {
      status.view = CabinetView.of(['web.extension-tabs', 'web.extension-placements'], 'old');
      await assert.rejects(activate(1));
      status.view = CabinetView.all();
      await assert.rejects(command(1, 'activate', { grants: current.manifest.permissions.slice(1), sha256: current.sha256 }));
      await activate(1);
      const old = await registry.tabs({ ...headers, 'x-reiwa-capabilities': 'web.extension-placements,web.extension-tabs' }, { identity: { userId: user.id } });
      assert.equal(old?.cards.length, 0);
      const first = (await tabs(user.id))!.cards[0];
      assert.deepEqual(first.facts, { subscriptions: 0, deviceLimit: 0, points: 15 });
      assert.deepEqual(first.app, current.ui.studio?.cabinet);
      const event = { page: 0, item: 3, sequence: 0 };
      const send = { id, revision: 2, accountId: user.id, event };
      assert.equal(await tabs(second.id, send), null);
      assert.equal(await tabs(user.id, { ...send, event: { ...event, item: 0 } }), null);
      const results = await Promise.all([tabs(user.id, send), tabs(user.id, send)]);
      assert.equal(results.filter(Boolean).length, 1);
      assert.equal((await tabs(user.id))!.cards[0].state?.sequence, 1);
      assert.equal((await tabs(second.id))!.cards[0].state?.sequence, 0);
      const click = { revision: 2, event: { ...event, item: 1 } };
      assert.deepEqual(await registry.adminEvent(owner, id, click), { sequence: 1, values: [1] });
      await assert.rejects(registry.adminEvent(owner, id, click));
      assert.equal((await registry.placement('admin.tabs', undefined, other))[0].state?.sequence, 0);
      assert.equal((await registry.placement('admin.tabs', undefined, owner))[0].state?.sequence, 1);
      await command(2, 'disable');
      await assert.rejects(registry.adminEvent(owner, id, click));
      assert.equal(await tabs(user.id, send), null);
      await activate(3);
      assert.equal(await tabs(user.id, { ...send, event: { ...event, sequence: 1 } }), null);
      assert.equal((await tabs(user.id))!.cards[0].state?.sequence, 1);
      await command(4, 'disable');
      const update = runtimeArchive('studio-club', prefix + '-studio', { manifest: { version: '1.1.0' } });
      await registry.confirm(owner, update, await confirmation(update));
      const next = (await registry.detail(id)).current;
      await command(6, 'activate', { grants: next.manifest.permissions, sha256: next.sha256 });
      assert.equal((await tabs(user.id))!.cards[0].state?.sequence, 0);
      await command(7, 'disable');
      await command(8, 'rollback');
      await activate(9);
      assert.equal((await tabs(user.id))!.cards[0].state?.sequence, 1);
      await command(10, 'disable');
    } finally {
      await db.user.deleteMany({ where: { id: { in: [user.id, second.id] } } });
      status.state = 'quiet';
      status.view = CabinetView.all();
    }
  });
  it('enforces SDK 3.4 policy, isolates revisions and auto-disables repeated faults across API instances', async () => {
    const original = await registry.limits();
    status.state = 'live';
    status.view = CabinetView.all();
    const key = prefix + '-chain';
    const permissions = ['ui.admin.dashboard', 'ui.cabinet.profile', 'run.module.compute'];
    const headers = { ...bundleHeaders, 'x-reiwa-capabilities':
      bundleHeaders['x-reiwa-capabilities'] + ',web.extension-cards,web.extension-compute' };
    const label = { ru: 'Дни', en: 'Days' };
    const json = (x: unknown) => Buffer.from(JSON.stringify(x));
    const build = (version: string, fault = false) => Buffer.from(zipSync({
      'manifest.json': json({ manifestVersion: 1, apiVersion: '3.4', kind: 'module', type: 'module',
        id: key, publisher: 'example', name: label, version, permissions }),
      'ui.json': json({ component: 'compute', slots: ['admin.dashboard', 'cabinet.profile'],
        defaults: { tone: 'info', message: label },
        compute: { modules: ['modules/weeks.wasm', 'modules/bonus.wasm'], action: label,
          inputs: [{ label, min: 1, max: 52, initial: 5 }],
          parameters: [{ key: 'bonus', label, min: 0, max: 4, initial: 2 }], outputs: [{ label }] } }),
      // Precompiled Kit example. ZIP order differs deliberately from the declared pipeline.
      'modules/bonus.wasm': Buffer.from('0061736d0100000001140260027f7f017f60097f7f7f7f7f7f7f7f7f017f0303020001070b0107636f6d7075746500010a12020700200020016a0b08002001200510000b'
        .replace('200020016a', fault ? '0001010101' : '200020016a'), 'hex'),
      'modules/weeks.wasm': Buffer.from('0061736d01000000010e0160097f7f7f7f7f7f7f7f7f017f03020100050401010104071402066d656d6f7279020007636f6d7075746500000a0c010a00200141002d00006c0b0b07010041000b0107', 'hex'),
    }, { level: 0, mtime: new Date(2000, 0, 1) }));
    const bytes = build('1.0.0');
    const set = async (patch: Partial<typeof original.wasm>) => {
      const current = await registry.limits();
      return registry.setLimits(owner, { revision: current.revision, limits: original.limits,
        wasm: { ...original.wasm, ...patch } });
    };
    try {
      const ticket = await confirmation(bytes);
      await assert.rejects(set({ timeoutMs: 5001 }));
      await set({ maxModules: 1 });
      await assert.rejects(registry.confirm(owner, bytes, ticket));
      await assert.rejects(registry.inspect(owner, bytes));
      const saved = await set({ violationLimit: 2 });
      assert.deepEqual((await registry.setLimits(owner, { revision: saved.revision, limits: saved.limits })).wasm, saved.wasm);
      await assert.rejects(registry.confirm(owner, bytes, { ...ticket, review: ticket.review.slice(0, -1) + '0' }));
      const { id } = await registry.confirm(owner, bytes, ticket);
      const cmd = async (generation: number, action: string) => registry.command(owner, id, {
        requestId: randomUUID(), generation, action,
        ...(action === 'activate' && { grants: permissions, sha256: (await registry.detail(id)).current.sha256 }),
      });
      const run = (revision: number) => registry.profileCompute(headers, { id, revision, inputs: [5] });
      const stats = async () => {
        const item = (await registry.diagnostics()).items.find(i => i.id === id);
        return item && 'wasm' in item ? item.wasm : undefined;
      };
      assert.deepEqual(await registry.calculate(id, { revision: 1, inputs: [5] }, 'preview'), { revision: 1, results: [37] });
      await cmd(1, 'activate');
      assert.deepEqual(await run(2), { revision: 2, results: [37] });
      assert.equal((await stats())?.peakPages, 1);
      await set({ maxModules: 1 });
      assert.equal(await run(2), null);
      assert.equal((await stats())?.lastReason, 'policy');
      assert.equal((await stats())?.violations, 0);
      await set({ violationLimit: 2 });
      await cmd(2, 'disable');
      const bad = build('1.0.1', true);
      await registry.confirm(owner, bad, await confirmation(bad));
      await cmd(4, 'activate');
      assert.equal(await run(2), null);
      assert.equal(await run(5), null);
      assert.equal((await stats())?.violations, 1);
      const second = new ExtensionRegistryService(db, new ConfigService(flags),
        { surfaceStatus: async () => status } as unknown as ReiwaPeerRegistry);
      assert.equal(await second.calculate(id, { revision: 5, inputs: [5] }, 'dashboard'), null);
      const stopped = await second.detail(id);
      assert.equal(stopped.enabled, false);
      assert.deepEqual(stopped.grants, []);
      assert.equal(stopped.autoDisabled, true);
      assert.equal((await stats())?.lastReason, 'trap');
      assert.equal((await second.list()).find(item => item.id === id)?.enabled, false);
      assert.equal(await run(5), null);
      await cmd(6, 'rollback');
      await cmd(7, 'activate');
      assert.deepEqual(await run(8), { revision: 8, results: [37] });
      assert.equal((await stats())?.violations, 0);
      assert.equal((await stats())?.autoDisabled, false);
      await db.extensionPackagePart.updateMany({ where: { installationId: id }, data: { data: new Uint8Array(bytes.length) } });
      assert.equal(await run(8), null);
      await cmd(8, 'disable');
    } finally { await set({}); }
  });

  it('stores SDK 3.3 parts, checks changed limits and revokes both surfaces across rollback', async () => {
    const user = await db.user.create({ data: { language: 'RU' } });
    const second = await db.user.create({ data: { language: 'EN' } });
    const original = await registry.limits();
    status.state = 'live';
    status.view = CabinetView.all();
    try {
      const key = prefix + '-bundle';
      const bytes = bundleArchive(key);
      const ticket = await confirmation(bytes);
      const edit = { revision: original.revision, limits: { ...original.limits, page: 1024 } };
      await assert.rejects(registry.setLimits({ ...owner, tokenVersion: 1 }, edit), ForbiddenException);
      const saved = await registry.setLimits(owner, edit);
      await assert.rejects(registry.setLimits(owner, edit), ConflictException);
      await assert.rejects(registry.inspect(owner, bytes));
      await assert.rejects(registry.confirm(owner, bytes, ticket));
      await registry.setLimits(owner, { revision: saved.revision, limits: original.limits });
      const { id } = await registry.confirm(owner, bytes, ticket);
      assert.equal(await db.extensionPackagePart.count({ where: { installationId: id } }), 2);
      assert.equal((await registry.versions(id)).versions[0].bytes, bytes.length);
      const details = (await registry.detail(id)).current;
      assert.ok(!('index' in details));
      assert.equal(details.packageStats?.files, 6);
      assert.equal((await registry.diagnostics()).items.find(r => r.id === id)?.bytes, bytes.length);
      const command = (generation: number, action: string, more = {}) => registry.command(owner, id, {
        requestId: randomUUID(), generation, action, ...more,
      });
      const activate = (generation: number) => command(generation, 'activate', {
        sha256: details.sha256, grants: details.manifest.permissions,
      });
      await command(1, 'configure', { settings: {
        ...details.ui.defaults, audience: { language: 'all', users: [user.id], subscription: 'all' },
      } });
      status.view = CabinetView.of(['web.extension-tabs', 'web.extension-placements', 'web.extension-studio-v2'], 'old');
      await assert.rejects(activate(2));
      status.view = CabinetView.all();
      await activate(2);
      const admin = (revision: number, path = 'assets/admin.png') =>
        registry.adminAsset(id, { slot: 'admin.tabs', revision: String(revision), path });
      const cabinet = (userId: string, path = 'assets/user.png') => registry.cabinetAsset(bundleHeaders, {
        id, slot: 'cabinet.tabs', identity: { userId }, revision: 3, path,
      });
      assert.deepEqual((await admin(3)).bytes, testPng());
      assert.equal((await cabinet(user.id)).base64, testPng(8).toString('base64'));
      await assert.rejects(cabinet(second.id));
      await assert.rejects(cabinet(user.id, 'assets/admin.png'));
      await assert.rejects(admin(3, 'assets/user.png'));
      await command(3, 'disable');
      await assert.rejects(cabinet(user.id));
      await assert.rejects(admin(3));
      const update = bundleArchive(key, false, '1.1.0', testPng(16));
      await registry.confirm(owner, update, await confirmation(update));
      await command(5, 'rollback');
      await activate(6);
      await assert.rejects(admin(3));
      assert.deepEqual((await admin(7)).bytes, testPng());
      await command(7, 'uninstall');
      await assert.rejects(admin(7));
    } finally {
      const current = await registry.limits();
      if (current.limits.page !== original.limits.page) {
        await registry.setLimits(owner, { revision: current.revision, limits: original.limits });
      }
      await db.user.deleteMany({ where: { id: { in: [user.id, second.id] } } });
      status.state = 'quiet';
      status.view = CabinetView.all();
    }
  });

  it('preflights the target panel and rolls back a disabled installation by exact digest', async () => {
    const key = prefix + '-restore';
    const bytes = ['1.0.0', '1.0.1', '1.1.0'].map(v => noticeArchive(key, v));
    const { id } = await registry.confirm(owner, bytes[0], await confirmation(bytes[0]));
    for (const archive of bytes.slice(1)) await registry.confirm(owner, archive, await confirmation(archive));
    const head = await registry.versions(id);
    assert.equal(head.versions.length, 3);
    const first = head.versions.find(v => v.version === '1.0.0')!;
    assert.equal(first.bytes, bytes[0].length);
    assert(!JSON.stringify(head).includes('archive'));
    await assert.rejects(registry.versions(id, '-1'));
    await assert.rejects(registry.diagnostics('v8'));
    const check = await registry.diagnostics('9.9.9.9');
    const item = check.items.find(r => r.id === id);
    assert.equal(item?.bytes, bytes.reduce((n, file) => n + file.length, 0));
    assert.equal(item?.versions, 3);
    assert(!JSON.stringify(check).includes('settings'));
    assert.equal((await registry.inspect(owner, bytes[0])).preflight.invalidUpdate, true);
    const restore = (generation:number, sha256 = first.sha256) => registry.command(owner, id, {
      requestId: randomUUID(), generation, action:'rollback', target:{ version:first.version, sha256 },
    });
    await assert.rejects(restore(3,'a'.repeat(64)), ConflictException);
    const { generation } = await restore(3);
    const restored = await registry.detail(id);
    assert.equal(restored.currentVersion, '1.0.0');
    assert.equal(restored.previousVersion, '1.1.0');
    assert.equal(restored.enabled, false);
    await assert.rejects(restore(3), ConflictException);
    await registry.command(owner, id, {
      requestId: randomUUID(), generation, action:'activate', grants, sha256:first.sha256,
    });
    const old = process.env.REZEIS_EXTENSIONS_SAFE_MODE;
    process.env.REZEIS_EXTENSIONS_SAFE_MODE = '1';
    try {
      assert.deepEqual(await registry.dashboard(), []);
      assert.equal((await registry.diagnostics()).recovery, true);
      assert.equal((await registry.detail(id)).enabled, true);
      await assert.rejects(registry.inspect(owner, bytes[0]), ConflictException);
      await registry.command(owner, id, { action:'disable', generation:generation+1, requestId:randomUUID() });
      await assert.rejects(registry.command(owner, id, {
        requestId:randomUUID(), generation:generation+2, action:'activate', grants, sha256:first.sha256,
      }), ConflictException);
    } finally {
      if (old === undefined) delete process.env.REZEIS_EXTENSIONS_SAFE_MODE;
      else process.env.REZEIS_EXTENSIONS_SAFE_MODE = old;
    }
  });
});
