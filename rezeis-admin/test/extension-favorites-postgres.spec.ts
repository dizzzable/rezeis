import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { favorites80 } from '../src/modules/extensions/favorites80';
import { input35 } from '../src/modules/extensions/game35-shared';

const url=process.env.TEST_DATABASE_URL;
(url ? describe : describe.skip)('SDK 8.0 private catalog preferences',()=>{
  let db:PrismaService;
  const a=randomUUID(), b=randomUUID(), id=randomUUID();
  const revision=5;
  const card={id,revision,places:['profile']};
  const save={action:'favorite' as const,id,revision,enabled:true};
  const read={action:'favorites' as const};
  const grants=['catalog.launch','app.runtime','ui.cabinet.profile'];

  before(async()=>{
    process.env.DATABASE_URL=url;
    db=new PrismaService();
    await db.$connect();
    await db.user.createMany({data:[{id:a},{id:b}]});
    await db.extensionInstallation.create({data:{
      id,extensionId:'org.example.f'+id,publisher:'local',currentVersion:'1.0.0',generation:revision,enabled:true,grants,
    }});
  });
  after(async()=>{
    await db.extensionInstallation.deleteMany({where:{id}});
    await db.user.deleteMany({where:{id:{in:[a,b]}}});
    await db.$disconnect();
  });

  it('pins only visible generations, survives duplicate saves, and does not create membership',async()=>{
    assert.ok(input35.safeParse(save).success);
    assert.ok(!input35.safeParse({...save,userId:b}).success);
    assert.equal(await favorites80(db,a,[{...card,places:['admin']}],save),null);
    const answers=await Promise.all([1,2,3].map(()=>favorites80(db,a,[card],save)));
    for(const answer of answers) assert.deepEqual(answer,{accountId:a,items:[{id,revision}]});
    assert.equal(await db.extensionFavorite.count({where:{installationId:id}}),1);
    assert.equal(await db.extensionPlayer.count({where:{installationId:id}}),0);
    assert.deepEqual(await favorites80(db,b,[card],read),{accountId:b,items:[]});
    assert.equal((await favorites80(db,a,[card],{...save,enabled:false}))?.items.length,0);
    assert.equal((await favorites80(db,a,[card],save))?.items.length,1);
  });

  it('rejects stale changes and hides disabled and reactivated generations',async()=>{
    await db.extensionInstallation.update({where:{id},data:{enabled:false}});
    assert.deepEqual((await favorites80(db,a,[card],read))?.items,[]);
    assert.equal(await favorites80(db,a,[card],save),null);
    const next={...card,revision:6};
    await db.extensionInstallation.update({where:{id},data:{enabled:true,generation:6}});
    assert.deepEqual((await favorites80(db,a,[next],read))?.items,[]);
    assert.equal(await favorites80(db,a,[card],save),null);
    assert.equal((await favorites80(db,a,[next],{...save,revision:6}))?.items.length,1);
    assert.equal(await favorites80(db,a,[card],{...save,enabled:false}),null);
    await db.user.update({where:{id:b},data:{isBlocked:true}});
    assert.equal(await favorites80(db,b,[next],{...save,revision:6}),null);
    await db.user.update({where:{id:b},data:{isBlocked:false}});
  });

  it('deletes only the original preference on account removal and cascades uninstall',async()=>{
    await favorites80(db,b,[{...card,revision:6}],{...save,revision:6});
    await db.user.delete({where:{id:a}});
    assert.deepEqual(await db.extensionFavorite.findMany({where:{installationId:id}}),[{userId:b,installationId:id,generation:6}]);
    await db.extensionInstallation.delete({where:{id}});
    assert.equal(await db.extensionFavorite.count({where:{installationId:id}}),0);
  });
});
