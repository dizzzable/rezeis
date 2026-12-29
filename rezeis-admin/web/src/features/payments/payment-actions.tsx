/**
 * The two things an operator does to a payment that has not settled: cancel an
 * invoice nobody is going to pay, and issue a payable link for the customer
 * support is talking to.
 *
 * Both were missing from the panel while the cabinet had them for the buyer
 * (`POST :paymentId/abandon`, `POST internal/payments/checkout`), so support
 * answered «сделайте это в кабинете» — exactly what the cabinet's own copy
 * promises nobody has to be told.
 *
 * `CancelInvoiceAction` is offered only where the server would accept it: a
 * PENDING row with NO provider invoice yet, and not one on the manual-review
 * queue. A row the payment system already holds an invoice for cannot be
 * killed locally. The separate YooKassa authorization control is remote. Use
 * «Перепросить статус» for previously issued invoices.
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, ExternalLink, Loader2, ReceiptText, XCircle } from 'lucide-react'
import { toast } from 'sonner'

import { api } from '@/lib/api'
import { expectArray } from '@/lib/api-utils'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { getErrorMessage } from '@/lib/http-errors'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useHasPermission } from '@/features/rbac'

import { gatewayLabel, type TransactionRow } from './payment-records'

/** What `POST …/cancel` answers (`PaymentCancelResultInterface`). */
interface CancelResult {
  readonly canceled: boolean
  readonly status: string
}

/** What `POST …/checkout` answers (`InternalPaymentCheckoutInterface`). */
interface CheckoutResult {
  readonly paymentId: string
  readonly checkoutUrl: string | null
  readonly amount: string
  readonly currency: string
  readonly gatewayType: string
}

/** Whether the server would let an operator cancel THIS row (see the file's header). */
function canCancelInvoice(transaction: TransactionRow): boolean {
  return transaction.status === 'PENDING' && (transaction.gatewayId ?? null) === null && !transaction.manualReview
}

/** Whether a payable link can be issued from this row at all. */
function canIssueCheckout(transaction: TransactionRow): boolean {
  return (
    transaction.status !== 'COMPLETED' &&
    !transaction.invoice?.authorizationHeld &&
    !transaction.manualReview &&
    transaction.purchaseType !== 'ADDITIONAL'
  )
}

export function CancelInvoiceAction({ transaction }: { readonly transaction: TransactionRow }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const canEdit = useHasPermission('payments', 'edit')
  const [open, setOpen] = useState(false)
  const cancel = useMutation({
    mutationFn: async () =>
      (await api.post(`/admin/payments/transactions/${encodeURIComponent(transaction.id)}/cancel`))
        .data as CancelResult,
    onSuccess: async (result) => {
      setOpen(false)
      toast.success(
        result.canceled
          ? t('paymentsPage.cancelInvoice.done')
          : t('paymentsPage.cancelInvoice.alreadySettled', { status: result.status }),
      )
      await queryClient.invalidateQueries({ queryKey: adminQueryKeys.payments.transactions.all })
    },
    onError: (error) => {
      void queryClient.invalidateQueries({ queryKey: adminQueryKeys.payments.transactions.all })
      toast.error(getErrorMessage(error, t('paymentsPage.cancelInvoice.failed')))
    },
  })
  if (!canEdit || !canCancelInvoice(transaction)) return null

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger asChild>
        <Button size="sm" variant="outline">
          <XCircle className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
          {t('paymentsPage.cancelInvoice.action')}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('paymentsPage.cancelInvoice.confirmTitle')}</AlertDialogTitle>
          <AlertDialogDescription>
            {t('paymentsPage.cancelInvoice.confirmBody', { id: transaction.paymentId })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('paymentsPage.cancelInvoice.keep')}</AlertDialogCancel>
          <AlertDialogAction disabled={cancel.isPending} onClick={() => cancel.mutate()}>
            {cancel.isPending ? (
              <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : null}
            {t('paymentsPage.cancelInvoice.confirm')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** One row of `GET admin/payments/gateways`, as the picker reads it. */
interface GatewayOption {
  readonly type: string
  readonly isActive: boolean
  readonly isConfigured: boolean
}

export function IssueCheckoutAction({ transaction }: { readonly transaction: TransactionRow }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const canCreate = useHasPermission('payments', 'create')
  const canListGateways = useHasPermission('payment_gateways', 'view')
  const [open, setOpen] = useState(false)
  const [gatewayType, setGatewayType] = useState<string>('')
  const [result, setResult] = useState<CheckoutResult | null>(null)

  // The systems a link can be issued on. A role without `payment_gateways:view`
  // still gets the row's own gateway: the server defaults to it when the body
  // names none, and the picker is a convenience, not a requirement.
  const gateways = useQuery<ReadonlyArray<GatewayOption>>({
    queryKey: adminQueryKeys.payments.gateways.all,
    queryFn: async ({ signal }) =>
      expectArray<GatewayOption>((await api.get('/admin/payments/gateways', { signal })).data),
    enabled: open && canListGateways,
    staleTime: 60_000,
  })
  const options = (gateways.data ?? []).filter((gateway) => gateway.isActive && gateway.isConfigured)

  const checkout = useMutation({
    mutationFn: async () => {
      const body = gatewayType === '' ? {} : { gatewayType }
      return (
        await api.post(
          `/admin/payments/transactions/${encodeURIComponent(transaction.id)}/checkout`,
          body,
        )
      ).data as CheckoutResult
    },
    onSuccess: async (issued) => {
      setResult(issued)
      await queryClient.invalidateQueries({ queryKey: adminQueryKeys.payments.transactions.all })
    },
    onError: (error) => toast.error(getErrorMessage(error, t('paymentsPage.checkout.failed'))),
  })

  if (!canCreate || !canIssueCheckout(transaction)) return null

  const copyLink = async (): Promise<void> => {
    if (result?.checkoutUrl === null || result === null) return
    try {
      await navigator.clipboard.writeText(result.checkoutUrl)
      toast.success(t('paymentsPage.checkout.copied'))
    } catch {
      toast.error(t('paymentsPage.checkout.copyFailed'))
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) {
          setResult(null)
          setGatewayType('')
        }
      }}
    >
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <ReceiptText className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
        {t('paymentsPage.checkout.action')}
      </Button>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('paymentsPage.checkout.title')}</DialogTitle>
          <DialogDescription>{t('paymentsPage.checkout.description')}</DialogDescription>
        </DialogHeader>
        {result === null ? (
          <div className="space-y-3">
            <div className="space-y-1">
              <Label className="text-xs">{t('paymentsPage.checkout.gateway')}</Label>
              <Select
                value={gatewayType === '' ? '__source__' : gatewayType}
                onValueChange={(value) => setGatewayType(value === '__source__' ? '' : value)}
              >
                <SelectTrigger className="h-9" aria-label={t('paymentsPage.checkout.gateway')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__source__">
                    {t('paymentsPage.checkout.sameGateway', {
                      gateway: gatewayLabel(transaction.gatewayType, t),
                    })}
                  </SelectItem>
                  {options
                    .filter((gateway) => gateway.type !== transaction.gatewayType)
                    .map((gateway) => (
                      <SelectItem key={gateway.type} value={gateway.type}>
                        {gatewayLabel(gateway.type, t)}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
            <p className="text-xs text-muted-foreground">{t('paymentsPage.checkout.hint')}</p>
          </div>
        ) : (
          <div className="space-y-2">
            <Label className="text-xs">{t('paymentsPage.checkout.link')}</Label>
            <div className="flex items-center gap-2">
              <Input readOnly value={result.checkoutUrl ?? ''} className="h-9 font-mono text-xs" />
              <Button size="sm" variant="outline" className="h-9" onClick={() => void copyLink()}>
                <Copy className="mr-1 h-3 w-3" aria-hidden="true" />
                {t('paymentsPage.checkout.copy')}
              </Button>
              {result.checkoutUrl === null ? null : (
                <Button size="sm" variant="outline" className="h-9" asChild>
                  <a href={result.checkoutUrl} target="_blank" rel="noreferrer">
                    <ExternalLink className="mr-1 h-3 w-3" aria-hidden="true" />
                    {t('paymentsPage.checkout.open')}
                  </a>
                </Button>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {t('paymentsPage.checkout.paymentId', { id: result.paymentId })}
            </p>
          </div>
        )}
        <DialogFooter>
          {result === null ? (
            <Button disabled={checkout.isPending} onClick={() => checkout.mutate()}>
              {checkout.isPending ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : null}
              {t('paymentsPage.checkout.submit')}
            </Button>
          ) : (
            <Button variant="outline" onClick={() => setOpen(false)}>
              {t('paymentsPage.checkout.close')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
