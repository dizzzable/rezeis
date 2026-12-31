import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { ConfigService } from '@nestjs/config';
import { zipSync } from 'fflate';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { AdminGame35Controller } from '../src/modules/extensions/admin-game35.controller';
import { businessGrants35, type Business35 } from '../src/modules/extensions/business35';
import { ExtensionRegistryService } from '../src/modules/extensions/extension-registry.service';
import { Game35Service } from '../src/modules/extensions/game35.service';
import { active35, type Tx35 } from '../src/modules/extensions/game35-shared';
import { CabinetView } from '../src/modules/reiwa-peers/cabinet-capabilities';
import type { ReiwaPeerRegistry } from '../src/modules/reiwa-peers/reiwa-peer-registry.service';
import type { CurrentAdminInterface } from '../src/modules/auth/interfaces/current-admin.interface';

import { AdminPlatform50Controller } from '../src/modules/extensions/admin-platform50.controller';
import { price60, assertOffer60, hasOffer60, carryOffer60 } from '../src/modules/extensions/checkout60';
import { checkout50 } from '../src/modules/extensions/platform-checkout50';
import { dispatch50 } from '../src/modules/extensions/platform-jobs50.service';
import { dropStorage50 } from '../src/modules/extensions/storage50';
import { seal50, type Message50 } from '../src/modules/extensions/platform-webhook50';

const url = process.env.TEST_DATABASE_URL;
const label = { ru: 'Клад', en: 'Treasure' };
const headers = {
  'x-reiwa-client': 'surface=api; version=0.9.7.76; instance=reiwa',
  'x-reiwa-capabilities': 'web.extension-cards,web.extension-compute,web.extension-packages-v33,web.extension-business-v35,web.extension-canvas-v1,web.extension-runtime-v40,web.extension-platform-v50',
};
const guest = '0061736d01000000010e0160097f7f7f7f7f7f7f7f7f017f030201000504010101010606017f0041100b072103066d656d6f72790200' +
  '0a67616d655f7374617465030007636f6d7075746500000a7301710020004504404110411028020041d0012802006a360200411441f8012802' +
  '003602004118418c02280200360200411c2006360200412041fc0128020036020041e00041b70436020041b00141b00128020041d001280200' +
  '6a36020041f80141857f360200200241016a0f0b20004103460b';
function build(spec: Business35, id: string, version = '1.0.0') {
  const json = (v: unknown) => Buffer.from(JSON.stringify(v));
  return Buffer.from(zipSync({
    'manifest.json': json({ manifestVersion: 1, apiVersion: spec.platform?.fullstack ? '6.0' : '5.0', type: 'module', kind: 'game',
      id, version, publisher: 'test', name: label, permissions: ['ui.cabinet.profile', 'run.module.compute', ...businessGrants35(spec)] }),
    'ui.json': json({ component: 'compute', slots: ['cabinet.profile'], business: spec, defaults: { tone: 'info', message: label },
      compute: { modules: ['modules/main.wasm'], action: label, inputs: [{ label, min: 1, max: spec.moves.length, initial: 1 }],
        outputs: Array.from({ length: 4 }, () => ({ label })), parameters: [] } }),
    'modules/main.wasm': Buffer.from(guest, 'hex'),
  }, { level: 0, mtime: new Date(2000, 0, 1) }));
}

(url ? describe : describe.skip)('SDK 5.0 host authority', () => {
  const key = randomUUID();
  const config = new ConfigService({ REZEIS_CRYPT_KEY: key, REZEIS_EXTENSIONS_PREVIEW: true });
  const actor = { id: randomUUID(), tokenVersion: 0 } as CurrentAdminInterface;
  const peers = { surfaceStatus: async () => ({ state: 'live', view: CabinetView.all() }) } as unknown as ReiwaPeerRegistry;
  const user = randomUUID(), other = randomUUID(), name = 'org.test.p' + randomUUID();
  const targetUrl = 'https://hooks.example.org/callback';
  const secret = randomUUID();
  let db: PrismaService;
  let id: string;
  let revision = 0;
  let registry: ExtensionRegistryService;
  let admin: AdminGame35Controller;
  let platform: AdminPlatform50Controller;
  let games: Game35Service;
  const spec: Business35 = {
    moves: [{ label, cost: 0 }], schema: 1, rewards: [{ kind: 'points.credit', amount: 1, label }],
    leaderboard: false, events: [], readSubscription: false, readUser: false,
    runtime: { js: '/* example */', html: '', css: '', placements: ['profile'], width: 320, height: 240,
      surface: '2d', audio: false, inputs: [{ min: 0, max: 10 }], inventory: 5, rooms: 0 },
    platform: {
      ui: 'dom', storage: { version: 1, maxBytes: 16384, maxRows: 3,
        tables: [{ name: 'items', columns: [{ name: 'xp', type: 'int' }] }] },
      routes: [
        { name: 'read', trigger: 'api', scope: 'personal', operations: [{ op: 'list', table: 'items' }] },
        { name: 'hidden', trigger: 'api', scope: 'personal', operations: [{ op: 'list', table: 'items' }] },
        { name: 'write', trigger: 'api', scope: 'personal', operations: [
          { op: 'put', table: 'items', id: 'key', values: { xp: { arg: 0 } } }] },
        { name: 'turn', trigger: 'move', scope: 'personal', webhook: 'progress', operations: [
          { op: 'put', table: 'items', id: 'move', values: { xp: { fact: 'score' } } }] },
        { name: 'invoice', trigger: 'beforePurchase', scope: 'personal', webhook: 'billing', operations: [
          { op: 'put', table: 'items', id: 'draft', values: { xp: 1 } }] },
      ],
    },
  };
  before(async () => {
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    db = new PrismaService();
    await db.$connect();
    await db.adminUser.create({ data: { id: actor.id, login: actor.id, loginNormalized: actor.id, role: 'DEV', passwordHash: 'unused' } });
    await db.user.createMany({ data: [user, other].map(id => ({ id, points: 100 })) });
    registry = new ExtensionRegistryService(db, config, peers);
    admin = new AdminGame35Controller(db, config);
    platform = new AdminPlatform50Controller(db, config);
    games = new Game35Service(db, config, peers);
  });
  after(async () => {
    if (id) {
      await db.extensionInstallation.update({ where: { id }, data: { enabled: false } });
      await db.$transaction(tx => dropStorage50(tx, id));
      await db.extensionInstallation.delete({ where: { id } });
    }
    await db.adminAuditLog.deleteMany({ where: { adminUserId: actor.id } });
    await db.adminUser.delete({ where: { id: actor.id } });
    await db.transaction.deleteMany({ where: { userId: user } });
    await db.user.deleteMany({ where: { id: { in: [user, other] } } });
    await db.$disconnect();
  });
  async function activate() {
    const detail = await registry.detail(id);
    const policy = { grants: businessGrants35(spec), planIds: [], paidOnly: false, attemptsPerDay: 4, minAgeDays: 0,
      scheduleHours: 1, budgets: [{ kind: 'points.credit', perAction: 1, perUserDay: 5, perUserMonth: 10, totalMonth: 20 }] };
    const approved = await admin.save(actor, id, { generation: detail.generation, policy });
    assert.equal(approved.platformReady, false);
    await assert.rejects(registry.command(actor, id, { action: 'activate', generation: approved.generation,
      requestId: randomUUID(), grants: detail.current.manifest.permissions, sha256: detail.current.sha256 }));
    const settings = { generation: approved.generation, action: 'configure', quota: 20, disabled: ['hidden'],
      confirm: true, endpoints: [{ alias: 'progress', url: targetUrl, secret }] };
    await assert.rejects(platform.change(actor, id, { ...settings, endpoints: [{ alias: 'progress', url: 'https://127.0.0.1/', secret }] }));
    await platform.change(actor, id, settings);
    await assert.rejects(platform.change(actor, id, settings));
    const action = { action: 'activate', generation: approved.generation + 1, sha256: detail.current.sha256 };
    await assert.rejects(registry.command(actor, id, { ...action, requestId: randomUUID(), grants: [] }));
    const installationId = id;
    const where = { installationId };
    const prior = await db.extensionPlatform.findUniqueOrThrow({ where });
    await db.extensionPlatform.update({ where, data: { destinations: 'unreadable' } });
    const degraded = await platform.status(id);
    assert.equal(degraded.accessUnavailable, true);
    assert.deepEqual(degraded.destinations, []);
    assert.ok(!JSON.stringify(degraded).includes(secret));
    await assert.rejects(registry.command(actor, id, { ...action, requestId: randomUUID(),
      grants: detail.current.manifest.permissions }), /EXTENSION_GRANTS_REQUIRED/);
    await db.extensionPlatform.update({ where, data: { destinations: prior.destinations } });
    revision = (await registry.command(actor, id, { ...action, requestId: randomUUID(), grants: detail.current.manifest.permissions })).generation;
    assert.equal(JSON.stringify(await platform.status(id)).includes(secret), false);
  }
  const member = (userId = user) => ({ identity: { userId } });
  const play = (input: object, userId = user) => games.play(headers, { ...member(userId), input: {
    id, revision, requestId: randomUUID(), subscriptionId: null, ...input,
  } });
  const call = (route: string, args: unknown[] = [], extra = {}, userId = user) =>
    games.platform(headers, { ...member(userId), input: { id, revision, requestId: randomUUID(), route, args, ...extra } });
  const stop = () => registry.command(actor, id, { requestId: randomUUID(), generation: revision, action: 'disable' });

  it('gates SDK 5.0 on host, member, approved generation, method, consent and replay token', async () => {
    const bytes = build(spec, name);
    const review = await registry.inspect(actor, bytes);
    id = (await registry.confirm(actor, bytes, { requestId: randomUUID(), review: review.review })).id;
    await activate();
    assert.equal(await call('read'), null);
    for (const owner of [user, other]) assert.equal((await play({ action: 'join', sequence: 0 }, owner))?.reason, null);
    const old = { ...headers, 'x-reiwa-capabilities': headers['x-reiwa-capabilities'].split(',web.extension-platform')[0] };
    assert.equal(await games.platform(old, { ...member(), input: { id, revision, requestId: randomUUID(), route: 'read', args: [] } }), null);
    assert.equal(await call('hidden'), null);
    assert.equal(await call('turn'), null);
    assert.equal(await call('write', [3], { readonly: true }), null);
    assert.equal(await call('write', ['invalid']), null);
    const requestId = 'ab' + randomUUID().slice(2);
    const results = await Promise.all([call('write', [7], { requestId }), call('write', [7], { requestId })]);
    assert.equal(await call('write', [9], { requestId: requestId.toUpperCase() }), null);
    assert.equal(results.filter(Boolean).length, 1);
    assert.deepEqual((await call('read', [], { readonly: true }))?.rows, [[{ id: 'key', xp: 7 }]]);
    assert.deepEqual((await call('read', [], {}, other))?.rows, [[]]);
    const order = await db.transaction.create({ data: { userId: user, amount: 100, currency: 'RUB', purchaseType: 'NEW', gatewayType: 'PLATEGA' } });
    const game = await active35(db, id, key);
    const player = await db.extensionPlayer.findFirstOrThrow({ where: { userId: user, installationId: id } });
    await checkout50(db, game, player, new Date());
    await checkout50(db, game, player, new Date());
    assert.equal(await db.extensionCall.count({ where: { installationId: id, token: 'checkout:' + order.id } }), 1);
    assert.ok((await call('read'))?.rows[0].some(record => record.id === 'draft'));
    assert.equal(await db.extensionDelivery.count({ where: { installationId: id } }), 0,
      'a configured progress endpoint never queues events for the unconfigured billing alias');
    const destinations = seal50([
      { alias: 'progress', url: targetUrl, secret }, { alias: 'billing', url: targetUrl, secret: randomUUID() },
    ], key, id, revision);
    await db.extensionPlatform.update({ where: { installationId: id }, data: { destinations } });
    const paid = await db.transaction.create({ data: {
      userId: user, amount: 100, currency: 'RUB', purchaseType: 'NEW', gatewayType: 'PLATEGA',
    } });
    await checkout50(db, game, player, new Date());
    const invoice = await db.extensionDelivery.findFirstOrThrow({ where: {
      installationId: id, entry: 'checkout:' + paid.id,
    } });
    let allowed: boolean | undefined;
    await dispatch50(db, invoice.id, key, async (_target, _message, authorized) => {
      await db.transaction.update({ where: { id: paid.id }, data: { status: 'COMPLETED', fulfilledAt: new Date() } });
      allowed = await authorized();
      return allowed;
    });
    assert.equal(allowed, false, 'a draft settled during DNS must not be delivered as pending');
    assert.equal((await db.extensionDelivery.findUniqueOrThrow({ where: { id: invoice.id } })).status, 'canceled');

    const late = await db.transaction.create({ data:{
      userId:user,amount:50,currency:'RUB',purchaseType:'NEW',gatewayType:'PLATEGA',
    } });
    await checkout50(db,game,player,new Date(Date.now()+1000));
    const racingInvoice=await db.extensionDelivery.findFirstOrThrow({where:{installationId:id,entry:'checkout:'+late.id}});
    let armed=false, settled=false;
    const racing=new Proxy(db,{get(target,property){
      if (property!=='$transaction') return Reflect.get(target,property,target);
      return (fn:(tx:Tx35)=>Promise<unknown>)=>db.$transaction(tx=>fn(new Proxy(tx,{get(store,key){
        if (key!=='extensionGameEntry') return Reflect.get(store,key,store);
        return new Proxy(store.extensionGameEntry,{get(entries,op){
          if (op!=='count') return Reflect.get(entries,op,entries);
          return async (...args:unknown[])=>{
            const count=await Reflect.apply(Reflect.get(entries,op),entries,args);
            if (armed && !settled) {
              await db.transaction.update({where:{id:late.id},data:{status:'COMPLETED',fulfilledAt:new Date()}});
              settled=true;
            }
            return count;
          };
        }});
      }})));
    }});
    allowed=undefined;
    await dispatch50(racing,racingInvoice.id,key,async (_target,_message,approved)=>{
      armed=true;
      allowed=await approved();
      return allowed;
    });
    assert.ok(settled);
    assert.equal(allowed,false,'a settlement during eligibility checks must not leave the draft authorized');
    assert.equal((await db.extensionDelivery.findUniqueOrThrow({where:{id:racingInvoice.id}})).status,'canceled');
    assert.equal((await db.user.findUniqueOrThrow({ where: { id: user } })).points, 100);
    assert.equal((await play({ action: 'move', sequence: 1, move: 1, values: [5] }))?.reason, null);
    const job = await db.extensionDelivery.findFirstOrThrow({ where: { installationId: id, route: 'turn' } });
    const sent: Message50[] = [];
    const send = async (target: { secret: string }, msg: Message50) => {
      assert.equal(target.secret, secret);
      sent.push(msg);
      return false;
    };
    await Promise.all([dispatch50(db, job.id, key, send), dispatch50(db, job.id, key, send)]);
    assert.deepEqual(sent, [{ id: job.id, event: 'move', route: 'turn', at: job.createdAt.toISOString() }]);
    await assert.rejects(platform.change(actor, id, { generation: revision, action: 'erase', confirm: true }));
    // Exhaust the authorized 3-row store. A conditional storage failure
    // consumes the attempt and rolls back the reward in the same transaction.
    const rejected = await play({ action: 'move', sequence: 1, move: 1, values: [5] }, other);
    assert.equal(rejected?.reason, 'invalid');
    assert.equal((await db.user.findUniqueOrThrow({ where: { id: other } })).points, 100);
    assert.equal((await play({ action: 'move', sequence: 1, move: 1, values: [5] }, other))?.reason, 'stale');
    assert.equal(await db.extensionDelivery.count({ where: { installationId: id, status: 'queued' } }), 1);
    await stop();
    assert.equal(await call('read'), null);
    assert.equal((await db.extensionDelivery.findUniqueOrThrow({ where: { id: job.id } })).status, 'canceled');
    assert.equal(await db.extensionPlatform.findUnique({ where: { installationId: id } }), null);
    const generation = revision + 1;
    const archive = await platform.change(actor, id, { action: 'export', generation });
    if (!('getStream' in archive)) throw new Error('expected export');
    const parts: Buffer[] = [];
    for await (const part of archive.getStream()) parts.push(part);
    await platform.change(actor, id, { generation, action: 'erase', confirm: true });
    assert.equal((await platform.status(id)).storage.rows, 0);
    await platform.restore(actor, id, { generation: generation + 1, confirm: 'true' },
      { buffer: Buffer.concat(parts) } as Express.Multer.File);
    assert.equal((await platform.status(id)).storage.rows, 3);
    await activate();
    assert.equal(await call('read'), null);
    assert.equal((await play({ action: 'join', sequence: 2 }))?.reason, null);
    assert.ok((await call('read'))?.rows[0].some(record => record.id === 'key' && record.xp === 7));
    assert.equal(await call('read', [], { revision: generation - 1 }), null);
    assert.equal((await play({ action: 'leave', sequence: 3 }))?.reason, null);
    assert.equal(await call('read'), null);
  });

  it('requires an independent SDK 6 grant, caps usage, gates quotes and revokes before draft creation', async () => {
    const fullHeaders = { ...headers, 'x-reiwa-capabilities': headers['x-reiwa-capabilities'] + ',web.extension-fullstack-v60,web.extension-placements' };
    const game: Business35 = { ...spec, runtime: { ...spec.runtime!, placements: ['plans', 'support', 'admin', 'profile'], js: '/*' + 'x'.repeat(1_048_570) + '*/' },
      platform: { ...spec.platform!, fullstack: { trust: 'server', service: { id: 'app', version: '1.0.0' },
        hooks: [{ id: 'a', on: 'purchase', currency: 'RUB', discountBps: 1200 },
          { id: 'b', on: 'purchase', currency: 'RUB', discountBps: 4000 },
          { id: 'c', on: 'renewal', currency: 'RUB', discountBps: 250 }] } } };
    const bytes = build(game, name + 'v6');
    const review = await registry.inspect(actor, bytes);
    const fresh = await registry.confirm(actor, bytes, { requestId: randomUUID(), review: review.review });
    const install = fresh.id;
    try {
      const detail = await registry.detail(install);
      const policy = { grants: businessGrants35(game), planIds: [], paidOnly: false, attemptsPerDay: 4, minAgeDays: 0,
        scheduleHours: 1, budgets: [{ kind: 'points.credit', perAction: 1, perUserDay: 5, perUserMonth: 10, totalMonth: 20 }] };
      const approved = await admin.save(actor, install, { generation: detail.generation, policy });
      const base = { generation: approved.generation, action: 'configure', quota: 10, disabled: [], confirm: true, endpoints: [] };
      const layout = [{ place: 'plans', position: 'before', order: 2, replace: false },
        { place: 'support', position: 'hidden', order: 90, replace: false }];
      const fullstack = { layout, trust: 'server', hooks: ['a','c'], maxRows: 1, maxBytes: 8192, tables: 1, columns: 1, routes: 5,
        control: [{ alias: 'control', url: 'https://control.example.org/v1/control', secret }] };
      await assert.rejects(platform.change(actor, install, base));
      for (const bad of [{ layout: [layout[0]] }, { layout: [layout[0], layout[0]] },
        { layout: [{ ...layout[0], place: 'home' }, layout[1]] }, { layout: [{ ...layout[0], replace: true }, layout[1]] },
        { layout: [{ ...layout[0], order: 100 }, layout[1]] }, { trust: 'trusted' }, { hooks: ['other'] }, { hooks: ['a', 'a'] }, { routes: 1 }, { maxRows: 5 }]) {
        await assert.rejects(platform.change(actor, install, { ...base, fullstack: { ...fullstack, ...bad } }));
      }
      await platform.change(actor, install, { ...base, fullstack });
      const cmd = { action: 'activate', generation: approved.generation + 1, requestId: randomUUID(),
        sha256: detail.current.sha256, grants: detail.current.manifest.permissions };
      const { generation } = await registry.command(actor, install, cmd);
      assert.deepEqual((await platform.status(install)).approval?.layout, layout);
      const placements = await registry.placement('cabinet.plans', fullHeaders);
      assert.deepEqual(placements.find(item => item.id === install)?.placement, { position: 'before', order: 2 });
      assert.deepEqual(await registry.placement('cabinet.support', fullHeaders), []);
      const apps = await games.play(fullHeaders, { ...member(), input: { action: 'list' } });
      assert.deepEqual(apps?.games.find(item => item.id === install)?.runtime?.placements, ['plans','admin','profile']);
      assert.equal((await registry.launches60()).some(r => r.id === install), true);
      assert.deepEqual(await registry.botLinks60(), [{ id: install, generation, name: label }]);
      assert.ok((await db.extensionPackage.findFirstOrThrow({ where: { installationId: install } })).archive.length > 1_048_576);
      assert.equal(JSON.stringify(await platform.status(install)).includes(secret), false);
      const price = { originalPrice: '101', price: '101', currency: 'RUB', discountPercent: 0,
        gatewayType: 'PLATEGA', discountSource: 'NONE' } as const;
      const offer = (purchase = 'NEW') => price60(db, config, price, user, 'demo', purchase);
      assert.equal(await offer(), price);
      const input = { id: install, revision: generation, subscriptionId: null, action: 'join', sequence: 0, requestId: randomUUID() };
      assert.equal(await games.play(headers, { ...member(), input }), null);
      assert.equal((await games.play(fullHeaders, { ...member(), input }))?.reason, null);
      const api = (route: string, args: number[]) => games.platform(fullHeaders, { ...member(), input: {
        id: install, revision: generation, route, args, requestId: randomUUID() } });
      assert.ok(await api('write', [42]));
      // A second key would exceed the operator's 1-row cap (package limit 3).
      const beforePoints = (await db.user.findUniqueOrThrow({ where: { id: user } })).points;
      const move = await games.play(fullHeaders, { ...member(), input: { ...input, requestId: randomUUID(),
        action: 'move', move: 1, sequence: 1, values: [5] } });
      assert.equal(move?.reason, 'invalid');
      assert.equal((await db.user.findUniqueOrThrow({ where: { id: user } })).points, beforePoints);
      assert.equal((await platform.status(install)).storage.rows, 1);
      const discounted = await offer();
      assert.equal(discounted.price, '89');
      assert.equal((await offer('RENEW')).price, '99');
      assert.equal(await offer('UPGRADE'), price);
      const tiny = { ...price, originalPrice: '1', price: '1' };
      assert.equal(await price60(db, config, tiny, user, 'demo', 'NEW'), tiny);
      const wallet = { ...price, gatewayType: 'PARTNER_BALANCE' as const };
      assert.equal(await price60(db, config, wallet, user, 'demo', 'NEW'), wallet);
      assert.equal(await price60(db, config, price, other, 'demo', 'NEW'), price);
      const promo = { ...price, discountSource: 'PURCHASE' as const };
      assert.equal(await price60(db, config, promo, user, 'demo', 'NEW'), promo);
      const line = carryOffer60(discounted, {});
      assert.ok(hasOffer60(line));
      assert.ok(!hasOffer60(JSON.parse(JSON.stringify(discounted))));
      await db.$transaction(tx => assertOffer60(tx, user, line));
      await assert.rejects(db.$transaction(tx => assertOffer60(tx, other, line)));
      await db.extensionPlayer.updateMany({ where: { installationId: install, userId: user }, data: { joinedAt: new Date(0) } });
      await assert.rejects(db.$transaction(tx => assertOffer60(tx, user, line)));
      const priorToDisable = await offer();
      assert.ok(hasOffer60(priorToDisable));
      await registry.command(actor, install, { action: 'disable', generation, requestId: randomUUID() });
      assert.equal(await offer(), price);
      await assert.rejects(db.$transaction(tx => assertOffer60(tx, user, priorToDisable)));
      assert.equal((await registry.launches60()).some(r => r.id === install), false);
      assert.deepEqual(await registry.botLinks60(), []);
    } finally {
      await db.extensionInstallation.update({ where: { id: install }, data: { enabled: false } });
      await db.$transaction(tx => dropStorage50(tx, install));
      await db.extensionInstallation.delete({ where: { id: install } });
    }
  });
});
