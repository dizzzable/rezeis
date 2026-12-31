import { ConflictException } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import { request } from 'node:https';
import { z } from 'zod';
import { endpoints50, open50, publicAddress50, seal50 } from './platform-webhook50';
import type { Platform50 } from './platform-spec50';

const policy = z.strictObject({
  trust: z.enum(['standard', 'extended', 'server', 'trusted']),
  hooks: z.array(z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/)).max(16),
  maxRows: z.int().positive().max(1_000_000),
  maxBytes: z.int().min(1024).max(268435456),
  tables: z.int().positive().max(64), columns: z.int().positive().max(64),
  routes: z.int().positive().max(96),
});
export const approve60 = policy.extend({ control: endpoints50.optional() });
const saved = policy.extend({ sealed: z.string().nullable() });
export type Approval60 = z.infer<typeof saved>;
export function reject60(): never { throw new ConflictException('EXTENSION_GRANTS_REQUIRED'); }

export function readApproval60(app: Platform50, value: unknown): Approval60 {
  const grant = saved.safeParse(value).data;
  const full = app.fullstack;
  if (!grant || !full || grant.trust !== full.trust || grant.tables < app.storage.tables.length ||
      app.storage.tables.some(table => table.columns.length > grant.columns) ||
      grant.routes < app.routes.length || grant.maxBytes > app.storage.maxBytes || grant.maxRows > app.storage.maxRows ||
      new Set(grant.hooks).size !== grant.hooks.length ||
      grant.hooks.some(id => !full.hooks?.some(rule => rule.id === id)) ||
      (!!grant.sealed && !full.service)) reject60();
  return grant;
}

export function storeApproval60(app: Platform50, raw: unknown, key: string, id: string, generation: number) {
  const { control = [], ...options } = approve60.parse(raw);
  if (control.length > 1 || control.some(t => t.alias !== 'control' || new URL(t.url).pathname !== '/v1/control')) reject60();
  return readApproval60(app, { ...options, sealed: seal50(control, key, 'control:' + id, generation) });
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
        try { resolve(reply60.parse(JSON.parse(Buffer.concat(chunks).toString()))); }
        catch { fail(); }
      });
    });
    req.once('error', fail);
    req.end(body);
  });
}
