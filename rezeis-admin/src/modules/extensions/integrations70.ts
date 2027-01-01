import { createHash, createHmac } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import { request } from 'node:https';
import type { Integration70 } from './platform-spec50';
import { open50, publicAddress50 } from './platform-webhook50';
import type { Tx35 } from './game35-shared';

const valid = (value: unknown): value is string => typeof value === 'string' &&
  value.length <= 256 && !/[\p{Cc}\p{Cs}]/u.test(value);

export function validArgs70(schema: Integration70, args: unknown[]) {
  return args.length === schema.fields.length && args.every(valid);
}

export function project70(schema: Integration70, value: unknown, secret: string) {
  if (!value || Array.isArray(value) || typeof value !== 'object') return null;
  const row: Record<string, string> = {};
  for (const key of schema.result) {
    const field = (value as Record<string, unknown>)[key];
    if (!Object.prototype.hasOwnProperty.call(value, key) || !valid(field) || field.includes(secret)) return null;
    if (key === 'id' && !/^[a-zA-Z0-9_-]{1,96}$/.test(field)) return null;
    row[key] = field;
  }
  return { rows: [[row]] };
}

type Approval = { installationId: string; generation: number; principal: string; token: string };
export async function reserve70(tx: Tx35, grant: Approval, route: string, quota: number) {
  // Acquired under the same installation lock as local calls. Charge even
  // timeouts. Never retry a third-party write on an ambiguous response.
  const { installationId, principal } = grant;
  const createdAt = { gt: new Date(Date.now() - 60_000) };
  if (await tx.extensionCall.count({ where: { installationId, principal, createdAt } }) >= Math.min(20, quota) ||
      await tx.extensionCall.count({ where: { installationId, createdAt } }) >= 240) return null;
  if (await tx.extensionCall.findUnique({ where: { installationId_generation_principal_token: grant } })) return null;
  return tx.extensionCall.create({ data: { ...grant, route, duration: 0 }, select: { token: true } });
}

let active = 0;
export async function request70(schema: Integration70, args: unknown[], key: string, sealed: string,
  disclosedHost: string, grant: Approval, current: () => Promise<boolean>, expiresAt?: number) {
  const remaining = () => expiresAt === undefined ? 3000 : Math.min(3000, expiresAt - Date.now());
  if (active >= 16 || !validArgs70(schema, args) || !(remaining() > 0)) return null;
  active++;
  try {
    const target = open50(sealed, key, 'integration:' + grant.installationId, grant.generation)
      .find(t => t.alias === schema.route);
    if (!target) return null;
    const url = new URL(target.url);
    if (url.hostname !== disclosedHost) return null;
    const ips = await new Resolver({ timeout: 1000, tries: 1 }).resolve4(url.hostname);
    if (!ips.length || !ips.every(publicAddress50) || !await current()) return null;
    const id = createHash('sha256').update(JSON.stringify([grant.installationId, grant.generation,
      grant.principal, grant.token])).digest('hex');
    const fields = Object.fromEntries(schema.fields.map((name, i) => [name, args[i]]));
    const body = JSON.stringify({ id, route: schema.route, fields });
    const ts = String(Math.floor(Date.now() / 1000));
    const signature = createHmac('sha256', target.secret).update(ts + '.' + body).digest('hex');
    // The policy read can succeed just before expiry and commit just after.
    // Never start the call late or let the normal timeout extend that lease.
    const timeout = remaining();
    if (!(timeout > 0)) return null;
    const response = await new Promise<unknown>(resolve => {
      const fail = () => resolve(null);
      const req = request({
        hostname: ips[0], servername: url.hostname, path: url.pathname, port: 443, method: 'POST',
        agent: false, rejectUnauthorized: true, signal: AbortSignal.timeout(timeout), maxHeaderSize: 8192,
        headers: { Host: url.hostname, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body),
          'X-Rezeis-Timestamp': ts, 'X-Rezeis-Signature': 'v1=' + signature, 'Idempotency-Key': id },
      }, res => {
        res.once('error', fail);
        if (res.statusCode !== 200 || !/^application\/json(?:;|$)/i.test(res.headers['content-type'] ?? '')) {
          res.destroy();
          return fail();
        }
        let bytes = 0;
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 16_384) { res.destroy(); return fail(); }
          chunks.push(chunk);
        });
        res.once('end', () => {
          try { resolve(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))); }
          catch { fail(); }
        });
      });
      req.once('error', fail);
      req.end(body);
    });
    const result = project70(schema, response, target.secret);
    return result && await current() && remaining() > 0 ? result : null;
  } catch { return null; }
  finally { active--; }
}
