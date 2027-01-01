import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { ConfigService } from '@nestjs/config';
import { zipSync } from 'fflate';
import { PrismaService } from '../src/common/prisma/prisma.service';
import type { CurrentAdminInterface } from '../src/modules/auth/interfaces/current-admin.interface';
import { CabinetView } from '../src/modules/reiwa-peers/cabinet-capabilities';
import type { ReiwaPeerRegistry } from '../src/modules/reiwa-peers/reiwa-peer-registry.service';
import { AdminGame35Controller } from '../src/modules/extensions/admin-game35.controller';
import { AdminPlatform50Controller } from '../src/modules/extensions/admin-platform50.controller';
import { businessGrants35, type Business35 } from '../src/modules/extensions/business35';
import { ExtensionRegistryService } from '../src/modules/extensions/extension-registry.service';
import { Game35Service } from '../src/modules/extensions/game35.service';
import { dropStorage50 } from '../src/modules/extensions/storage50';

const database = process.env.TEST_DATABASE_URL;
const label = { ru: 'Служба', en: 'Service' };
const spec: Business35 = {
  sdk70: true,
  sdk90: true,
  app: true,
  schema: 1,
  moves: [],
  rewards: [],
  leaderboard: false,
  events: [],
  readUser: false,
  readSubscription: false,
  runtime: {
    width: 640,
    height: 320,
    placements: ['profile'],
    js: '/* app */',
    html: '',
    css: '',
    surface: '2d',
    audio: false,
    inputs: [],
    inventory: 0,
    rooms: 0,
  },
  platform: {
    ui: 'dom',
    storage: {
      version: 1,
      maxBytes: 8192,
      maxRows: 10,
      tables: [
        {
          name: 'items',
          columns: [
            { name: 'xp', type: 'int' },
            { name: 'parent', type: 'text', references: 'items' },
          ],
        },
      ],
    },
    routes: [
      { name: 'list', trigger: 'api', scope: 'personal', operations: [{ op: 'list', table: 'items' }] },
    ],
    fullstack: {
      trust: 'server',
      service: { id: 'offers', version: '1.0.0' },
      integrations: [{ route: 'lookup', fields: ['topic'], result: ['status'] }],
      receipts: true,
      forms: [
        { id: 'support', title: label, fields: [{ name: 'topic', label, type: 'text', required: true }] },
        {
          id: 'external',
          title: label,
          route: 'lookup',
          fields: [{ name: 'topic', label, type: 'text', required: true }],
        },
      ],
    },
  },
};
const extensionId = 'org.test.a' + randomUUID();
function build(version = '1.0.0', model = spec) {
  const json = (v: unknown) => Buffer.from(JSON.stringify(v));
  return Buffer.from(
    zipSync(
      {
        'manifest.json': json({
          manifestVersion: 1,
          apiVersion: '9.0',
          type: 'module',
          kind: 'app',
          id: extensionId,
          version,
          publisher: 'test',
          name: label,
          permissions: ['ui.cabinet.profile', ...businessGrants35(model)],
        }),
        'ui.json': json({
          component: 'app',
          slots: ['cabinet.profile'],
          business: model,
          defaults: { tone: 'info', message: label },
        }),
      },
      { level: 0, mtime: new Date(2000, 0, 1) },
    ),
  );
}

(database ? describe : describe.skip)('SDK 9 workflow', () => {
  const key = randomUUID();
  const config = new ConfigService({ REZEIS_CRYPT_KEY: key, REZEIS_EXTENSIONS_PREVIEW: true });
  const actor = { id: randomUUID(), tokenVersion: 0 } as CurrentAdminInterface;
  const peers = {
    surfaceStatus: async () => ({ state: 'live', version: '0.9.7.77', view: CabinetView.all() }),
  } as unknown as ReiwaPeerRegistry;
  const user = randomUUID(),
    other = randomUUID();
  let db: PrismaService;
  let registry: ExtensionRegistryService;
  let id: string;
  let generation: number;
  let games: Game35Service;
  let headers: Record<string, string>;
  let api: AdminPlatform50Controller;
  const lookup = { alias: 'lookup', url: 'https://integrations.example.org/v1/lookup', secret: randomUUID() };
  before(async () => {
    process.env.DATABASE_URL = database;
    db = new PrismaService();
    await db.$connect();
    await db.adminUser.create({
      data: { id: actor.id, login: actor.id, loginNormalized: actor.id, role: 'DEV', passwordHash: 'unused' },
    });
    await db.user.createMany({ data: [user, other].map((id) => ({ id })) });
    registry = new ExtensionRegistryService(db, config, peers);
    const bytes = build();
    const inspected = await registry.inspect(actor, bytes);
    id = (await registry.confirm(actor, bytes, { requestId: randomUUID(), review: inspected.review })).id;
    const detail = await registry.detail(id);
    const saved = await new AdminGame35Controller(db, config).save(actor, id, {
      generation: detail.generation,
      policy: {
        grants: businessGrants35(spec),
        planIds: [],
        paidOnly: false,
        attemptsPerDay: 4,
        minAgeDays: 0,
        scheduleHours: 1,
        budgets: [],
      },
    });
    await new AdminPlatform50Controller(db, config).change(actor, id, {
      generation: saved.generation,
      action: 'configure',
      quota: 10,
      disabled: [],
      confirm: true,
      endpoints: [],
      fullstack: {
        trust: 'server',
        hooks: [],
        maxRows: 10,
        maxBytes: 8192,
        tables: 1,
        columns: 2,
        routes: 2,
        integrations: [lookup],
      },
    });
    generation = (
      await registry.command(actor, id, {
        action: 'activate',
        generation: saved.generation + 1,
        sha256: detail.current.sha256,
        grants: detail.current.manifest.permissions,
        requestId: randomUUID(),
      })
    ).generation;
    api = new AdminPlatform50Controller(db, config);
    games = new Game35Service(db, config, peers);
    headers = {
      'x-reiwa-client': 'surface=api; version=0.9.7.77; instance=reiwa',
      'x-reiwa-capabilities':
        'web.extension-cards,web.extension-compute,web.extension-packages-v33,web.extension-business-v35,web.extension-canvas-v1,web.extension-runtime-v40,web.extension-platform-v50,web.extension-fullstack-v60,web.extension-catalog-v70,web.extension-forms-v80,web.extension-sdk-v90',
    };
    const joined = await games.play(headers, {
      identity: { userId: user },
      input: {
        id,
        revision: generation,
        action: 'join',
        sequence: 0,
        subscriptionId: null,
        requestId: randomUUID(),
      },
    });
    assert.equal(joined?.reason, null);
  });
  after(async () => {
    if (id) {
      await db.extensionInstallation.update({ where: { id }, data: { enabled: false } });
      await db.$transaction((tx) => dropStorage50(tx, id));
      await db.extensionInstallation.delete({ where: { id } });
    }
    await db.adminAuditLog.deleteMany({ where: { adminUserId: actor.id } });
    await db.adminUser.delete({ where: { id: actor.id } });
    await db.supportTicket.deleteMany({ where: { userId: user } });
    await db.transaction.deleteMany({ where: { userId: { in: [user, other] } } });
    await db.subscription.deleteMany({ where: { userId: user } });
    await db.user.deleteMany({ where: { id: { in: [user, other] } } });
    await db.$disconnect();
  });

  const call = (command: unknown, userId = user, cap = headers) =>
    games.play(cap, {
      identity: { userId },
      input: {
        action: 'forms',
        id,
        revision: generation,
        sequence: 1,
        command,
      },
    });
  const submit = (requestId = randomUUID()) => ({
    type: 'submit',
    form: 'support',
    requestId,
    host: null,
    confirm: true,
    values: { topic: 'sample' },
  });

  it('isolates host capability checks and anonymizes offline reports', async () => {
    const old = {
      ...headers,
      'x-reiwa-capabilities': headers['x-reiwa-capabilities'].replace(',web.extension-sdk-v90', ''),
    };
    assert.equal(await call({ type: 'list' }, user, old), null);
    const report = await registry.developerSnapshot(actor);
    assert.ok(report.cabinet.capabilities.includes('web.extension-sdk-v90'));
    assert.equal(JSON.stringify(report).includes(user), false);
    assert.equal(JSON.stringify(report).includes(id), false);
    const scoped = await registry.developerSnapshot(actor, { id, generation });
    assert.ok('permissions' in scoped && scoped.permissions?.includes('fullstack.receipts'));
    assert.equal(JSON.stringify(scoped).includes('example.org'), false);
    assert.equal(JSON.stringify(scoped).includes(lookup.secret), false);
    await assert.rejects(registry.developerSnapshot(actor, { id, generation: generation + 1 }));
    await assert.rejects(registry.developerSnapshot({ ...actor, tokenVersion: 1 }));
  });

  it('returns one receipt, binds retries and isolates reviewer, member and generation', async () => {
    const cmd = submit();
    const [one, two] = await Promise.all([call(cmd), call(cmd)]);
    assert.ok(one && two);
    assert.deepEqual(one, two);
    const read = async (requestId: string) => {
      const result = await call({ type: 'receipt', requestId });
      assert.ok(result && 'forms' in result && result.forms);
      assert.equal(result.forms.share, true);
      assert.ok(!JSON.stringify(result.forms).includes('sample'));
      return result.forms.requests[0];
    };
    const first = await read(cmd.requestId);
    assert.match(first.receipt!, /^[a-f0-9]{64}$/);
    assert.equal(first.id, cmd.requestId);
    assert.equal(await call({ ...cmd, values: { topic: 'other' } }), null);
    assert.equal(await call(submit()), null);
    assert.equal(await call({ type: 'receipt', requestId: cmd.requestId }, other), null);
    const original = { generation, requestId: cmd.requestId, confirm: true };
    const decide = (state: string, field?: string) =>
      api.submissions(actor, id, { ...original, state, field });
    const colleague = { ...actor, id: randomUUID() };
    await db.adminUser.create({
      data: {
        id: colleague.id,
        login: colleague.id,
        loginNormalized: colleague.id,
        role: 'DEV',
        passwordHash: 'unused',
      },
    });
    try {
      await api.submissions(colleague, id, { ...original, state: 'claim' });
      await assert.rejects(decide('accepted'));
      await assert.rejects(decide('claim'));
      await db.adminUser.update({ where: { id: colleague.id }, data: { isActive: false } });
      const free = await api.submissions(actor, id, { generation, page: 0, owner: 'vacant' });
      assert.ok('items' in free && free.items[0]?.assignment === 'vacant');
      assert.equal('requiresClaim' in free.items[0] && free.items[0].requiresClaim, true);
      assert.equal(JSON.stringify(free).includes(colleague.id), false);
      await assert.rejects(decide('accepted'));
      await assert.rejects(decide('declined'));
      await assert.rejects(decide('clarify', 'topic'));
      await decide('claim');
      const mine = await api.submissions(actor, id, { generation, page: 0, owner: 'mine' });
      assert.ok('items' in mine && mine.items[0]?.assignment === 'mine');
      assert.equal('requiresClaim' in mine.items[0], false);
    } finally {
      await db.adminAuditLog.deleteMany({ where: { adminUserId: colleague.id } });
      await db.adminUser.delete({ where: { id: colleague.id } });
    }
    await assert.rejects(
      api.submissions({ ...actor, tokenVersion: 12 }, id, { ...original, state: 'accepted' }),
    );
    await decide('release');
    await assert.rejects(decide('clarify', 'unlisted'));
    await decide('clarify', 'topic');
    assert.equal((await read(cmd.requestId)).clarify, 'topic');
    await assert.rejects(decide('accepted'));
    const inbox = await api.submissions(actor, id, {
      generation,
      page: 0,
      owner: 'mine',
      form: 'support',
      state: 'clarify',
      requestId: cmd.requestId,
    });
    assert.ok('items' in inbox && inbox.items.length === 1 && inbox.items[0].assignment === 'mine');
    const amended = { ...submit(), replaces: cmd.requestId };
    assert.equal(await call({ ...amended, replaces: randomUUID() }), null);
    const [a, b] = await Promise.all([call(amended), call({ ...submit(), replaces: cmd.requestId })]);
    assert.equal([a, b].filter(Boolean).length, 1);
    const current = await call({ type: 'list' });
    assert.ok(current && 'forms' in current && current.forms);
    const active = current.forms.requests.filter((r) => r.state === 'pending');
    assert.equal(active.length, 1);
    assert.equal((await read(cmd.requestId)).state, 'withdrawn');
    const updated = { ...original, requestId: active[0].id };
    await api.submissions(actor, id, { ...updated, state: 'accepted' });
    await assert.rejects(api.submissions(actor, id, { ...updated, state: 'declined' }));
    assert.equal((await read(updated.requestId)).state, 'accepted');
    const closed = await api.submissions(actor, id, { generation, page: 0, state: 'accepted' });
    assert.ok('items' in closed && closed.items[0].values === null);
    assert.equal(await db.promocode.count({ where: { ownerUserId: user } }), 0);
  });

  it('releases an expired pending slot even before the worker runs', async () => {
    const old = submit();
    assert.ok(await call(old));
    await db.$executeRaw`UPDATE extension_submissions80 SET created_at=now()-interval '31 days' WHERE request_id=${old.requestId}`;
    const inbox = await api.submissions(actor, id, { generation, page: 0, requestId: old.requestId });
    assert.ok('items' in inbox && inbox.items.length === 0);
    const fresh = submit();
    assert.ok(await call(fresh));
    assert.ok(await call({ type: 'withdraw', requestId: fresh.requestId }));
  });
});
