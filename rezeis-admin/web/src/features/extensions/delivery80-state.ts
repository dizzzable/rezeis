import { z } from 'zod'
import { serviceEventKinds70 } from './platform-spec50'

export const event = z.enum([...serviceEventKinds70,'calendar'])
const count = z.int().nonnegative()
export const delivery80 = z.object({
  byEvent: z.array(z.object({ event, queued: count, sent: count, failed: count, expired: count, canceled: count,
    throttled: count, oldest: z.int().nullable() })).max(5),
  repair: z.object({ missing: count, recovered: count, denied: count, expired: count }),
  decisions: z.array(z.object({ opened:z.iso.datetime(), closed:z.iso.datetime().nullable(),
    kinds:z.array(z.enum(serviceEventKinds70)), schedules:count })).max(8),
  limits: z.object({ concurrent:count, perMinute:count }),
})
