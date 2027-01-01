import { z } from 'zod'
import { sample37 } from './studio37'
import { api } from '@/lib/api'
import { businessGrants35, businessPermissions35, events35, rewardKinds35, type Business35 } from './business35'
import type { Label } from './use-extensions'

export const grantLabels = {
  'catalog.launch': 'appCatalog',
  'app.runtime': 'appRuntime',
  'app.audio': 'bizAudio',
  'platform.query': 'appQueries',
  'platform.cas': 'appCas',
  'fullstack.receipts': 'appReceipts',
  'fullstack.connector': 'appConnector',
  'fullstack.forms': 'appForms',
  'fullstack.integrations': 'appIntegrations',
  'fullstack.calendar': 'appCalendar',
  'fullstack.events': 'appEvents',
  'platform.checkout': 'bizPlatformCheckout',
  'platform.storage': 'bizPlatformStorage',
  'platform.api': 'bizPlatformApi',
  'platform.shared': 'bizPlatformShared',
  'platform.webhook': 'bizPlatformWebhook',
  'platform.ui': 'bizPlatformUi',
  'game.runtime': 'bizRuntime',
  'game.rooms': 'bizRooms',
  'game.audio': 'bizAudio',
  'game.inventory': 'bizInventory',
  'runtime.home': 'bizHome',
  'runtime.subscriptions': 'bizSubView',
  'runtime.bonuses': 'bizBonusView',
  'runtime.admin': 'bizAdminView',
  'runtime.plans': 'placeCabinetPlans',
  'runtime.support': 'placeCabinetSupport',
  'runtime.referrals': 'placeCabinetReferrals',
  'runtime.transactions': 'placeCabinetSettingsTransactions',
  'runtime.notifications': 'placeCabinetSettingsNotifications',
  'runtime.faq': 'placeCabinetSettingsFaq',
  'runtime.promo': 'placeCabinetPromo',
  'runtime.events': 'placeCabinetEvents',
  'fullstack.ui': 'bizFullstackUi',
  'fullstack.replace': 'bizFullstackReplace',
  'fullstack.hooks': 'bizFullstackHooks',
  'fullstack.service': 'bizFullstackService',
  'game.studio': 'bizStudio',
  'game.canvas': 'bizCanvas',
  'game.state': 'bizState',
  'game.leaderboard': 'bizBoard',
  'user.read.self': 'bizUser',
  'subscription.read.self': 'bizSubscription',
  'points.credit': 'bizCredit',
  'points.debit': 'bizDebit',
  'subscription.extend': 'bizDays',
  'subscription.traffic.add': 'bizTraffic',
  'subscription.devices.add': 'bizDevices',
  'discount.grant': 'bizDiscount',
  'promocode.issue': 'bizCode',
  'notification.send.self': 'bizNotice',
  'events.subscribe': 'bizSubscribe',
  'scheduler.run': 'bizSchedule',
} as const satisfies Record<typeof businessPermissions35[number], Label>

export const eventLabels = {
  move: 'bizMove', registration: 'bizRegistration', firstPurchase: 'bizPurchase', renewal: 'bizRenewal',
  addon: 'bizAddon', referral: 'bizReferral', login: 'bizLogin', birthday: 'bizBirthday',
  refund: 'bizRefund', chargeback: 'bizChargeback', expiry: 'bizExpiry', schedule: 'bizTick',
} as const satisfies Record<typeof events35[number] | 'move', Label>

export const reasonLabels = {
  age: 'bizTooYoung', paid: 'bizUnpaid', plan: 'bizWrongPlan', attempts: 'bizNoAttempts',
  points: 'bizNoPoints', subscription: 'bizNoSub', budget: 'bizOverBudget',
  invalid: 'bizInvalid', reversal: 'bizReversal',
} as const satisfies Record<string, Label>

export const statusLabels = {
  applied: 'bizApplied', reversed: 'bizReversed', manual: 'bizManual', blocked: 'bizBlocked', resolved: 'bizResolved',
} as const satisfies Record<string, Label>

export const budgetFields = ['perAction', 'perUserDay', 'perUserMonth', 'totalMonth'] as const
const kind = z.enum([...rewardKinds35, 'points.debit'])
const ceiling = z.int().positive().max(1_000_000_000)
const budget = z.object({
  kind, perAction: ceiling, perUserDay: ceiling, perUserMonth: ceiling, totalMonth: ceiling,
}).refine(row => row.perAction <= row.perUserDay && row.perUserDay <= row.perUserMonth && row.perUserMonth <= row.totalMonth)

const policy = z.object({
  grants: z.array(z.enum(businessPermissions35)).min(1).max(46),
  attemptsPerDay: z.int().min(1).max(1500), minAgeDays: z.int().min(0).max(3650),
  paidOnly: z.boolean(), planIds: z.array(z.string().min(1).max(96)).max(500), scheduleHours: z.int().min(1).max(720),
  budgets: z.array(budget).max(8),
})
export type Policy35 = z.infer<typeof policy>
export type Budget35 = z.infer<typeof budget>
export type Grant35 = Policy35['grants'][number]

const snapshot = z.object({
  platformReady: z.boolean().optional(),
  generation: z.int().positive(), policy: policy.nullable(), draft: policy.extend({ grants: z.array(z.never()).max(0) }).optional(), paused: z.boolean(),
  plans: z.array(z.object({ id: z.string(), name: z.string() })),
  journal: z.array(z.object({
    id: z.string(), at: z.iso.datetime({ offset: true }), userId: z.string().nullish(), sourceId: z.string().nullish(), event: z.enum(['move', ...events35]), kind: kind.nullable(),
    studio: z.object({
      type: z.enum(['start', 'result', 'prize']),
      sceneId: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/).optional(),
      score: z.int().nonnegative().optional(), rank: z.int().positive().optional(),
      season: z.int().nonnegative().optional(),
    }).optional(),
    amount: z.int(), cost: z.int(), status: z.enum(['applied', 'reversed', 'manual', 'blocked', 'resolved']),
  })),
})
export type BusinessSnapshot = z.infer<typeof snapshot>

export function requested(business: Business35) {
  const grants = businessGrants35(business)
  return businessPermissions35.filter(grant => grants.includes(grant))
}

export function maximums(business: Business35) {
  const amounts = new Map<Budget35['kind'], number>()
  for (const { kind, amount } of business.rewards) amounts.set(kind, Math.max(amount, amounts.get(kind) ?? 0))
  const cost = Math.max(...business.moves.map(move => move.cost))
  if (cost > 0) amounts.set('points.debit', cost)
  return amounts
}

// Conservative editable starting point. Never pre-grant any capability, even on an update.
export function emptyPolicy(business: Business35): Policy35 {
  return {
    grants: [], attemptsPerDay: 1, minAgeDays: 0, paidOnly: true, planIds: [], scheduleHours: 24,
    budgets: Array.from(maximums(business), ([kind, max]) =>
      ({ kind, perAction: max, perUserDay: max, perUserMonth: max, totalMonth: max })),
  }
}

export function validPolicy(business: Business35, value: Policy35, plans: BusinessSnapshot['plans']) {
  const required = requested(business)
  const amounts = maximums(business)
  return policy.safeParse(value).success && (business.board || value.attemptsPerDay <= 1000) && value.grants.length === required.length &&
    required.every(g => value.grants.includes(g)) && value.budgets.length === amounts.size &&
    [...amounts.keys()].every(k => value.budgets.some(item => item.kind === k)) &&
    value.planIds.every(id => plans.some(p => p.id === id)) && new Set(value.planIds).size === value.planIds.length
}

const counter = z.int().min(0).max(1_000_000)
export const trial = z.object({
  values: z.array(z.int32()).max(8).optional(),
  roomStorage: z.array(z.int32()).length(8).optional(),
  roomId: z.int().min(1).max(64).optional(),
  roomVersion: z.int().min(0).max(2147483647).optional(),
  elapsedMs: z.int().min(-1).max(2147483647).optional(),
  hits: z.int().min(0).max(240).optional(),
  sceneId: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/).optional(),
  samples: z.array(sample37).min(1).max(200).optional(),
  seed: z.int().min(1).max(2147483647).optional(),
  storage: z.array(z.int32()).length(64).optional(),
  move: z.int().min(0).max(8), event: z.enum(events35).nullable(), roll: z.int().min(0).max(9999),
  state: z.tuple([counter, counter, counter]), ageDays: z.int().min(0).max(100_000),
  daysLeft: z.int().min(-1).max(100_000), points: z.int().min(0).max(1_000_000_000),
  paid: z.boolean(), planId: z.string().min(1).max(96).nullable(), attempts: counter,
}).refine(input => (input.move === 0) === (input.event !== null))
export type Trial = z.infer<typeof trial>

const result = z.object({
  storage: z.array(z.int32()).length(64).optional(),
  state: z.tuple([counter, counter, counter]), reward: z.int().min(0).max(16), cost: counter,
  reason: z.enum(['age', 'paid', 'plan', 'attempts', 'points', 'subscription', 'budget', 'invalid', 'reversal']).nullable(),
})

const path = (id: string) => '/admin/extensions/installations/' + id + '/business'
export const businessApi = {
  async read(id: string, signal: AbortSignal) {
    return snapshot.parse((await api.get(path(id), { signal })).data)
  },
  async write(id: string, generation: number, update: { policy: Policy35 } | { id: string }) {
    const suffix = 'policy' in update ? '' : '/resolve'
    return snapshot.parse((await api.post(path(id) + suffix, { generation, ...update })).data)
  },
  async preview(id: string, generation: number, policy: Policy35, input: Trial) {
    return result.parse((await api.post(path(id) + '/preview', { generation, policy, ...trial.parse(input) })).data)
  },
  async birthday(id: string, generation: number, userId: string, month: number, day: number) {
    return z.object({ ok: z.literal(true) }).parse((await api.post(path(id) + '/birthday', {
      generation, userId, month, day,
    })).data)
  },
}
