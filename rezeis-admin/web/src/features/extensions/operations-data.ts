import { z } from 'zod'
import { api } from '@/lib/api'

const base = '/admin/extensions'
export const packageKinds = ['fix', 'theme', 'page', 'game', 'module'] as const
const bytes = z.int().nonnegative()
const fileInfo = z.object({ path: z.string(), bytes })
export const packageStats = z.object({
  kind: z.enum([...packageKinds, 'app']), bytes, files: z.int().positive(), unpackedBytes: bytes,
  assets: z.int().nonnegative(), metadataBytes: bytes.optional(),
  entries: z.array(fileInfo).max(256).optional(),
  modules: z.array(fileInfo).max(16).optional(),
  memoryPages: z.int().min(0).max(2048).optional(),
})
const limits = z.record(z.enum(packageKinds), z.int().min(1024).max(50 * 1024 * 1024))
export const wasmBounds = {
  maxModuleBytes: [1024, 10 * 1024 * 1024],
  maxModules: [1, 16],
  memoryMiB: [16, 128],
  timeoutMs: [100, 5000],
  concurrency: [1, 3],
  violationLimit: [2, 20],
} as const
export type WasmKey = keyof typeof wasmBounds
export const wasmKeys = Object.keys(wasmBounds) as WasmKey[]
const wasmPolicy = z.record(z.enum(wasmKeys), z.int()).refine(values => wasmKeys.every(key =>
  values[key] >= wasmBounds[key][0] && values[key] <= wasmBounds[key][1]))
const policy = z.object({ revision: z.int().positive(), limits, maximum: limits, wasm: wasmPolicy.optional() })
const wasmSample = z.object({
  calls: z.int().nonnegative(), errors: z.int().nonnegative(), cpuMs: z.number().nonnegative(),
  peakPages: z.int().nonnegative(), violations: z.int().nonnegative(), autoDisabled: z.boolean(),
  lastReason: z.string().nullable(), lastAt: z.string().nullable(),
})
export type WasmSample = z.infer<typeof wasmSample>
export type PackageStats = z.infer<typeof packageStats>
export type Policy = z.infer<typeof policy>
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
  memory: z.object({
    rss: bytes, heapUsed: bytes, arrayBuffers: bytes, peakUploadBytes: bytes,
    peakValidationRss: bytes, peakValidationArrayBuffers: bytes,
  }).optional(),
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
      packageStats: packageStats.optional(),
      bytes: z.number().optional(),
      versions: z.int().optional(),
      usage: usage.nullable(),
      wasm: wasmSample.nullish(),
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
  async limits(signal: AbortSignal) {
    return policy.parse((await api.get(base + '/limits', { signal })).data)
  },
  async setLimits(body: Pick<Policy, 'limits' | 'revision' | 'wasm'>) {
    return policy.parse((await api.post(base + '/limits', body)).data)
  },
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
