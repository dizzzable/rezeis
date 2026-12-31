import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { PrismaService } from '../src/common/prisma/prisma.service';
import type { Storage50 } from '../src/modules/extensions/platform-spec50';
import { Prisma } from '@prisma/client';
import { table50, lockedCatalog50, saveCatalog50 } from '../src/modules/extensions/storage50-schema';
import { rowBytes50 } from '../src/modules/extensions/storage50-query';
import { export70, restore70, upload70, download70, chunk70 } from '../src/modules/extensions/backup70';
import { schema50, type Tx50 } from '../src/modules/extensions/storage50-schema';
import {
  dropStorage50, ensureStorage50, executeStorage50, exportStorage50, restoreStorage50, statsStorage50,
} from '../src/modules/extensions/storage50';

const url = process.env.TEST_DATABASE_URL;
const initial: Storage50 = { version: 1, maxRows: 100, maxBytes: 65536, tables: [
  { name: 'heroes', columns: [{ name: 'name', type: 'text' }, { name: 'xp', type: 'int' },
      { name: 'online', type: 'bool' }], indexes: ['name', 'xp'] },
  { name: 'items', columns: [{ name: 'owner', type: 'text', references: 'heroes' }], indexes: ['owner'] },
] };
const put = (id: string, values: object = { xp: 1 }) => ({ op: 'put', table: 'heroes', id, values });
const get = (id: string) => ({ op: 'get', table: 'heroes', id });
const list = { op: 'list', table: 'heroes', orderBy: 'xp', desc: true };
const alice = 'personal:a';

(url ? describe : describe.skip)('SDK 5.0 private database', () => {
  const key = randomUUID();
  const created: string[] = [];
  let db: PrismaService;
  const run = <T>(fn: (tx: Tx50) => Promise<T>) => db.$transaction(fn, { timeout: 15000 });
  const execute = (id: string, operations: unknown, principal = alice, spec = initial) =>
    run(tx => executeStorage50(tx, id, spec, principal, operations));
  const enable = (id: string, enabled: boolean) => db.extensionInstallation.update({
    where: { id }, data: { enabled, grants: enabled ? ['platform.storage', 'platform.shared'] : [] },
  });
  const setup = async (spec = initial) => {
    const id = randomUUID();
    await db.extensionInstallation.create({ data: {
      id, extensionId: 'org.example.p' + id, publisher: 'local', currentVersion: '1.0.0',
    } });
    created.push(id);
    await run(tx => ensureStorage50(tx, id, spec));
    await enable(id, true);
    return id;
  };
  before(async () => {
    process.env.DATABASE_URL = url;
    db = new PrismaService();
    await db.$connect();
  });
  after(async () => {
    try {
      for (const id of created) {
        await enable(id, false);
        await run(tx => dropStorage50(tx, id));
        await db.extensionInstallation.delete({ where: { id } });
      }
    } finally { await db.$disconnect(); }
  });

  it('persists 64-column SDK 6 rows under the operator cap and restores them without sharing scopes', async () => {
    const columns = Array.from({ length: 64 }, (_, n) => ({ name: 'col_' + n, type: 'int' as const }));
    const spec = { version: 1, maxRows: 100_000, maxBytes: 64 * 1024 * 1024, tables: [{ name: 'heroes', columns }] };
    const id = await setup(spec);
    const values = Object.fromEntries(columns.map(({name}, n) => [name, n]));
    await run(tx => executeStorage50(tx, id, spec, alice, [put('a', values)], { maxRows: 1, maxBytes: 8192 }));
    await assert.rejects(run(tx => executeStorage50(tx, id, spec, alice, [put('b', values)], { maxRows: 1, maxBytes: 8192 })));
    assert.deepEqual(await execute(id, [get('a')], 'personal:b', spec), [[]]);
    await enable(id, false);
    const bytes = await run(tx => exportStorage50(tx, id, key));
    await run(tx => restoreStorage50(tx, id, spec, bytes, key));
    await enable(id, true);
    assert.deepEqual(await execute(id, [get('a')], alice, spec), [[{ id: 'a', ...values }]]);
  });

  it('streams >16 MiB, rejects stale, reordered or truncated data, and swaps the schema atomically', async () => {
    const spec = { ...initial, maxRows: 30_000, maxBytes: 32 * 1024 * 1024 };
    const id = await setup(spec);
    await run(async tx => {
      const current = await lockedCatalog50(tx, id, 'online');
      assert.ok(current);
      const [stats] = await tx.$queryRaw<{ rows: number; bytes: number }[]>(Prisma.sql`
        WITH added AS (INSERT INTO ${table50(id, 'heroes')} AS t (principal, id, c_name)
          SELECT repeat('a',64), i::text, repeat('x',1024) FROM generate_series(1,16000) AS i RETURNING ${rowBytes50} AS bytes)
        SELECT count(*)::int AS rows, sum(bytes)::int AS bytes FROM added`);
      await saveCatalog50(tx, id, { ...current, ...stats });
    });
    await enable(id, false);
    await assert.rejects(run(tx => exportStorage50(tx, id, key)));
    const copy = await download70(id, file => run(tx => export70(tx, id, key, file)));
    const chunks: Buffer[] = [];
    for await (const part of copy.stream) chunks.push(part);
    const archive = Buffer.concat(chunks);
    assert.equal(archive.length, copy.length);
    assert.ok(archive.length > 16 * 1024 * 1024);
    assert.ok(!archive.includes(Buffer.from('x'.repeat(64))));
    await run(tx => dropStorage50(tx, id));
    await run(tx => ensureStorage50(tx, id, spec));
    const load = async (data: Buffer, secret: string) => {
      let token: string | undefined;
      const restore = async (file: Parameters<typeof restore70>[4]) => run(tx => restore70(tx, id, spec, secret, file));
      for (let offset = 0; offset < data.length; offset += chunk70) {
        const input = { token, offset, total: data.length };
        const chunk = data.subarray(offset, offset + chunk70);
        if (offset === chunk70) {
          await assert.rejects(upload70('other', input, chunk, restore));
          await assert.rejects(upload70(id, { ...input, offset: offset + chunk70 }, chunk, restore));
        }
        ({ token } = await upload70(id, input, chunk, restore));
      }
    };
    await assert.rejects(load(archive, randomUUID()));
    await assert.rejects(load(archive.subarray(0, -1), key));
    assert.equal((await run(tx => statsStorage50(tx, id))).rows, 0);
    await load(archive, key);
    assert.equal((await run(tx => statsStorage50(tx, id))).rows, 16000);
    await enable(id, true);
    assert.deepEqual(await execute(id, [get('1')], alice, spec), [[]]);
  });

  it('creates real tables and indexes and scopes both rows and links by installation and principal', async () => {
    const id = await setup();
    const second = await setup();
    const name = "O'Reilly $99";
    const rows = await execute(id, [
      { op: 'put', table: 'items', id: 'tool', values: { owner: 'one' } },
      put('one', { name, xp: 2, online: true }), put('two'),
      { ...list, where: { name } }, { ...list, limit: 1 }, get('two'),
    ]);
    assert.deepEqual(rows[3], [{ id: 'one', name, xp: 2, online: true }]);
    assert.deepEqual(rows[3], rows[4]);
    assert.deepEqual(rows[5], [{ id: 'two', name: null, xp: 1, online: null }]);
    assert.deepEqual(await execute(id, [list], 'personal:b'), [[]]);
    assert.deepEqual(await execute(id, [list], 'shared:all'), [[]]);
    assert.deepEqual(await execute(second, [list]), [[]]);
    await assert.rejects(execute(id, [{ op: 'put', table: 'items', id: 'tool', values: { owner: 'one' } }], 'personal:b'));
    assert.deepEqual(await execute(id, [put('one', { online: false })]), [[{ ...rows[3][0], online: false }]]);
    assert.deepEqual(await execute(id, [{ op: 'patch', table: 'heroes', id: 'two', values: { xp: -1 } }]),
      [[{ id: 'two', name: null, online: null, xp: -1 }]]);
    const catalog = await db.$queryRaw<{ tablename: string }[]>`
      SELECT tablename FROM pg_catalog.pg_indexes WHERE schemaname = ${schema50(id)}`;
    assert.equal(catalog.filter(i => i.tablename === 't_heroes').length, 3);
    const wide = '語'.repeat(1024);
    await execute(id, [put('multi', { name: wide })]);
    const [filtered] = await execute(id, [{ ...list, where: { name: wide }, orderBy: 'name' }]);
    assert.equal(filtered[0].name, wide);
    await assert.rejects(execute(id, [{ op: 'delete', table: 'heroes', id: 'one' }]));
    assert.deepEqual(await execute(id, [
      { op: 'delete', table: 'heroes', id: 'one' }, { op: 'delete', table: 'items', id: 'tool' },
    ]), [[{ id: 'one' }], [{ id: 'tool' }]]);
  });

  it('orders by the declared physical column even if an output alias uses its generated name', async () => {
    const spec = { ...initial, tables: [{ ...initial.tables[0], columns: [
      ...initial.tables[0].columns, { name: 'c_xp', type: 'int' as const },
    ] }] };
    const id = await setup(spec);
    const rows = await execute(id, [put('a', { xp: 1, c_xp: 9 }), put('b', { xp: 2, c_xp: 2 }), list], alice, spec);
    assert.deepEqual(rows[2].map(r => r.id), ['b', 'a']);
  });

  it('rolls back a whole batch even if the caller catches its failure, and serializes the final quota slot', async () => {
    const spec = { ...initial, maxRows: 1, maxBytes: 1024 };
    const id = await setup(spec);
    await run(async tx => {
      await assert.rejects(executeStorage50(tx, id, spec, alice, [put('a'), put('b')]));
      assert.equal((await statsStorage50(tx, id)).rows, 0);
    });
    await assert.rejects(execute(id, [put('big', { name: '語'.repeat(512) })], alice, spec));
    const results = await Promise.allSettled(['a','b'].map(row => execute(id, [put(row)], alice, spec)));
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    const stats = await run(tx => statsStorage50(tx, id));
    assert.equal(stats.rows, 1);
    assert.ok(stats.bytes > 0 && stats.bytes < 1024);
    const [row] = await execute(id, [list], alice, spec);
    await execute(id, [{ ...get(String(row[0].id)), op: 'delete' }], alice, spec);
    assert.equal((await run(tx => statsStorage50(tx, id))).bytes, 0);
  });

  it('refuses undeclared fields, invalid bindings, unauthorised scopes, wrong versions and oversized replies', async () => {
    const id = await setup();
    for (const wrong of [
      { ...list, table: 'not_registered' }, { ...list, table: 'other.heroes' }, { ...list, orderBy: 'online' },
      { ...list, where: { principal: alice } }, { ...list, where: { online: true } },
      { ...list, sql: 'SELECT 1' }, put('n', { xp: 4.5 }), put('n', { xp: '1' }), put('n', { id: 'other' }),
      put('n', { online: 1 }), put('n', { xp: { arg: 0 } }), put('n', { unknown: null }),
    ]) await assert.rejects(execute(id, [wrong]));
    await assert.rejects(execute(id, [list], ''));
    await assert.rejects(execute(id, [list], alice, { ...initial, maxBytes: 65537 }));
    await assert.rejects(execute(id, [put('x', { name: '語'.repeat(1024) }), ...Array(24).fill(get('x'))]));
    assert.deepEqual(await execute(id, [list]), [[]]);
    await assert.rejects(run(tx => ensureStorage50(tx, id, initial)));
    await db.extensionInstallation.update({ where: { id }, data: { grants: ['platform.storage'] } });
    await assert.rejects(execute(id, [list], 'shared:all'));
    await db.extensionInstallation.update({ where: { id }, data: { grants: ['game.state'] } });
    await assert.rejects(execute(id, [list]));
    await enable(id, false);
    await assert.rejects(execute(id, [list]));
  });

  it('migrates only additively, rolls back to a known projection and preserves newer columns across upserts', async () => {
    const id = await setup();
    const next: Storage50 = { ...initial, version: 3, tables: [
      { ...initial.tables[0], columns: [...initial.tables[0].columns, { name: 'rank', type: 'int' }],
        indexes: ['rank', 'xp', 'name'] },
      initial.tables[1], { name: 'badges', columns: [{ name: 'active', type: 'bool' }] },
    ] };
    const install = async (spec: Storage50) => {
      await enable(id, false);
      await run(tx => ensureStorage50(tx, id, spec));
      await enable(id, true);
    };
    await execute(id, [put('a', { name: 'Ada' })]);
    await install(next);
    assert.deepEqual(await execute(id, [get('a')], alice, next),
      [[{ id: 'a', name: 'Ada', xp: null, online: null, rank: null }]]);
    await execute(id, [put('a', { rank: 7 }), { op: 'put', table: 'badges', id: 'a', values: { active: true } }], alice, next);
    await install(initial);
    await assert.rejects(execute(id, [get('a')], alice, next));
    await assert.rejects(execute(id, [put('a', { rank: 0 })]));
    assert.deepEqual(await execute(id, [put('a', { xp: 2 })]), [[{ id: 'a', name: 'Ada', xp: 2, online: null }]]);
    await assert.rejects(install({ ...initial, version: 2 }));
    await assert.rejects(install({ ...initial, version: 4 }));
    await assert.rejects(install({ ...next, version: 4, tables: [
      { ...next.tables[0], columns: next.tables[0].columns.map(c => c.name === 'rank' ? { ...c, type: 'text' } : c) },
      ...next.tables.slice(1),
    ] }));
    await install(next);
    const [a, badges] = await execute(id, [get('a'), { op: 'list', table: 'badges' }], alice, next);
    assert.deepEqual(a, [{ id: 'a', name: 'Ada', xp: 2, online: null, rank: 7 }]);
    assert.deepEqual(badges, [{ id: 'a', active: true }]);
  });

  it('authenticates backups, rejects cross-installation restores and restores cyclic references atomically', async () => {
    const cyclic: Storage50 = { ...initial, tables: [
      { ...initial.tables[0], columns: [...initial.tables[0].columns, { name: 'weapon', type: 'text', references: 'items' }] },
      initial.tables[1],
    ] };
    const id = await setup(cyclic);
    const second = await setup(cyclic);
    const exported = () => run(tx => exportStorage50(tx, id, key));
    const restore = (target: string, data: Buffer, secret = key) => run(tx => restoreStorage50(tx, target, cyclic, data, secret));
    const drop = () => run(tx => dropStorage50(tx, id));
    const guest = 'personal:b';
    const batch = [put('a', { name: 'А', weapon: 'blade' }), { op: 'put', table: 'items', id: 'blade', values: { owner: 'a' } }];
    const original = await execute(id, batch, alice, cyclic);
    await execute(id, [put('a', { name: 'Б' })], guest, cyclic);
    const stats = await run(tx => statsStorage50(tx, id));
    await assert.rejects(exported());
    await assert.rejects(drop());
    await enable(id, false);
    const archive = await exported();
    const altered = Buffer.from(archive);
    altered[altered.length - 4] ^= 1;
    await assert.rejects(restore(id, altered));
    await assert.rejects(restore(id, archive, randomUUID()));
    await enable(second, false);
    await assert.rejects(restore(second, archive));
    assert.deepEqual(await exported(), archive);
    await enable(id, true);
    await assert.rejects(restore(id, archive));
    await execute(id, [put('a', { name: 'Changed' })], alice, cyclic);
    await enable(id, false);
    await restore(id, archive);
    assert.deepEqual(await exported(), archive);
    await drop();
    await drop();
    assert.equal((await run(tx => statsStorage50(tx, id))).tables, 0);
    await restore(id, archive);
    assert.deepEqual(await run(tx => statsStorage50(tx, id)), stats);
    await enable(id, true);
    assert.deepEqual(await execute(id, [get('a'), { op: 'get', table: 'items', id: 'blade' }], alice, cyclic), original);
    assert.equal((await execute(id, [get('a')], guest, cyclic))[0][0].name, 'Б');
    await db.extensionInstallation.update({ where: { id }, data: { enabled: false, removed: true, grants: [] } });
    await drop();
    const [ns] = await db.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count FROM pg_catalog.pg_namespace WHERE nspname = ${schema50(id)}`;
    assert.equal(ns.count, 0);
  });
});
