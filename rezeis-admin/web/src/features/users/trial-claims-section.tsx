import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { History, Loader2, ShieldQuestion } from 'lucide-react'
import { toast } from 'sonner'

import { api } from '@/lib/api'
import { getErrorMessage } from '@/lib/http-errors'
import { activeLocale } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'

/**
 * One row of the trial ledger, as `GET /admin/users/:telegramId/trial-claims`
 * sends it.
 */
interface TrialClaimRow {
  readonly id: string
  readonly planId: string | null
  readonly status: 'RESERVED' | 'CONSUMED' | 'RELEASED'
  readonly source: string
  readonly units: number
  readonly reservedAt: string | null
  readonly consumedAt: string | null
  readonly releasedAt: string | null
  readonly releaseReason: string | null
  readonly subscriptionId: string | null
  readonly transactionId: string | null
}

interface TrialClaimsResponse {
  readonly committedUnits: number
  readonly claims: readonly TrialClaimRow[]
}

/**
 * ── WHY «ВЫДАТЬ ТРИАЛ» COULD REFUSE WITH NO WAY OUT ───────────────────────
 *
 * The trial quota is decided by `TrialClaim` rows: a CONSUMED trial and an
 * unresolved RESERVED one (a paid trial whose checkout was abandoned and whose
 * payment draft is still alive) both count against the plan's `maxClaims`. The
 * panel showed none of them, so a full counter answered "limit reached" and the
 * operator could neither see what had filled it nor clear a reservation that
 * would never be paid.
 *
 * Only a RESERVED row can be released. A CONSUMED one stays: it is the record
 * of a trial the customer actually received, and deleting it would both lie in
 * the trail and hand out a second free trial.
 */
export function TrialClaimsSection({
  telegramId,
  queryKey,
}: {
  telegramId: string
  /** The user card's key, invalidated after a release so the counter follows. */
  queryKey: readonly string[]
}) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()

  const { data, isLoading, isError } = useQuery({
    queryKey: ['admin', 'users', telegramId, 'trial-claims'],
    queryFn: async () =>
      (await api.get<TrialClaimsResponse>(`/admin/users/${telegramId}/trial-claims`)).data,
  })

  const releaseMutation = useMutation({
    mutationFn: (claimId: string) =>
      api.post(`/admin/users/${telegramId}/trial-claims/${claimId}/release`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'users', telegramId, 'trial-claims'] })
      queryClient.invalidateQueries({ queryKey })
      toast.success(t('trialClaims.released'))
    },
    onError: (err) => toast.error(getErrorMessage(err, t('trialClaims.releaseFailed'))),
  })

  // The card this section sits in is the busiest screen in the panel, and it
  // renders long before the ledger answers. A body that is not the shape we
  // asked for (an older panel, a proxy that answers 200 with something else, a
  // test double) must read as «no rows», never as a crash that takes the whole
  // card down with it.
  const claims = Array.isArray(data?.claims) ? data.claims : []
  const committedUnits = typeof data?.committedUnits === 'number' ? data.committedUnits : 0

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-sm">
          <History className="h-4 w-4" /> {t('trialClaims.title')}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        <p className="text-xs text-muted-foreground">{t('trialClaims.hint')}</p>
        {isLoading ? (
          <Skeleton className="h-16 w-full" />
        ) : isError ? (
          // A refused read is not "no trials": saying the customer never took a
          // trial would be a lie about the operator's own data.
          <p className="text-xs text-destructive">{t('trialClaims.loadFailed')}</p>
        ) : claims.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t('trialClaims.empty')}</p>
        ) : (
          <>
            <p className="text-xs">
              {t('trialClaims.committed', { count: committedUnits })}
            </p>
            <div className="divide-y rounded-md border">
              {claims.map((claim) => (
                <div key={claim.id} className="flex items-center justify-between gap-2 px-3 py-2">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1">
                      <Badge
                        variant={
                          claim.status === 'CONSUMED'
                            ? 'default'
                            : claim.status === 'RESERVED'
                              ? 'secondary'
                              : 'outline'
                        }
                        className="text-[10px]"
                      >
                        {t(`trialClaims.statuses.${claim.status}`, {
                          defaultValue: claim.status,
                        })}
                      </Badge>
                      <Badge variant="outline" className="text-[10px]">
                        {t(`trialClaims.sources.${claim.source}`, { defaultValue: claim.source })}
                      </Badge>
                    </div>
                    <p className="truncate text-xs text-muted-foreground">
                      {claim.consumedAt
                        ? t('trialClaims.consumedAt', {
                            date: new Date(claim.consumedAt).toLocaleString(activeLocale()),
                          })
                        : claim.reservedAt
                          ? t('trialClaims.reservedAt', {
                              date: new Date(claim.reservedAt).toLocaleString(activeLocale()),
                            })
                          : t('trialClaims.unknownDate')}
                      {claim.releaseReason
                        ? ` · ${t('trialClaims.reason', { reason: claim.releaseReason })}`
                        : ''}
                    </p>
                  </div>
                  {claim.status === 'RESERVED' ? (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 shrink-0 text-xs"
                      onClick={() => releaseMutation.mutate(claim.id)}
                      disabled={releaseMutation.isPending}
                    >
                      {releaseMutation.isPending && releaseMutation.variables === claim.id ? (
                        <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <ShieldQuestion className="mr-1 h-3.5 w-3.5" />
                      )}
                      {t('trialClaims.release')}
                    </Button>
                  ) : null}
                </div>
              ))}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  )
}
