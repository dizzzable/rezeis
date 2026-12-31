import { z } from 'zod'
import type { Platform50 } from './platform-spec50'

export const decision60 = z.object({
  trust: z.enum(['standard','extended','server','trusted']), hooks: z.array(z.string()), control: z.boolean(),
  maxRows: z.int(), maxBytes: z.int(), tables: z.int(), columns: z.int(), routes: z.int(),
})
type Decision = z.infer<typeof decision60>
export function initial60(app: Platform50, approved?: Decision) {
  return {
    tables: app.storage.tables.length, columns: Math.max(...app.storage.tables.map(t => t.columns.length)),
    routes: app.routes.length, maxRows: Math.min(10_000, app.storage.maxRows),
    maxBytes: Math.min(8 * 1024 * 1024, app.storage.maxBytes),
    hooks: [] as string[], ...approved, url: '', secret: '', accepted: false,
  }
}
export type Options = ReturnType<typeof initial60>
export function approval60(app: Platform50, options: Options) {
  const { url, secret, accepted, ...limits } = options
  const full = app.fullstack
  if (!full || !accepted) return null
  const valid = decision60.safeParse({ ...limits, trust: full.trust, control: !!url })
  if (!valid.success || limits.maxRows < 1 || limits.maxBytes < 1024 || limits.maxRows > app.storage.maxRows ||
    limits.maxBytes > app.storage.maxBytes || ((url || secret) &&
      (!full.service || !/^https:\/\/[a-z0-9.-]+\/v1\/control$/.test(url) || !/^[a-zA-Z0-9_=-]{32,128}$/.test(secret)))) return null
  return { ...limits, trust: full.trust, control: url ? [{ alias: 'control', url, secret }] : [] }
}
