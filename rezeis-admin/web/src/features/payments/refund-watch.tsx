/**
 * A refund the payment system did not confirm — the operator's card.
 * ──────────────────────────────────────────────────────────────────
 * Platega books a full refund as money back the moment it takes it into work:
 * the purchase is undone and the autopay stops. Its answer whether the money
 * really went back arrives as a `CHARGEBACKED` callback — and a DECLINE of a
 * whole refund sends no callback at all, so the panel believed the customer was
 * paid back while the money stayed with us.
 *
 * The watch answers that (`PlategaRefundStatusService`): it asks Platega about
 * the payment twice an hour, and a refund still unconfirmed a day later is
 * booked as declined — the refund comes off the ledger and the operator is
 * told (`payment.refund_declined`). This card is that story on the payment
 * itself, with the question an operator will ask next: "and now?" — «Перепросить
 * у провайдера», the same read the watch makes, asked on demand.
 *
 * Shown only where the server says a refund was declined (`refund.declinedAt`),
 * which is also where `isRefunded` stops calling the row refunded: the purchase
 * may already be undone, so the money can be sent back again with «Вернуть».
 */
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Loader2, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'

import { api } from '@/lib/api'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { getErrorMessage } from '@/lib/http-errors'
import { activeLocale } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { useHasPermission } from '@/features/rbac'
import type { TransactionRow } from './payment-records'

/** What `POST …/refund-recheck` answers (`PlategaRefundRecheckResultInterface`). */
interface RefundRecheckResult {
  readonly outcome: 'CONFIRMED' | 'WAITING' | 'DECLINED' | 'UNREACHABLE' | 'NOT_WATCHED'
  readonly refundId: string | null
  readonly providerStatus: string | null
  readonly checkedAt: string | null
  readonly declinedAt: string | null
}

/**
 * The declined-refund card: what the provider answered, when it was asked last,
 * and the manual re-ask. Renders nothing for a payment no refund was declined
 * for, so the caller drops it in beside the refund journal unconditionally.
 */
export function RefundDeclinedCard({ transaction }: { readonly transaction: TransactionRow }) {
  const { t } = useTranslation()
  const refund = transaction.refund
  if (refund === null || refund === undefined || refund.declinedAt === null || refund.declinedAt === undefined) {
    return null
  }
  return (
    <>
      <Separator />
      <section
        aria-labelledby="payment-details-refund-declined"
        data-refund-declined=""
        className="space-y-2 rounded-md border border-warning/50 bg-warning/10 p-3 text-xs"
      >
        <h3 id="payment-details-refund-declined" className="font-medium">
          {t('paymentsPage.refund.watch.declinedTitle')}
        </h3>
        <p className="text-muted-foreground">{t('paymentsPage.refund.watch.declinedExplain')}</p>
        <dl className="grid grid-cols-[minmax(0,10rem)_1fr] gap-x-3 gap-y-1 text-muted-foreground">
          <dt>{t('paymentsPage.refund.watch.declinedAt')}</dt>
          <dd>{formatInstant(refund.declinedAt)}</dd>
          {refund.declinedRefundId ? (
            <>
              <dt>{t('paymentsPage.refund.journalRefundId')}</dt>
              <dd className="break-all font-mono">{refund.declinedRefundId}</dd>
            </>
          ) : null}
          {refund.providerStatus ? (
            <>
              <dt>{t('paymentsPage.refund.watch.providerStatus')}</dt>
              <dd className="break-all font-mono">{refund.providerStatus}</dd>
            </>
          ) : null}
          {refund.checkedAt ? (
            <>
              <dt>{t('paymentsPage.refund.watch.checkedAt')}</dt>
              <dd>{formatInstant(refund.checkedAt)}</dd>
            </>
          ) : null}
        </dl>
        <RefundRecheckButton transactionId={transaction.id} />
      </section>
    </>
  )
}

/**
 * «Перепросить у провайдера»: asks Platega about the payment now, as the watch
 * does twice an hour. `payments:edit` — asking moves no money; whatever the
 * answer says then runs the path the scheduled pass would have run anyway.
 * Without that permission the card still says what happened and who may ask.
 */
function RefundRecheckButton({ transactionId }: { readonly transactionId: string }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const canRecheck = useHasPermission('payments', 'edit')
  const recheck = useMutation({
    mutationFn: async () =>
      (await api.post(`/admin/payments/transactions/${encodeURIComponent(transactionId)}/refund-recheck`))
        .data as RefundRecheckResult,
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: adminQueryKeys.payments.all })
      void queryClient.invalidateQueries({ queryKey: ['admin', 'users'] })
      toast.success(t(`paymentsPage.refund.watch.outcome.${result.outcome}`))
    },
    onError: (error) => toast.error(getErrorMessage(error, t('paymentsPage.refund.watch.failed'))),
  })
  if (!canRecheck) {
    return <p className="text-muted-foreground">{t('paymentsPage.refund.watch.needEdit')}</p>
  }
  return (
    <div className="flex flex-wrap items-center gap-2 pt-1">
      <Button size="sm" variant="outline" disabled={recheck.isPending} onClick={() => recheck.mutate()}>
        {recheck.isPending ? (
          <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden="true" />
        ) : (
          <RefreshCw className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
        )}
        {t('paymentsPage.refund.watch.recheck')}
      </Button>
      <p className="text-muted-foreground">{t('paymentsPage.refund.watch.recheckHint')}</p>
    </div>
  )
}

function formatInstant(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString(activeLocale())
}
