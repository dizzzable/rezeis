import { ConflictException } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import { request } from 'node:https';
import { z } from 'zod';
import { endpoints50, open50, publicAddress50, seal50 } from './platform-webhook50';
import { placements60, replacePlacements60, type Platform50 } from './platform-spec50';

const layout = z.array(z.strictObject({
  place: z.enum(['home', 'subscriptions', ...placements60]),
  position: z.enum(['before', 'after', 'hidden']),
  order: z.int().min(0).max(99), replace: z.boolean(),
})).min(1).max(replacePlacements60.length);

const policy = z.strictObject({
  layout: layout.optional(),
  trust: z.enum(['standard', 'extended', 'server', 'trusted']),
  hooks: z.array(z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/)).max(16),
  maxRows: z.int().positive().max(1_000_000),
  maxBytes: z.int().min(1024).max(268435456),
  tables: z.int().positive().max(64), columns: z.int().positive().max(64),
  routes: z.int().nonnegative().max(96),
});
export const approve60 = policy.extend({ connectorMinutes:z.int().min(5).max(1440).optional(), control: endpoints50.optional(), integrations: endpoints50.optional() });
const saved = policy.extend({
  connectorExpiresAt:z.int().positive().optional(),
  apiKey: z.string().optional(), origins: z.array(z.strictObject({ alias: z.string(), host: z.string().max(253) })).max(8).optional(),
  sealed: z.string().nullable() });
export type Approval60 = z.infer<typeof saved>;
export function reject60(): never { throw new ConflictException('EXTENSION_GRANTS_REQUIRED'); }

export function readApproval60(app: Platform50, value: unknown): Approval60 {
  const grant = saved.safeParse(value).data;
  const full = app.fullstack;
  if (!grant || !full || grant.trust !== full.trust || grant.tables < app.storage.tables.length ||
      app.storage.tables.some(table => table.columns.length > grant.columns) ||
      grant.routes < app.routes.length + (full.integrations?.length ?? 0) ||
      !!grant.apiKey !== !!grant.origins?.length ||
      !!grant.connectorExpiresAt !== !!grant.origins?.some(o => o.alias === full.connector?.route) ||
      grant.origins?.some(origin => !full.integrations?.some(i => i.route === origin.alias)) || grant.maxBytes > app.storage.maxBytes || grant.maxRows > app.storage.maxRows ||
      new Set(grant.hooks).size !== grant.hooks.length ||
      grant.hooks.some(id => !full.hooks?.some(rule => rule.id === id)) ||
      (!!grant.sealed && !full.service)) reject60();
  return grant;
}

// Both the status page and activation must check the actual stored targets.
// Only the public projection is returned. A damaged seal cannot be treated
// as an intentionally empty configuration.
export function checkedTargets60(platform: Platform50, settings: {
  installationId: string; generation: number; destinations: string | null; approval: unknown;
}, key: string) {
  const { installationId: id, generation, destinations } = settings;
  const grant = platform.fullstack ? readApproval60(platform, settings.approval) : undefined;
  const hooks = destinations === null ? [] : open50(destinations, key, id, generation);
  if (grant?.sealed) {
    const control = open50(grant.sealed, key, 'control:' + id, generation);
    if (control.length !== 1 || control[0].alias !== 'control' || new URL(control[0].url).pathname !== '/v1/control') reject60();
  }
  if (grant?.apiKey) {
    const entries = open50(grant.apiKey, key, 'integration:' + id, generation);
    if (entries.length !== grant.origins?.length || entries.some(({ alias, url }) =>
      !grant.origins?.some(t => t.alias === alias && t.host === new URL(url).hostname))) reject60();
  }
  return { grant, destinations: hooks.map(t => ({ alias: t.alias, origin: new URL(t.url).origin })) };
}

// The manifest remains the upper bound. An override must describe exactly
// the declared cabinet sections, leaving profile, bonuses and admin intact.
export function sectionLayout60(app: Platform50, grant: Approval60, places: readonly string[]) {
  const sections = places.filter(place => replacePlacements60.includes(place));
  if (grant.layout) {
    const ids = new Set(grant.layout.map(item => item.place));
    if (ids.size !== grant.layout.length || ids.size !== sections.length ||
      grant.layout.some(item => !sections.includes(item.place) ||
        (item.replace && (!app.fullstack?.replace || item.position === 'hidden')))) reject60();
    // Never strand a participant with no remaining way to leave.
    if (!places.some(place => place !== 'admin' && !sections.includes(place)) &&
      grant.layout.every(item => item.position === 'hidden')) reject60();
    return grant.layout;
  }
  // Existing approvals retain the original presentation.
  return sections.map(place => ({ place, position: 'after' as const, order: 90, replace: !!app.fullstack?.replace }));
}

// A connector can expire between opening a card, DNS resolution and
// receiving the response. Call again from the ordinary access recheck.
export function connectorAllowed90(app: Platform50, grant: Approval60 | undefined, route: string, now = Date.now()) {
  const connector = app.fullstack?.connector;
  if (!connector || route !== connector.route) return true;
  return !!grant?.connectorExpiresAt && grant.connectorExpiresAt > now &&
    grant.connectorExpiresAt <= now + connector.ttlMinutes * 60_000 &&
    !!grant.origins?.some(o => o.alias === route) && !!grant.apiKey;
}

export function storeApproval60(app: Platform50, raw: unknown, key: string, id: string, generation: number) {
  const { control = [], integrations = [], connectorMinutes, ...options } = approve60.parse(raw);
  const connector = app.fullstack?.connector;
  const connected = !!connector && integrations.some(t => t.alias === connector.route);
  if (connected !== !!connectorMinutes || (connectorMinutes && (!connector || connectorMinutes > connector.ttlMinutes))) reject60();
  if (control.length > 1 || control.some(t => t.alias !== 'control' || new URL(t.url).pathname !== '/v1/control')) reject60();
  if (new Set(integrations.map(t => t.secret)).size !== integrations.length || integrations.some(t => !app.fullstack?.integrations?.some(i => i.route === t.alias) ||
      t.url.endsWith('/v1/control') || control.some(c => c.url === t.url || c.secret === t.secret))) reject60();
  const apiKey = seal50(integrations, key, 'integration:' + id, generation);
  return readApproval60(app, { ...options,
    ...(connectorMinutes && { connectorExpiresAt:Date.now() + connectorMinutes * 60_000 }),
    ...(apiKey && { apiKey, origins: integrations.map(t => ({ alias: t.alias, host: new URL(t.url).hostname })) }),
    sealed: seal50(control, key, 'control:' + id, generation) });
}

export const manager60 = z.strictObject({
  generation: z.int().positive(), confirm: z.literal(true), id: z.uuid(),
  action: z.enum(['status', 'logs', 'start', 'stop', 'rollback', 'backup', 'restore']),
});
const version = z.string().regex(/^\d{1,9}\.\d{1,9}\.\d{1,9}$/).nullable();
const reply60 = z.strictObject({
  leaseExpiresAt: z.iso.datetime().nullable().optional(),
  state: z.enum(['running', 'stopped', 'absent', 'failed']), version, previous: version, backup: z.boolean(),
  logs: z.array(z.strictObject({ at: z.iso.datetime(), action: manager60.shape.action, result: z.enum(['ok', 'failed']) })).max(10),
});
type Payload = Omit<z.infer<typeof manager60>, 'confirm'> & { installationId: string; appId: string; version: string };

// A syntactically valid response can describe an older instance. Do not
// record success for a stale version, a failed stop or a missing snapshot.
export function readControlReply60(payload: Pick<Payload, 'action' | 'version'>, body: unknown) {
  const result = reply60.parse(body);
  if (payload.action === 'start' && (result.state !== 'running' || result.version !== payload.version)) reject60();
  if ((payload.action === 'stop' || payload.action === 'restore') &&
      result.state !== 'stopped' && result.state !== 'absent') reject60();
  if (payload.action === 'backup' && !result.backup) reject60();
  if (payload.action === 'rollback' && (result.state !== 'running' || !result.version)) reject60();
  return result;
}

// The management credential has a separate encryption context. A webhook
// alias can never route a guest message to the supervisor using this key.
export async function control60(key: string, sealed: string, payload: Payload, valid: () => Promise<boolean>) {
  const [target] = open50(sealed, key, 'control:' + payload.installationId, payload.generation);
  if (!target || target.alias !== 'control') reject60();
  const url = new URL(target.url);
  if (url.pathname !== '/v1/control') reject60();
  const ips = await new Resolver({ timeout: 1000, tries: 1 }).resolve4(url.hostname);
  if (!ips.length || !ips.every(publicAddress50) || !await valid()) reject60();
  const body = JSON.stringify(payload);
  const ts = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', target.secret).update(ts + '.' + body).digest('hex');
  return new Promise<z.infer<typeof reply60>>((resolve, reject) => {
    const fail = () => reject(new ConflictException('EXTENSION_CONTROL_UNAVAILABLE'));
    const req = request({
      hostname: ips[0], servername: url.hostname, path: url.pathname, port: 443, method: 'POST',
      agent: false, rejectUnauthorized: true, signal: AbortSignal.timeout(
        ['status','logs'].includes(payload.action) ? 6000 : 90_000), maxHeaderSize: 8192,
      headers: { Host: url.hostname, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body),
        'X-Rezeis-Timestamp': ts, 'X-Rezeis-Signature': 'v1=' + signature, 'Idempotency-Key': payload.id },
    }, res => {
      res.once('error', fail);
      if (res.statusCode !== 200) { res.destroy(); return fail(); }
      let size = 0;
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > 8192) { res.destroy(); return fail(); }
        chunks.push(chunk);
      });
      res.once('end', () => {
        try {
          resolve(readControlReply60(payload, JSON.parse(Buffer.concat(chunks).toString())));
        } catch { fail(); }
      });
    });
    req.once('error', fail);
    req.end(body);
  });
}
