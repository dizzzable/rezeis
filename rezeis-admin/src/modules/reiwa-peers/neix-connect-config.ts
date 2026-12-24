import { z } from 'zod';
import { ref } from './neix-connect-attempt';

const origin = z.string().url().refine((value) => value.startsWith('https://') && URL.canParse(value) && new URL(value).origin === value);
const secret = z.string().regex(/^whsec_[A-Za-z0-9+/]+={0,2}$/).refine((value) => {
  const raw = Buffer.from(value.slice(6), 'base64');
  return raw.length >= 16 && raw.toString('base64') === value.slice(6);
});

/** Explicit server composition only. Never serialize credentials to the cabinet or plugin settings. */
export const connectConfig = z.strictObject({
  project: ref,
  issuer: origin,
  apiOrigin: origin,
  projectKey: z.string().min(1).regex(/^\S+$/),
  webhookSecret: secret,
  previous: z.strictObject({ secret, until: z.string().datetime({ offset: true }) }).optional(),
  loopbackPath: z.string().regex(/^\/[a-zA-Z0-9_/-]+$/).optional(),
  httpsRedirects: z.array(z.string().url().refine((value) => {
    if (!URL.canParse(value)) return false;
    const target = new URL(value);
    return target.protocol === 'https:' && !target.username && !target.password && !target.search && !target.hash;
  })).default([]),
  reminders: z.boolean().default(false),
  leadHours: z.number().int().min(1).max(168).default(72),
}).refine((config) => !!config.loopbackPath || config.httpsRedirects.length > 0);

export type ConnectConfig = z.infer<typeof connectConfig>;
export type EventSettings = Pick<ConnectConfig, 'project' | 'webhookSecret' | 'previous' | 'reminders' | 'leadHours'>;
