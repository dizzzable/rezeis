/**
 * «Вернуть» — the operator-issued refund of one payment.
 * ──────────────────────────────────────────────────────
 * `POST admin/payments/transactions/:id/refund` (`payments:refund`), which
 * sends real money back through ЮKassa, Platega or Cashera. It lived inside
 * `features/users/user-detail-panel.tsx` only, so the payment's own details
 * offered «Отметить возврат» (a refund somebody else made) and not the refund
 * the panel issues itself — although the details sheet already fetches
 * `refund-eligibility` and the dialog says the same thing on any page.
 *
 * Eligibility is resolved by the backend (gateway support, fulfilment state,
 * remaining refundable balance) and only fetched once the operator actually
 * holds `payments:refund` — so the common case costs no extra request. The
 * money-side reversal is NOT done here: the provider's `refund.succeeded`
 * webhook drives it, which is why the dialog says the refund was *requested*.
 *
 * One component on two pages, as `provider-refund.tsx` is: the payment's
 * details («Платежи») and the user card's «Операции» tab. Each page loads its
 * own i18n bundle, so the words live in both — `paymentsPage.refund` and
 * `userDetailPanel.refund` — and a test holds the two the same.
 */
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Undo2 } from 'lucide-react'

import { api } from '@/lib/api'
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
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { useHasPermission } from '@/features/rbac'

/** Where the dialog's words are, by the page it is on. */
export type RefundTexts = 'paymentsPage.refund' | 'userDetailPanel.refund'

/** What `GET …/refund-eligibility` answers (`RefundEligibilityInterface`). */
interface RefundEligibility {
  readonly refundable: boolean
  readonly reason: string | null
  readonly refundableAmount: string
  readonly currency: string
  readonly refundedAmount: string
  readonly partialSupported?: boolean
  readonly providerFee?: { readonly amount: string; readonly currency: string } | null
}

export function RefundPaymentAction({
  transactionId,
  amount,
  currency,
  texts = 'userDetailPanel.refund',
  size = 'inline',
}: {
  readonly transactionId: string
  readonly amount: string
  readonly currency: string
  readonly texts?: RefundTexts
  /** `inline` beside «Отметить возврат» in the user card; `section` in the payment's details. */
  readonly size?: 'inline' | 'section'
}) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const canRefund = useHasPermission('payments', 'refund')
  const [open, setOpen] = useState(false)
  const [customAmount, setCustomAmount] = useState('')
  // «Отменить покупку» beside a partial sum: the operator's call per refund
  // (the owner, 08.11.2026). Ticked by default; a full refund always cancels.
  const [cancelPurchase, setCancelPurchase] = useState(true)

  const eligibility = useQuery<RefundEligibility>({
    queryKey: ['admin', 'payments', 'transactions', transactionId, 'refund-eligibility'],
    queryFn: async () => {
      const { data } = await api.get(`/admin/payments/transactions/${transactionId}/refund-eligibility`)
      return data as RefundEligibility
    },
    enabled: canRefund && open,
    staleTime: 0,
  })

  const refundMutation = useMutation({
    mutationFn: async (payload: { amount?: string; cancelPurchase?: boolean }) =>
      api.post(`/admin/payments/transactions/${transactionId}/refund`, payload),
    onSuccess: (response) => {
      setOpen(false)
      setCustomAmount('')
      setCancelPurchase(true)
      queryClient.invalidateQueries({ queryKey: ['admin', 'users'] })
      queryClient.invalidateQueries({ queryKey: ['admin', 'payments'] })
      const manual =
        (response?.data as { manualControlRequired?: boolean } | undefined)?.manualControlRequired === true
      toast.success(t(manual ? `${texts}.manualControl` : `${texts}.requested`))
    },
    onError: (err) => toast.error(getErrorMessage(err, t(`${texts}.failed`))),
  })

  if (!canRefund) return null

  const blockedReason = eligibility.data && !eligibility.data.refundable ? eligibility.data.reason : null
  // No `?? amount` fallback: if eligibility could not be read we must not
  // present the full payment as refundable — a role holding `payments:refund`
  // without `payments:view` gets a 403 here, and showing an armed form on a
  // guessed amount is exactly how an unintended refund happens.
  const maxAmount = eligibility.data?.refundableAmount ?? null
  const blocked = blockedReason !== null || eligibility.isError || maxAmount === null
  const partialSupported = eligibility.data?.partialSupported !== false
  const providerFee = eligibility.data?.providerFee ?? null
  // A sum typed below what is left is a partial refund; empty is the whole.
  const typedAmount = customAmount.trim()
  const isPartial =
    partialSupported &&
    typedAmount.length > 0 &&
    maxAmount !== null &&
    Number(typedAmount) < Number(maxAmount)

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        // Reset on every close: a leftover partial amount from a cancelled
        // attempt must not be submitted on the next open, where the labels
        // describe a full refund.
        if (!next) {
          setCustomAmount('')
          setCancelPurchase(true)
        }
      }}
    >
      <AlertDialogTrigger asChild>
        {size === 'inline' ? (
          <Button variant="ghost" size="sm" className="h-7 px-2 text-xs text-muted-foreground hover:text-destructive">
            <Undo2 className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
            {t(`${texts}.action`)}
          </Button>
        ) : (
          <Button size="sm" variant="outline">
            <Undo2 className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
            {t(`${texts}.action`)}
          </Button>
        )}
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t(`${texts}.title`)}</AlertDialogTitle>
          <AlertDialogDescription>
            {t(`${texts}.description`, { amount, currency })}
          </AlertDialogDescription>
        </AlertDialogHeader>

        {eligibility.isLoading ? (
          <p className="text-sm text-muted-foreground">{t(`${texts}.checking`)}</p>
        ) : eligibility.isError ? (
          <p className="text-sm text-destructive">
            {getErrorMessage(eligibility.error, t(`${texts}.checkFailed`))}
          </p>
        ) : blockedReason ? (
          <p className="text-sm text-destructive">
            {t(`${texts}.reasons.${blockedReason}`, {
              defaultValue: t(`${texts}.reasons.default`),
            })}
          </p>
        ) : (
          <div className="space-y-2">
            <label className="text-xs text-muted-foreground" htmlFor={`refund-amount-${transactionId}`}>
              {t(`${texts}.amountLabel`, { max: maxAmount ?? amount, currency })}
            </label>
            <Input
              id={`refund-amount-${transactionId}`}
              inputMode="decimal"
              placeholder={maxAmount ?? amount}
              value={partialSupported ? customAmount : ''}
              disabled={!partialSupported}
              onChange={(e) => setCustomAmount(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              {t(partialSupported ? `${texts}.partialHint` : `${texts}.partialUnsupported`)}
            </p>
            {providerFee && (
              <p className="text-xs text-muted-foreground" data-refund-provider-fee="">
                {t(`${texts}.providerFee`, { amount: providerFee.amount, currency: providerFee.currency })}
              </p>
            )}
            {isPartial ? (
              <label className="flex items-start gap-2 text-sm" htmlFor={`refund-cancel-${transactionId}`}>
                <Checkbox
                  id={`refund-cancel-${transactionId}`}
                  checked={cancelPurchase}
                  onCheckedChange={(checked) => setCancelPurchase(checked === true)}
                />
                <span>
                  {t(`${texts}.cancelPurchaseLabel`)}
                  <span className="block text-xs text-muted-foreground">{t(`${texts}.cancelPurchaseHint`)}</span>
                </span>
              </label>
            ) : (
              <p className="text-xs text-muted-foreground">{t(`${texts}.wholeCancelsPurchase`)}</p>
            )}
          </div>
        )}

        <AlertDialogFooter>
          <AlertDialogCancel>{t('common.cancel', { defaultValue: 'Отмена' })}</AlertDialogCancel>
          <AlertDialogAction
            disabled={refundMutation.isPending || eligibility.isLoading || eligibility.isFetching || blocked}
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            onClick={(e) => {
              // Keep the dialog open until the request settles, so a provider
              // error is shown in place instead of vanishing with the dialog.
              e.preventDefault()
              refundMutation.mutate(
                partialSupported && typedAmount.length > 0
                  ? { amount: typedAmount, ...(isPartial ? { cancelPurchase } : {}) }
                  : {},
              )
            }}
          >
            {refundMutation.isPending ? t(`${texts}.submitting`) : t(`${texts}.confirm`)}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
