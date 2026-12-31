import { executeStorage50, statsStorage50 } from '../src/modules/extensions/storage50';
import { export70 } from '../src/modules/extensions/backup70';
import { open, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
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
    routes: [{ name: 'list', trigger: 'api', scope: 'personal', operations: [{ op: 'list', table: 'items' }] }],
    fullstack: {
      trust: 'server',
      service: { id: 'offers', version: '1.0.0' },
      integrations: [{ route: 'lookup', fields: ['topic'], result: ['status'] }],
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
          apiVersion: '8.0',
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

(database ? describe : describe.skip)('SDK 8 workspace', () => {
  const key = randomUUID();
  const config = new ConfigService({ REZEIS_CRYPT_KEY: key, REZEIS_EXTENSIONS_PREVIEW: true });
  const actor = { id: randomUUID(), tokenVersion: 0 } as CurrentAdminInterface;
  const peers = {
    surfaceStatus: async () => ({ state: 'live', view: CabinetView.all() }),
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
        'web.extension-cards,web.extension-compute,web.extension-packages-v33,web.extension-business-v35,web.extension-canvas-v1,web.extension-runtime-v40,web.extension-platform-v50,web.extension-fullstack-v60,web.extension-catalog-v70,web.extension-forms-v80',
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

  it('keeps form grants, secrets and guest integration calls separate', async () => {
    const legacy = {
      ...headers,
      'x-reiwa-capabilities': headers['x-reiwa-capabilities'].replace(',web.extension-forms-v80', ''),
    };
    assert.equal(await call({ type: 'list' }, user, legacy), null);
    assert.equal(await call({ type: 'list' }, other), null);
    assert.equal(await call({ ...submit(), values: { topic: 'sample', password: 'no' } }), null);
    assert.equal(await call({ ...submit(), form: 'external', host: 'wrong.example.org' }), null);
    assert.equal(
      await games.platform(headers, {
        identity: { userId: user },
        input: { id, revision: generation, requestId: randomUUID(), route: 'lookup', args: ['sample'] },
      }),
      null,
    );
    const cmd = submit();
    const results = await Promise.all([call(cmd), call(cmd)]);
    assert.equal(results.filter(Boolean).length, 1);
    assert.equal(await call(submit()), null);
    assert.ok(!JSON.stringify(results).includes('sample'));
    const inbox = await api.submissions(actor, id, { generation, page: 0 });
    assert.ok('items' in inbox && inbox.items[0].values?.topic === 'sample');
    assert.equal(await call({ type: 'withdraw', requestId: cmd.requestId }, other), null);
    assert.ok(await call({ type: 'withdraw', requestId: cmd.requestId }));
    await assert.rejects(
      api.submissions(actor, id, { generation, requestId: cmd.requestId, state: 'accepted', confirm: true }),
    );
    const second = submit();
    assert.ok(await call(second));
    await api.submissions(actor, id, {
      generation,
      requestId: second.requestId,
      state: 'accepted',
      confirm: true,
    });
    const cleared = await api.submissions(actor, id, { generation, page: 0 });
    assert.ok('items' in cleared && cleared.items.every((r) => !r.values));
  });

  it('revokes an in-flight submission before disable returns', async () => {
    await db.$transaction((tx) =>
      executeStorage50(tx, id, spec.platform!.storage, 'participant', [
        { op: 'put', table: 'items', id: 'saved', values: { xp: 17, parent: 'saved' } },
      ]),
    );
    // Hold the exact row lock used by a submission until disable is waiting on it.
    // The operator must revoke the request even when its insert was not yet visible.
    const requestId = randomUUID();
    let disable!: ReturnType<typeof registry.command>;
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM extension_installations WHERE id=${id} FOR UPDATE`;
      const player = await tx.extensionPlayer.findFirstOrThrow({ where: { installationId: id, userId: user } });
      await tx.$executeRaw`INSERT INTO extension_submissions80
        (request_id,installation_id,generation,player_id,form_id,state,delivery,payload)
        VALUES (${requestId},${id},${generation},${player.id},'support','pending','local',${Buffer.alloc(64)})`;
      disable = registry.command(actor, id, { action: 'disable', generation, requestId: randomUUID() });
      for (let n = 0; n < 100; n++) {
        const waiting = await tx.$queryRaw<unknown[]>`SELECT 1 FROM pg_stat_activity
          WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))`;
        if (waiting.length) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.fail('disable did not wait for the in-flight submission');
    });
    generation = (await disable).generation;
    const [closed] = await db.$queryRaw<{ state: string; cleared: boolean }[]>`
      SELECT state, payload IS NULL AS cleared FROM extension_submissions80 WHERE request_id=${requestId}`;
    assert.deepEqual(closed, { state: 'withdrawn', cleared: true });
  });

  it('copies a real row into the trial, exercises both projections, rejects a removed field and rolls back all DDL', async () => {
    const updated = structuredClone(spec);
    const storage = updated.platform!.storage;
    storage.version = 2;
    storage.tables[0].columns.push({ name: 'title', type: 'text' });
    const trial = async () => {
      const bytes = build('1.0.1', updated);
      const review = await registry.inspect(actor, bytes);
      return registry.trial(actor, id, { generation, version: '1.0.1', sha256: review.sha256 }, bytes);
    };
    const report = await trial();
    assert.equal(report.rows, 1);
    assert.equal(report.status, 'passed');
    storage.tables[0].columns.shift();
    assert.equal((await trial()).status, 'blocked');
    assert.equal((await db.$transaction((tx) => statsStorage50(tx, id))).version, 1);
  });

  it('only accepts the archived bytes for a previously installed version after rollback', async () => {
    const bytes = build('1.0.1');
    const inspected = await registry.inspect(actor, bytes);
    generation = (await registry.confirm(actor, bytes, { requestId: randomUUID(), review: inspected.review }))
      .generation;
    generation = (await registry.command(actor, id, { action: 'rollback', generation, requestId: randomUUID() }))
      .generation;
    const valid = await registry.inspect(actor, bytes);
    assert.equal(valid.preflight.invalidUpdate, false);
    const input = { generation, version: '1.0.1', sha256: valid.sha256 };
    assert.equal((await registry.trial(actor, id, input)).status, 'passed');
    assert.equal((await registry.trial(actor, id, input, bytes)).status, 'passed');
    const changed = structuredClone(spec);
    changed.platform!.fullstack!.forms![0].fields[0].required = false;
    const otherBytes = build('1.0.1', changed);
    const altered = await registry.inspect(actor, otherBytes);
    assert.equal(altered.preflight.invalidUpdate, true);
    await assert.rejects(registry.trial(actor, id, { ...input, sha256: altered.sha256 }, otherBytes));
    await assert.rejects(registry.confirm(actor, otherBytes, { requestId: randomUUID(), review: altered.review }));
  });

  it('shares encrypted upload state between clients, checks owner and expiry, commits once', async () => {
    const path = join(tmpdir(), randomUUID());
    const f = await open(path, 'wx+', 0o600);
    let bytes: Buffer;
    try {
      const size = await db.$transaction((tx) => export70(tx, id, key, f));
      bytes = Buffer.alloc(size);
      await f.read(bytes, 0, size, 0);
    } finally {
      await f.close();
      await unlink(path);
    }
    const second = new PrismaService();
    await second.$connect();
    try {
      const otherApi = new AdminPlatform50Controller(second, config);
      const stage = (controller: AdminPlatform50Controller) =>
        controller.stage(actor, id, { generation, total: bytes.length, offset: 0 }, {
          buffer: bytes,
        } as Express.Multer.File);
      const snapshot = await api.download(actor, id, { generation });
      assert.ok('token' in snapshot);
      assert.deepEqual(await otherApi.download(actor, id, { generation }), snapshot);
      const slice = await otherApi.download(actor, id, { generation, token: snapshot.token, offset: 0 });
      assert.ok('getStream' in slice);
      const pieces: Buffer[] = [];
      for await (const part of slice.getStream()) pieces.push(part);
      assert.equal(Buffer.concat(pieces).subarray(0, 8).toString(), 'RZX70DB1');
      await assert.rejects(
        api.download({ ...actor, tokenVersion: 9 }, id, { generation, token: snapshot.token, offset: 0 }),
      );
      await assert.rejects(
        otherApi.commitArchive(actor, id, {
          generation,
          token: snapshot.token,
          digest: snapshot.digest,
          confirm: true,
        }),
      );
      const first = await stage(api);
      assert.deepEqual(await stage(otherApi), first);
      const digest = createHash('sha256').update(createHash('sha256').update(bytes).digest()).digest('hex');
      const apply = { generation, token: first.token, digest, confirm: true };
      await assert.rejects(otherApi.commitArchive(actor, id, { ...apply, digest: '0'.repeat(64) }));
      await assert.rejects(otherApi.commitArchive({ ...actor, tokenVersion: 1 }, id, apply));
      await db.$executeRaw`UPDATE extension_transfers80 SET expires_at=now()-interval '1 second' WHERE token=${first.token}`;
      await assert.rejects(otherApi.commitArchive(actor, id, apply));
      const next = await stage(api);
      assert.notEqual(next.token, first.token);
      apply.token = next.token;
      await second.$executeRaw`UPDATE extension_chunks80 SET payload=set_byte(payload,0,get_byte(payload,0)#1) WHERE token=${next.token}`;
      await assert.rejects(otherApi.commitArchive(actor, id, apply));
      const reset = await api.stage(actor, id, { generation, total: bytes.length, offset: 0, reset: 'true' }, {
        buffer: bytes,
      } as Express.Multer.File);
      apply.token = reset.token;
      assert.deepEqual(await otherApi.commitArchive(actor, id, apply), {
        applied: true,
        generation: generation + 1,
      });
      await assert.rejects(api.commitArchive(actor, id, apply));
      assert.equal((await db.$transaction((tx) => statsStorage50(tx, id))).rows, 1);
    } finally {
      await second.$disconnect();
    }
  });
});
