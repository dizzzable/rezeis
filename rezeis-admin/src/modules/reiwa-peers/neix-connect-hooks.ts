import { createHmac, timingSafeEqual } from 'node:crypto';
import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { z } from 'zod';
import { dateTime, generation, ref } from './neix-connect-attempt';
import type { EventSettings } from './neix-connect-config';

const core = { deliveryId: ref, occurredAt: dateTime, bindingId: ref, generation, scopeVersion: generation, subscriberRef: ref };
export const change = z.union([
  z.strictObject({ ...core, type: z.enum(['binding.activated', 'binding.scope_changed', 'binding.revoked']),
    status: z.enum(['active', 'revoked', 'expired', 'suspended']) }),
  z.strictObject({ ...core, type: z.enum(['event.received', 'event.opened', 'event.read']), subscriptionRef: ref, eventId: ref }),
]);
export type ConnectChange = z.infer<typeof change>;
export const changes = z.strictObject({
  items: z.array(change).max(100), nextCursor: z.string().min(1).max(512).regex(/^[A-Za-z0-9_-]+$/), hasMore: z.boolean(),
});

/** Standard Webhooks v1. The raw body and the exact signed timestamp precede all JSON processing. */
export function verifiedChange(
  bytes: Buffer | undefined, headers: Record<string, string | string[] | undefined>,
  config: EventSettings, now = Date.now(),
): ConnectChange {
  const id = headers['webhook-id'];
  const timestamp = headers['webhook-timestamp'];
  const signatures = headers['webhook-signature'];
  if (!bytes || bytes.length > 16384 || typeof id !== 'string' || !ref.safeParse(id).success ||
      typeof timestamp !== 'string' || !/^\d{1,12}$/.test(timestamp) ||
      Math.abs(Math.floor(now / 1000) - Number(timestamp)) > 300 || typeof signatures !== 'string') {
    throw new UnauthorizedException();
  }
  const keys = [config.webhookSecret];
  if (config.previous && Date.parse(config.previous.until) > now) keys.push(config.previous.secret);
  const candidates = signatures.split(/\s+/).filter((value) => /^v1,[a-zA-Z0-9+/]{43}=$/.test(value));
  const ok = keys.some((key) => {
    const digest = createHmac('sha256', Buffer.from(key.slice(6), 'base64'))
      .update(id + '.' + timestamp + '.').update(bytes).digest('base64');
    return candidates.some((value) => timingSafeEqual(Buffer.from(digest), Buffer.from(value.slice(3))));
  });
  if (!ok) throw new UnauthorizedException();
  let raw: unknown;
  try { raw = JSON.parse(bytes.toString('utf8')); } catch { throw new BadRequestException(); }
  const parsed = change.safeParse(raw);
  if (!parsed.success || parsed.data.deliveryId !== id) throw new BadRequestException();
  return parsed.data;
}
