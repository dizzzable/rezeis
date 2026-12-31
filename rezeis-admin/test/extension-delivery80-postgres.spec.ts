import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { acquireDomain80, budgetedDelivery80, cleanupDelivery80, domainLimits80, health80, releaseDomain80,
  repairSources80 } from '../src/modules/extensions/delivery80';
import { rehearseDelivery80 } from '../src/modules/extensions/probe80';

const database = process.env.TEST_DATABASE_URL;
const generation = 2;
const grants = ['platform.webhook','fullstack.events','fullstack.service'];
const kinds = ['purchaseConfirmed','paymentReversed','supportReply','planChanged'];

(database ? describe : describe.skip)('SDK 8 delivery evidence and cross-process budgets', () => {
  let db: PrismaService;
  let peer: PrismaService;
  const ids: string[] = [];
  const users: string[] = [];
  before(async () => {
    process.env.DATABASE_URL = database;
    db = new PrismaService();
    peer = new PrismaService();
    await Promise.all([db.$connect(), peer.$connect()]);
  });
  after(async () => {
    await db.extensionInstallation.deleteMany({where:{id:{in:ids}}});
    await db.supportTicket.deleteMany({where:{userId:{in:users}}});
    await db.transaction.deleteMany({where:{userId:{in:users}}});
    await db.subscription.deleteMany({where:{userId:{in:users}}});
    await db.user.deleteMany({where:{id:{in:users}}});
    await Promise.all([db.$disconnect(), peer.$disconnect()]);
  });
  async function setup() {
    const installationId = randomUUID();
    const userId = randomUUID();
    ids.push(installationId);
    users.push(userId);
    const opened = new Date(Date.now() - 3_600_000);
    const revision = randomUUID();
    await db.user.create({data:{id:userId}});
    await db.extensionInstallation.create({data:{
      id:installationId,extensionId:'org.delivery.'+installationId,publisher:'fixture',currentVersion:'1.0.0',
      generation,enabled:true,grants,
    }});
    await db.extensionPlatform.create({data:{installationId,generation}});
    const player = await db.extensionPlayer.create({data:{
      installationId,generation,userId,schemaId:4_000_001,values:[0,0,0],joinedAt:opened,lastVisit:opened,
    }});
    await db.extensionJobPolicy.create({data:{
      installationId,generation,revision,kinds,schedules:[],activatedAt:opened,cursor:opened,destinations:'fixture',
    }});
    return {installationId,revision,userId,player};
  }
  async function missed(userId:string) {
    // Only the disposable PostgreSQL fixture is used. Change the original
    // trigger state inside one test transaction and restore it before commit.
    return db.$transaction(async tx => {
      await tx.$executeRaw`ALTER TABLE transactions DISABLE TRIGGER sdk70_transaction_event`;
      const pay = await tx.transaction.create({ data:{ userId, status:'COMPLETED', fulfilledAt:new Date(),
        amount:25, currency:'RUB', purchaseType:'NEW', gatewayType:'PLATEGA' } });
      await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
      await tx.$executeRaw`ALTER TABLE transactions ENABLE TRIGGER sdk70_transaction_event`;
      return pay;
    });
  }

  it('repairs missing committed facts once with the same UUID and original deadline across workers',async()=>{
    const {installationId,userId} = await setup();
    const order = await missed(userId);
    const where = { installationId };
    assert.equal(await db.extensionJob.count({where}),0);
    const [evidence] = await db.$queryRaw<{id:string; expiresAt:Date}[]>`
      SELECT id,expires_at AS "expiresAt" FROM extension_sources80
      WHERE installation_id=${installationId} AND state='missing'`;
    assert.ok(evidence,'independent evidence exists when the primary trigger is unavailable');
    await Promise.all([repairSources80(db),repairSources80(peer)]);
    const restored = await db.extensionJob.findFirstOrThrow({where});
    assert.equal(restored.id,evidence.id);
    assert.deepEqual(restored.expiresAt,evidence.expiresAt);
    await db.transaction.update({where:{id:order.id},data:{status:'COMPLETED'}});
    await repairSources80(db);
    assert.equal(await db.extensionJob.count({where}),1);
    const stats = await health80(db,installationId,generation);
    assert.equal(stats.repair.recovered,1);
    assert.equal(stats.byEvent[0].queued,1);
    assert.equal(stats.decisions.length,1);
    assert.ok(!JSON.stringify(stats).includes(userId) && !JSON.stringify(stats).includes(order.id));
    await db.transaction.update({where:{id:order.id},data:{status:'REFUNDED'}});
    const reverse = await db.extensionJob.findFirstOrThrow({where:{installationId,event:'paymentReversed'}});
    assert.equal(reverse.reverses,restored.id);
    await db.extensionJob.update({where:{id:restored.id},data:{state:'sent'}});
    await repairSources80(db);
    assert.equal((await db.extensionJob.findUniqueOrThrow({where:{id:restored.id}})).state,'sent');
  });

  it('recovers purchase and compensation together and rolls back both journals with a failed transaction', async()=>{
    const {installationId,userId}=await setup();
    await assert.rejects(db.$transaction(async tx=>{
      await tx.transaction.create({ data:{ userId, status:'COMPLETED', fulfilledAt:new Date(),
        amount:25, currency:'RUB', purchaseType:'NEW', gatewayType:'PLATEGA' } });
      await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
      throw new Error('test aborted order');
    }), /test aborted order/);
    const [prior] = await db.$queryRaw<{n:number}[]>`SELECT count(*)::int AS n FROM extension_sources80
      WHERE installation_id=${installationId}`;
    assert.equal(prior.n,0);
    const order=await missed(userId);
    await db.transaction.update({where:{id:order.id},data:{status:'REFUNDED'}});
    await repairSources80(db);
    const rows = await db.extensionJob.findMany({where:{installationId}});
    assert.equal(rows.length,2);
    assert.equal(rows.find(r=>r.event==='paymentReversed')?.reverses,rows.find(r=>r.event==='purchaseConfirmed')?.id);
    await repairSources80(db);
    assert.equal(await db.extensionJob.count({where:{installationId}}),2);
  });

  it('retains the independent UUID on provider replay and refuses missing evidence, rejoin, expiry or revocation',async()=>{
    const duplicate = await setup();
    const order = await missed(duplicate.userId);
    const [proof] = await db.$queryRaw<{id:string}[]>`SELECT id FROM extension_sources80
      WHERE installation_id=${duplicate.installationId}`;
    await db.transaction.update({where:{id:order.id},data:{status:'COMPLETED'}});
    await repairSources80(db);
    assert.equal((await db.extensionJob.findFirstOrThrow({where:{installationId:duplicate.installationId}})).id,proof.id);
    for(const mode of ['absent','rejoin','expired','stop','generation','blocked']) {
      const { installationId,userId,player } = await setup();
      const where = { installationId };
      await missed(userId);
      assert.equal((await health80(db,installationId,generation)).repair.missing,1);
      if (mode==='absent') await db.$executeRaw`DELETE FROM extension_members80 WHERE player_id=${player.id}`;
      if (mode==='rejoin') {
        await db.extensionPlayer.update({where:{id:player.id},data:{generation:0}});
        // Even identical wall times must not resurrect the old consent.
        await db.extensionPlayer.update({where:{id:player.id},data:{generation}});
      }
      if (mode==='expired') await db.$executeRaw`UPDATE extension_sources80 SET expires_at=now()-interval '1 second'
        WHERE installation_id=${installationId}`;
      if (mode==='stop') await db.extensionJobPolicy.delete({where});
      if (mode==='generation') await db.extensionInstallation.update({where:{id:installationId},data:{generation:3}});
      if (mode==='blocked') await db.user.update({where:{id:userId},data:{isBlocked:true}});
      await repairSources80(db);
      assert.equal(await db.extensionJob.count({where}),0,mode);
      const stats = await health80(db,installationId,generation);
      assert.equal(mode==='expired'?stats.repair.expired:stats.repair.denied,1,mode);
    }
  });

  it('shares a per-domain limit across clients and aliases while independent hosts keep working',async()=>{
    const host = 'https://app-' + randomUUID() + '.example.org';
    const slots = await Promise.all(Array.from({length:10},(_,i)=>
      acquireDomain80(i%2?db:peer,host+'/alias/'+i)));
    const taken = slots.filter(id=>id!==null);
    assert.equal(taken.length,domainLimits80.concurrent);
    const other = await acquireDomain80(db,'https://different-'+randomUUID()+'.example.org/events');
    assert.ok(other);
    let sends = 0;
    const outcome = await budgetedDelivery80(db,async()=>{ sends++; return true; },
      {alias:'beta',url:host+'/beta',secret:randomUUID()},
      {id:randomUUID(),at:new Date().toISOString(),route:'demo',event:'calendar'},async()=>true);
    assert.equal(outcome,'throttled');
    assert.equal(sends,0);
    await Promise.all([...taken,other].map(id=>releaseDomain80(peer,id)));
    for(let i=taken.length; i<domainLimits80.perMinute; i++){
      const lease = await acquireDomain80(db,host+'/another');
      assert.ok(lease);
      await releaseDomain80(db,lease);
    }
    assert.equal(await acquireDomain80(peer,host+'/anything'),null);
    const abandoned = await acquireDomain80(db,host.replace('app-','crash-'));
    assert.ok(abandoned);
    await db.$executeRaw`UPDATE extension_delivery_slots80 SET acquired_at=now()-interval '4 minutes',
      busy_until=now()-interval '3 minutes' WHERE id=${abandoned}::uuid`;
    let failures = 0;
    await cleanupDelivery80(db,()=>{ failures++; });
    assert.equal(failures,0);
    const [row] = await db.$queryRaw<{gone:boolean}[]>`SELECT NOT EXISTS(
      SELECT FROM extension_delivery_slots80 WHERE id=${abandoned}::uuid) AS gone`;
    assert.ok(row.gone);
  });

  it('exercises the receiver without creating any work or exposing a credential',async()=>{
    const count = await db.extensionJob.count();
    for(const event of ['calendar','planChanged','purchaseConfirmed','paymentReversed','supportReply'] as const) {
      assert.deepEqual(rehearseDelivery80(event),{event,first:201,replay:200,tampered:401,conflict:409,outbound:false});
    }
    assert.equal(await db.extensionJob.count(),count);
  });
});
