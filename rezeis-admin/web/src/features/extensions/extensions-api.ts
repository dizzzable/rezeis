import { business35, businessGrants35, businessPermissions35 } from './business35'
import { invalidRoute80 } from './platform-spec50'
import { studio, entrySkin, studioApp, studioState, studioPermissions, type StudioEvent } from './studio'
import { z } from 'zod'
import { placementSlots } from './extension-slots'
import { packageStats, preflight, type Archive } from './operations-data'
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
const auth = z.strictObject({
  layout: z.enum(['providers-first', 'form-first']),
  buttons: z.enum(['rows', 'icons', 'adaptive']),
  accountButton: z.enum(['standard', 'accent']).optional(),
  registerMessage: localized.optional(),
  order: z.array(z.enum(['TELEGRAM', 'GOOGLE', 'YANDEX', 'MAILRU'])).max(4)
    .refine(items => new Set(items).size === items.length),
  collapse: z.boolean(),
  sheet: z.enum(['glass', 'none']).optional(),
  width: z.enum(['narrow', 'medium', 'wide']).optional(),
  density: z.enum(['compact', 'regular']).optional(),
  registerTitle: localized.optional(),
  format: z.enum(['classic', 'split']).optional(),
  side: z.enum(['left', 'right']).optional(),
  visual: z.enum(['none', 'brand', 'effect', 'globe', 'globe-mesh', 'dither']).optional(),
  providerShape: z.enum(['pill', 'soft']).optional(),
})
const home = z.strictObject({
  admin: z.array(z.enum(['metrics', 'actions', 'charts', 'health', 'attention', 'timeline']))
    .length(6).refine(items => new Set(items).size === items.length).optional(),
  cabinet: z.strictObject({
    order: z.array(z.enum(['connect', 'upgrade', 'renew', 'topUp']))
      .length(4).refine(items => new Set(items).size === items.length),
    columns: z.union([z.literal(2), z.literal(4)]),
  }).optional(),
})
const tabStyle = z.strictObject({
  icon: z.enum(['star', 'book', 'gift', 'game', 'help', 'chart']),
  order: z.int().min(0).max(99),
})
const audience = z.strictObject({
  language: z.enum(['all', 'RU', 'EN']),
  subscription: z.enum(['all', 'active', 'inactive']),
  users: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,96}$/)).max(50),
  plan: z.string().regex(/^[A-Za-z0-9_-]{1,96}$/).optional(),
})
const question = z.strictObject({
  label: localized,
  choices: z.array(localized).min(2).max(4),
  correct: z.int().min(0).max(3).optional(),
})
const tab = tabStyle.extend({
  questions: z.array(question).min(1).max(12).optional(),
  destination: z.enum(['plans', 'quests', 'exchange']).optional(),
})
const placement = z.strictObject({
  position: z.enum(['before', 'after']), order: z.int().min(0).max(99),
})
const settings = z.object({
  home: home.optional(),
  tabStyle: tabStyle.optional(), audience: audience.optional(),
  auth: auth.optional(), placement: placement.optional(),
  parameters: z.array(z.object({ key: z.string(), value: z.int() })).optional(), values: values.optional(), passPercent: z.int().min(1).max(100).optional(), tone: z.enum(['info', 'warning', 'success']), message: localized })
const slots = z.array(z.enum(['admin.dashboard', 'cabinet.profile', ...placementSlots]))
const grants = z.array(z.enum([...studioPermissions, 'ui.admin.dashboard', 'ui.cabinet.profile', ...placementSlots.map(place => `ui.${place}` as const), 'display.self.points',
  ...businessPermissions35,
  'open.quests', 'open.plans', 'open.exchange', 'fix.partners.search', 'fix.withdrawals.search', 'fix.transactions.search', 'run.module.compute', 'fix.users.search', 'fix.users.csv', 'layout.admin.home', 'layout.cabinet.home', 'run.cabinet.flow', 'store.self.answers']))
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
  packageStats: packageStats.optional(),
  panelVersion: z.string().optional(),
  manifest: z.object({
    apiVersion: z.string().optional(),
    id: z.string(), version: z.string(), publisher: z.string(), name: localized, permissions: grants,
  }),
  ui: z.object({
    skin: entrySkin.optional(), studio: studio.optional(), home: home.optional(), tab: tab.optional(),
    auth: auth.optional(), placement: placement.optional(),
    slots, blocks, page, component: z.enum(['notice', 'flow', 'compute', 'hotfix', 'app']),
    business: business35.optional(),
    fields: fields.optional(),
    compute: compute.extend({
      parameters: z.array(numericField.extend({ key: z.string() })),
      modules: z.array(z.string().regex(/^modules\/[A-Za-z0-9][A-Za-z0-9_-]{0,47}\.wasm$/)).min(1).max(16).optional(),
    }).optional(),
    hotfix: z.discriminatedUnion('target', [z.object({
      panelVersion: z.string(), target: z.enum(['users.search', 'partners.search', 'withdrawals.search', 'transactions.search']),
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
function verified<T extends z.infer<typeof artifact>>(pkg: T): T {
  const { manifest, ui } = pkg
  const { business, compute } = ui
  const gameStudio = manifest.apiVersion === '3.7'
  const portal = manifest.apiVersion === '4.0' && ui.component === 'notice'
  if (portal && (!ui.studio || ui.auth || ui.skin || ui.compute || business)) throw new Error('SDK 4.0')
  const seven = manifest.apiVersion === '7.0' || manifest.apiVersion === '8.0' || manifest.apiVersion === '9.0'
  const app = ui.component === 'app'
  if ((manifest.apiVersion === '8.0' || manifest.apiVersion === '9.0') && business?.platform && invalidRoute80(business.platform)) throw new Error('SDK 8.0')
  if (business?.platform?.fullstack?.forms && ((manifest.apiVersion !== '8.0' && manifest.apiVersion !== '9.0') || !app)) throw new Error('SDK 8.0')
  if ((manifest.apiVersion === '9.0') !== !!business?.sdk90 || seven !== !!business?.sdk70 || app !== !!business?.app) throw new Error('SDK 7.0')
  const runtime = seven || (manifest.apiVersion === '4.0' && !portal) || manifest.apiVersion === '5.0' || manifest.apiVersion === '6.0'
  if ((seven || manifest.apiVersion === '6.0') !== !!business?.platform?.fullstack ||
    (seven || manifest.apiVersion === '5.0' || manifest.apiVersion === '6.0') !== !!business?.platform) throw new Error('SDK 5.0')
  if (runtime || gameStudio || manifest.apiVersion === '3.5' || business) {
    const required = ['ui.cabinet.profile', ...(app ? [] : ['run.module.compute']), ...(business ? businessGrants35(business) : [])]
    if ((!runtime && !gameStudio && manifest.apiVersion !== '3.5') || !business || runtime !== !!business.runtime || gameStudio !== !!business.studio || ui.slots.length !== 1 || ui.slots[0] !== 'cabinet.profile' ||
      (app ? !!compute : ui.component !== 'compute' || !compute?.modules || compute.parameters.length ||
      compute.inputs.length !== 1 || compute.inputs[0].min !== 1 || compute.inputs[0].max !== business.moves.length ||
      compute.outputs.length !== 4 || compute.outputs.some(o => o.labels)) ||
      required.length !== manifest.permissions.length || manifest.permissions.some(g => !required.includes(g)) ||
      new Set(manifest.permissions).size !== required.length) throw new Error(runtime ? 'SDK 4.0' : gameStudio ? 'SDK 3.7' : 'SDK 3.5')
  } else if (businessPermissions35.some(grant => manifest.permissions.includes(grant))) throw new Error('SDK 3.5')
  return pkg
}

const review = artifact.extend({
  preflight: preflight.optional(),
  grants: grants.optional(), beforePermissions: grants.optional(),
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
  autoDisabled: z.boolean().optional(),
})
const summary = installation.extend({
  kind: z.enum(['declarative', 'module', 'hotfix']).optional(), incompatible: z.boolean().optional(),
  name: localized.nullable(), slots, waiting: z.boolean().optional(),
})
const detail = installation.extend({ current: artifact, effectiveSettings: settings })
const receipt = z.object({ id: z.uuid(), generation: z.int() })
const card = settings.extend({ app: studioApp.optional(), state: studioState.optional(), revision: z.int().positive().optional(), blocks, page, id: z.uuid(), component: z.literal('notice'), title: localized })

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
  | { action: 'rollback'; target: Archive }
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
  async event(id: string, revision: number, event: StudioEvent) {
    return studioState.parse((await api.post(base + '/installations/' + id + '/events', { revision, event }, { timeout: 5000 })).data)
  },
  async report(id: string) {
    return z.object({ revision: z.int(), totals: z.array(z.array(z.int())) })
      .parse((await api.get(base + '/installations/' + id + '/report')).data)
  },
  async placement(slot: string) {
    return z.array(card).max(4).parse((await api.get(base + '/placements/' + slot)).data)
  },
  async list() {
    return z.array(summary).parse((await api.get(`${base}/installations`)).data)
  },
  async detail(id: string) {
    const row = detail.parse((await api.get(`${base}/installations/${id}`)).data)
    verified(row.current)
    return row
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
    return verified(review.parse((await api.post(`${base}/inspect`, form, { timeout: 300_000 })).data))
  },
  confirm(file: File, ticket: string) {
    const form = new FormData()
    form.set('file', file)
    form.set('review', ticket)
    form.set('requestId', requestId())
    return async () => receipt.parse((await api.post(`${base}/installations`, form, { timeout: 300_000 })).data)
  },
  command(row: Pick<Detail, 'id' | 'generation'>, command: Command) {
    const body = { ...command, generation: row.generation, requestId: requestId() }
    return async () => receipt.parse((await api.post(`${base}/installations/${row.id}/commands`, body)).data)
  },
}
