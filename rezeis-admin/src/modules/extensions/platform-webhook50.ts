import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import { request } from 'node:https';
import { isIPv4 } from 'node:net';
import { z } from 'zod';

// Operator-owned HTTPS destinations only. No package interpolation, user
// credentials, proxy, redirects, IP literals, query strings or custom ports.
export function endpoint50(raw: string) {
  try {
    const u = new URL(raw);
    return u.href === raw && u.protocol === 'https:' && u.port === '' && !u.username && !u.password &&
      !u.search && !u.hash && !isIPv4(u.hostname) && u.hostname.length <= 253 &&
      /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(u.hostname) &&
      !/\.(?:localhost|local|internal|test|invalid|example|home|arpa|onion)$/.test(u.hostname) &&
      /^\/[a-zA-Z0-9_./~-]*$/.test(u.pathname);
  } catch { return false; }
}

export function publicAddress50(ip: string) {
  if (!isIPv4(ip)) return false;
  const [a, b, c] = ip.split('.').map(Number);
  return a !== 0 && a !== 10 && a !== 127 && a < 224 && !(a === 100 && b >= 64 && b < 128) &&
    !(a === 169 && b === 254) && !(a === 172 && b >= 16 && b <= 31) &&
    !(a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) &&
    !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) &&
    !(a === 203 && b === 0 && c === 113) && ip !== '168.63.129.16';
}
export const endpoints50 = z.array(z.strictObject({
  alias: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
  url: z.string().max(512).refine(endpoint50),
  secret: z.string().regex(/^[a-zA-Z0-9_=-]{32,128}$/),
})).max(24).refine(data => new Set(data.map(d => d.alias)).size === data.length);
type Targets = z.infer<typeof endpoints50>;

function keyFor(key: string, id: string, generation: number) {
  return createHmac('sha256', key).update('rezeis/platform/hooks/1/' + id + '/' + generation).digest();
}

export function seal50(targets: Targets, key: string, id: string, generation: number) {
  if (!targets.length) return null;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFor(key, id, generation), iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(endpoints50.parse(targets))), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64');
}

export function open50(blob: string, key: string, id: string, generation: number) {
  const b = Buffer.from(blob, 'base64');
  const cipher = createDecipheriv('aes-256-gcm', keyFor(key, id, generation), b.subarray(0, 12));
  cipher.setAuthTag(b.subarray(12, 28));
  return endpoints50.parse(JSON.parse(Buffer.concat([cipher.update(b.subarray(28)), cipher.final()]).toString()));
}

export type Message50 = { id: string; event: string; route: string; at: string };
export type JobMessage70 = Message50 & { reverses?: string; reversal?: 'partial' | 'full' | 'chargeback' };
export function envelope80(secret: string, message: JobMessage70) {
  const body = JSON.stringify({ id: message.id, event: message.event, route: message.route, at: message.at,
    ...(message.event === 'paymentReversed' && { reverses: message.reverses, reversal: message.reversal }) });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', secret).update(timestamp + '.' + body).digest('hex');
  return { body, timestamp, signature };
}

export async function send50(target: Targets[number], message: JobMessage70, authorized: () => Promise<boolean>) {
  if (!endpoint50(target.url)) return false;
  const url = new URL(target.url);
  const resolver = new Resolver({ timeout: 1000, tries: 1 });
  const addresses = await resolver.resolve4(url.hostname);
  if (!addresses.length || !addresses.every(publicAddress50) || !await authorized()) return false;
  const { body, timestamp, signature } = envelope80(target.secret, message);
  return new Promise<boolean>(resolve => {
    // Connect to the checked address itself. TLS still authenticates the
    // approved DNS name. Never pass an auth header or consume a response body.
    const req = request({
      hostname: addresses[0], servername: url.hostname, path: url.pathname, port: 443, method: 'POST',
      agent: false, rejectUnauthorized: true, signal: AbortSignal.timeout(3000), maxHeaderSize: 8192,
      headers: { Host: url.hostname, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body),
        'X-Rezeis-Timestamp': timestamp, 'X-Rezeis-Signature': 'v1=' + signature, 'Idempotency-Key': message.id },
    }, res => {
      resolve(!!res.statusCode && res.statusCode >= 200 && res.statusCode < 300);
      res.destroy();
    });
    req.once('error', () => resolve(false));
    req.end(body);
  });
}
