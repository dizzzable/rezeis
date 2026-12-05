/**
 * The Payments page's «Чеки» tab: the «Мой налог» receipt queue.
 *
 * Receipts are filed asynchronously and best-effort — the subscription is
 * delivered whether the tax service answers or not — so a failure used to be one
 * `logger` line in the processor and a job retained in Redis. Nothing on screen
 * said a shop was behind on receipts, and «Платежи» looked healthy.
 *
 * The tab shows the queue's counters, the failed jobs themselves, and «Повторить»
 * for each: the same job put back in the queue, which the processor's own guards
 * make safe (a receipt already registered on the row is skipped).
 */
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Loader2, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'

import { api } from '@/lib/api'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { getErrorMessage } from '@/lib/http-errors'
import { activeLocale } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { CopyableId } from '@/components/ui/copyable-id'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useHasPermission } from '@/features/rbac'

/** Characters an id keeps in a table cell; the rest is behind its reveal. */
const ID_CELL_LENGTH = 14

/** One failed receipt job, as the route answers (`MoyNalogQueueJobInterface`). */
interface ReceiptJob {
  readonly jobId: string
  readonly name: string
  readonly transactionId: string | null
  readonly failedReason: string | null
  readonly attemptsMade: number
  readonly failedAt: string | null
}

/** The queue as the route answers it (`MoyNalogQueueStateInterface`). */
interface ReceiptQueue {
  readonly counts: {
    readonly waiting: number
    readonly active: number
    readonly delayed: number
    readonly failed: number
    readonly completed: number
  }
  readonly failedJobs: ReadonlyArray<ReceiptJob>
  readonly generatedAt: string
}

export function MoyNalogReceiptsTab() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  // The tab lives behind the page's `payments:view` gate, and the queue route
  // asks for the same token — no second gate to disagree with it.
  const canRetry = useHasPermission('payments', 'edit')

  const { data, isLoading, isError, isFetching } = useQuery<ReceiptQueue>({
    queryKey: adminQueryKeys.payments.receipts.all,
    queryFn: async ({ signal }) =>
      (await api.get('/admin/payments/moy-nalog/queue?limit=20', { signal })).data as ReceiptQueue,
    staleTime: 30_000,
  })

  const retry = useMutation({
    mutationFn: async (jobId: string) => {
      await api.post(`/admin/payments/moy-nalog/queue/${encodeURIComponent(jobId)}/retry`)
    },
    onSuccess: async () => {
      toast.success(t('paymentsPage.receipts.retried'))
      await queryClient.invalidateQueries({ queryKey: adminQueryKeys.payments.receipts.all })
    },
    onError: (error) => toast.error(getErrorMessage(error, t('paymentsPage.receipts.retryFailed'))),
  })

  if (isLoading) {
    return <Skeleton className="mt-4 h-64 w-full" />
  }

  if (isError || data === undefined) {
    return (
      <Card className="mt-4">
        <CardContent className="flex items-center gap-2 py-6 text-sm text-rose-500">
          <AlertTriangle className="h-4 w-4" aria-hidden="true" />
          {t('paymentsPage.receipts.unavailable')}
        </CardContent>
      </Card>
    )
  }

  const counters: ReadonlyArray<{ key: keyof ReceiptQueue['counts']; value: number; tone: string }> = [
    { key: 'waiting', value: data.counts.waiting, tone: 'text-sky-500' },
    { key: 'active', value: data.counts.active, tone: 'text-amber-500' },
    { key: 'delayed', value: data.counts.delayed, tone: 'text-sky-500' },
    { key: 'failed', value: data.counts.failed, tone: data.counts.failed > 0 ? 'text-rose-500' : 'text-emerald-500' },
    { key: 'completed', value: data.counts.completed, tone: 'text-emerald-500' },
  ]

  return (
    <div className="mt-4 space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            {t('paymentsPage.receipts.title')}
          </CardTitle>
          <CardDescription>{t('paymentsPage.receipts.description')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
            {counters.map((counter) => (
              <div key={counter.key} className="rounded-md border p-3" data-receipt-counter={counter.key}>
                <div className="text-[11px] uppercase tracking-wide text-muted-foreground">
                  {t(`paymentsPage.receipts.counters.${counter.key}`)}
                </div>
                <div className={`pt-1 text-xl font-semibold tabular-nums ${counter.tone}`}>
                  {counter.value.toLocaleString(activeLocale())}
                </div>
              </div>
            ))}
          </div>
          {isFetching ? (
            <p className="flex items-center gap-1 text-xs text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
              {t('paymentsPage.receipts.refreshing')}
            </p>
          ) : null}

          {data.failedJobs.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">{t('paymentsPage.receipts.empty')}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('paymentsPage.receipts.operation')}</TableHead>
                  <TableHead>{t('paymentsPage.receipts.payment')}</TableHead>
                  <TableHead>{t('paymentsPage.receipts.reason')}</TableHead>
                  <TableHead>{t('paymentsPage.receipts.attempts')}</TableHead>
                  <TableHead>{t('paymentsPage.receipts.failedAt')}</TableHead>
                  <TableHead className="text-right">{t('paymentsPage.receipts.actions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.failedJobs.map((job) => (
                  <TableRow key={job.jobId}>
                    <TableCell className="text-xs">
                      {job.name === 'cancel-income'
                        ? t('paymentsPage.receipts.operations.cancel')
                        : t('paymentsPage.receipts.operations.register')}
                    </TableCell>
                    <TableCell className="text-xs">
                      {job.transactionId === null ? (
                        '—'
                      ) : (
                        <CopyableId
                          value={job.transactionId}
                          label={t('paymentsPage.receipts.payment')}
                          maxLength={ID_CELL_LENGTH}
                          ellipsis="middle"
                        />
                      )}
                    </TableCell>
                    <TableCell className="max-w-[28rem] break-words text-xs text-muted-foreground">
                      {job.failedReason ?? '—'}
                    </TableCell>
                    <TableCell className="text-xs">
                      <Badge variant="outline">{job.attemptsMade}</Badge>
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {job.failedAt === null ? '—' : new Date(job.failedAt).toLocaleString(activeLocale())}
                    </TableCell>
                    <TableCell className="text-right">
                      {canRetry ? (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs"
                          disabled={retry.isPending}
                          onClick={() => retry.mutate(job.jobId)}
                        >
                          {retry.isPending ? (
                            <Loader2 className="mr-1 h-3 w-3 animate-spin" aria-hidden="true" />
                          ) : null}
                          {t('paymentsPage.receipts.retry')}
                        </Button>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export default MoyNalogReceiptsTab
