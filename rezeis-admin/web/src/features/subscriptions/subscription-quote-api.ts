import { z } from 'zod'
import { api } from '@/lib/api'
import { unwrapPayload } from '@/lib/api-utils'

const warningSchema = z.object({
  code: z.string(),
  message: z.string(),
})

const quoteDurationSchema = z.object({
  id: z.string(),
  days: z.number(),
})

const quotePlanSchema = z.object({
  id: z.string(),
  name: z.string(),
  tag: z.string().nullable(),
  type: z.string(),
  trafficLimit: z.number().nullable(),
  deviceLimit: z.number(),
  trafficLimitStrategy: z.string(),
  durations: z.array(quoteDurationSchema),
})

/**
 * The channel a purchase is priced for — `enum PurchaseChannel` from the
 * schema, which has exactly these two members.
 *
 * This said `['WEB','TELEGRAM','MINI_APP']`. `MINI_APP` is not a member of the
 * server's enum, so the panel could type a channel the API's own
 * `@IsEnum(PurchaseChannel)` would answer 400 to — and this file, being
 * unreachable, could not be caught doing it.
 */
const purchaseChannelSchema = z.enum(['WEB', 'TELEGRAM'])

const quotePriceSchema = z.object({
  // `PaymentGatewayType` rather than a list copied here: the server types the
  // field with the Prisma enum and a second copy drifts silently the moment a
  // gateway is added.
  gatewayType: z.string(),
  currency: z.string(),
  originalPrice: z.string(),
  price: z.string(),
  discountPercent: z.number(),
  discountSource: z.string(),
})

const actionPolicySchema = z.object({
  userId: z.string(),
  channel: purchaseChannelSchema,
  actions: z.object({
    NEW: z.boolean(),
    ADDITIONAL: z.boolean(),
    RENEW: z.boolean(),
    UPGRADE: z.boolean(),
    TRIAL: z.boolean(),
  }),
  activeSubscriptionCount: z.number(),
  maxSubscriptions: z.number(),
  currentSubscriptionId: z.string().nullable(),
  availablePlans: z.array(quotePlanSchema),
  warnings: z.array(warningSchema),
})

const quoteSchema = z.object({
  userId: z.string(),
  purchaseType: z.enum(['NEW', 'ADDITIONAL', 'RENEW', 'UPGRADE', 'TRIAL']),
  channel: purchaseChannelSchema,
  isEligible: z.boolean(),
  selectedSubscriptionId: z.string().nullable(),
  selectedPlan: quotePlanSchema.nullable(),
  selectedDuration: quoteDurationSchema.nullable(),
  availablePlans: z.array(quotePlanSchema),
  price: quotePriceSchema.nullable(),
  warnings: z.array(warningSchema),
})

export type SubscriptionQuoteAction = z.infer<typeof quoteSchema>['purchaseType']
export type SubscriptionQuoteChannel = z.infer<typeof quoteSchema>['channel']
export type SubscriptionActionPolicy = z.infer<typeof actionPolicySchema>
export type SubscriptionQuote = z.infer<typeof quoteSchema>

export const subscriptionQuoteApi = {
  async getActionPolicy(payload: {
    readonly userId: string
    readonly subscriptionId?: string
    readonly channel?: SubscriptionQuoteChannel
  }): Promise<SubscriptionActionPolicy> {
    const response = await api.post('/admin/subscriptions/action-policy', payload)
    return actionPolicySchema.parse(unwrapPayload(response.data))
  },
  async getQuote(payload: {
    readonly userId: string
    readonly purchaseType: SubscriptionQuoteAction
    readonly subscriptionId?: string
    readonly planId?: string
    readonly durationDays?: number
    readonly channel?: SubscriptionQuoteChannel
  }): Promise<SubscriptionQuote> {
    const response = await api.post('/admin/subscriptions/quote', payload)
    return quoteSchema.parse(unwrapPayload(response.data))
  },
}
