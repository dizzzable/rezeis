import { z } from 'zod'
import { api } from '@/lib/api'

const base = '/admin/extensions'
const localized = z.object({ ru: z.string(), en: z.string() })
const values = z.strictObject({
  title: localized.optional(), pageTitle: localized.optional(), pageMessage: localized.optional(),
  pageCode: z.string().optional(), goal: z.int().optional(), scenario: z.string().optional(),
})
const numericField = z.object({ label: localized, min: z.int(), max: z.int(), initial: z.int() })
const compute = z.object({
  action: localized, inputs: z.array(numericField).min(1).max(4),
  outputs: z.array(z.object({ label: localized, labels: z.array(localized).optional() })).min(1).max(4),
})
const settings = z.object({
  parameters: z.array(z.object({ key: z.string(), value: z.int() })).optional(), values: values.optional(), passPercent: z.int().min(1).max(100).optional(), tone: z.enum(['info', 'warning', 'success']), message: localized })
const slots = z.array(z.enum(['admin.dashboard', 'cabinet.profile']))
const grants = z.array(z.enum(['ui.admin.dashboard', 'ui.cabinet.profile', 'display.self.points',
  'open.quests', 'open.plans', 'open.exchange', 'fix.partners.search', 'fix.withdrawals.search', 'run.module.compute', 'fix.users.search', 'fix.users.csv', 'run.cabinet.flow']))
const blocks = z.array(z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('metric'), label: localized, value: localized }),
  z.strictObject({ type: z.literal('progress'), label: localized, percent: z.int().min(0).max(100) }),
  z.strictObject({ type: z.literal('list'), items: z.array(localized).min(1).max(5) }),
  z.strictObject({ type: z.literal('details'), label: localized, body: localized }),
])).min(1).max(4).optional()
const page = z.strictObject({
  label: localized, title: localized, message: localized, blocks,
  image: z.strictObject({
    png: z.string().min(80).max(4096).regex(/^iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/),
    alt: localized,
  }).optional(),
  code: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/).optional(),
}).optional()
const flow = z.array(z.object({
  text: localized, choices: z.array(z.object({ label: localized, next: z.int(), score: z.int() })),
}))
const fields = z.strictObject({
  title: localized.optional(), pageTitle: localized.optional(), pageMessage: localized.optional(),
  pageCode: localized.optional(), goal: localized.optional(),
  scenario: z.object({
    label: localized, base: localized, options: z.array(z.object({ id: z.string(), label: localized, flow })),
  }).optional(),
})
const artifact = z.object({
  panelVersion: z.string().optional(),
  manifest: z.object({
    id: z.string(), version: z.string(), publisher: z.string(), name: localized, permissions: grants,
  }),
  ui: z.object({
    slots, blocks, page, component: z.enum(['notice', 'flow', 'compute', 'hotfix']),
    fields: fields.optional(),
    compute: compute.extend({ parameters: z.array(numericField.extend({ key: z.string() })) }).optional(),
    hotfix: z.discriminatedUnion('target', [z.object({
      panelVersion: z.string(), target: z.enum(['users.search', 'partners.search', 'withdrawals.search']),
      rules: z.array(z.object({
        prefix: z.string(), field: z.enum(['username', 'referralCode', 'id']), stripTrailingSlash: z.boolean(),
      })),
    }), z.object({ panelVersion: z.string(), target: z.literal('users.csv'), bom: z.boolean() })]).optional(),
    flow: flow.optional(),
    actions: z.array(z.enum(['quests', 'plans', 'exchange'])).min(1).max(3)
      .refine(items => new Set(items).size === items.length).optional(),
    pointsGoal: z.strictObject({
      target: z.int().min(1).max(1_000_000), below: localized, reached: localized,
    }).optional(),
  }),
  sha256: z.hash('sha256'),
  unsupported: slots,
})
const review = artifact.extend({
  review: z.string(),
  installationId: z.uuid().nullable(),
  currentVersion: z.string().nullable(),
  effectiveSettings: settings,
  operation: z.enum(['install', 'update', 'restore']),
  previousAudience: z.object({ title: localized, settings, blocks, page, enabled: z.boolean() }).nullish(),
})
const installation = z.object({
  id: z.uuid(), extensionId: z.string(), currentVersion: z.string(), previousVersion: z.string().nullable(),
  enabled: z.boolean(), removed: z.boolean(), generation: z.int(), grants,
})
const summary = installation.extend({
  kind: z.enum(['declarative', 'module', 'hotfix']).optional(), incompatible: z.boolean().optional(),
  name: localized.nullable(), slots, waiting: z.boolean().optional(),
})
const detail = installation.extend({ current: artifact, effectiveSettings: settings })
const receipt = z.object({ id: z.uuid(), generation: z.int() })
const card = settings.extend({ blocks, page, id: z.uuid(), component: z.literal('notice'), title: localized })

const tool = settings.pick({ tone: true, message: true }).extend({
  id: z.uuid(), title: localized, component: z.literal('compute'), revision: z.int().positive(), compute,
})
export type Tool = z.infer<typeof tool>
export type Settings = z.infer<typeof settings>
export type Summary = z.infer<typeof summary>
export type Detail = z.infer<typeof detail>
export type Review = z.infer<typeof review>
export type Notice = z.infer<typeof card>
export type Action = 'disable' | 'uninstall' | 'rollback' | 'activate'
type Command =
  | { action: 'configure'; settings: Settings }
  | { action: 'activate'; grants: Detail['grants']; sha256: string }
  | { action: Exclude<Action, 'activate'> }

// randomUUID requires a secure context; isolated HTTP panel installs still have getRandomValues.
function requestId() {
  if (crypto.randomUUID) return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  return Array.from(bytes, (n, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + n.toString(16).padStart(2, '0')).join('')
}

export const extensionsApi = {
  async list() {
    return z.array(summary).parse((await api.get(`${base}/installations`)).data)
  },
  async detail(id: string) {
    return detail.parse((await api.get(`${base}/installations/${id}`)).data)
  },
  async dashboard() {
    return z.array(z.discriminatedUnion('component', [card, tool])).max(4).parse((await api.get(`${base}/dashboard`)).data)
  },
  async compute(id: string, revision: number, inputs: number[], preview: boolean) {
    const path = preview ? '/installations/' + id + '/try' : '/dashboard/' + id + '/compute'
    const { data } = await api.post(base + path, { revision, inputs })
    return z.object({ revision: z.literal(revision), results: z.array(z.int32()).min(1).max(4) }).parse(data).results
  },
  async inspect(file: File) {
    const form = new FormData()
    form.set('file', file)
    return review.parse((await api.post(`${base}/inspect`, form)).data)
  },
  confirm(file: File, ticket: string) {
    const form = new FormData()
    form.set('file', file)
    form.set('review', ticket)
    form.set('requestId', requestId())
    return async () => receipt.parse((await api.post(`${base}/installations`, form)).data)
  },
  command(row: Detail, command: Command) {
    const body = { ...command, generation: row.generation, requestId: requestId() }
    return async () => receipt.parse((await api.post(`${base}/installations/${row.id}/commands`, body)).data)
  },
}
