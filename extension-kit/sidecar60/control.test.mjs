import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { authenticate, configuration, controller, journal, recoverStop } from './control.mjs';
import { sealed } from './docker.mjs';

const key = randomUUID();
const setup = { appId:'offers', installationId:randomUUID(), generation:2, memoryMiB:192, cpus:0.5,
  leaseSeconds:60, database:'sha256:'+'1'.repeat(64), version:'1.0.0',
  images:[{version:'1.0.0', access:'events', image:'sha256:'+'2'.repeat(64)}] };
const cfg = configuration(setup);
const message = action => ({ action, installationId:cfg.installationId, generation:2, appId:'offers', version:'1.0.0', id:randomUUID() });
function sign(m, ts=String(Math.floor(Date.now()/1000)), pass=key) {
  const body = JSON.stringify(m);
  const mac = createHmac('sha256',pass).update(ts+'.'+body).digest('hex');
  return { body, headers:{ 'x-rezeis-timestamp':ts, 'x-rezeis-signature':'v1='+mac, 'idempotency-key':m.id,
    'content-type':'application/json' } };
}

test('operator allowlist rejects paths, tags, overloaded limits, host options and duplicate approvals', () => {
  for (const patch of [{installationId:'../host'},{appId:'*'},{generation:0},{cpus:128},{memoryMiB:16384},
    {leaseSeconds:0},{database:'postgres:latest'},{mounts:['/']},{images:[...setup.images,...setup.images]},
    {images:[{...setup.images[0],privileged:true}]},{images:[{...setup.images[0],image:'node:latest'}]}])
    assert.throws(() => configuration({ ...setup,...patch }));
});

test('control signatures cover raw bytes, generation, timestamp, installation, service and strict DTO', () => {
  const auth = ({headers,body}) => authenticate(cfg,
    Object.fromEntries(Object.entries(headers).map(([k,v])=>[k,[v]])),Buffer.from(body),key);
  const m = message('start');
  const good = sign(m);
  assert.deepEqual(auth(good),m);
  for (const patch of [{appId:'other'},{version:'1.0.1'},{installationId:randomUUID()},{generation:1},{action:'exec'},
    {confirm:true},{environment:{}},{image:setup.images[0].image}])
    assert.equal(auth(sign({...m,...patch})),null);
  assert.equal(auth(sign(m,'1000000000')),null);
  assert.equal(auth(sign(m,undefined,randomUUID())),null);
  assert.equal(auth({...good,body:good.body+' '}),null);
  assert.equal(auth({...good,headers:{...good.headers,'idempotency-key':randomUUID()}}),null);
});

test('operator snapshots are encrypted and scoped, journal survives restart and rejects superseded writes', () => {
  const folder = mkdtempSync(join(tmpdir(),'sdk60-test-'));
  const path = join(folder,'history.sqlite');
  const data = Buffer.from('synthetic-only');
  const ciphertext = sealed(cfg,key,data);
  assert.equal(ciphertext.includes(data),false);
  assert.throws(() => sealed({...cfg,scope:'elsewhere'},key,ciphertext,true));
  assert.throws(() => sealed(cfg,randomUUID(),ciphertext,true));
  const mutated = Buffer.from(ciphertext);
  mutated[28] ^= 1;
  assert.throws(() => sealed(cfg,key,mutated,true));
  const m = message('rollback');
  try {
    let log = journal(cfg,path);
    assert.equal(log.claim(m),'new');
    log.backup(ciphertext);
    log.close();
    log = journal(cfg,path);
    assert.deepEqual(sealed(cfg,key,log.read(),true),data);
    assert.equal(log.claim(m),'failed');
    log.close();
    const altered = configuration({...setup,images:[{ ...setup.images[0], image:'sha256:'+'3'.repeat(64) }]});
    assert.throws(() => journal(altered,path), /Approved version changed/);
    const newer = journal(configuration({...setup,generation:3}),path);
    newer.close();
    assert.throws(() => journal(cfg,path), /superseded/);
  } finally { rmSync(folder,{recursive:true}); }
});

test('requests serialized, no repeated actions, expiry independent of status, no leaked engine errors',async t=>{
  const log = journal(cfg,':memory:');
  let starts=0,stops=0,resolve,entered;
  const blocking = new Promise(done => { resolve=done; });
  const called = new Promise(done => { entered=done; });
  const api = controller(cfg,key,log,{
    async start() { starts++; entered(); await blocking; },
    async stop() { stops++; log.set('until',''); },
    async backup() { throw new Error('test secret'); },
    async status() { return { state:stops?'stopped':'running',version:cfg.version,previous:null }; },
  });
  api.server.listen(0,'127.0.0.1');
  await once(api.server,'listening');
  t.after(async()=>{ resolve(); await api.close(); log.close(); });
  const send = async (m,extra={})=>{
    const { headers,body }=sign(m);
    return fetch('http://127.0.0.1:'+api.server.address().port+'/v1/control',
      { method:'POST',headers:{ ...headers,...extra },body });
  };
  const id = message('start');
  assert.equal((await send(id,{origin:'https://example.test'})).status,403);
  const first = send(id);
  await called;
  assert.equal((await send(message('start'))).status,409);
  resolve();
  assert.equal((await first).status,200);
  assert.equal((await send(id)).status,200);
  assert.equal(starts,1);
  assert.equal((await send({...id, action:'stop'})).status,409);
  const error = await send(message('backup'));
  assert.equal(error.status,503);
  assert.equal((await error.text()).includes('secret'),false);
  log.set('until',Date.now()-1);
  const report = await (await send(message('logs'))).json();
  assert.equal(report.logs.length,2);
  assert.equal(report.logs[0].result,'failed');
  for (let i=0; i<30 && !stops; i++) await wait(100);
  assert.equal(stops,1);
});

test('disconnect after dispatch cannot lose a stop queued behind startup or duplicate either effect', async t => {
  const log = journal(cfg, ':memory:');
  let enter, resume, starts=0, stops=0;
  const entered = new Promise(done => { enter=done; });
  const blocked = new Promise(done => { resume=done; });
  const api = controller(cfg,key,log,{
    async start() { starts++; enter(); await blocked; log.set('until',Date.now()+60000); },
    async stop() { stops++; log.set('until',''); },
    async status() { return { state:stops?'stopped':'running',version:cfg.version,previous:null }; },
  });
  api.server.listen(0,'127.0.0.1');
  await once(api.server,'listening');
  t.after(async()=>{ resume(); await api.close(); log.close(); });
  const send = async (m,signal) => fetch('http://127.0.0.1:'+api.server.address().port+'/v1/control',
    { method:'POST',...sign(m),signal });
  const start = message('start'), stop = message('stop');
  const abort = new AbortController();
  const running = send(start,abort.signal);
  await entered;
  abort.abort();
  await assert.rejects(running, { name:'AbortError' });
  const stopping = send(stop);
  await wait(50);
  assert.equal((await send(message('start'))).status,409);
  resume();
  const result = await (await stopping).json();
  assert.equal(result.state,'stopped');
  assert.equal(result.leaseExpiresAt,null);
  assert.equal((await send(start)).status,200);
  assert.equal((await send(stop)).status,200);
  assert.equal(starts,1);
  assert.equal(stops,1);
});

test('pending stop survives a crash and blocks lease renewals until the engine confirms it', async () => {
  const folder = mkdtempSync(join(tmpdir(),'sdk60-stop-'));
  const path = join(folder,'history.sqlite');
  let log = journal(cfg,path);
  try {
    const stop = message('stop');
    assert.equal(log.claim(stop),'new');
    log.close();
    log = journal(cfg,path);
    await assert.rejects(recoverStop(log,{ async stop() { throw new Error('unavailable'); } }));
    assert.equal(log.get('pendingStop'),stop.id);
    assert.equal(log.claim(message('start')),'conflict');
    assert.equal(log.claim(message('rollback')),'conflict');
    let stops = 0;
    const runtime = { async stop() { stops++; } };
    await recoverStop(log,runtime);
    await recoverStop(log,runtime);
    assert.equal(stops,1);
    assert.equal(log.get('pendingStop'),'');
    assert.equal(log.claim(stop),'ok');
    assert.equal(log.claim(message('start')),'new');
  } finally { log.close(); rmSync(folder,{recursive:true}); }
});
