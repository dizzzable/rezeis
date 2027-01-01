import { z } from 'zod';

const fieldName = z.string().regex(/^[a-z][a-z0-9_]{0,30}$/);
const token = z.string().regex(/^[a-z][a-zA-Z0-9]{0,31}$/);
const values = z
  .record(fieldName, z.string().max(40960))
  .refine((v) => Object.keys(v).length <= 8 && JSON.stringify(v).length <= 48000);
export const formAction80 = z.strictObject({
  action: z.literal('forms'),
  id: z.uuid(),
  revision: z.int().positive(),
  sequence: z.int().nonnegative(),
  command: z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('list') }),
    z.strictObject({ type: z.literal('receipt'), requestId: z.uuid() }),
    z.strictObject({ type: z.literal('withdraw'), requestId: z.uuid() }),
    z.strictObject({
      type: z.literal('submit'),
      requestId: z.uuid(),
      form: token,
      replaces: z.uuid().optional(),
      confirm: z.literal(true),
      host: z.string().max(253).nullable(),
      values,
    }),
  ]),
});
