import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';

const VERSION = /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
export const secret = value => typeof value === 'string' && /^[a-zA-Z0-9_=-]{32,128}$/.test(value);
export const actions = new Set(['status', 'start', 'stop', 'logs', 'rollback', 'backup', 'restore']);
export const hash = data => createHash('sha256').update(data).digest('hex');
const match = (key, re) => typeof key === 'string' && re.test(key);
const strict = (v, keys) => v && typeof v === 'object' && !Array.isArray(v)
  && Object.keys(v).sort().join(',') === keys;
const one = (headers, key) => headers[key]?.length === 1 ? headers[key][0] : '';

export function configuration(input) {
  if (!strict(input, 'appId,cpus,database,generation,images,installationId,leaseSeconds,memoryMiB,version') ||
      !match(input.appId, /^[a-z][a-z0-9_-]{0,47}$/) ||
      !match(input.installationId, /^[A-Za-z0-9_-]{1,128}$/) ||
      !Number.isSafeInteger(input.generation) || input.generation < 1 ||
      !Number.isSafeInteger(input.leaseSeconds) || input.leaseSeconds < 60 || input.leaseSeconds > 86400 ||
      !Number.isSafeInteger(input.memoryMiB) || input.memoryMiB < 96 || input.memoryMiB > 1024 ||
      ![0.25, 0.5, 1, 2].includes(input.cpus) || !match(input.database, DIGEST) ||
      !match(input.version, VERSION) || !Array.isArray(input.images) || !input.images.length ||
      input.images.length > 8 || !input.images.some(e => e?.version === input.version) ||
      !input.images.every(e => strict(e, 'access,image,version') && ['none','events','events+lookup'].includes(e.access) && match(e.version, VERSION) && match(e.image, DIGEST)) ||
      new Set(input.images.map(e => e.version)).size !== input.images.length ||
      new Set(input.images.map(e => e.image)).size !== input.images.length)
    throw new Error('Invalid operator allowlist');
  const config = structuredClone(input);
  const scope = hash(JSON.stringify([input.installationId, input.appId])).slice(0, 32);
  return Object.freeze({ ...config, images: Object.freeze(config.images.map(Object.freeze)), scope });
}

export function authenticate(cfg, headers, raw, key, now = Date.now()) {
  const ts = one(headers, 'x-rezeis-timestamp');
  const tag = one(headers, 'x-rezeis-signature');
  if (!secret(key) || !raw.length || raw.length > 2048 || !/^\d{10}$/.test(ts) ||
      Math.abs(Math.floor(now / 1000) - Number(ts)) > 120 || !/^v1=[a-f0-9]{64}$/.test(tag)) return null;
  const digest = createHmac('sha256', key).update(ts + '.').update(raw).digest();
  if (!timingSafeEqual(digest, Buffer.from(tag.slice(3), 'hex'))) return null;
  let m;
  try { m = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)); } catch { return null; }
  if (!strict(m, 'action,appId,generation,id,installationId,version') || !actions.has(m.action) ||
      !match(m.id, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/) || m.id !== one(headers, 'idempotency-key') ||
      m.installationId !== cfg.installationId || m.generation !== cfg.generation || m.appId !== cfg.appId || m.version !== cfg.version) return null;
  return m;
}

// The journal, approval and encrypted snapshots belong to the operator.
// None of these files are mounted into the application or its database.
export function journal(cfg, path) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA trusted_schema = OFF;
    PRAGMA locking_mode=EXCLUSIVE;
    BEGIN EXCLUSIVE; COMMIT;
    CREATE TABLE IF NOT EXISTS state (name TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS snapshot (id INTEGER PRIMARY KEY CHECK(id=1), body BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS requests (
      id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, time INTEGER NOT NULL,
      action TEXT NOT NULL, result TEXT NOT NULL DEFAULT 'failed'
    );`);
  const get = name => db.prepare('SELECT value FROM state WHERE name=?').get(name)?.value;
  const set = (name, value) => db.prepare('INSERT OR REPLACE INTO state VALUES(?,?)').run(name, String(value));
  if (get('scope') && get('scope') !== cfg.scope || Number(get('generation')) > cfg.generation) {
    db.close();
    throw new Error('Wrong installation or superseded generation');
  }
  for (const { version, image, access } of cfg.images) {
    const pinned = get('pin:' + version);
    if (pinned && pinned !== image + '/' + access) {
      db.close();
      throw new Error('Approved version changed');
    }
  }
  for (const { version, image, access } of cfg.images) set('pin:' + version, image + '/' + access);
  set('scope', cfg.scope);
  set('generation', cfg.generation);
  return {
    get, set, close: () => db.close(),
    hasBackup: () => !!db.prepare('SELECT id FROM snapshot').get(),
    backup: data => db.prepare('INSERT OR REPLACE INTO snapshot VALUES(1,?)').run(data),
    read: () => db.prepare('SELECT body FROM snapshot WHERE id=1').get()?.body,
    claim(message) {
      if (Number(get('generation')) !== cfg.generation) return 'stale';
      const fp = hash(JSON.stringify([cfg.generation, cfg.version, message.action]));
      const seen = db.prepare('SELECT fingerprint,result FROM requests WHERE id=?').get(message.id);
      if (seen) return seen.fingerprint === fp ? seen.result : 'conflict';
      const now = Date.now();
      db.prepare('DELETE FROM requests WHERE time<?').run(now - 8 * 86400000);
      if (message.action !== 'stop' &&
          db.prepare('SELECT count(*) AS n FROM requests').get().n >= 10000) return 'conflict';
      // Save the stop intent before waiting for a running command. If the
      // process exits during startup or Docker is unavailable, the next
      // supervisor tick (or agent startup) must still enforce this stop.
      if (get('pendingStop')) return 'conflict';
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('INSERT INTO requests(id,fingerprint,time,action) VALUES(?,?,?,?)')
          .run(message.id, fp, now, message.action);
        if (message.action === 'stop') set('pendingStop', message.id);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      return 'new';
    },
    success(id) {
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare("UPDATE requests SET result='ok' WHERE id=?").run(id);
        if (get('pendingStop') === id) set('pendingStop', '');
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    logs: () => db.prepare('SELECT time,action,result FROM requests ORDER BY rowid DESC LIMIT 10').all()
      .map(row => ({ at: new Date(row.time).toISOString(), action: row.action, result: row.result })),
  };
}

export class Conflict extends Error {}

export async function recoverStop(log, engine) {
  const id = log.get('pendingStop');
  if (!id) return;
  await engine.stop();
  log.success(id);
}

// Single writer. A crash mid-command leaves a failed claim, never a repeated
// destructive action. A successful retry returns current state without replay.
export function controller(cfg, key, log, engine) {
  if (!secret(key)) throw new Error('Missing agent key');
  let active, stopping = false, last = 0, requests = 0;
  async function run(m, claimed) {
    const read = m.action === 'status' || m.action === 'logs';
    if (!read) {
      const result = claimed ?? log.claim(m);
      if (result === 'new') {
        await engine[m.action]();
        log.success(m.id);
      } else if (result !== 'ok') throw new Conflict();
    }
    const status = await engine.status();
    const until = Number(log.get('until'));
    const leaseExpiresAt = status.state === 'running' && until > Date.now() ? new Date(until).toISOString() : null;
    return { ...status, leaseExpiresAt, backup: log.hasBackup(), logs: log.logs() };
  }
  // A verified stop cannot race a container being created. Queue it after
  // the active operation and reject new starts while draining. A disconnect
  // after verification must not cancel an already queued emergency stop.
  function serial(fn, stop) {
    if (active && (!stop || stopping)) throw new Conflict();
    const previous = active;
    stopping = stop;
    const task = (async () => {
      if (previous) await previous.catch(() => {});
      return fn();
    })().finally(() => {
      if (active === task) { active = null; stopping = false; }
    });
    active = task;
    return task;
  }
  const server = createServer({ headersTimeout: 5000, requestTimeout: 8000, connectionsCheckingInterval: 1000,
    maxHeaderSize: 8192, keepAliveTimeout: 2000 }, async (req, res) => {
    const reply = (code, json = { ok: false }) => {
      res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Connection: 'close' });
      res.end(JSON.stringify(json));
    };
    const ts = Math.floor(Date.now() / 1000);
    if (ts !== last) { last = ts; requests = 0; }
    if (++requests > 16) return reply(429);
    if (req.method !== 'POST' || req.url !== '/v1/control') return reply(404);
    const h = req.headersDistinct;
    if (h.origin || h.cookie || h['content-encoding'] || h['transfer-encoding'] ||
        one(h, 'content-type') !== 'application/json') return reply(403);
    const length = Number(one(h, 'content-length'));
    if (!Number.isInteger(length) || length < 1 || length > 2048) return reply(413);
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const m = authenticate(cfg, h, Buffer.concat(chunks), key);
      if (!m) return reply(403);
      const stop = m.action === 'stop';
      const claimed = stop && !stopping ? log.claim(m) : undefined;
      reply(200, await serial(() => run(m, claimed), stop));
    } catch (e) { reply(e instanceof Conflict ? 409 : 503); }
  });
  server.maxConnections = 32;
  // Default deny on revocation by timeout. Status checks do not extend a lease.
  const watcher = setInterval(() => {
    const expired = () => log.get('until') && Number(log.get('until')) <= Date.now();
    if (stopping || (!log.get('pendingStop') && !expired())) return;
    serial(async () => {
      if (log.get('pendingStop')) await recoverStop(log, engine);
      else if (expired()) await engine.stop();
    }, true)
      .catch(() => console.warn('Lease stop deferred'));
  }, 2000).unref();
  return { server, async close() {
    clearInterval(watcher);
    await new Promise(resolve => server.close(resolve));
    await active?.catch(() => {});
  } };
}
