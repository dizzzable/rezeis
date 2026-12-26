import { createHash, createPublicKey, verify } from 'node:crypto';
import { ForbiddenException, UnprocessableEntityException } from '@nestjs/common';
import { z } from 'zod';
import { identity, operation } from './hot-broker';

export const HOT_LIMIT = 18 * 1024;
const prefix = Buffer.from('RZX/HOT/3.1\n');
const publisher = z.string().regex(/^[a-z][a-z0-9-]{0,30}$/);
const policy = z.array(z.strictObject({
  publisher, extensionId: identity, publicKey: z.string().regex(/^[\w-]{59}$/),
  operations: z.array(operation).max(2),
})).max(32);
const label = (max: number) => {
  const part = z.string().min(1).max(max).regex(/\S/).refine(s => !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(s));
  return z.strictObject({ ru: part, en: part });
};
const number = z.int().min(-1000000).max(1000000);
const format = z.strictObject({
  sdk: z.literal('3.1'), publisher, extensionId: identity,
  version: z.string().regex(/^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/),
  title: label(64), message: label(240),
  slots: z.array(z.enum(['admin.dashboard','cabinet.profile'])).min(1).max(2),
  operations: z.array(operation).max(2),
  compute: z.strictObject({
    wasm: z.string().min(64).max(5464).regex(/^[A-Za-z0-9+/]+={0,2}$/),
    action: label(32),
    inputs: z.array(z.strictObject({ label: label(64), min: number, max: number, initial: number })
      .refine(f => f.min <= f.initial && f.initial <= f.max)).min(1).max(4),
    outputs: z.array(z.strictObject({ label: label(64) })).min(1).max(4),
  }),
});

export function hotPackage(bytes: Buffer, env: NodeJS.ProcessEnv) {
  try {
    if (bytes.length > HOT_LIMIT || bytes.length <= prefix.length + 64 ||
        !bytes.subarray(0,prefix.length).equals(prefix)) throw new Error();
    const raw = bytes.subarray(prefix.length, -64);
    const manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)) as unknown;
    if (!raw.equals(Buffer.from(JSON.stringify(manifest)))) throw new Error();
    const m = format.parse(manifest);
    if (new Set(m.slots).size !== m.slots.length || new Set(m.operations).size !== m.operations.length ||
        (m.operations.length && !m.slots.includes('admin.dashboard'))) throw new Error();
    const allowed = policy.parse(JSON.parse(env.REZEIS_HOT_PUBLISHERS ?? '[]'))
      .filter(p => p.publisher === m.publisher && p.extensionId === m.extensionId);
    if (allowed.length !== 1 || m.operations.some(o => !allowed[0].operations.includes(o))) throw new ForbiddenException();
    const key = createPublicKey({ key: Buffer.from(allowed[0].publicKey,'base64url'), type: 'spki', format:'der' });
    if (key.asymmetricKeyType !== 'ed25519' || !verify(null,bytes.subarray(0,-64),key,bytes.subarray(-64))) {
      throw new ForbiddenException();
    }
    const { compute, ...display } = m;
    return { display: { ...display, sha256: createHash('sha256').update(bytes).digest('hex'),
      permissions: ['sandbox.execute', ...m.slots.map(s => 'sandbox.' + s), ...m.operations.map(o => 'broker.' + o)] },
      compute: { ...compute, parameters: [] } };
  } catch (error) {
    if (error instanceof ForbiddenException) throw error;
    throw new UnprocessableEntityException('Invalid hot package');
  }
}
