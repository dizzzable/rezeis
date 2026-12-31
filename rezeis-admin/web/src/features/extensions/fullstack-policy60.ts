import { z } from 'zod'
import { placements60, replacePlacements60, type Platform50 } from './platform-spec50'

const sections = z.array(z.object({
  place: z.enum(['home', 'subscriptions', ...placements60]), position: z.enum(['before', 'after', 'hidden']),
  order: z.int().min(0).max(99), replace: z.boolean(),
}))
export type Section = z.infer<typeof sections>[number]
export const decision60 = z.object({
  layout: sections.optional(),
  trust: z.enum(['standard','extended','server','trusted']), hooks: z.array(z.string()), control: z.boolean(),
  maxRows: z.int(), maxBytes: z.int(), tables: z.int(), columns: z.int(), routes: z.int(),
})
type Decision = z.infer<typeof decision60>
export function initial60(app: Platform50, approved?: Decision, places: readonly string[] = []) {
  const anchors = places.filter((place): place is Section['place'] => replacePlacements60.includes(place))
  const layout: Section[] = anchors.map(place => ({ place, position: 'after', order: 90, replace: !!approved && !!app.fullstack?.replace }))
  return {
    tables: app.storage.tables.length, columns: Math.max(...app.storage.tables.map(t => t.columns.length)),
    routes: app.routes.length + (app.fullstack?.integrations?.length ?? 0), maxRows: Math.min(10_000, app.storage.maxRows),
    maxBytes: Math.min(8 * 1024 * 1024, app.storage.maxBytes),
    hooks: [] as string[], ...(layout.length && { layout }), ...approved, url: '', secret: '', accepted: false,
  }
}
export type Options = ReturnType<typeof initial60>
export function approval60(app: Platform50, options: Options, places: readonly string[] = []) {
  const { url, secret, accepted, ...limits } = options
  const full = app.fullstack
  if (!full || !accepted || (limits.layout?.every(s => s.position === 'hidden') &&
    !places.some(p => p === 'profile' || p === 'bonuses'))) return null
  const valid = decision60.safeParse({ ...limits, trust: full.trust, control: !!url })
  if (!valid.success || limits.maxRows < 1 || limits.maxBytes < 1024 || limits.maxRows > app.storage.maxRows ||
    limits.maxBytes > app.storage.maxBytes || ((url || secret) &&
      (!full.service || !/^https:\/\/[a-z0-9.-]+\/v1\/control$/.test(url) || !/^[a-zA-Z0-9_=-]{32,128}$/.test(secret)))) return null
  return { ...limits, trust: full.trust, control: url ? [{ alias: 'control', url, secret }] : [] }
}
