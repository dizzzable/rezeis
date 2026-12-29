import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { History, ShieldAlert } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { expectArray } from '@/lib/api-utils'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { activeLocale } from '@/lib/utils'
import { useHasPermission } from '@/features/rbac'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { importedFrom, type TransactionRow } from './payment-records'

type Entry = { operation: string; result: string; at: string }
const date = (time: string) => new Date(time).toLocaleString(activeLocale())
function useInvoiceWords() {
  const { t, i18n } = useTranslation()
  return (key: string, ru: string, en: string) =>
    t('paymentsPage.invoice.' + key, { defaultValue: i18n.language.startsWith('ru') ? ru : en })
}

export function InvoiceBadge({ row }: { row: TransactionRow }) {
  const word = useInvoiceWords()
  if (row.invoice?.latePaidAt) return <Badge variant="warning">{word('late', 'Поздняя оплата', 'Late payment')}</Badge>
  if (row.status !== 'PENDING' || row.manualReview) return null
  if (row.invoice?.authorizationHeld) return <Badge variant="warning">{word('held', 'Средства зарезервированы', 'Funds on hold')}</Badge>
  if (row.invoice?.unverified) return <Badge variant="warning">{word('unverified', 'Нет подтверждения', 'Unverified')}</Badge>
  return null
}

export function InvoiceInfo({ row }: { row: TransactionRow }) {
  const word = useInvoiceWords()
  const state = row.invoice
  if (state?.latePaidAt) return (
    <div role="status" className="flex items-start gap-2 rounded-md border p-3">
      <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <p>{word('paidAfter', 'Оплата подтверждена после закрытия счёта. Проверьте выдачу услуги и другие счета клиента.',
        'Paid after closure. Check delivery and any other invoices for this customer.')} · {date(state.latePaidAt)}</p>
    </div>
  )
  if (!state || row.status !== 'PENDING' || row.manualReview) return null
  const onHold = state.authorizationHeld && row.gatewayType === 'YOOKASSA' && !importedFrom(row.planSnapshot)
  return (
    <div className="space-y-2 text-xs text-muted-foreground">
      <p>{word('scheduled', 'Проверка по таймауту доступна с', 'Eligible for the expiry check from')} {date(state.recheckAt)}</p>
      {state.checkedAt && <p>{word('checked', 'Последняя сверка', 'Last checked')} · {date(state.checkedAt)}</p>}
      {state.unverified && <p>{word('noReply', 'Статус не подтверждён. Счёт остаётся открытым до сверки.',
        'Status not confirmed. The invoice stays open pending verification.')}</p>}
      {row.gatewayType === 'YOOKASSA' && row.gatewayId && !onHold &&
        <p>{word('open', 'У ЮKassa можно отменить только резерв до списания. Если клиент ещё может оплатить счёт, дождитесь ответа шлюза.',
          'Only a pre-capture hold can be cancelled at YooKassa. Wait for the provider while the link can still be paid.')}</p>}
      {onHold && <ReleaseAuthorization row={row} />}
    </div>
  )
}

function ReleaseAuthorization({ row }: { row: TransactionRow }) {
  const word = useInvoiceWords()
  const permitted = useHasPermission('payments', 'refund')
  const cache = useQueryClient()
  const [open, setOpen] = useState(false)
  const release = useMutation({
    mutationFn: () => api.post('/admin/payments/transactions/' + encodeURIComponent(row.id) + '/release-authorization'),
    retry: false,
    onSuccess: () => toast.success(word('released', 'ЮKassa подтвердила отмену', 'YooKassa confirmed cancellation')),
    onError: () => toast.error(word('uncertain', 'Сверьте статус в ЮKassa перед повтором', 'Check the YooKassa status before retrying')),
    onSettled: async () => {
      setOpen(false)
      await cache.invalidateQueries({ queryKey: adminQueryKeys.payments.all })
    },
  })
  const title = word('release', 'Отменить резерв в ЮKassa', 'Release hold at YooKassa')
  return (
    <div className="space-y-2">
      <p>{word('authorization', 'Банк зарезервировал сумму. Списание ещё не подтверждено.',
        'The bank has reserved the amount. Capture is still pending.')}</p>
      {permitted && <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogTrigger asChild>
          <Button size="sm" variant="outline" disabled={release.isPending}>{title}</Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{title}</AlertDialogTitle>
            <AlertDialogDescription className="break-words">
              {row.paymentId} · {row.amount} {row.currency}. {word('confirm',
                'После подтверждения оплаты по этому счёту не будет. Срок снятия резерва зависит от банка.',
                'Once confirmed, this invoice cannot be paid. Release time depends on the bank.')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{word('keep', 'Оставить резерв', 'Keep hold')}</AlertDialogCancel>
            <AlertDialogAction disabled={release.isPending} onClick={() => release.mutate()}>{title}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>}
    </div>
  )
}

export function InvoiceHistory({ id }: { id: string }) {
  const [open, setOpen] = useState(false)
  const word = useInvoiceWords()
  const history = useQuery({
    queryKey: [...adminQueryKeys.payments.transactions.all, 'history', id],
    enabled: open,
    retry: false,
    queryFn: async ({ signal }) => expectArray<Entry>(
      (await api.get('/admin/payments/transactions/' + encodeURIComponent(id) + '/invoice-history', { signal })).data,
    ),
  })
  const labels: Record<string, string> = {
    recheck: word('poll', 'Сверка', 'Status check'),
    cancelDraft: word('cancelDraft', 'Отмена черновика', 'Cancel draft'),
    releaseHold: word('releaseHold', 'Отмена резерва', 'Release hold'),
    REQUESTED: word('requested', 'Запрошено', 'Requested'),
    CHECK_REQUIRED: word('checkRequired', 'Проверьте статус', 'Check status'),
    CANCELED: word('closed', 'Отменён', 'Cancelled'),
    COMPLETED: word('paid', 'Оплачен', 'Paid'),
    FAILED: word('failed', 'Отклонён', 'Failed'),
    AWAITING_CHARGE: word('charge', 'Ожидает списания', 'Awaiting charge'),
    UNVERIFIED: word('unverified', 'Нет подтверждения', 'Unverified'),
    PENDING: word('pending', 'В ожидании', 'Pending'),
    STILL_PENDING: word('pending', 'В ожидании', 'Pending'),
  }
  return (
    <details onToggle={event => setOpen(event.currentTarget.open)} className="rounded-md border p-3 text-xs">
      <summary className="cursor-pointer font-medium">
        <History className="mr-1 inline size-4" aria-hidden="true" />
        {word('history', 'Последние действия по счёту', 'Recent invoice actions')}
      </summary>
      {open && (history.isError ? <p role="alert">{word('error', 'История недоступна', 'History unavailable')}</p>
        : history.isPending ? <p>{word('loading','Загрузка…','Loading…')}</p>
          : !history.data.length ? <p>{word('empty', 'Действий оператора пока нет', 'No operator actions yet')}</p>
            : <ol className="mt-2 space-y-2">
              {history.data.map((entry,i) => <li key={i}>
                <time dateTime={entry.at} className="text-muted-foreground">{date(entry.at)}</time>
                {' · '}{labels[entry.operation]} · {labels[entry.result] ?? '—'}
              </li>)}
            </ol>)}
    </details>
  )
}
