import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { reject50 } from './storage50-schema';

export function derived80(secret: string, purpose: string, context: unknown[]) {
  if (secret.length < 16) reject50();
  return createHmac('sha256', secret)
    .update(JSON.stringify(['rezeis/sdk80', purpose, ...context]))
    .digest();
}

export function seal80(key: Buffer, value: Buffer) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  return Buffer.concat([iv, c.update(value), c.final(), c.getAuthTag()]);
}

export function open80(key: Buffer, data: Uint8Array) {
  const d = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
  d.setAuthTag(data.subarray(-16));
  return Buffer.concat([d.update(data.subarray(12, -16)), d.final()]);
}
