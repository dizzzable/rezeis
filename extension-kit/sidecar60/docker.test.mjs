import assert from 'node:assert/strict';
import { randomUUID, createHmac } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { configuration, controller, journal } from './control.mjs';
import { docker, engine } from './docker.mjs';

test('approved local images, SQL isolation, backup, rollback and revocation', { timeout: 200000 }, async t => {
  const text = async (...args) => (await docker(args)).toString().trim();
  const socket = await text('context','inspect','--format','{{.Endpoints.docker.Host}}');
  assert.match(socket, /^(npipe:\/\/\/\/\.\/pipe\/|unix:\/)/);
  assert.ok(!process.env.DOCKER_HOST || process.env.DOCKER_HOST === socket);
  const root = fileURLToPath(new URL('.',import.meta.url));
  const database = await text('image','inspect','postgres:18-alpine','--format','{{.Id}}');
  const build = async (version, context=root) => (await docker(['build','--quiet','--pull=false','--label',
    'org.rezeis.sidecar60.integration='+version, context], { timeout: 90000 })).toString().trim();
  const images = [];
  const installationId = randomUUID();
  const keys = Object.fromEntries(['admin','app','backup','control','reader','hook','lookup'].map(k => [k,randomUUID()]));
  const params = { appId: 'ledger', installationId, generation: 1, cpus: 0.5,
    leaseSeconds: 180, memoryMiB: 192, database, images, version: '1.0.0' };
  const id = randomUUID();
  t.after(async () => {
    for (const { image } of images) if (/^sha256:[a-f0-9]{64}$/.test(image))
      await text('image','rm',image).catch(() => {});
  });
  images.push({version:'1.0.0',access:'events+lookup',image:await build(id+'-base')});
  const go = process.env.SDK60_TEST_GO === '1';
  const context = go ? fileURLToPath(new URL('./go-demo/', import.meta.url)) : root;
  images.push({version:'1.0.1',access:go?'none':'events',image:await build(id+'-next',context)});
  const cfg = configuration(params);
  const log = journal(cfg, ':memory:');
  const previousKeys = { ...keys, lookup:randomUUID() };
  let runtime = await engine(cfg, log, previousKeys);
  const prefix = 'sdk60-'+cfg.scope;
  const app = prefix+'-app', db = prefix+'-db';
  t.after(async () => {
    const owner = log.get('owner');
    log.close();
    for (const [kind, suffixes] of [['container',['app','db']],['network',['ingress','private']],['volume',['data']]]) {
      for (const suffix of suffixes) {
        const name = prefix+'-'+suffix;
        const row = await text(kind,'inspect',name).catch(() => null);
        if (!row) continue;
        const [info] = JSON.parse(row);
        const labels = kind === 'container' ? info.Config.Labels : info.Labels;
        assert.equal(labels['org.rezeis.sidecar60.owner'],owner);
        await text(kind,'rm',...(kind === 'container' ? ['-f','-v'] : []),name);
      }
    }
  });
  assert.equal((await runtime.status()).state, 'absent');
  const api = controller(cfg, keys.control, log, runtime);
  api.server.listen(0,'127.0.0.1');
  await once(api.server,'listening');
  const request = async action => {
    const id = randomUUID();
    const body = JSON.stringify({ action, id, installationId, generation: cfg.generation, appId: cfg.appId, version: cfg.version });
    const ts = String(Math.floor(Date.now()/1000));
    const signature = createHmac('sha256',keys.control).update(ts+'.'+body).digest('hex');
    const reply = await fetch('http://127.0.0.1:'+api.server.address().port+'/v1/control', { method:'POST',
      headers: { 'Content-Type':'application/json','X-Rezeis-Signature':'v1='+signature,'X-Rezeis-Timestamp':ts,
        'Idempotency-Key':id }, body });
    assert.equal(reply.status,200);
    return reply.json();
  };
  try {
    const current = await request('start');
    assert.equal(current.state,'running');
    assert.ok(Date.parse(current.leaseExpiresAt) > Date.now());
  } finally { await api.close(); }
  const [info] = JSON.parse(await text('inspect',app));
  assert.equal(info.HostConfig.ReadonlyRootfs,true);
  assert.deepEqual(info.HostConfig.CapDrop,['ALL']);
  assert.ok(info.HostConfig.Memory > 0 && info.HostConfig.NanoCpus > 0 && info.HostConfig.PidsLimit > 0);
  assert.equal(info.Config.User,'1000:1000');
  assert.equal(info.Mounts.length,0);
  assert.deepEqual(info.HostConfig.PortBindings,{});
  assert.equal(info.Config.Env.some(line => line.includes(keys.control) || line.includes(keys.admin)), false);
  for (const name of Object.keys(info.NetworkSettings.Networks)) {
    const [net] = JSON.parse(await text('network','inspect',name));
    assert.equal(net.Internal,true);
    assert.equal(net.Options['com.docker.network.bridge.gateway_mode_ipv4'],'isolated');
  }
  // A new agent must not inherit an active lease under a retired lookup key.
  runtime = await engine(cfg, log, keys);
  assert.equal((await runtime.status()).state,'failed');
  await runtime.reconcile();
  assert.equal((await runtime.status()).state,'stopped');
  await runtime.start();
  const [rotated] = JSON.parse(await text('inspect',app));
  assert.notEqual(rotated.Id,info.Id);
  assert.ok(rotated.Config.Env.includes('SDK60_LOOKUP='+keys.lookup));
  assert.ok(!rotated.Config.Env.some(line => line.includes(previousKeys.lookup)));
  assert.equal((await runtime.status()).state,'running');
  const sql = query => text('exec','-u','postgres',db,'psql','-U','sidecar','-d','developer','-Atqc',query);
  assert.equal(await sql('SELECT count(*) FROM sidecar.migrations'),'2');
  await assert.rejects(sql('CREATE TABLE public.denied (id integer)'));
  await assert.rejects(sql('CREATE ROLE denied'));
  await sql("INSERT INTO sidecar.daily VALUES ('2026-03-01','move','player',123)");
  await runtime.backup();
  assert.ok(log.hasBackup());
  await sql('UPDATE sidecar.daily SET total=234');
  await assert.rejects(runtime.restore());
  await runtime.stop();
  assert.equal((await runtime.status()).state,'stopped');
  await runtime.restore();
  assert.equal(await sql('SELECT total FROM sidecar.daily'),'123');
  assert.equal(await sql('SELECT count(*) FROM sidecar.migrations'),'2');
  await assert.rejects(sql('CREATE SCHEMA denied'));
  const v2 = configuration({ ...params, version: '1.0.1', generation: 2 });
  const next = await engine(v2, log, keys);
  await next.start();
  assert.deepEqual(await next.status(), { state:'running', version:'1.0.1', previous:'1.0.0' });
  if (go) {
    const [guest] = JSON.parse(await text('inspect',app));
    assert.deepEqual(Object.keys(guest.NetworkSettings.Networks), [prefix+'-ingress']);
    assert.ok(!guest.Config.Env.some(line => line.startsWith('SDK60_')));
    assert.equal(guest.Mounts.length,0);
  }
  await next.rollback();
  assert.deepEqual(await next.status(), { state:'running', version:'1.0.0', previous:'1.0.1' });
  assert.equal(await sql('SELECT total FROM sidecar.daily'),'123');
  log.set('until',Date.now()-1);
  await next.reconcile();
  assert.equal((await next.status()).state,'stopped');
  await next.start();
  const revoked = await engine(configuration({ ...params, images: [images[0]], version:'1.0.0', generation:3 }),log,keys);
  await revoked.reconcile();
  assert.equal((await revoked.status()).state,'stopped');
});
