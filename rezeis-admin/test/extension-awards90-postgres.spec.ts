import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { ConfigService } from '@nestjs/config';
import { zipSync } from 'fflate';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { AdminGame35Controller } from '../src/modules/extensions/admin-game35.controller';
import { businessGrants35, type Business35 } from '../src/modules/extensions/business35';
import { AdminTournament90Controller } from '../src/modules/extensions/admin-tournament90.controller';
import { ExtensionRegistryService } from '../src/modules/extensions/extension-registry.service';
import { Game35Service } from '../src/modules/extensions/game35.service';
import { day } from '../src/modules/extensions/game35-shared';
import { seasonWindow37 } from '../src/modules/extensions/studio37';
import { reverse35 } from '../src/modules/extensions/refunds35';

import { CabinetView } from '../src/modules/reiwa-peers/cabinet-capabilities';
import type { ReiwaPeerRegistry } from '../src/modules/reiwa-peers/reiwa-peer-registry.service';
import type { CurrentAdminInterface } from '../src/modules/auth/interfaces/current-admin.interface';

const url = process.env.TEST_DATABASE_URL;
const label = { ru: 'Клад', en: 'Treasure' };
const headers = {
  'x-reiwa-client': 'surface=api; version=0.9.7.76; instance=reiwa',
  'x-reiwa-capabilities': 'web.extension-cards,web.extension-compute,web.extension-packages-v33,web.extension-business-v35,web.extension-canvas-v1',
};
const base: Business35 = {
  moves: [{ label, cost: 0 }], schema: 1, rewards: [{ kind: 'subscription.extend', amount: 3, label }],
  leaderboard: true, events: [], readSubscription: true, readUser: false,
};
const runtime: NonNullable<Business35['runtime']> = {
  js: '/* example */', html: '', css: '', placements: ['profile'], width: 320, height: 240,
  surface: '2d', audio: false, inputs: [{ min: -2, max: 10 }], inventory: 5, rooms: 1,
};
const custom: Business35 = {
  ...base, runtime, readSubscription: false, rewards: [{ label, kind: 'points.credit', amount: 1 }],
};
// Adds input[0] to inventory[0] and room[0]. Copies elapsed, referral,
// event and attempts into inventory[1..4]. Writes a private value to slot
// 20 and tries to forge the elapsed time. Returns score + 1 and reward 1.
const guest = '0061736d01000000010e0160097f7f7f7f7f7f7f7f7f017f030201000504010101010606017f0041100b072103066d656d6f72790200' +
  '0a67616d655f7374617465030007636f6d7075746500000a7301710020004504404110411028020041d0012802006a360200411441f8012802' +
  '003602004118418c02280200360200411c2006360200412041fc0128020036020041e00041b70436020041b00141b00128020041d001280200' +
  '6a36020041f80141857f360200200241016a0f0b20004103460b';
// Inputs 1/2 score three/five. Input 3 tries to lower the lifetime score,
// 4 tries to bypass the podium, and 0 is an ordinary non-scoring move.
const cupGuest = '0061736d01000000010e0160097f7f7f7f7f7f7f7f7f017f030201000504010101010606017f0041100b072103066d656d6f72790200' +
  '0a67616d655f7374617465030007636f6d7075746500000a64016201017f41d001280200210920004504404110411028020041016a36020041' +
  '1441f80128020036020020094101460440200241036a0f0b20094102460440200241056a0f0b20094103460440200241016b0f0b20020f0b' +
  '20004103462009410446710b';
const cup = (scoring: 'sum' | 'best'): Business35 => ({
  ...custom, runtime: { ...runtime, rooms: 0, tournament: { days: 7, scoring, prizes: [1] } },
  rewards: [{ kind: 'promocode.issue', amount: 3, label }],
});

function build(spec: Business35, id: string, version = '1.0.0') {
  const json = (v: unknown) => Buffer.from(JSON.stringify(v));
  // No state changes. Select reward 1 except for refund and chargeback, which must yield zero.
  const binary = '0061736d01000000010e0160097f7f7f7f7f7f7f7f7f017f03020100070b0107636f6d7075746500000a1b0119002000410346047f2006410846200641094672450541000b0b';
  return Buffer.from(zipSync({
    'manifest.json': json({ manifestVersion: 1, apiVersion: spec.runtime ? '4.0' : spec.studio ? '3.7' : '3.5', type: 'module', kind: 'game',
      id, version, publisher: 'test', name: label, permissions: ['ui.cabinet.profile', 'run.module.compute', ...businessGrants35(spec)] }),
    'ui.json': json({ component: 'compute', slots: ['cabinet.profile'], business: spec, defaults: { tone: 'info', message: label },
      compute: { modules: ['modules/main.wasm'], action: label, inputs: [{ label, min: 1, max: spec.moves.length, initial: 1 }],
        outputs: Array.from({ length: 4 }, () => ({ label })), parameters: [] } }),
    'modules/main.wasm': Buffer.from(spec.runtime?.tournament ? cupGuest : spec.runtime ? guest : binary, 'hex'),
  }, { level: 0, mtime: new Date(2000, 0, 1) }));
}

(url ? describe : describe.skip)('SDK 9 managed tournament', () => {
  const key = randomUUID();
  const config = new ConfigService({ REZEIS_CRYPT_KEY: key, REZEIS_EXTENSIONS_PREVIEW: true });
  const actor = { id: randomUUID(), tokenVersion: 0 } as CurrentAdminInterface;
  const peers = { surfaceStatus: async () => ({ state: 'live', view: CabinetView.all() }) } as unknown as ReiwaPeerRegistry;
  const user = randomUUID(), other = randomUUID(), a = randomUUID(), b = randomUUID(), foreign = randomUUID();
  const expiresAt = new Date(Date.now() + 30 * day);
  const prefix = 'org.test.p' + randomUUID();
  let db: PrismaService;
  let registry: ExtensionRegistryService;
  let admin: AdminGame35Controller;
  let games: Game35Service;
  before(async () => {
    process.env.DATABASE_URL = url;
    db = new PrismaService();
    await db.$connect();
    await db.adminUser.create({ data: { id: actor.id, login: actor.id, loginNormalized: actor.id, role: 'DEV', passwordHash: 'unused' } });
    await db.user.createMany({ data: [user, other].map(id => ({ id, points: 100 })) });
    await db.subscription.createMany({ data: [a, b, foreign].map(id => ({ id, userId: id === foreign ? other : user,
      expiresAt, planSnapshot: { id: 'target', name: 'Plan' }, deviceLimit: 2, trafficLimit: 25 })) });
    registry = new ExtensionRegistryService(db, config, peers);
    admin = new AdminGame35Controller(db, config);
    games = new Game35Service(db, config, peers);
  });
  after(async () => {
    await db.extensionInstallation.deleteMany({ where: { extensionId: { startsWith: prefix } } });
    await db.adminAuditLog.deleteMany({ where: { adminUserId: actor.id } });
    await db.adminUser.delete({ where: { id: actor.id } });
    await db.transaction.deleteMany({ where: { userId: user } });
    await db.promocodeActivation.deleteMany({ where: { userId: { in: [user,other] } } });
    await db.promocode.deleteMany({ where: { ownerUserId: { in: [user,other] } } });
    await db.user.deleteMany({ where: { id: { in: [user, other] } } });
    await db.$disconnect();
  });

  async function setup(spec: Business35, suffix: string, totalMonth = 100, paidOnly = false) {
    const bytes = build(spec, prefix + suffix);
    const review = await registry.inspect(actor, bytes);
    const { id } = await registry.confirm(actor, bytes, { requestId: randomUUID(), review: review.review });
    const command = (generation: number, action: string) => registry.command(actor, id, {
      requestId: randomUUID(), generation, action, ...(action === 'activate' && {
        grants: review.manifest.permissions, sha256: review.sha256,
      }),
    });
    const policy = { grants: businessGrants35(spec), planIds: [], paidOnly, attemptsPerDay: 4, minAgeDays: 0,
      scheduleHours: 1, budgets: [...spec.rewards.map(r => r.kind), ...(spec.moves[0].cost ? ['points.debit'] : [])]
        .map(kind => ({ kind, perAction: totalMonth, perUserDay: totalMonth, perUserMonth: totalMonth, totalMonth })) };
    await assert.rejects(command(1, 'activate'));
    await assert.rejects(admin.save(actor, id, { generation: 1, policy: { ...policy, grants: [] } }));
    assert.equal((await admin.save(actor, id, { generation: 1, policy })).generation, 2);
    await command(2, 'activate');
    const caller = spec.runtime || spec.studio
      ? { ...headers, 'x-reiwa-capabilities': headers['x-reiwa-capabilities'] +
          (spec.runtime ? ',web.extension-runtime-v40' : ',web.extension-game-studio-v37') }
      : headers;
    const play = (input: object, userId: string = user) => games.play(caller, { identity: { userId }, input });
    const join = (sub: string | null, owner = user) => play({ action: 'join', id, revision: 3, sequence: 0,
      subscriptionId: sub, requestId: randomUUID() }, owner);
    const move = (sub: string | null, sequence = 1) => ({ action: 'move', id, revision: 3, sequence,
      requestId: randomUUID(), move: 1, subscriptionId: sub });
    return { id, policy, play, move, join, command };
  }


  const scenario=async (suffix:string,paid=false)=>{
    const spec=cup('sum');
    spec.runtime!.tournament!.prizes=[1,1];
    const game=await setup(spec,suffix,12,paid);
    const {id,play,join,move}=game;
    const sub=paid?a:null;
    const order=paid?await db.transaction.create({ data:{ userId:user, subscriptionId:a,
      currency:'RUB',status:'COMPLETED',amount:100,fulfilledAt:new Date(),purchaseType:'NEW',gatewayType:'PLATEGA' } }):null;
    assert.equal((await join(sub))?.reason,null);
    assert.equal((await play({...move(sub),values:[2]}))?.reason,null);
    if(!paid) {
      assert.equal((await join(null,other))?.reason,null);
      assert.equal((await play({...move(null),values:[1]},other))?.reason,null);
    }
    const current=seasonWindow37(spec.runtime!.tournament!,Date.now());
    const season=current.index-1;
    const previous=new Date(current.start-86400000);
    await db.extensionGame.update({where:{installationId:id},data:{activatedAt:new Date(+previous-1000)}});
    await db.extensionPlayer.updateMany({where:{installationId:id},data:{joinedAt:new Date(+previous-500)}});
    await db.extensionGameEntry.updateMany({where:{installationId:id},data:{createdAt:previous}});
    const manage=new AdminTournament90Controller(db,config);
    const view=async()=> (await manage.status(actor,id,'3')).seasons.find(s=>s.season===season)!;
    const make=async(action:string,extra={})=>({action,season,revision:(await view()).revision,
      generation:3,requestId:randomUUID(),confirm:true,...extra});
    const apply=async(action:string,extra={})=>manage.change(actor,id,await make(action,extra));
    const configure={stock:1,budget:3,threshold:1};
    await assert.rejects(apply('configure',{...configure,budget:13}));
    await apply('configure',configure);
    await apply('recalculate');
    return {...game,manage,view,apply,make,sub,order};
  };

  it('serializes competing claims and emits one personal code and inbox receipt only on issue',async()=>{
    const {id,manage,view,apply,make,play,command}=await scenario('-managed');
    assert.equal((await view()).places[0].points,5);
    const self={action:'podium',id,revision:3,sequence:2,subscriptionId:null,requestId:randomUUID()};
    assert.equal((await play(self))?.reason,'stale');
    const before=await db.userNotificationEvent.count({where:{userId:user,type:'PLUGIN_PROMOCODE'}});
    await apply('reserve',{place:1});
    await assert.rejects(apply('reserve',{place:2}));
    await apply('release',{place:1});
    await apply('reserve',{place:2});
    await apply('recalculate');
    assert.equal((await view()).places[1].state,'free');
    await apply('reserve',{place:1});
    assert.equal(await db.userNotificationEvent.count({where:{userId:user,type:'PLUGIN_PROMOCODE'}}),before);
    const request=await make('issue',{place:1});
    await assert.rejects(manage.change({...actor,tokenVersion:100} as CurrentAdminInterface,id,request));
    await assert.rejects(manage.change(actor,id,{...request,score:999}));
    const second = new PrismaService();
    await second.$connect();
    try {
      const otherAdmin = new AdminTournament90Controller(second,config);
      const results=await Promise.all([manage.change(actor,id,request),otherAdmin.change(actor,id,request)]);
      assert.equal(results.filter(r=>r.replay).length,1);
    } finally { await second.$disconnect(); }
    assert.equal(await db.extensionGameEntry.count({where:{installationId:id,kind:'promocode.issue'}}),1);
    assert.equal((await view()).places[0].state,'issued');
    await assert.rejects(apply('recalculate'));
    await assert.rejects(apply('reserve',{place:2}));
    const card=async(uid=user)=>(await play({action:'list'},uid))?.games.find(g=>g.id===id);
    const code=(await card())?.last?.promoCode;
    assert.ok(code);
    assert.equal((await card(other))?.last?.promoCode,undefined);
    assert.equal(await db.userNotificationEvent.count({where:{userId:user,type:'PLUGIN_PROMOCODE'}}),before+1);
    const notice=await db.userNotificationEvent.findFirstOrThrow({where:{userId:user,type:'PLUGIN_PROMOCODE'},orderBy:{createdAt:'desc'}});
    assert.ok(JSON.stringify(notice.payload).includes(code));
    assert.match(JSON.stringify(notice.payload),/#1|№1/);
    assert.ok(!JSON.stringify(await manage.status(actor,id,'3')).includes(code));
    assert.equal((await apply('compensate',{place:1})).outcome,'reversed');
    assert.equal((await view()).places[0].state,'reversed');
    assert.equal((await db.promocode.findFirstOrThrow({where:{code}})).isActive,false);
    assert.equal(await db.userNotificationEvent.count({where:{userId:user,type:'PLUGIN_PROMOCODE'}}),before);
    await assert.rejects(apply('issue',{place:1}));
    await command(3,'disable');
  });

  it('keeps already consumed awards in review without debiting user balances',async()=>{
    const {id,view,apply,play,command}=await scenario('-used');
    await apply('reserve',{place:1});
    await apply('issue',{place:1});
    const code=(await play({action:'list'}))?.games.find(g=>g.id===id)?.last?.promoCode;
    assert.ok(code);
    const promo=await db.promocode.findFirstOrThrow({where:{code}});
    await db.promocodeActivation.create({data:{promocodeId:promo.id,userId:user,promocodeCode:code,rewardType:'DURATION',rewardValue:3}});
    assert.equal((await apply('compensate',{place:1})).outcome,'manual');
    assert.equal((await view()).places[0].state,'manual');
    await apply('settle',{place:1});
    assert.equal((await view()).places[0].state,'settled');
    await assert.rejects(apply('automatic'));
    assert.equal((await db.user.findUniqueOrThrow({where:{id:user}})).points,100);
    await command(3,'disable');
  });

  it('keeps the approved runner-up eligible when the winner leaves after issuance',async()=>{
    const {id,view,apply,play,command}=await scenario('-locked-ranking');
    await apply('configure',{stock:2,budget:6,threshold:1});
    await apply('recalculate');
    await apply('reserve',{place:1});
    await apply('reserve',{place:2});
    await apply('issue',{place:1});
    assert.equal((await play({action:'leave',id,revision:3,sequence:3,subscriptionId:null,
      requestId:randomUUID()}))?.reason,null);
    await assert.rejects(apply('recalculate'));
    await db.user.update({where:{id:other},data:{isBlocked:true}});
    try { await assert.rejects(apply('issue',{place:2})); }
    finally { await db.user.update({where:{id:other},data:{isBlocked:false}}); }
    assert.equal((await apply('issue',{place:2})).outcome,'issued');
    assert.deepEqual((await view()).places.map(p=>[p.place,p.points,p.state]),[[1,5,'issued'],[2,3,'issued']]);
    await assert.rejects(apply('issue',{place:2}));
    await command(3,'disable');
  });

  it('rejects a stale reservation and compensates an earlier award after a payment reversal',async()=>{
    const {id,view,apply,play,order,command}=await scenario('-paid',true);
    if(!order) throw Error('missing fixture payment');
    await apply('reserve',{place:1});
    await db.user.update({where:{id:user},data:{isBlocked:true}});
    await assert.rejects(apply('issue',{place:1}));
    assert.equal((await view()).places[0].state,'held');
    await db.user.update({where:{id:user},data:{isBlocked:false}});
    await apply('issue',{place:1});
    const code=(await play({action:'list'}))?.games.find(g=>g.id===id)?.last?.promoCode;
    assert.ok(code);
    await db.transaction.update({where:{id:order.id},data:{status:'REFUNDED'}});
    await reverse35(db,id);
    assert.equal((await view()).places[0].state,'reversed');
    assert.equal((await db.promocode.findFirstOrThrow({where:{code}})).isActive,false);
    await command(3,'disable');
  });
});
