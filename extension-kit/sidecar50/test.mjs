import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import pg from 'pg';
import { WebSocket } from 'ws';
import { createService, verify } from './service.mjs';
import { migrate, prune } from './database.mjs';

const webhookKey = randomUUID(), readToken = randomUUID();
const event = () => ({ id: randomUUID(), event: 'move', route: 'record', at: new Date().toISOString() });
const signed = (message, timestamp = String(Math.floor(Date.now() / 1000))) => {
  const body = JSON.stringify(message);
  const signature = createHmac('sha256', webhookKey).update(timestamp + '.' + body).digest('hex');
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

test('a fresh private PostgreSQL serves only authorised consumers and counts a delivery once', { timeout: 90000 }, async t => {
  const name = 'sdk50-test-' + randomUUID();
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
  docker(['exec', '-i', name, 'sh', '-ec',
    'mkdir -p /run/secrets; cat > /run/secrets/db_app; printf %s "$POSTGRES_PASSWORD" > /run/secrets/db_admin; chown postgres /run/secrets/db_*'], app);
  docker(['exec', '-i', '-u', 'postgres', name, 'sh', '-e'], readFileSync(new URL('./init-db.sh', import.meta.url)));
  const settings = { host: '127.0.0.1', port, user: 'sidecar', password: app, database: 'developer', max: 4 };
  pool = new pg.Pool(settings);
  const denied = new pg.Client({ ...settings, database: 'postgres' });
  await assert.rejects(denied.connect());
  await denied.end();
  await assert.rejects(pool.query('CREATE TABLE public.denied (id int)'));
  await assert.rejects(pool.query('CREATE SCHEMA denied'));
  service = await createService({ pool, webhookKey, readToken });
  await migrate(pool);
  await prune(pool);
  service.server.listen(0, '127.0.0.1');
  await once(service.server, 'listening');
  const base = 'http://127.0.0.1:' + service.server.address().port;
  const token = { Authorization: 'Bearer ' + readToken };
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
  const notification = once(ws, 'message', { signal: AbortSignal.timeout(3000) });
  const responses = await Promise.all([post(request), post(request)]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 201]);
  await notification;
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
  ws.terminate();
});
