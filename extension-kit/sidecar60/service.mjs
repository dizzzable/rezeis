import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { accept, counts, migrate, prune, processNext, schedule, jobs } from './database.mjs';

const events = new Set(['move', 'registration', 'firstPurchase', 'renewal', 'addon', 'referral', 'login',
  'birthday', 'refund', 'chargeback', 'expiry', 'schedule', 'beforePurchase', 'beforeRenewal',
  'purchaseConfirmed', 'paymentReversed', 'supportReply', 'planChanged', 'calendar']);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const one = (headers, key) => headers[key]?.length === 1 ? headers[key][0] : '';
const equal = (a, b) => Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const MAX_BYTES = 2048;
const MAX_SKEW = 120;
const MAX_AGE = 7 * 86400;

function signed(headers, body, secret, now) {
  const timestamp = one(headers, 'x-rezeis-timestamp');
  const signature = one(headers, 'x-rezeis-signature');
  if (!/^\d{10}$/.test(timestamp) || Math.abs(Math.floor(now / 1000) - Number(timestamp)) > MAX_SKEW ||
      !/^v1=[a-f0-9]{64}$/.test(signature) || !body.length || body.length > MAX_BYTES) return null;
  const tag = createHmac('sha256', secret).update(timestamp + '.').update(body).digest('hex');
  if (!equal(signature, 'v1=' + tag)) return null;
  let message;
  try { message = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)); }
  catch { return null; }
  if (!message || typeof message !== 'object' || typeof message.id !== 'string' ||
      one(headers, 'idempotency-key') !== message.id) return null;
  return message;
}

export function verify(headers, body, secret, now = Date.now()) {
  const message = signed(headers, body, secret, now);
  if (!message) return null;
  const reverse = message.event === 'paymentReversed';
  if (Object.keys(message).sort().join(',') !== (reverse ? 'at,event,id,reversal,reverses,route' : 'at,event,id,route') ||
      !Object.values(message).every(value => typeof value === 'string') ||
      (reverse && (!uuid.test(message.reverses) || message.reverses === message.id ||
        !['full','partial','chargeback'].includes(message.reversal))) ||
      !uuid.test(message.id) || !events.has(message.event) ||
      !/^[a-z][a-z0-9_-]{0,31}$/.test(message.route)) return null;
  const at = Date.parse(message.at);
  if (!Number.isFinite(at) || new Date(at).toISOString() !== message.at ||
      at > now + MAX_SKEW * 1000 || at < now - MAX_AGE * 1000) return null;
  return message;
}

// Read-only demonstration endpoint. Calls with a retry ID are pure and
// repeatable. Never use an event or control credential to authorize a lookup.
function lookup(headers, body, secret) {
  const msg = signed(headers, body, secret, Date.now());
  if (!msg || Object.keys(msg).sort().join(',') !== 'fields,id,route' || !/^[0-9a-f]{64}$/.test(msg.id) ||
      msg.route !== 'lookup' || !msg.fields || Object.keys(msg.fields).join(',') !== 'topic') return null;
  if (msg.fields.topic === 'billing') return { status:'ok',
    message:'Откройте историю платежей в кабинете. / Open payment history in your account.' };
  if (msg.fields.topic === 'device') return { status:'ok',
    message:'Выберите подписку и откройте устройства. / Select your subscription and open Devices.' };
  return null;
}

export async function createService({ pool, webhookKey, readToken, lookupKey }) {
  if (lookupKey !== undefined && (typeof lookupKey !== 'string' || !/^[a-zA-Z0-9_=-]{32,128}$/.test(lookupKey) ||
      [webhookKey,readToken].includes(lookupKey))) throw new Error('Distinct lookup credential required');
  if (![webhookKey, readToken].every(k => typeof k === 'string' && /^[a-zA-Z0-9_=-]{32,128}$/.test(k)) ||
      webhookKey === readToken) throw new Error('Two distinct secrets required');
  await migrate(pool);
  const live = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 128 });
  const authorized = req => !req.headers.origin && !req.headers.cookie &&
    equal(one(req.headersDistinct, 'authorization'), 'Bearer ' + readToken);
  let inflight = 0, requests = 0, epoch = 0, closing = false;
  function admit() {
    const now = Math.floor(Date.now() / 1000);
    if (now !== epoch) { epoch = now; requests = 0; }
    return !closing && ++requests <= 40;
  }
  function broadcast(record) {
    const text = JSON.stringify(record);
    for (const ws of live.clients) {
      if (ws.bufferedAmount > 8192) ws.terminate();
      else if (ws.readyState === WebSocket.OPEN) ws.send(text);
    }
  }
  const server = createServer({ maxHeaderSize: 8192, headersTimeout: 5000, requestTimeout: 8000,
    keepAliveTimeout: 5000, connectionsCheckingInterval: 1000 }, async (req, res) => {
    const finish = (status, data) => {
      res.writeHead(status, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json',
        'X-Content-Type-Options': 'nosniff', ...(status >= 400 && { Connection: 'close' }) });
      res.end(JSON.stringify(data ?? { ok: status < 300 }));
    };
    if (!admit() || inflight >= 8) return finish(429);
    inflight++;
    try {
      if (req.method === 'GET' && req.url === '/health') {
        await pool.query('SELECT 1');
        return finish(200);
      }
      if (req.method === 'GET' && req.url.startsWith('/v1/receipts/')) {
        if (!authorized(req)) return finish(401);
        const id = req.url.slice('/v1/receipts/'.length);
        if (!uuid.test(id)) return finish(400);
        const {rowCount} = await pool.query('SELECT 1 FROM sidecar.inbox WHERE id=$1', [id]);
        const outcome = rowCount ? 'received' : 'absent';
        const timestamp = Math.floor(Date.now()/1000);
        const signature = createHmac('sha256',webhookKey)
          .update('rezeis/receipt/1.' + timestamp + '.' + id + '.' + outcome).digest('hex');
        return finish(200,{ id, timestamp, outcome, signature });
      }
      if (req.method === 'GET' && req.url === '/v1/jobs') {
        if (!authorized(req)) return finish(401);
        return finish(200, { records: await jobs(pool) });
      }
      if (req.method === 'GET' && req.url === '/v1/counts') {
        if (!authorized(req)) return finish(401);
        return finish(200, { records: await counts(pool) });
      }
      const integration = req.url === '/v1/lookup' && !!lookupKey;
      if (req.method !== 'POST' || (!integration && req.url !== '/v1/hooks/rezeis')) return finish(404);
      if (req.headers.origin || req.headers.cookie || req.headers['content-encoding'] ||
          one(req.headersDistinct, 'content-type') !== 'application/json') return finish(415);
      const length = Number(one(req.headersDistinct, 'content-length'));
      if (!Number.isInteger(length) || length < 1 || length > MAX_BYTES) return finish(413);
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      if (integration) {
        const response = lookup(req.headersDistinct, body, lookupKey);
        return response ? finish(200, response) : finish(403);
      }
      const message = verify(req.headersDistinct, body, webhookKey);
      if (!message) return finish(401);
      const outcome = await accept(pool, message, body);
      if (outcome.record) broadcast(outcome.record);
      return finish(outcome.status);
    } catch { if (!res.headersSent) finish(503); }
    finally { inflight--; }
  });
  server.maxConnections = 64;
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    if (req.method !== 'GET' || req.url !== '/v1/live' || !admit() ||
        !authorized(req) || req.headers['sec-websocket-protocol'] || live.clients.size >= 24) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    live.handleUpgrade(req, socket, head, ws => {
      let alive = true;
      const heartbeat = setInterval(() => {
        if (!alive || ws.readyState !== WebSocket.OPEN) return ws.terminate();
        alive = false;
        ws.ping();
      }, 20000);
      ws.once('close', () => clearInterval(heartbeat));
      ws.on('pong', () => { alive = true; });
      ws.on('error', () => ws.terminate());
      ws.on('message', () => ws.close(1008));
    });
  });
  let current, reconcileAt = 0;
  const worker = setInterval(() => {
    if (closing || current) return;
    current = (async () => {
      if (Date.now() >= reconcileAt) {
        await schedule(pool);
        reconcileAt = Date.now() + 60000;
      }
      for (let i = 0; i < 80 && !closing; i++) if (!await processNext(pool)) break;
    })().catch(() => console.warn('Worker deferred')).finally(() => { current = null; });
  }, 1000).unref();
  const retention = setInterval(() => prune(pool).catch(() => console.warn('Retention deferred')), 3600000);
  retention.unref();
  return {
    server,
    async close() {
      closing = true;
      clearInterval(retention);
      clearInterval(worker);
      await current;
      for (const ws of live.clients) ws.terminate();
      live.close();
      const stopped = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      await stopped;
    },
  };
}
