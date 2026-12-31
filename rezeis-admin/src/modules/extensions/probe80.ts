import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { serviceEventKinds70 } from './platform-spec50';
import { envelope80, type JobMessage70 } from './platform-webhook50';

export const probeInput80 = z.strictObject({
  generation: z.int().positive(), event: z.enum([...serviceEventKinds70, 'calendar']),
});
const message80 = z.strictObject({
  id: z.uuid(), event: probeInput80.shape.event, route: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
  at: z.iso.datetime(), reverses: z.uuid().optional(), reversal: z.enum(['full','partial','chargeback']).optional(),
}).refine(m => m.event === 'paymentReversed'
  ? !!m.reverses && !!m.reversal && m.reverses !== m.id
  : !m.reverses && !m.reversal);

// An in-memory test receiver. No socket, operator key, external URL, business
// state or production event can enter the rehearsal. Use the same envelope
// builder as the production HTTP transport and an independent verifier.
function localReceiver(secret: string) {
  const received = new Map<string,string>();
  return ({ body, timestamp, signature }: ReturnType<typeof envelope80>, id: string) => {
    if (!/^\d{10}$/.test(timestamp) || !/^[a-f0-9]{64}$/.test(signature) ||
      Math.abs(Math.floor(Date.now()/1000)-Number(timestamp)) > 120 || Buffer.byteLength(body)>2048) return 401;
    const expected = createHmac('sha256', secret).update(timestamp+'.').update(body).digest();
    if (!timingSafeEqual(expected, Buffer.from(signature,'hex'))) return 401;
    const event = message80.safeParse(JSON.parse(body)).data;
    if (!event || event.id !== id) return 400;
    const prior = received.get(id);
    if (prior) return body === prior ? 200 : 409;
    received.set(id,body);
    return 201;
  };
}

export function rehearseDelivery80(event: z.infer<typeof probeInput80>['event']) {
  const secret = randomBytes(32).toString('base64url');
  const message: JobMessage70 = { id:randomUUID(), event, at:new Date().toISOString(), route:'local-test',
    ...(event === 'paymentReversed' && { reverses: randomUUID(), reversal:'partial' }) };
  const receiver = localReceiver(secret);
  const packet = envelope80(secret, message);
  const first = receiver(packet, message.id);
  const replay = receiver(packet, message.id);
  const tampered = receiver({ ...packet, body:packet.body+' ' }, message.id);
  const conflict = receiver(envelope80(secret,{...message,route:'changed'}),message.id);
  return { event, first, replay, tampered, conflict, outbound:false as const };
}
