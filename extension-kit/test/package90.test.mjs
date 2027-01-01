import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync,mkdtempDisposableSync,readFileSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { zipSync,unzipSync } from 'fflate';
import { build,inspect } from '../src/contract.mjs';
import { createClient90,clientMethods90,client90 } from '../src/client90.mjs';
import { businessGrants35 } from '../src/business35.ts';
import { bind90,platform90,metric90Value } from '../src/platform-spec50.ts';
import { Preview } from '../src/preview.mjs';

const cwd=fileURLToPath(new URL('../',import.meta.url));
const dir=name=>join(cwd,'examples',name);
const data=build(dir('app-data')), workflow=build(dir('app-workflow')), league=build(dir('game-league'));
const scenario=name=>JSON.parse(readFileSync(join(dir(name),'scenario.json'),'utf8'));
const policy=bytes=>({grants:inspect(bytes).manifest.permissions,supported:['cabinet.profile']});
function debug(bytes,input){
  const host=new Preview(bytes),grants=policy(bytes);
  host.enable(grants);
  return host.debug(input,grants);
}
function cli(ok,...args){
  const result=spawnSync(process.execPath,['src/cli.mjs',...args],{cwd,encoding:'utf8',timeout:45000,windowsHide:true});
  assert.equal(result.status,ok?0:1,result.stdout+result.stderr);
  const out=JSON.parse(result.stdout);
  assert.equal(out.ok,ok);
  return out;
}
function change(bytes,edit,grants=true){
  const parts=unzipSync(bytes);
  const manifest=JSON.parse(Buffer.from(parts['manifest.json']));
  const ui=JSON.parse(Buffer.from(parts['ui.json']));
  edit(ui.business.platform,manifest,ui.business);
  if(grants)manifest.permissions=['ui.cabinet.profile',...(ui.compute?['run.module.compute']:[]),...businessGrants35(ui.business)];
  parts['manifest.json']=Buffer.from(JSON.stringify(manifest));
  parts['ui.json']=Buffer.from(JSON.stringify(ui));
  return Buffer.from(zipSync(parts,{level:0,mtime:new Date(2000,0,1)}));
}

test('9.0 packages validate and simulate query, host receipt and verified tournament without external delivery',()=>{
  const read=debug(data,scenario('app-data'));
  assert.ok(read.completed);
  const [stamp,page,count,sum,avg]=read.trace[5].calls[0].rows;
  assert.equal(stamp[0].revision,'00000000-0000-4000-8000-000000000005');
  assert.equal(page.length,3);
  assert.deepEqual([count[0].value,sum[0].value,avg[0].value],[4,'50','12.500000']);
  assert.deepEqual(read.trace[6].calls[0].rows[1],[{id:'000004',points:20}]);
  const stale=scenario('app-data');
  assert.equal(debug(data,{steps:[stale.steps[1]]}).failure.reason,'STALE');
  stale.steps[2].args[0]=stale.steps[1].args[0];
  const rejected=debug(data,stale);
  assert.equal(rejected.failure.reason,'STALE');
  assert.equal(rejected.trace.length,2);
  assert.equal(metric90Value('avg',[-1,0,0]),'-0.333333');
  assert.equal(metric90Value('sum',[2147483647,2147483647]),'4294967294');
  assert.equal(metric90Value('avg',Array.from({length:101},(_,i)=>1_000_000_000+Number(i<51))),'1000000000.504950');
  assert.equal(metric90Value('min',[null]),null);
  const forms=scenario('app-workflow');
  const review=debug(workflow,forms);
  assert.ok(review.completed);
  assert.deepEqual(review.trace.at(-1).receipt,{form:'support',state:'accepted'});
  assert.doesNotMatch(JSON.stringify(review),/Sample connection issue/);
  assert.equal(debug(workflow,{steps:[forms.steps.at(-1)]}).completed,false);
  assert.equal(debug(workflow,{steps:[...forms.steps,forms.steps.at(-1)]}).completed,false);
  const game=debug(league,scenario('game-league'));
  assert.ok(game.completed);
  assert.deepEqual(game.trace.at(-1).calls[0].rows,[[{value:1}],[{value:2}]]);
  assert.ok(game.trace.slice(0,4).every(step=>step.rewardIndex===0));
});

test('9.0 keeps grants exact, denies old formats, ambiguous batches, unsafe query shapes and connector escalation',()=>{
  for(const bytes of [data,workflow,league]){
    const pkg=inspect(bytes);
    assert.equal(pkg.manifest.apiVersion,'9.0');
    assert.equal(pkg.ui.business.sdk90,true);
    for(const grant of pkg.manifest.permissions.filter(g=>/^(platform\.query|platform\.cas|fullstack\.connector|fullstack\.receipts)$/.test(g))){
      assert.throws(()=>inspect(change(bytes,(_p,m)=>m.permissions=m.permissions.filter(g=>g!==grant),false)));
    }
    assert.throws(()=>inspect(change(bytes,(_,m,b)=>{delete b.sdk90;m.apiVersion='8.0';})));
  }
  for(const patch of [
    p=>p.fullstack.connector.ttlMinutes=4, p=>p.fullstack.connector.ttlMinutes=1441,
    p=>p.fullstack.connector.route='record', p=>p.fullstack.connector.url='https://invalid.test',
    p=>p.fullstack.trust='extended',p=>p.fullstack.receipts=true,
    p=>p.routes[1].operations.reverse(),p=>p.routes[1].scope='shared',
    p=>p.routes[1].operations[0].revision='00000000-0000-4000-8000-000000000001',
    p=>p.routes[0].operations[1].limit=101,p=>p.routes[0].operations[1].where={notindexed:1},
    p=>p.routes[0].operations[1].after={arg:8}, p=>p.routes[0].operations[2].fn='eval',
    p=>p.routes[0].operations[3].column='missing',p=>p.routes[0].operations[2].column='points',
    p=>p.routes[0].operations.shift(),p=>p.routes[1].operations.splice(1,2),
    p=>p.routes.push({name:'bypass',trigger:'api',scope:'personal',operations:[{op:'delete',table:'marks',id:'a'}]}),
  ])assert.throws(()=>inspect(change(data,patch)));
  const old=inspect(build(dir('app-tournament'))).ui.business.platform;
  assert.equal(platform90.safeParse({...old,fullstack:{...old.fullstack,connector:{route:'register',ttlMinutes:20}}}).success,false);
  const read=inspect(data).ui.business.platform.routes[0];
  assert.throws(()=>bind90(read,['not a key'],{}));
});

test('generated JS checks methods, cursor, revision, types, expiry-independent grants and WASM ranges before dispatch',async()=>{
  const app=inspect(data).ui.business;
  const calls=[];
  const bridge={api:(route,args)=>calls.push([route,args]),move:(index,args)=>calls.push([index,args]),
    watch:(route,args,fn,ms)=>{calls.push([route,args,ms]);return ()=>{};}};
  const client=createClient90(bridge,clientMethods90(app.platform),null);
  for(const args of [
    [],['', 'a', 1],['00000000-0000-4000-8000-000000000001','bad key',1],
    ['00000000-0000-4000-0000-000000000001','a',1],
    ['00000000-0000-4000-8000-000000000001','a',1.2],
    ['00000000-0000-4000-8000-000000000001','a',2147483648],
  ])await assert.rejects(client.routes.record(...args),RangeError);
  await assert.rejects(client.routes.read('bad key'));
  await assert.rejects(client.routes.lookup('x'.repeat(257)));
  await assert.rejects(client.routes.lookup('x\n'));
  await assert.rejects(client.api('constructor',[]));
  assert.throws(()=>client.watch('read',[''],()=>{},7999));
  assert.throws(()=>client.watch('record',['00000000-0000-4000-8000-000000000001','a',1],()=>{}));
  assert.equal(calls.length,0);
  await client.routes.read('');
  client.watch('read',[''],()=>{},8000)();
  assert.equal(calls.length,2);
  const form=inspect(build(dir('app-tournament'))).ui.business;
  assert.ok(!clientMethods90(form.platform).some(m=>m.name==='register'));
  const player=inspect(league).ui.business;
  const game=createClient90(bridge,clientMethods90(player.platform),{moves:2,inputs:player.runtime.inputs});
  assert.throws(()=>game.move(2,[1000]));
  assert.throws(()=>game.move(3,[0]));
  game.move(2,[999]);
  assert.deepEqual(calls.at(-1),[2,[999]]);
  assert.ok(app.runtime.js.startsWith(client90(app)));
});

test('doctor reports missing host capabilities offline, omits private fields and distinguishes unverified grants',()=>{
  using tmp=mkdtempDisposableSync(join(tmpdir(),'doctor90-'));
  const path=join(tmp.path,'hosts.json');
  const name=dir('app-workflow');
  const report=cli(true,'doctor',name);
  const panel={version:'0.9.7.94',capabilities:['panel.extension-cards','panel.extension-placements','panel.extension-catalog-v70','panel.extension-forms-v80','panel.extension-sdk-v90']};
  const cabinet={version:'0.9.7.76',capabilities:report.requiredCapabilities};
  function examine(ok,snapshot){
    writeFileSync(path,JSON.stringify(snapshot));
    return cli(ok,'doctor',name,'--hosts','@'+path);
  }
  const unseen=examine(true,{panel,cabinet});
  assert.equal(unseen.hostCheck.permissionsChecked,false);
  assert.equal(unseen.hostCheck.missing.permissions,null);
  const partial=examine(false,{panel,cabinet:{...cabinet,capabilities:cabinet.capabilities.filter(c=>c!=='web.extension-forms-v80')},
    permissions:report.permissions.filter(g=>g!=='fullstack.forms'),hidden:['support'],disabled:['save']});
  assert.deepEqual(partial.hostCheck.missing.cabinet,['web.extension-forms-v80']);
  assert.deepEqual(partial.hostCheck.missing.permissions,['fullstack.forms']);
  assert.deepEqual(partial.hostCheck.hidden,['support']);
  assert.deepEqual(partial.hostCheck.disabled,['save']);
  assert.equal(partial.hostCheck.cabinetVersion,'0.9.7.76');
  const invalid=examine(false,{panel,cabinet,token:'never-print-this'});
  assert.equal(invalid.error.code,'HOSTS');
  assert.doesNotMatch(JSON.stringify(invalid),/never-print-this/);
});

test('client files regenerate reproducibly and refuse to replace local edits',()=>{
  using tmp=mkdtempDisposableSync(join(tmpdir(),'client90-'));
  for(const [name,bytes] of [['app-data',data],['app-workflow',workflow],['game-league',league]]){
    const path=join(tmp.path,name);
    cli(true,'create',path,name);
    assert.deepEqual(build(path),bytes);
    assert.equal(cli(true,'client',path,'--check').client.changed,false);
    assert.equal(cli(true,'types',path,'--check').declarations.changed,false);
    const file=join(path,'runtime/client.generated.js');
    assert.equal(readFileSync(file,'utf8').replaceAll('\r\n','\n'),readFileSync(join(dir(name),'runtime/client.generated.js'),'utf8').replaceAll('\r\n','\n'));
    const output=readFileSync(join(path,'runtime/sdk90.d.ts'),'utf8');
    assert.equal(output.includes('onRequest('),name==='app-workflow');
    assert.equal(output.includes(' move(index:'),name==='game-league');
  }
  const file=join(tmp.path,'app-data/runtime/client.generated.js');
  writeFileSync(file,'// edited');
  assert.equal(cli(false,'client',join(tmp.path,'app-data'),'--check').error.code,'CLIENT_STALE');
  assert.equal(cli(false,'client',join(tmp.path,'app-data')).error.code,'CLIENT_CONFLICT');
  assert.equal(readFileSync(file,'utf8'),'// edited');
});
