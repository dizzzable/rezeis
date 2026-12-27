import { z } from 'zod'
import { api } from '@/lib/api'

const base = '/admin/extensions'
const usage = z.object({
  calls: z.int(),
  errors: z.int(),
  totalMs: z.number(),
  maxMs: z.number(),
  lastAt: z.string(),
})
const collision = z.object({
  slot: z.string(),
  used: z.int(),
  limit: z.int(),
  occupants: z.array(z.string()),
})
export const preflight = z.object({
  conflicts: z.array(collision),
  disableFirst: z.boolean().optional(),
  invalidUpdate: z.boolean(),
})
export type Preflight = z.infer<typeof preflight>
const diagnostics = z.object({
  recovery: z.boolean(),
  current: z.string(),
  target: z.string(),
  items: z.array(
    z.object({
      id: z.uuid(),
      extensionId: z.string(),
      generation: z.int(),
      currentVersion: z.string(),
      enabled: z.boolean(),
      removed: z.boolean(),
      broken: z.boolean().optional(),
      required: z.string().nullable().optional(),
      incompatible: z.boolean().optional(),
      waiting: z.boolean().optional(),
      conflicts: z.array(collision).optional(),
      sdk: z.string().optional(),
      bytes: z.number().optional(),
      versions: z.int().optional(),
      usage: usage.nullable(),
    }),
  ),
})
const version = z.object({
  version: z.string(),
  sha256: z.hash('sha256'),
  bytes: z.number(),
  createdAt: z.string(),
})
const versions = z.object({
  generation: z.int(),
  versions: z.array(version),
  next: z.int().nullable(),
  usage: usage.nullish(),
  totals: z.object({ bytes: z.number(), versions: z.int() }).optional(),
})

export type Archive = Pick<z.infer<typeof version>, 'version' | 'sha256'>
export type Sample = z.infer<typeof usage>
export const panelPattern = /^(0|[1-9]\d{0,5})(\.(0|[1-9]\d{0,5})){3}$/
export const operations = {
  async check(target: string, signal: AbortSignal) {
    return diagnostics.parse(
      (
        await api.get(base + '/diagnostics', {
          params: target ? { panelVersion: target } : {},
          signal,
        })
      ).data,
    )
  },
  async history(id: string, hot: boolean, offset: number, signal: AbortSignal) {
    const url = base + (hot ? '/hot/' : '/installations/') + id + '/versions'
    return versions.parse((await api.get(url, { params: { offset }, signal })).data)
  },
}
