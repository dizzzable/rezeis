import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, after, describe, it } from 'node:test';
import { PrismaService } from '../src/common/prisma/prisma.service';
import type { NoticePackage } from '../src/modules/extensions/extension-package';
import type { Platform50, Storage50 } from '../src/modules/extensions/platform-spec50';
import { type Tx50 } from '../src/modules/extensions/storage50-schema';
import { dropStorage50, ensureStorage50, executeStorage50, exportStorage50, restoreStorage50 } from '../src/modules/extensions/storage50';
import { rehearse80 } from '../src/modules/extensions/rehearsal80';
import { connectorAllowed90, readApproval60, storeApproval60 } from '../src/modules/extensions/fullstack60';
import { client50 } from '../src/modules/extensions/platform-data50';

const database=process.env.TEST_DATABASE_URL;
const spec: Storage50={version:1,maxRows:200,maxBytes:131072,tables:[
  {name:'items',columns:[{name:'score',type:'int'},{name:'name',type:'text'}], indexes:['score']},
  {name:'metadata',columns:[{name:'link',type:'text',references:'items'}]},
]};
const grants=['platform.storage','platform.api','platform.query','platform.cas'];
const rev={op:'revision'};
const expectRevision=(revision:string)=>({op:'expect',revision});
const put=(id:string,score:number)=>({op:'put',table:'items',id,values:{score}});
const link=(id:string)=>({op:'put',table:'metadata',id:'ref',values:{link:id}});
const page=(after='')=>({op:'page',table:'items',after,limit:2});
const count={op:'aggregate',table:'items',fn:'count'};
const metric=(fn:string)=>({...count,fn,column:'score'});
const pkg=(storage:Storage50)=>({
  manifest:{version:String(storage.version),permissions:grants},
  ui:{slots:[],business:{platform:{storage,routes:[]}}},
} as unknown as NoticePackage);

(database ? describe : describe.skip)('SDK 9 personal data and atomic batches',()=>{
  let db:PrismaService;
  const ids:string[]=[];
  const run=<T>(fn:(tx:Tx50)=>Promise<T>)=>db.$transaction(fn,{timeout:15000});
  const enable=(id:string,enabled:boolean)=>db.extensionInstallation.update({where:{id},data:{enabled,grants:enabled?grants:[]}});
  async function setup() {
    const id=randomUUID();
    await db.extensionInstallation.create({data:{id,extensionId:'org.example.p'+id,publisher:'synthetic',currentVersion:'1.0.0'}});
    ids.push(id);
    await run(tx=>ensureStorage50(tx,id,spec));
    await enable(id,true);
    return id;
  }
  const execute=(id:string,ops:unknown,subject='personal:a',membership='a-1')=>
    run(tx=>executeStorage50(tx,id,spec,subject,ops,undefined,membership));
  const read=async(id:string)=>String((await execute(id,[rev]))[0][0].revision);
  before(async()=>{
    process.env.DATABASE_URL=database;
    db=new PrismaService();
    await db.$connect();
  });
  after(async()=>{
    try {
      for(const id of ids){
        await enable(id,false);
        await run(tx=>dropStorage50(tx,id));
        await db.extensionInstallation.delete({where:{id}});
      }
    } finally {await db.$disconnect();}
  });

  it('allows one concurrent winner and rolls back an invalid link, including the revision',async()=>{
    const id=await setup();
    const version=await read(id);
    const write=(key:string)=>execute(id,[expectRevision(version),put(key,3),link(key),rev]);
    const both=await Promise.allSettled([write('left'),write('right')]);
    assert.equal(both.filter(item=>item.status==='fulfilled').length,1);
    const current=await read(id);
    assert.notEqual(current,version);
    assert.equal((await execute(id,[count]))[0][0].value,1);
    await assert.rejects(write('retry'));
    await assert.rejects(execute(id,[expectRevision(current),put('next',2),link('missing'),rev]));
    assert.equal(await read(id),current);
    assert.equal((await execute(id,[count]))[0][0].value,1);
    await execute(id,[put('event',5)]);
    await assert.rejects(execute(id,[expectRevision(current),put('late',10)]));
    await assert.rejects(execute(id,[expectRevision(await read(id)),put('other',10)],'personal:b'));
    await assert.rejects(execute(id,[expectRevision(await read(id)),put('stale',10)],'personal:a','a-2'));
  });

  it('counts revision and expectation reply bytes and rolls back oversized batches',async()=>{
    const id=await setup();
    const before=await read(id);
    const row={id:'big',score:7,name:''};
    const bytes=2179-Buffer.byteLength(JSON.stringify(row));
    row.name='界'.repeat(Math.floor(bytes/3))+'x'.repeat(bytes%3);
    const output=Array.from({length:30},()=>[row]);
    assert.ok(Buffer.byteLength(JSON.stringify({rows:output}))<65536);
    assert.ok(Buffer.byteLength(JSON.stringify({rows:[[{revision:before}],...output,[{revision:before}]]}))>65536);
    await assert.rejects(execute(id,[expectRevision(before),{op:'put',table:'items',id:row.id,
      values:{score:row.score,name:row.name}},...Array.from({length:29},()=>({op:'get',table:'items',id:row.id})),rev]));
    assert.equal(await read(id),before);
    assert.equal((await execute(id,[count]))[0][0].value,0);
  });

  it('isolates same-name tables, validates index filters and returns stable pages and exact decimal strings',async()=>{
    const a=await setup(), b=await setup();
    await execute(a,[put('B',2147483647),put('a',2147483647),put('C',-1)]);
    await execute(a,[put('X',1)],'personal:b');
    await execute(b,[put('Y',2)]);
    const [first,second,total,sum,avg,highest]=await execute(a,[page(),page('C'),count,metric('sum'),metric('avg'),metric('max')]);
    assert.deepEqual(first.map(row=>row.id),['B','C']);
    assert.deepEqual(second.map(row=>row.id),['a']);
    assert.equal(total[0].value,3);
    assert.equal(sum[0].value,'4294967293');
    assert.equal(avg[0].value,'1431655764.333333');
    assert.equal(highest[0].value,2147483647);
    assert.equal((await execute(a,[{...count,where:{score:-1}}]))[0][0].value,1);
    assert.equal((await execute(a,[count],'personal:b'))[0][0].value,1);
    assert.equal((await execute(b,[metric('min')]))[0][0].value,2);
    assert.equal((await execute(a,[metric('sum')],'personal:empty'))[0][0].value,null);
    await assert.rejects(execute(a,[{...count,where:{name:'unindexed'}}]));
    await assert.rejects(execute(a,[{...metric('sum'),column:'name'}]));
    await db.extensionInstallation.update({where:{id:a},data:{grants:['platform.storage']}});
    await assert.rejects(execute(a,[rev]));
    await assert.rejects(execute(a,[page()]));
    await assert.rejects(execute(a,[count]));
  });

  it('rounds a large integer average only once, ignoring nulls, with both signs',async()=>{
    const id=await setup();
    for (const sign of [1,-1]) {
      // 51/101 = 0.504950495... . Rounding to 8 places first would give 0.504951 at 6.
      for (let i=0;i<101;i+=25) await execute(id,Array.from({length:Math.min(25,101-i)},(_,j)=>
        put('row'+(i+j),sign*(1_000_000_000+Number(i+j<51)))));
      await execute(id,[{op:'put',table:'items',id:'missing',values:{score:null}}]);
      assert.equal((await execute(id,[metric('avg')]))[0][0].value,(sign<0?'-':'')+'1000000000.504950');
    }
  });

  it('blocks stale writes after generation change and after restoring data even at the same generation',async()=>{
    const id=await setup();
    const key=randomUUID();
    await execute(id,[put('a',12)]);
    const prior=await read(id);
    await db.extensionInstallation.update({where:{id},data:{generation:{increment:1}}});
    await assert.rejects(execute(id,[expectRevision(prior),put('b',14)]));
    const version=await read(id);
    await enable(id,false);
    const bytes=await run(tx=>exportStorage50(tx,id,key));
    await run(tx=>restoreStorage50(tx,id,spec,bytes,key));
    await enable(id,true);
    await assert.rejects(execute(id,[expectRevision(version),put('b',14)]));
    assert.deepEqual((await execute(id,[page()]))[0].map(row=>row.id),['a']);
  });

  it('copies a bounded sample plus its dependencies, tests rollback and preserves original records',async()=>{
    const id=await setup();
    for(let i=0;i<60;i+=20) await execute(id,Array.from({length:20},(_,j)=>put(String(100+i+j),i+j)));
    await execute(id,[link('159')]);
    await enable(id,false);
    const next=structuredClone(spec);
    next.version++;
    next.tables[0].columns.push({name:'extra',type:'bool'});
    const trial=await run(tx=>rehearse80(tx,id,pkg(spec),pkg(next),true));
    assert.equal(trial.status,'passed');
    assert.equal(trial.sample,true);
    assert.equal(trial.rows,34);
    assert.deepEqual(trial.volumes.map(v=>[v.table,v.rows,v.copied]),[['items',60,33],['metadata',1,1]]);
    assert.ok(trial.volumes.every(v=>v.bytes>0));
    assert.ok(!JSON.stringify(trial).includes('personal:a'));
    const full=await run(tx=>rehearse80(tx,id,pkg(spec),pkg(next)));
    assert.equal(full.rows,61);
    next.tables[0].columns[0].type='bool';
    assert.equal((await run(tx=>rehearse80(tx,id,pkg(spec),pkg(next),true))).status,'blocked');
    await enable(id,true);
    assert.equal((await execute(id,[count]))[0][0].value,60);
  });

  it('requires a separate temporary connector grant and removes the expired method from the wire',()=>{
    const app:Platform50={ui:'dom',storage:spec,routes:[],fullstack:{
      trust:'server',integrations:[{route:'lookup',fields:['topic'],result:['status']}],
      connector:{route:'lookup',ttlMinutes:15},
    }};
    const approval={trust:'server',hooks:[],tables:2,columns:2,routes:1,maxBytes:8192,maxRows:10,
      integrations:[{alias:'lookup',url:'https://integrations.example.org/lookup',secret:randomUUID()}]};
    const configure=(minutes?:number)=>storeApproval60(app,{...approval,connectorMinutes:minutes},randomUUID(),randomUUID(),2);
    assert.throws(()=>configure());
    assert.throws(()=>configure(16));
    const granted=configure(10);
    assert.ok(granted.connectorExpiresAt);
    assert.ok(connectorAllowed90(app,granted,'lookup'));
    assert.equal(connectorAllowed90(app,granted,'lookup',granted.connectorExpiresAt),false);
    assert.throws(()=>readApproval60(app,{...granted,connectorExpiresAt:undefined}));
    assert.deepEqual(client50(app,[],granted).routes,['lookup']);
    assert.deepEqual(client50(app,[],{...granted,connectorExpiresAt:1}).routes,[]);
  });
});
