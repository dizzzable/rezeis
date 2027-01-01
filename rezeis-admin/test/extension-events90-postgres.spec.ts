import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHmac,randomUUID } from 'node:crypto';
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
import { acquireDomain80, releaseDomain80 } from '../src/modules/extensions/delivery80';
import { dropStorage50 } from '../src/modules/extensions/storage50';
import { deliverJob70, dueJobs70 } from '../src/modules/extensions/jobs70.service';
import { seal50 } from '../src/modules/extensions/platform-webhook50';
import { AdminEvents90Controller } from '../src/modules/extensions/admin-events90.controller';
import { domain90, saveGroup90 } from '../src/modules/extensions/events90';
import { sealScope70 } from '../src/modules/extensions/jobs70';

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

(database ? describe : describe.skip)('SDK 9 event center', () => {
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
    await jobs.change(actor,id,change());
    await waitForApprovalClock();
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


  const center=()=>new AdminEvents90Controller(db,config);
  const state=async()=>({generation,revision:(await jobs.status(actor,id)).revision!});
  const protectedPolicy=async()=>{
    const active=await state();
    const service=center();
    const health=await service.status(actor,id,active);
    if(!('decision' in health)) throw Error('missing policy');
    const settings={...active,parallel:2,rate:30,group:null,receipts:true,confirm:true};
    const current=health.decision?.receipts ? health.decision :
      await service.configure(actor,id,{...settings,decision:health.decision?.decision??null});
    return {...settings,...current};
  };
  const enqueue=async()=>{
    const order=await db.transaction.create({data:pay()});
    const row=await db.extensionJob.findFirstOrThrow({where:{installationId:id,source:order.id}});
    return db.extensionJob.update({where:{id:row.id},data:{nextAt:new Date(0)}});
  };

  it('shares an approved group across two different hosts, enforces both caps and forgets revoked members',async()=>{
    const base=await state();
    const settings={...base,decision:null,parallel:1,rate:2,receipts:true,group:'qa'+randomUUID().slice(0,20),confirm:true as const};
    const service=center();
    await assert.rejects(service.configure(actor,id,{...settings,rate:31}));
    await assert.rejects(service.configure({...actor,tokenVersion:100} as CurrentAdminInterface,id,settings));
    await service.configure(actor,id,settings);
    await assert.rejects(service.configure(actor,id,settings));
    const backup=randomUUID();
    const second=randomUUID();
    const hostname='https://partner-'+randomUUID()+'.example.org/events';
    const alt={...endpoint,url:hostname};
    await db.extensionInstallation.create({data:{id:backup,extensionId:'org.delivery.'+backup,publisher:'test',
      currentVersion:'1.0.0',generation,enabled:true,grants:['fullstack.events','platform.webhook','fullstack.service']}});
    try {
      const row=await db.extensionJobPolicy.create({data:{
        installationId:backup,generation,revision:second,kinds:[...kinds],schedules:[],cursor:new Date(),activatedAt:new Date(),
        destinations:seal50([alt],key,sealScope70(backup,second),generation)!,
      }});
      await assert.rejects(db.$transaction(tx=>saveGroup90(tx,row,key,randomUUID(),{...settings,revision:second,rate:10})));
      await db.$transaction(tx=>saveGroup90(tx,row,key,randomUUID(),{...settings,revision:second}));
      const health=await service.status(actor,id,base);
      if(!('health' in health)) throw Error('missing health');
      assert.equal(health.hosts,2);
      assert.ok(health.health.primary && health.health.backup && health.health.trace);
      const peer=new PrismaService();
      await peer.$connect();
      try {
        const keys=await Promise.all([acquireDomain80(db,endpoint.url),acquireDomain80(peer,hostname)]);
        const held=keys.filter(k=>k!==null);
        assert.equal(held.length,1);
        const live=await service.status(actor,id,base);
        if(!('usage' in live)) throw Error('missing usage');
        assert.deepEqual(live.usage,{total:1,active:1});
        assert.ok(!JSON.stringify(live).includes(hostname));
        assert.ok(!JSON.stringify(live).includes(backup));
        assert.ok(!JSON.stringify(live).includes(secret));
        await releaseDomain80(db,held[0]);
        const next=await acquireDomain80(db,hostname);
        assert.ok(next);
        await releaseDomain80(db,next);
        const releasedUsage=await service.status(actor,id,base);
        if(!('usage' in releasedUsage))throw Error('missing usage');
        assert.deepEqual(releasedUsage.usage,{total:2,active:0});
        assert.equal(await acquireDomain80(db,endpoint.url),null);
        await db.extensionJobPolicy.delete({where:{installationId:backup}});
        const released=await acquireDomain80(db,hostname);
        assert.ok(released);
        await releaseDomain80(db,released);
      } finally { await peer.$disconnect(); }
      await service.configure(actor,id,{ ...settings,group:null,decision:health.decision?.decision });
    } finally { await db.extensionInstallation.delete({where:{id:backup}}); }
  });

  it('reports primary and independent capture failures separately in the isolated database',async()=>{
    const active=await state();
    const policy=await db.extensionJobPolicy.findUniqueOrThrow({where:{installationId:id}});
    const {eventHealth90}=await import('../src/modules/extensions/events90');
    await db.$transaction(async tx=>{
      await tx.$executeRaw`ALTER TABLE support_ticket_messages DISABLE TRIGGER sdk70_support_event`;
      const primary=await eventHealth90(tx,policy);
      assert.equal(primary.health.primary,false);
      assert.equal(primary.health.backup,true);
      await tx.$executeRaw`ALTER TABLE support_ticket_messages ENABLE TRIGGER sdk70_support_event`;
      await tx.$executeRaw`ALTER TABLE support_ticket_messages DISABLE TRIGGER sdk80_support_source`;
      const backup=await eventHealth90(tx,policy);
      assert.equal(backup.health.primary,true);
      assert.equal(backup.health.backup,false);
      await tx.$executeRaw`ALTER TABLE support_ticket_messages ENABLE TRIGGER sdk80_support_source`;
    });
    const final=await center().status(actor,id,active);
    if(!('health' in final)) throw Error('missing health');
    assert.ok(final.health.primary&&final.health.backup);
  });

  it('reconciles an unknown outcome only with a fresh receiver proof for the exact ID',async()=>{
    await protectedPolicy();
    const service=center();
    const active=await state();
    const job=await enqueue();
    const query={...active,eventId:job.id};
    let sent=0;
    const uncertain=async (_target:unknown,_payload:unknown,allowed:()=>Promise<boolean>)=>{
      if(await allowed())sent++;
      return false;
    };
    await deliverJob70(db,job.id,key,uncertain);
    await deliverJob70(db,job.id,key,uncertain);
    assert.equal(sent,1);
    const trace=await service.status(actor,id,query);
    if(!('history' in trace)) throw Error('missing trace');
    assert.equal(trace.entry?.reason,'unknown');
    assert.ok(trace.history.some(r=>r.phase==='dispatch'));
    assert.ok(!JSON.stringify(trace).includes(secret));
    assert.ok(!JSON.stringify(trace).includes(job.source!));
    await assert.rejects(service.status(actor,id,{...query,eventId:randomUUID()}));
    const receipt=async(outcome:'absent'|'received')=>{
      const [last]=await db.$queryRaw<{at:Date}[]>`SELECT at FROM extension_event_trace90
        WHERE event_id=${job.id} AND reason='unknown' ORDER BY seq DESC LIMIT 1`;
      const timestamp=Math.floor(+last.at/1000)+1;
      const wait=timestamp*1000-Date.now()+10;
      if(wait>0)await new Promise(resolve=>setTimeout(resolve,wait));
      const signature=createHmac('sha256',secret).update('rezeis/receipt/1.'+timestamp+'.'+job.id+'.'+outcome).digest('hex');
      return {id:job.id,timestamp,outcome,signature};
    };
    const absent={ ...query,confirm:true,action:'retry',receipt:await receipt('absent') };
    await assert.rejects(service.reconcile(actor,id,{...absent,receipt:{...absent.receipt,signature:'0'.repeat(64)}}));
    await assert.rejects(service.reconcile(actor,id,{...absent,action:'received'}));
    await assert.rejects(service.reconcile(actor,id,{...absent,eventId:randomUUID()}));
    const two=await Promise.allSettled([service.reconcile(actor,id,absent),service.reconcile(actor,id,absent)]);
    assert.equal(two.filter(r=>r.status==='fulfilled').length,1);
    await deliverJob70(db,job.id,key,uncertain);
    assert.equal(sent,2);
    await assert.rejects(service.reconcile(actor,id,absent));
    const received={...query,confirm:true,action:'received',receipt:await receipt('received')};
    assert.equal((await service.reconcile(actor,id,received)).state,'sent');
    await deliverJob70(db,job.id,key,uncertain);
    assert.equal(sent,2);
    await assert.rejects(service.reconcile(actor,id,received));
  });

  it('keeps protection when a send crosses the receipt opt-out decision',async()=>{
    const active=await state();
    const service=center();
    const settings={...await protectedPolicy(),receipts:false};
    const job=await enqueue();
    let change:Promise<boolean>|undefined;
    let marked=false;
    const peer=new PrismaService();
    await peer.$connect();
    try {
      await deliverJob70(db,job.id,key,async (target,_message,allowed)=>{
        await peer.$transaction(async tx=>{
          // An admitted transport is waiting on DNS. Stop the concurrent
          // edit at the domain lock, then let that transport mark its send.
          const lock='delivery80:'+domain90(target.url).toString('hex');
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lock},0))`;
          change=service.configure(actor,id,settings).then(()=>true,()=>false);
          const deadline=Date.now()+3000;
          while(Date.now()<deadline) {
            const [row]=await tx.$queryRaw<{waiting:boolean}[]>`
              SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' AND NOT granted
                AND pg_backend_pid()=ANY(pg_blocking_pids(pid))) AS waiting`;
            if(row.waiting){ marked=await allowed(); break; }
            await new Promise(resolve=>setTimeout(resolve,10));
          }
        });
        return false;
      });
      assert.equal(marked,true);
      assert.equal(await change,false);
      const current=await service.status(actor,id,active);
      assert.ok('decision' in current&&current.decision?.receipts);
      assert.equal((await db.extensionJob.findUniqueOrThrow({where:{id:job.id}})).reason,'unknown');
    } finally { await peer.$disconnect(); }
  });

  it('keeps abandoned sends fenced and rejects stale diagnostics or retries after revocation',async()=>{
    const active=await state();
    const job=await enqueue();
    await db.extensionJob.update({where:{id:job.id},data:{reason:'awaiting-receipt'}});
    assert.ok(!(await dueJobs70(db,new Date(),'')).some(item=>item.id===job.id));
    let calls=0;
    await deliverJob70(db,job.id,key,async()=>{calls++;return true;});
    assert.equal(calls,0);
    await jobs.change(actor,id,{...active,action:'stop',confirm:true});
    await assert.rejects(center().status(actor,id,active));
    const [stats]=await db.$queryRaw<{n:number}[]>`SELECT count(*)::int AS n FROM extension_event_policy90 WHERE installation_id=${id}`;
    assert.equal(stats.n,0);
    assert.equal((await db.extensionJob.findUniqueOrThrow({where:{id:job.id}})).state,'canceled');
  });
});
