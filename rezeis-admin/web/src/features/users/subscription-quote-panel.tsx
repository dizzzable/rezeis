import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { Calculator, Loader2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Badge } from '@/components/ui/badge'
import {
  subscriptionQuoteApi,
  type SubscriptionQuoteAction,
} from '@/features/subscriptions/subscription-quote-api'

/**
 * ── WHAT THE CHANGE WILL COST, BEFORE IT IS MADE ──────────────────────────
 *
 * `POST /admin/subscriptions/quote` and `…/action-policy` have existed on the
 * server for as long as the customer's own cabinet has used them, and the panel
 * called neither: an operator changing a subscriber's plan or term did it blind.
 * The cabinet, meanwhile, shows the buyer a price, the discounts applied and the
 * reasons an action is unavailable — the operator could answer none of it.
 *
 * Read-only on purpose. The panel's own plan and term editors are where a change
 * is WRITTEN; this says what the same change would cost, so the operator can
 * quote a customer without touching their subscription.
 */
export function SubscriptionQuotePanel({
  userId,
  subscriptionId,
}: {
  /** Canonical `User.id` (the quote's identity field). */
  userId: string
  /** The subscription the operator is looking at, when there is one. */
  subscriptionId?: string | null
}) {
  const { t } = useTranslation()
  const [purchaseType, setPurchaseType] = useState<SubscriptionQuoteAction>('RENEW')
  const [planId, setPlanId] = useState('')
  const [durationDays, setDurationDays] = useState('')

  const policy = useQuery({
    queryKey: ['admin', 'subscriptions', 'action-policy', userId, subscriptionId ?? null],
    queryFn: () =>
      subscriptionQuoteApi.getActionPolicy({
        userId,
        ...(subscriptionId ? { subscriptionId } : {}),
      }),
  })

  const plan = policy.data?.availablePlans.find((candidate) => candidate.id === planId)
  const durations = plan?.durations ?? []

  const quote = useQuery({
    queryKey: [
      'admin',
      'subscriptions',
      'quote',
      userId,
      subscriptionId ?? null,
      purchaseType,
      planId,
      durationDays,
    ],
    queryFn: () =>
      subscriptionQuoteApi.getQuote({
        userId,
        purchaseType,
        ...(subscriptionId ? { subscriptionId } : {}),
        ...(planId ? { planId } : {}),
        ...(durationDays ? { durationDays: Number(durationDays) } : {}),
      }),
    // Nothing to price until a plan is chosen — the server answers
    // PLAN_SELECTION_REQUIRED, which is not news to the operator.
    enabled: planId.length > 0,
  })

  const actions = policy.data?.actions
  const actionLabel: Record<SubscriptionQuoteAction, string> = {
    NEW: t('subscriptionQuote.actions.NEW'),
    ADDITIONAL: t('subscriptionQuote.actions.ADDITIONAL'),
    RENEW: t('subscriptionQuote.actions.RENEW'),
    UPGRADE: t('subscriptionQuote.actions.UPGRADE'),
    TRIAL: t('subscriptionQuote.actions.TRIAL'),
  }
  const availableActions = (Object.keys(actionLabel) as SubscriptionQuoteAction[]).filter(
    (action) => actions?.[action] === true,
  )

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-sm">
          <Calculator className="h-4 w-4" /> {t('subscriptionQuote.title')}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-xs text-muted-foreground">{t('subscriptionQuote.hint')}</p>

        {policy.isPending ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> {t('subscriptionQuote.loading')}
          </div>
        ) : policy.isError ? (
          <p className="text-xs text-destructive">{t('subscriptionQuote.policyFailed')}</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-muted-foreground">
                {t('subscriptionQuote.subscriptionsCount', {
                  count: policy.data.activeSubscriptionCount,
                  max: policy.data.maxSubscriptions,
                })}
              </span>
              {availableActions.length === 0 ? (
                <Badge variant="secondary" className="text-[10px]">
                  {t('subscriptionQuote.noActions')}
                </Badge>
              ) : (
                availableActions.map((action) => (
                  <Badge key={action} variant="outline" className="text-[10px]">
                    {actionLabel[action]}
                  </Badge>
                ))
              )}
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <Label className="text-xs">{t('subscriptionQuote.purchaseType')}</Label>
                <Select
                  value={purchaseType}
                  onValueChange={(value) => {
                    setPurchaseType(value as SubscriptionQuoteAction)
                    setDurationDays('')
                  }}
                >
                  <SelectTrigger className="h-8 text-xs" aria-label={t('subscriptionQuote.purchaseType')}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(actionLabel) as SubscriptionQuoteAction[]).map((action) => (
                      <SelectItem key={action} value={action} className="text-xs">
                        {actionLabel[action]}
                        {actions?.[action] === false ? ` · ${t('subscriptionQuote.unavailable')}` : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">{t('subscriptionQuote.plan')}</Label>
                <Select
                  value={planId}
                  onValueChange={(value) => {
                    setPlanId(value)
                    setDurationDays('')
                  }}
                >
                  <SelectTrigger className="h-8 text-xs" aria-label={t('subscriptionQuote.plan')}>
                    <SelectValue placeholder={t('subscriptionQuote.planPlaceholder')} />
                  </SelectTrigger>
                  <SelectContent>
                    {(policy.data.availablePlans ?? []).map((candidate) => (
                      <SelectItem key={candidate.id} value={candidate.id} className="text-xs">
                        {candidate.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">{t('subscriptionQuote.duration')}</Label>
                <Select
                  value={durationDays}
                  onValueChange={setDurationDays}
                  disabled={durations.length === 0}
                >
                  <SelectTrigger className="h-8 text-xs" aria-label={t('subscriptionQuote.duration')}>
                    <SelectValue placeholder={t('subscriptionQuote.durationPlaceholder')} />
                  </SelectTrigger>
                  <SelectContent>
                    {durations.map((duration) => (
                      <SelectItem key={duration.id} value={String(duration.days)} className="text-xs">
                        {t('subscriptionQuote.days', { count: duration.days })}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {planId === '' ? null : quote.isPending ? (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> {t('subscriptionQuote.loading')}
              </div>
            ) : quote.isError ? (
              <p className="text-xs text-destructive">{t('subscriptionQuote.quoteFailed')}</p>
            ) : quote.data ? (
              <div className="space-y-2 rounded-md border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-muted-foreground">
                    {t('subscriptionQuote.price')}
                  </span>
                  {quote.data.price ? (
                    <span className="font-mono text-sm font-medium">
                      {quote.data.price.price} {quote.data.price.currency}
                      {quote.data.price.discountPercent > 0 ? (
                        <span className="ml-2 text-xs text-muted-foreground line-through">
                          {quote.data.price.originalPrice} {quote.data.price.currency}
                        </span>
                      ) : null}
                    </span>
                  ) : (
                    <span className="text-xs text-muted-foreground">
                      {t('subscriptionQuote.noPrice')}
                    </span>
                  )}
                </div>
                {quote.data.price && quote.data.price.discountPercent > 0 ? (
                  <p className="text-xs text-emerald-600 dark:text-emerald-400">
                    {t('subscriptionQuote.discount', {
                      percent: quote.data.price.discountPercent,
                      source: quote.data.price.discountSource,
                    })}
                  </p>
                ) : null}
                {/* The server's own refusals, in its own words: a price that
                    cannot be quoted is usually a plan/term/duration mismatch,
                    and inventing a friendly sentence for each would be a second
                    copy of the server's rules. */}
                {quote.data.warnings.length > 0 ? (
                  <ul className="space-y-1">
                    {quote.data.warnings.map((warning) => (
                      <li key={warning.code} className="text-xs text-amber-600 dark:text-amber-400">
                        <span className="font-mono">{warning.code}</span> — {warning.message}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {quote.data.isEligible ? null : (
                  <p className="text-xs text-destructive">{t('subscriptionQuote.notEligible')}</p>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  onClick={() => void quote.refetch()}
                  disabled={quote.isFetching}
                >
                  {t('subscriptionQuote.refresh')}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  )
}
