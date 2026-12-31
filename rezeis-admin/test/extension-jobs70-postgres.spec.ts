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
import { AdminJobs70Controller } from '../src/modules/extensions/admin-jobs70.controller';
import { businessGrants35, type Business35 } from '../src/modules/extensions/business35';
import { ExtensionRegistryService } from '../src/modules/extensions/extension-registry.service';
import { Game35Service } from '../src/modules/extensions/game35.service';
import { acquireDomain80, releaseDomain80, repairSources80 } from '../src/modules/extensions/delivery80';
import { dropStorage50 } from '../src/modules/extensions/storage50';
import { calendarBatch70, deliverJob70, dueJobs70, scheduleJobs70 } from '../src/modules/extensions/jobs70.service';
import type { JobMessage70 } from '../src/modules/extensions/platform-webhook50';

const database = process.env.TEST_DATABASE_URL;
const label = { ru: 'Служба', en: 'Service' };
const kinds = ['purchaseConfirmed', 'paymentReversed', 'supportReply', 'planChanged'] as const;
const rule = { id: 'daily', time: '10:00', days: [1,2,3,4,5,6,7], timeZone: 'UTC', ttlMinutes: 45 };
const spec: Business35 = {
  sdk70: true, app: true, schema: 1, moves: [], rewards: [], leaderboard: false, events: [],
  readUser: false, readSubscription: false,
  runtime: { width: 640, height: 320, placements: ['profile'], js: '/* app */', html: '', css: '',
    surface: '2d', audio: false, inputs: [], inventory: 0, rooms: 0 },
  platform: { ui: 'dom', storage: { version: 1, maxBytes: 8192, maxRows: 10,
    tables: [{ name: 'items', columns: [{name: 'xp', type: 'int'}] }] },
    routes: [{ name: 'list', trigger: 'api', scope: 'personal', operations: [{op:'list',table:'items'}] }],
    fullstack: { trust: 'server', service: { id: 'offers', version: '1.0.0' },
      integrations:[{route:'lookup',fields:['topic'],result:['status']}],
      events: { alias: 'offers', kinds: [...kinds] }, calendar: { alias: 'offers', schedules: [rule] } } },
};
function build() {
  const json = (v: unknown) => Buffer.from(JSON.stringify(v));
  return Buffer.from(zipSync({
    'manifest.json': json({ manifestVersion: 1, apiVersion: '7.0', type: 'module', kind: 'app',
      id: 'org.test.a' + randomUUID(), version: '1.0.0', publisher: 'test', name: label,
      permissions: ['ui.cabinet.profile', ...businessGrants35(spec)] }),
    'ui.json': json({ component: 'app', slots: ['cabinet.profile'], business: spec,
      defaults: { tone: 'info', message: label } }),
  }, { level: 0, mtime: new Date(2000,0,1) }));
}

(database ? describe : describe.skip)('SDK 7 transactional service events', () => {
  const key = randomUUID();
  const secret = randomUUID();
  const config = new ConfigService({ REZEIS_CRYPT_KEY: key, REZEIS_EXTENSIONS_PREVIEW: true });
  const actor = { id: randomUUID(), tokenVersion: 0 } as CurrentAdminInterface;
  const peers = { surfaceStatus: async () => ({ state:'live', view:CabinetView.all() }) } as unknown as ReiwaPeerRegistry;
  const user = randomUUID(), other = randomUUID();
  let db: PrismaService;
  let jobs: AdminJobs70Controller;
  let registry: ExtensionRegistryService;
  let id: string;
  let generation: number;
  const lookup = {alias:'lookup',url:'https://integrations.example.org/v1/lookup',secret:randomUUID()};
  const endpoint = {alias:'offers',url:'https://jobs-'+randomUUID()+'.example.org/v1/hooks/rezeis',secret};
  const change = () => ({ generation, revision:null, confirm:true, action:'configure',
    kinds, schedules:['daily'], endpoints:[endpoint] });
  // Docker Desktop can lag the host clock by a fraction of a second. A DB
  // trigger must see a timestamp after the *real* grant in this fixture.
  // Never weaken or backdate the application's consent checks for this.
  async function waitForApprovalClock() {
    const [bounds] = await db.$queryRaw<{ delay:number }[]>`
      SELECT ceil(extract(epoch FROM activated_at-clock_timestamp())*1000)::int AS delay
      FROM extension_job_policies WHERE installation_id=${id}`;
    if (bounds?.delay >= 0) {
      assert.ok(bounds.delay < 5000, 'test database clock is over 5 seconds behind');
      await new Promise(resolve=>setTimeout(resolve,bounds.delay+10));
    }
  }
  const pay = (userId = user) => ({ userId, status:'COMPLETED', fulfilledAt:new Date(), amount:99,
    currency:'RUB', purchaseType:'NEW', gatewayType:'PLATEGA' } as const);

  before(async () => {
    process.env.DATABASE_URL = database;
    db = new PrismaService();
    await db.$connect();
    await db.adminUser.create({ data:{ id:actor.id, login:actor.id, loginNormalized:actor.id, role:'DEV', passwordHash:'unused' } });
    await db.user.createMany({ data:[user,other].map(id => ({id})) });
    jobs = new AdminJobs70Controller(db, config);
    registry = new ExtensionRegistryService(db,config,peers);
    const bytes = build();
    const inspected = await registry.inspect(actor,bytes);
    id = (await registry.confirm(actor,bytes,{requestId:randomUUID(),review:inspected.review})).id;
    const detail = await registry.detail(id);
    const saved = await new AdminGame35Controller(db,config).save(actor,id,{ generation:detail.generation, policy:{
      grants:businessGrants35(spec), planIds:[], paidOnly:false, attemptsPerDay:4, minAgeDays:0, scheduleHours:1, budgets:[],
    } });
    await new AdminPlatform50Controller(db,config).change(actor,id,{ generation:saved.generation, action:'configure',
      quota:10, disabled:[], confirm:true, endpoints:[], fullstack:{
        trust:'server',hooks:[],maxRows:10,maxBytes:8192,tables:1,columns:1,routes:2,integrations:[lookup],
      } });
    generation = (await registry.command(actor,id,{action:'activate',generation:saved.generation+1,
      sha256:detail.current.sha256,grants:detail.current.manifest.permissions,requestId:randomUUID()})).generation;
    const games = new Game35Service(db,config,peers);
    const headers = { 'x-reiwa-client':'surface=api; version=0.9.7.76; instance=reiwa',
      'x-reiwa-capabilities':'web.extension-cards,web.extension-compute,web.extension-packages-v33,web.extension-business-v35,web.extension-canvas-v1,web.extension-runtime-v40,web.extension-platform-v50,web.extension-fullstack-v60,web.extension-catalog-v70' };
    const joined = await games.play(headers,{ identity:{userId:user},input:{
      id, revision:generation, action:'join', sequence:0, subscriptionId:null, requestId:randomUUID(),
    } });
    assert.equal(joined?.reason,null);
  });
  after(async () => {
    if (id) {
      await db.extensionInstallation.update({where:{id},data:{enabled:false}});
      await db.$transaction(tx=>dropStorage50(tx,id));
      await db.extensionInstallation.delete({where:{id}});
    }
    await db.adminAuditLog.deleteMany({where:{adminUserId:actor.id}});
    await db.adminUser.delete({where:{id:actor.id}});
    await db.supportTicket.deleteMany({where:{userId:user}});
    await db.transaction.deleteMany({where:{userId:{in:[user,other]}}});
    await db.subscription.deleteMany({where:{userId:user}});
    await db.user.deleteMany({where:{id:{in:[user,other]}}});
    await db.$disconnect();
  });

  it('requires an independent decision, records only committed purchases and links partial and full returns',async()=>{
    const where = { installationId:id };
    await db.transaction.create({ data:pay() });
    assert.equal(await db.extensionJob.count({where}),0);
    const probe = {generation,event:'paymentReversed'};
    await assert.rejects(jobs.probe(actor,id,{...probe,generation:generation+1}));
    await assert.rejects(jobs.probe(actor,id,{...probe,url:endpoint.url}));
    await assert.rejects(jobs.probe({...actor,tokenVersion:100} as CurrentAdminInterface,id,probe));
    assert.deepEqual(await jobs.probe(actor,id,probe),{event:'paymentReversed',first:201,replay:200,tampered:401,conflict:409,outbound:false});
    assert.equal(await db.extensionJob.count({where}),0);
    await assert.rejects(jobs.change(actor,id,{ ...change(),kinds:['purchaseConfirmed'] }));
    await assert.rejects(jobs.change(actor,id,{ ...change(),endpoints:[{ ...endpoint,url:lookup.url }] }));
    await assert.rejects(jobs.change(actor,id,{ ...change(),endpoints:[{ ...endpoint,secret:lookup.secret }] }));
    await assert.rejects(jobs.change({ ...actor, tokenVersion:1 } as CurrentAdminInterface,id,change()));
    await assert.rejects(jobs.change(actor,id,{ ...change(),generation:generation+1 }));
    await assert.rejects(jobs.change(actor,id,{ ...change(),endpoints:[{ ...endpoint,url:'https://127.0.0.1/' }] }));
    await jobs.change(actor,id,change());
    await assert.rejects(jobs.change(actor,id,change()));
    await waitForApprovalClock();
    assert.ok(!JSON.stringify(await jobs.status(actor,id)).includes(secret));
    await assert.rejects(db.$transaction(async tx=>{
      await tx.transaction.create({data:pay()});
      throw new Error('test rollback');
    }));
    await db.transaction.create({ data:pay(other) });
    assert.equal(await db.extensionJob.count({where}),0);
    const payment = await db.transaction.create({ data:pay() });
    const first = await db.extensionJob.findFirstOrThrow({ where:{...where,event:'purchaseConfirmed'} });
    await db.transaction.update({where:{id:payment.id},data:{status:'COMPLETED'}});
    await db.transaction.create({ data:pay() });
    assert.equal(await db.extensionJob.count({where}),2);
    const observed: JobMessage70[]=[];
    const send = async (_target: unknown, payload:JobMessage70, valid:()=>Promise<boolean>)=>{
      if (!await valid()) return false;
      observed.push(payload);
      return true;
    };
    // The test runner and Docker daemon need not share a wall clock.
    await db.extensionJob.update({ where:{id:first.id}, data:{nextAt:new Date(0)} });
    await Promise.all([deliverJob70(db,first.id,key,send),deliverJob70(db,first.id,key,send)]);
    assert.equal(observed.length,1);
    for (const total of ['10','10.00']) {
      await db.transaction.update({ where:{id:payment.id}, data:{gatewayData:{ refundedAmountTotal:total }} });
    }
    await db.transaction.update({ where:{id:payment.id}, data:{status:'REFUNDED',gatewayData:{refundedAmountTotal:'99'}} });
    const reversed = await db.extensionJob.findMany({where:{...where,event:'paymentReversed'}});
    assert.deepEqual(reversed.map(r=>r.reversal).sort(),['full','partial']);
    for (const r of reversed) {
      assert.equal(r.reverses,first.id);
      await db.extensionJob.update({ where:{id:r.id}, data:{nextAt:new Date(0)} });
      await deliverJob70(db,r.id,key,send);
    }
    assert.equal(observed.length,3);
    assert.ok(observed.slice(1).every(r=>r.reverses===first.id));
    assert.ok(!JSON.stringify(observed).includes(payment.id));
    assert.ok(!JSON.stringify(observed).includes(user));
    const contested = await db.transaction.create({ data:pay() });
    await db.transaction.update({ where:{id:contested.id},data:{gatewayData:{providerStatus:'CHARGEBACK'}} });
    const cb = await db.extensionJob.findFirstOrThrow({where:{...where,event:'paymentReversed',source:contested.id}});
    assert.equal(cb.reversal,'chargeback');
    if (!cb.reverses) throw new Error('Unlinked chargeback');
    await db.extensionJob.update({ where:{id:cb.reverses},data:{nextAt:new Date(0)} });
    await deliverJob70(db,cb.reverses,key,send);
    assert.equal(observed.length,3,'a reversed payment does not create a late purchase confirmation');
    await db.extensionJob.update({ where:{id:cb.id},data:{nextAt:new Date(0)} });
    await deliverJob70(db,cb.id,key,send);
    assert.equal(observed[observed.length-1]?.reverses,cb.reverses);
  });

  it('filters replies, never includes ticket text, and emits only real plan transitions',async()=>{
    const where = { installationId:id };
    const ticket=await db.supportTicket.create({data:{userId:user,subject:'mock'}});
    for (const authorType of ['ADMIN','USER','SYSTEM'] as const) {
      await db.supportTicketMessage.create({data:{ticketId:ticket.id,content:'private-body',authorType}});
    }
    assert.equal(await db.extensionJob.count({where:{...where,event:'supportReply'}}),1);
    const sub=await db.subscription.create({data:{userId:user,planSnapshot:{id:'A'}}});
    await db.subscription.update({where:{id:sub.id},data:{planSnapshot:{id:'A',name:'Renamed'}}});
    await db.subscription.update({where:{id:sub.id},data:{planSnapshot:{id:'B'}}});
    assert.equal(await db.extensionJob.count({where:{...where,event:'planChanged'}}),1);
    const status=JSON.stringify(await jobs.status(actor,id));
    assert.ok(!status.includes(ticket.id) && !status.includes('private-body') && !status.includes(sub.id));
  });

  it('repairs support receipts with fresh permission checks and refuses to deliver without evidence',async()=>{
    const ticket=await db.supportTicket.create({data:{userId:user,subject:'local only'}});
    const message = await db.$transaction(async tx=>{
      await tx.$executeRaw`ALTER TABLE support_ticket_messages DISABLE TRIGGER sdk70_support_event`;
      const reply = await tx.supportTicketMessage.create({data:{ticketId:ticket.id,content:'never-sent',authorType:'ADMIN'}});
      await tx.$executeRaw`ALTER TABLE support_ticket_messages ENABLE TRIGGER sdk70_support_event`;
      return reply;
    });
    const where={installationId:id,source:message.id};
    assert.equal(await db.extensionJob.count({where}),0);
    assert.equal((await jobs.status(actor,id)).delivery.repair.missing,1);
    await repairSources80(db);
    const recovered=await db.extensionJob.findFirstOrThrow({where});
    await db.extensionJob.update({where:{id:recovered.id},data:{nextAt:new Date(0)}});
    const held = await Promise.all([acquireDomain80(db,endpoint.url),acquireDomain80(db,endpoint.url+'/another')]);
    let called = false;
    try {
      await deliverJob70(db,recovered.id,key,async()=>{ called=true; return true; });
      const delayed = await db.extensionJob.findUniqueOrThrow({where:{id:recovered.id}});
      assert.equal(called,false);
      assert.equal(delayed.state,'queued');
      assert.equal(delayed.reason,'domain-limit');
      assert.equal(delayed.attempts,0);
      const summary = await jobs.status(actor,id);
      assert.equal(summary.delivery.byEvent.find(r=>r.event==='supportReply')?.throttled,1);
    } finally {
      for (const token of held) if (token) await releaseDomain80(db,token);
    }
    await db.extensionJob.update({where:{id:recovered.id},data:{nextAt:new Date(0)}});
    let accepted=false;
    await deliverJob70(db,recovered.id,key,async (_target,payload,allowed)=>{
      if (JSON.stringify(payload).includes(message.id)) return false;
      accepted=await allowed();
      return false;
    });
    assert.ok(accepted);
    await db.$executeRaw`DELETE FROM extension_sources80 WHERE id=${recovered.id}`;
    await db.extensionJob.update({where:{id:recovered.id},data:{nextAt:new Date(0)}});
    let dispatched=false;
    await deliverJob70(db,recovered.id,key,async()=>{dispatched=true;return true;});
    assert.equal(dispatched,false);
    assert.equal((await db.extensionJob.findUniqueOrThrow({where:{id:recovered.id}})).state,'canceled');
  });

  it('does not send if the customer is blocked during the last eligibility query',async()=>{
    const order = await db.transaction.create({ data:pay() });
    const job = await db.extensionJob.findFirstOrThrow({where:{installationId:id,source:order.id}});
    await db.extensionJob.update({where:{id:job.id},data:{nextAt:new Date(0)}});
    let armed = false;
    let blocked = false;
    let permitted: boolean | undefined;
    // Force the transition after facts35 read the user, before it returns.
    const racing = new Proxy(db,{get(target,property){
      if (property !== 'extensionGameEntry') return Reflect.get(target,property,target);
      return new Proxy(target.extensionGameEntry,{get(entries,key){
        if (key !== 'count') return Reflect.get(entries,key,entries);
        return async (...args:unknown[])=>{
          const count = await Reflect.apply(Reflect.get(entries,key),entries,args);
          if (armed && !blocked) {
            await db.user.update({where:{id:user},data:{isBlocked:true}});
            blocked = true;
          }
          return count;
        };
      }});
    }});
    try {
      await deliverJob70(racing,job.id,key,async (_target,_msg,valid)=>{
        armed = true;
        permitted = await valid();
        return permitted;
      });
      assert.equal(blocked,true);
      assert.equal(permitted,false);
      assert.equal((await db.extensionJob.findUniqueOrThrow({where:{id:job.id}})).state,'canceled');
    } finally { await db.user.update({where:{id:user},data:{isBlocked:false}}); }
  });

  it('requires exact reversal evidence and refuses a backdated SDK 8 row without a journal',async()=>{
    const order = await db.transaction.create({ data:pay() });
    await db.transaction.update({where:{id:order.id},data:{gatewayData:{refundedAmountTotal:'10'}}});
    const reverse = await db.extensionJob.findFirstOrThrow({where:{
      installationId:id,source:order.id,event:'paymentReversed',reversal:'partial',
    }});
    await db.extensionJob.update({where:{id:reverse.id},data:{reversal:'full',nextAt:new Date(0)}});
    const separate=await db.transaction.create({data:pay()});
    const orphan=await db.extensionJob.findFirstOrThrow({where:{installationId:id,source:separate.id}});
    await db.$executeRaw`DELETE FROM extension_sources80 WHERE id=${orphan.id}`;
    await db.extensionJob.update({where:{id:orphan.id},data:{at:new Date(0),nextAt:new Date(0)}});
    const leaks:string[]=[];
    for(const job of [reverse,orphan]){
      await deliverJob70(db,job.id,key,async (_target,msg,valid)=>{
        if(await valid()) leaks.push(msg.id);
        return true;
      });
    }
    assert.equal(leaks.length,0);
  });

  it('allows only existing SDK 7 work between the original consent and the imported baselines',async()=>{
    await waitForApprovalClock();
    const order = await db.transaction.create({ data:pay() });
    const job=await db.extensionJob.findFirstOrThrow({where:{installationId:id,source:order.id}});
    await db.$executeRaw`DELETE FROM extension_sources80 WHERE id=${job.id}`;
    const imported = new Date(+job.at + 60000);
    try {
      await db.$executeRaw`UPDATE extension_members80 SET opened_at=${imported}
        WHERE player_id=${job.playerId} AND closed_at IS NULL`;
      await db.$executeRaw`UPDATE extension_approvals80 SET opened_at=${imported}
        WHERE revision=${job.revision}`;
      await db.extensionJob.update({where:{id:job.id},data:{nextAt:new Date(0)}});
      let accepted=false;
      await deliverJob70(db,job.id,key,async (_target,_message,valid)=>{ accepted=await valid(); return accepted; });
      assert.equal(accepted,true);
    } finally {
      await db.$executeRaw`UPDATE extension_members80 SET opened_at=joined_at WHERE player_id=${job.playerId}`;
      await db.$executeRaw`UPDATE extension_approvals80 h SET opened_at=a.activated_at FROM extension_job_policies a
        WHERE h.revision=a.revision AND h.revision=${job.revision}`;
    }
  });

  it('preserves revocation access with broken credentials and prevents stale decisions from re-enabling delivery', async () => {
    const where = { installationId:id };
    const previous = await db.extensionJobPolicy.findUniqueOrThrow({where});
    await db.extensionJobPolicy.update({where, data:{destinations:'unreadable'}});
    const status = await jobs.status(actor,id);
    assert.equal(status.unavailable,true);
    assert.equal(status.revision,previous.revision);
    assert.deepEqual(status.targets,[]);
    assert.ok(!JSON.stringify(status).includes('unreadable'));
    const stop = {action:'stop',revision:previous.revision,generation,confirm:true};
    await assert.rejects(jobs.change({...actor,tokenVersion:100} as CurrentAdminInterface,id,stop));
    const stopped = await jobs.change(actor,id,stop);
    assert.equal(stopped.revision,null);
    await assert.rejects(jobs.change(actor,id,change()));
    const disabled = await jobs.status(actor,id);
    assert.ok(disabled.stoppedRevision);
    await jobs.change(actor,id,{...change(),revision:disabled.stoppedRevision});
    await waitForApprovalClock();
    await assert.rejects(jobs.change(actor,id,stop));
  });

  it('rejects a revoked member before sending and fences late replies after a new lease',async()=>{
    const make = async () => {
      const payment = await db.transaction.create({ data:pay() });
      const job = await db.extensionJob.findFirstOrThrow({where:{installationId:id,source:payment.id}});
      await db.extensionJob.update({where:{id:job.id},data:{nextAt:new Date(0)}});
      return job.id;
    };
    const lost = await make();
    let allowed = true;
    await deliverJob70(db,lost,key,async (_target,_message,check)=>{
      await db.user.update({where:{id:user},data:{isBlocked:true}});
      allowed = await check();
      return allowed;
    });
    await db.user.update({where:{id:user},data:{isBlocked:false}});
    assert.equal(allowed,false);
    assert.equal((await db.extensionJob.findUniqueOrThrow({where:{id:lost}})).state,'canceled');
    const changed = await make();
    await deliverJob70(db,changed,key,async (_target,_message,check)=>{
      await db.extensionPlayer.updateMany({where:{installationId:id,userId:user},data:{joinedAt:new Date(0)}});
      allowed = await check();
      return allowed;
    });
    assert.equal(allowed,false);
    const leased = await make();
    let calls = 0;
    await deliverJob70(db,leased,key,async (_target,_message,first)=>{
      // Simulate a process pause beyond the lease. A new tick reclaims the
      // same message and its ACK must not be overwritten by the old worker.
      await db.extensionJob.update({where:{id:leased},data:{nextAt:new Date(0)}});
      await Promise.all(Array.from({length:16},()=>deliverJob70(db,leased,key,async (_target,msg,valid)=>{
        if (!await valid()) return false;
        assert.equal(msg.id,leased);
        calls++;
        return true;
      })));
      allowed = await first();
      return false;
    });
    assert.equal(calls,1);
    assert.equal(allowed,false);
    const result = await db.extensionJob.findUniqueOrThrow({where:{id:leased}});
    assert.equal(result.state,'sent');
    assert.equal(result.attempts,2);
  });

  it('rotates calendar and delivery batches when a tenant or bad configuration fills every slot', async () => {
    const now = new Date('2000-01-02T00:00:00Z');
    const policies = Array.from({length:64},()=>({
      installationId:randomUUID(),generation:1,revision:randomUUID(),activatedAt:new Date(0),
      destinations:'synthetic',schedules:['daily'],kinds:[],cursor:new Date(0),
    }));
    const ids = policies.map(p=>p.installationId);
    const messages = policies.flatMap(({installationId,generation,revision})=>
      Array.from({length:32},(_,i)=>({id:randomUUID(),installationId,generation,revision,token:'unit:'+i,
        event:'calendar',source:'daily',at:new Date(0),nextAt:new Date(0),expiresAt:new Date(+now+60_000*(32-i))})));
    try {
      await db.extensionJobPolicy.createMany({data:policies});
      await db.extensionJob.createMany({data:messages});
      const calendars = await calendarBatch70(db,now,'');
      const more = await calendarBatch70(db,now,calendars[31].installationId);
      assert.equal(new Set([...calendars,...more].map(r=>r.installationId)).size,64);
      const visits = await dueJobs70(db,now,'');
      const next = await dueJobs70(db,now,visits[31].installationId);
      assert.equal(new Set([...visits,...next].map(r=>r.installationId)).size,64);
      const urgent = new Set<string>(messages.filter(r=>r.token==='unit:31').map(r=>r.id));
      assert.ok([...visits,...next].every(r=>urgent.has(r.id)));
      assert.equal((await dueJobs70(db,new Date(+now+33*60_000),'')).length,0);
    } finally {
      await db.extensionJob.deleteMany({where:{installationId:{in:ids}}});
      await db.extensionJobPolicy.deleteMany({where:{installationId:{in:ids}}});
    }
  });

  it('claims a calendar slot once, retries with the same ID and revokes before network dispatch',async t=>{
    const where = { installationId:id };
    const cursor = new Date(Date.now()+86400000);
    cursor.setUTCHours(9,59,0,0);
    const policy = await db.extensionJobPolicy.update({where,data:{cursor}});
    const run = () => scheduleJobs70(db,policy,key,new Date(+cursor+120000));
    await Promise.all([run(),run()]);
    assert.equal(await db.extensionJob.count({where:{...where,event:'calendar'}}),1);
    const scheduled=await db.extensionJob.findFirstOrThrow({where:{...where,event:'calendar'}});
    t.mock.timers.enable({apis:['Date'],now:+cursor+120000});
    const delivery=scheduled;
    // A shifted deadline or a fabricated local date is not a valid slot.
    for(const patch of [{token:'daily:invalid'}, {expiresAt:new Date(+scheduled.expiresAt+60000)}]) {
      const bad=await db.extensionJob.update({where:{id:scheduled.id},data:{
        token:scheduled.token,expiresAt:scheduled.expiresAt,attempts:0,state:'queued',nextAt:scheduled.nextAt,...patch,
      }});
      let sent=false;
      await deliverJob70(db,bad.id,key,async()=>{sent=true;return true;});
      assert.equal(sent,false);
      assert.equal((await db.extensionJob.findUniqueOrThrow({where:{id:bad.id}})).state,'canceled');
    }
    await db.extensionJob.update({where:{id:scheduled.id},data:{
      token:scheduled.token,expiresAt:scheduled.expiresAt,attempts:0,state:'queued',nextAt:scheduled.nextAt,
    }});
    const ids:string[]=[];
    await deliverJob70(db,delivery.id,key,async (_target,msg,valid)=>{
      if(await valid()) ids.push(msg.id);
      return false;
    });
    await db.extensionJob.update({where:{id:delivery.id},data:{nextAt:new Date(0)}});
    await deliverJob70(db,delivery.id,key,async (_target,msg,valid)=>{
      ids.push(msg.id);
      await jobs.change(actor,id,{action:'stop',revision:policy.revision,generation,confirm:true});
      return valid();
    });
    t.mock.timers.reset();
    assert.deepEqual(ids,[delivery.id,delivery.id]);
    assert.equal((await db.extensionJob.findUniqueOrThrow({where:{id:delivery.id}})).state,'canceled');
    const stopped = await jobs.status(actor,id);
    assert.equal(stopped.revision,null);
    assert.ok(stopped.stoppedRevision);
    const inert = await db.extensionJobPolicy.findUniqueOrThrow({where});
    assert.equal(inert.destinations,'');
    assert.deepEqual(inert.kinds,[]);
    assert.deepEqual(inert.schedules,[]);
    await assert.rejects(jobs.change(actor,id,change()),'a stale first approval cannot undo stop');
    await assert.rejects(jobs.change(actor,id,{...change(),revision:policy.revision}));
    const stoppedOrder = await db.transaction.create({data:pay()});
    assert.equal(await db.extensionJob.count({where:{...where,source:stoppedOrder.id}}),0);
    const renewed = await Promise.allSettled([1,2].map(()=>jobs.change(actor,id,{...change(),revision:stopped.stoppedRevision})));
    assert.equal(renewed.filter(r=>r.status==='fulfilled').length,1);
    await db.transaction.create({data:pay()});
    const policyRow=await db.extensionPlatform.findUniqueOrThrow({where});
    await db.extensionPlatform.update({where,data:{quota:policyRow.quota+1}});
    assert.equal(await db.extensionJobPolicy.count({where}),0);
    assert.equal(await db.extensionJob.count({where:{...where,state:'queued'}}),0);
    await jobs.change(actor,id,change());
    await db.transaction.create({data:pay()});
    await registry.command(actor,id,{ action:'disable',generation,requestId:randomUUID() });
    assert.equal(await db.extensionJobPolicy.count({where}),0);
    assert.equal(await db.extensionJob.count({where:{...where,state:'queued'}}),0);
  });
});
