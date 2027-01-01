import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import pg from 'pg';
import { WebSocket } from 'ws';
import { createService, verify } from './service.mjs';
import { migrate, prune, processNext, schedule, jobs } from './database.mjs';

const webhookKey = randomUUID(), readToken = randomUUID(), lookupKey = randomUUID();
const event = () => ({ id: randomUUID(), event: 'move', route: 'record', at: new Date().toISOString() });
const signed = (message, timestamp = String(Math.floor(Date.now() / 1000)), key = webhookKey) => {
  const body = JSON.stringify(message);
  const signature = createHmac('sha256', key).update(timestamp + '.' + body).digest('hex');
  return { body, headers: { 'content-type': 'application/json', 'x-rezeis-timestamp': timestamp,
    'x-rezeis-signature': 'v1=' + signature, 'idempotency-key': message.id } };
};

test('requires a single matching signature, raw body, timestamp and bounded event age', () => {
  const message = event();
  const { headers, body } = signed(message);
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, [v]]));
  assert.deepEqual(verify(h, Buffer.from(body), webhookKey), message);
  assert.equal(verify(h, Buffer.from(body + ' '), webhookKey), null);
  assert.equal(verify(h, Buffer.from(body), webhookKey, Date.now() + 121000), null);
  assert.equal(verify({ ...h, 'idempotency-key': [randomUUID()] }, Buffer.from(body), webhookKey), null);
  assert.equal(verify({ ...h, 'x-rezeis-signature': [headers['x-rezeis-signature'], 'second'] },
    Buffer.from(body), webhookKey), null);
});

test('SDK 7 delivery links a reversal to an opaque event and rejects unrelated fields', () => {
  const accept = m => {
    const {headers,body} = signed(m);
    return verify(Object.fromEntries(Object.entries(headers).map(([k,v])=>[k,[v]])),Buffer.from(body),webhookKey);
  };
  for (const kind of ['calendar','purchaseConfirmed','supportReply','planChanged']) {
    const m = {...event(),event:kind};
    assert.deepEqual(accept(m),m);
    assert.equal(accept({...m,reverses:randomUUID()}),null);
  }
  const reversal = {...event(),event:'paymentReversed',reversal:'partial',reverses:randomUUID()};
  assert.deepEqual(accept(reversal),reversal);
  assert.equal(accept({...reversal,reverses:reversal.id}),null);
  assert.equal(accept({...reversal,reversal:'pending'}),null);
});

test('a fresh private PostgreSQL serves only authorised consumers and counts a delivery once', { timeout: 90000 }, async t => {
  const name = 'sdk60-test-' + randomUUID();
  const password = randomUUID();
  const app = randomUUID();
  const docker = (args, input) => execFileSync('docker', args, {
    env: { ...process.env, POSTGRES_PASSWORD: password }, input, encoding: 'utf8', windowsHide: true, timeout: 30000,
  }).trim();
  const socket = docker(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']);
  if (!/^(npipe|unix):/.test(socket) || (process.env.DOCKER_HOST && process.env.DOCKER_HOST !== socket))
    throw new Error('Tests require a local Docker engine');
  docker(['run', '--pull=never', '-d', '--name', name, '--tmpfs', '/var/lib/postgresql:rw',
    '-e', 'POSTGRES_PASSWORD', '-e', 'POSTGRES_DB=developer', '-p', '127.0.0.1::5432', 'postgres:18-alpine']);
  let pool, service;
  t.after(async () => {
    try { await service?.close(); await pool?.end(); } finally { docker(['rm', '-f', '-v', name]); }
  });
  const port = Number(docker(['port', name, '5432/tcp']).split(':').at(-1));
  for (let i = 0; ; i++) {
    try { docker(['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'developer']); break; }
    catch {
      if (i > 100) throw new Error('Temporary PostgreSQL did not start');
      await new Promise(resolve => setTimeout(resolve, 200));
    }
  }
  docker(['exec', '-i', '-u','postgres', name, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'developer'],
    `CREATE ROLE sidecar LOGIN NOSUPERUSER NOINHERIT NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '${app}';
    REVOKE ALL ON DATABASE postgres, template1, developer FROM PUBLIC;
    GRANT CONNECT ON DATABASE developer TO sidecar;
    REVOKE ALL ON SCHEMA public FROM PUBLIC;
    CREATE SCHEMA sidecar AUTHORIZATION sidecar;`);

  const settings = { host: '127.0.0.1', port, user: 'sidecar', password: app, database: 'developer', max: 4 };
  pool = new pg.Pool(settings);
  const denied = new pg.Client({ ...settings, database: 'postgres' });
  await assert.rejects(denied.connect());
  await denied.end();
  await assert.rejects(pool.query('CREATE TABLE public.denied (id int)'));
  await assert.rejects(pool.query('CREATE SCHEMA denied'));
  service = await createService({ pool, webhookKey, readToken, lookupKey });
  await migrate(pool);
  await prune(pool);
  service.server.listen(0, '127.0.0.1');
  await once(service.server, 'listening');
  const base = 'http://127.0.0.1:' + service.server.address().port;
  const token = { Authorization: 'Bearer ' + readToken };
  const lookup = (fields, key=lookupKey) => fetch(base + '/v1/lookup', {
    ...signed({ id:'1'.repeat(64),route:'lookup',fields },undefined,key),method:'POST',
  });
  assert.equal((await lookup({topic:'device'},webhookKey)).status,403);
  assert.equal((await lookup({topic:'admin'})).status,403);
  assert.equal((await lookup({topic:'device',extra:'redacted'})).status,403);
  for (const topic of ['device','billing']) {
    const result = await (await lookup({topic})).json();
    assert.equal(result.status,'ok');
    assert.deepEqual(Object.keys(result),['status','message']);
    assert.ok(!result.message.includes(lookupKey));
  }
  const api = headers => fetch(base + '/v1/counts', { headers });
  const post = data => fetch(base + '/v1/hooks/rezeis', { ...data, method: 'POST' });
  const live = headers => new WebSocket(base.replace('http:', 'ws:') + '/v1/live', { headers, handshakeTimeout: 2000 });
  assert.equal((await api({})).status, 401);
  assert.equal((await api({ ...token, Origin: 'https://example.test' })).status, 401);
  const rejected = live({});
  const [failure] = await once(rejected, 'error');
  assert.match(failure.message, /403/);
  const ws = live(token);
  await once(ws, 'open');
  const frames = [];
  ws.on('message', data => frames.push(JSON.parse(data)));
  const first = event();
  const request = signed(first);
  assert.equal((await post({ ...request, body: request.body + ' ' })).status, 401);
  assert.equal((await post(signed({ ...first, extra: true }))).status, 401);
  assert.equal((await post(signed({ ...first, at: new Date(Date.now() - 8 * 86400000).toISOString() }))).status, 401);
  const receipt = (id, headers = token) => fetch(base+'/v1/receipts/'+id,{headers});
  assert.equal((await receipt(first.id,{})).status,401);
  assert.equal((await receipt(first.id,{...token,Origin:'https://example.test'})).status,401);
  assert.equal((await receipt(first.id,{...token,Cookie:'unused=1'})).status,401);
  assert.equal((await receipt('invalid')).status,400);
  const checkReceipt = async expected => {
    const response = await receipt(first.id);
    assert.equal(response.status,200);
    assert.equal(response.headers.get('cache-control'),'no-store');
    const data = await response.json();
    assert.ok(Number.isInteger(data.timestamp));
    const signature = createHmac('sha256',webhookKey)
      .update(['rezeis/receipt/1',data.timestamp,first.id,expected].join('.')).digest('hex');
    assert.deepEqual(data,{ id:first.id,timestamp:data.timestamp,outcome:expected,signature });
  };
  await checkReceipt('absent');
  const notification = once(ws, 'message', { signal: AbortSignal.timeout(3000) });
  const responses = await Promise.all([post(request), post(request)]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 201]);
  await notification;
  await checkReceipt('received');
  assert.equal((await post(signed({ ...first, route: 'other' }))).status, 409);
  assert.deepEqual(frames, [{ event: 'move', route: 'record', day: first.at.slice(0, 10), total: '1' }]);
  assert.deepEqual(await (await api(token)).json(), { records: frames });
  // A failure in the business handler rolls back the deduplication claim too.
  await pool.query('ALTER TABLE sidecar.daily ADD CONSTRAINT test_rejection CHECK (total < 2)');
  const retry = signed({ ...first, id: randomUUID() });
  assert.equal((await post(retry)).status, 503);
  await pool.query('ALTER TABLE sidecar.daily DROP CONSTRAINT test_rejection');
  assert.equal((await post(retry)).status, 201);
  assert.equal((await (await api(token)).json()).records[0].total, '2');
  // Drop the transport while the receiver is inside its SQL transaction.
  // The sender cannot know whether it committed and must reuse the delivery ID.
  const interrupted = signed({ ...first, id: randomUUID() });
  const blocker = await pool.connect();
  const abort = new AbortController();
  try {
    await blocker.query('BEGIN');
    await blocker.query('LOCK TABLE sidecar.daily IN ACCESS EXCLUSIVE MODE');
    const inflight = post({ ...interrupted, signal: abort.signal });
    let waiting = false;
    for (let i=0; i<100 && !waiting; i++) {
      const locks = await pool.query(`SELECT count(*) FROM pg_locks WHERE relation='sidecar.daily'::regclass
        AND NOT granted AND mode='RowExclusiveLock'`);
      waiting = Number(locks.rows[0].count)>0;
      if (!waiting) await new Promise(done => setTimeout(done,10));
    }
    assert.ok(waiting);
    abort.abort();
    await assert.rejects(inflight,{name:'AbortError'});
  } finally {
    await blocker.query('COMMIT');
    blocker.release();
  }
  const retries = await Promise.all([post(interrupted),post(interrupted)]);
  assert.deepEqual(retries.map(r=>r.status),[200,200]);
  assert.equal((await (await api(token)).json()).records[0].total,'3');
  assert.equal((await fetch(base + '/v1/jobs')).status, 401);
  assert.equal((await fetch(base + '/v1/jobs', { headers:token })).status, 200);
  ws.terminate();
  await service.close();
  service = null;
  await Promise.all([schedule(pool), schedule(pool)]);
  const state = await jobs(pool);
  const items = source => Object.entries(state.find(row => row.source === source))
    .filter(([name]) => name !== 'source').reduce((n,[,v]) => n + Number(v), 0);
  assert.equal(items('timer'), 7);
  assert.equal(items('event'), 3);
  while (await processNext(pool)) { /* drain */ }
  assert.equal((await pool.query('SELECT events FROM sidecar.summary WHERE day=$1',
    [first.at.slice(0,10)])).rows[0].events,'3');
  await pool.query("INSERT INTO sidecar.work(id,source,payload) VALUES ('retry','event','{}')");
  for (let i=0; i<5; i++) {
    await pool.query("UPDATE sidecar.work SET run_at=now() WHERE id='retry'");
    let called = 0;
    await Promise.all(Array.from({ length: 3 }, () => processNext(pool, async db => {
      called++;
      await db.query('DELETE FROM sidecar.daily');
      throw new Error('test');
    })));
    assert.equal(called,1);
    assert.equal((await pool.query('SELECT total FROM sidecar.daily')).rows[0].total,'3');
  }
  assert.equal((await jobs(pool)).find(row => row.source === 'event').failed,'1');
  assert.equal(await processNext(pool),false);
  await pool.query("UPDATE sidecar.migrations SET digest='different' WHERE version=2");
  await assert.rejects(migrate(pool), /Migration changed/);
});
