import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { z } from 'zod';

export const operation = z.enum(['premium.status', 'native.summary']);
export const identity = z.string().regex(/^[a-z][a-z0-9-]{0,30}(?:\.[a-z][a-z0-9-]{0,30}){2,4}$/).max(80);
const request = z.strictObject({
  operation, installationId: z.uuid(), generation: z.int().positive(),
  extensionId: identity, version: z.string().regex(/^\d{1,6}\.\d{1,6}\.\d{1,6}$/),
  sha256: z.hash('sha256'), ownerId: z.string().regex(/^[A-Za-z0-9_-]{1,96}$/),
});
const count = z.int().min(0).max(2147483647);
const status = z.strictObject({ active: z.literal(true), daysLeft: count });
const summary = z.strictObject({ devices: count, online: count, push: count })
  .refine(x => x.online <= x.devices && x.push <= x.devices);
export type HotRequest = z.infer<typeof request>;
type Read = (input: HotRequest, signal: AbortSignal) => Promise<unknown>;
export type HotReader = ReturnType<typeof createHotReader>;

// Data channel for a trusted host renderer only. Never expose it to the guest.
export function createHotReader(read: Read) {
  return async (input: HotRequest, parent?: AbortSignal) => {
    const checked = request.safeParse(input);
    if (!checked.success || parent?.aborted) throw new ForbiddenException();
    const deadline = AbortSignal.timeout(6000);
    const signal = parent ? AbortSignal.any([parent, deadline]) : deadline;
    let abort: (() => void) | undefined;
    try {
      const stop = new Promise<never>((_, reject) => {
        abort = () => reject(new ServiceUnavailableException());
        signal.addEventListener('abort', abort, { once: true });
      });
      const value = await Promise.race([read(Object.freeze(checked.data), signal), stop]);
      if (signal.aborted) throw new ServiceUnavailableException();
      const out = (checked.data.operation === 'premium.status' ? status : summary).safeParse(value);
      if (!out.success) throw new ForbiddenException();
      return out.data;
    } catch {
      if (signal.aborted) throw new ServiceUnavailableException();
      throw new ForbiddenException();
    } finally {
      if (abort) signal.removeEventListener('abort', abort);
    }
  };
}

export function httpHotReader(env: NodeJS.ProcessEnv = process.env) {
  return createHotReader(async (input, signal) => {
    const url = env.REZEIS_HOT_BROKER_URL ?? '';
    const token = env.REZEIS_HOT_BROKER_TOKEN ?? '';
    if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/v1\/read$/.test(url) ||
        !/^[A-Za-z0-9_-]{43}$/.test(token) || new URL(url).href !== url) throw new ForbiddenException();
    const response = await fetch(url, { method: 'POST', credentials: 'omit', redirect: 'error', signal,
      cache: 'no-store', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify(input) });
    if (response.status !== 200 || !response.body || response.redirected ||
        !/^application\/json(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
      await response.body?.cancel();
      throw new ForbiddenException();
    }
    const reader = response.body.getReader();
    const parts: Buffer[] = [];
    let n = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        n += value.length;
        if (n > 1024) throw new ForbiddenException();
        parts.push(Buffer.from(value));
      }
      return JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown;
    } finally { await reader.cancel(); }
  });
}
