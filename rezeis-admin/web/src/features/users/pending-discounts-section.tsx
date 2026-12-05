import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BadgePercent, Loader2, Undo2 } from 'lucide-react'
import { toast } from 'sonner'

import { api } from '@/lib/api'
import { getErrorMessage } from '@/lib/http-errors'
import { activeLocale } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'

/**
 * One row of a customer's unspent discount grants, as
 * `GET /admin/users/:telegramId/pending-discounts` sends it.
 */
interface PendingDiscountRow {
  readonly id: string
  readonly percent: number
  readonly allowedPlans: readonly { readonly id: string; readonly name: string }[]
  readonly expiresAt: string | null
  readonly consumedAt: string | null
  readonly sourcePromocodeId: string | null
  readonly createdAt: string
  readonly spendable: boolean
}

interface PendingDiscountsResponse {
  readonly discounts: readonly PendingDiscountRow[]
}

/**
 * ── THE DISCOUNT THE CABINET PRICES THROUGH AND THE PANEL COULD NOT SEE ───
 *
 * A promocode of the discount types writes a `UserPendingDiscount` grant —
 * percent, plans it may be spent on, its own expiry. The cabinet's catalogue
 * applies it; the panel's user card showed only `user.purchaseDiscount`, and a
 * RESTRICTED grant deliberately does not mirror into that column. So a
 * customer with a 15 % grant read 0 % on their card, and nothing could take
 * the grant back after it was handed out.
 *
 * A spent grant is shown but cannot be revoked here — its discount is already
 * inside a paid invoice; undoing THAT is a refund, not a discount edit. An
 * expired one is shown the same way: taking back what has already lapsed is a
 * write that changes nothing, and the server refuses it by name.
 */
export function PendingDiscountsSection({
  telegramId,
  queryKey,
}: {
  telegramId: string
  /** The user card's key, invalidated after a revoke so the summary follows. */
  queryKey: readonly string[]
}) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()

  const { data, isLoading, isError } = useQuery({
    queryKey: ['admin', 'users', telegramId, 'pending-discounts'],
    queryFn: async () =>
      (await api.get<PendingDiscountsResponse>(`/admin/users/${telegramId}/pending-discounts`))
        .data,
  })

  const revokeMutation = useMutation({
    mutationFn: (grantId: string) =>
      api.post(`/admin/users/${telegramId}/pending-discounts/${grantId}/revoke`),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ['admin', 'users', telegramId, 'pending-discounts'],
      })
      queryClient.invalidateQueries({ queryKey })
      toast.success(t('pendingDiscounts.revoked'))
    },
    onError: (err) => toast.error(getErrorMessage(err, t('pendingDiscounts.revokeFailed'))),
  })

  // An older panel, a proxy answering 200 with something else, or a test
  // double must read as «no grants», never as a crash that takes the card down.
  // The annotation is what keeps the rows typed: `Array.isArray` narrows a
  // readonly array to `any[]`, and the rows below would lose their element type.
  const discounts: readonly PendingDiscountRow[] = Array.isArray(data?.discounts)
    ? data.discounts
    : []

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-sm">
          <BadgePercent className="h-4 w-4" /> {t('pendingDiscounts.title')}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        <p className="text-xs text-muted-foreground">{t('pendingDiscounts.hint')}</p>
        {isLoading ? (
          <Skeleton className="h-16 w-full" />
        ) : isError ? (
          <p className="text-xs text-destructive">{t('pendingDiscounts.loadFailed')}</p>
        ) : discounts.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t('pendingDiscounts.empty')}</p>
        ) : (
          <div className="divide-y rounded-md border">
            {discounts.map((grant) => (
              <div key={grant.id} className="flex items-center justify-between gap-2 px-3 py-2">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1">
                    <Badge variant="default" className="text-[10px]">
                      −{grant.percent}%
                    </Badge>
                    {grant.spendable ? null : (
                      <Badge variant="outline" className="text-[10px]">
                        {grant.consumedAt
                          ? t('pendingDiscounts.spent')
                          : t('pendingDiscounts.expired')}
                      </Badge>
                    )}
                    <span className="truncate text-xs text-muted-foreground">
                      {grant.allowedPlans.length === 0
                        ? t('pendingDiscounts.anyPlan')
                        : grant.allowedPlans.map((plan) => plan.name).join(', ')}
                    </span>
                  </div>
                  <p className="truncate text-xs text-muted-foreground">
                    {grant.expiresAt
                      ? t('pendingDiscounts.expiresAt', {
                          date: new Date(grant.expiresAt).toLocaleString(activeLocale()),
                        })
                      : t('pendingDiscounts.noExpiry')}
                    {grant.sourcePromocodeId
                      ? ` · ${t('pendingDiscounts.fromPromocode', {
                          id: grant.sourcePromocodeId.slice(0, 8),
                        })}`
                      : ''}
                  </p>
                </div>
                {grant.spendable ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 shrink-0 text-xs"
                    onClick={() => revokeMutation.mutate(grant.id)}
                    disabled={revokeMutation.isPending}
                  >
                    {revokeMutation.isPending && revokeMutation.variables === grant.id ? (
                      <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Undo2 className="mr-1 h-3.5 w-3.5" />
                    )}
                    {t('pendingDiscounts.revoke')}
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
