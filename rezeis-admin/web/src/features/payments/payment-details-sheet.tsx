/**
 * One payment, everything an operator is asked about it.
 * ───────────────────────────────────────────────────────
 * Opened from a row of the Payments list, from a webhook event, from Cmd+K and
 * from the user card — all of them through the `?payment=` key of the address
 * bar, so every one of those is also a link that can be pasted.
 *
 * ── Three ids, and which is which ─────────────────────────────────────────
 *
 * `paymentId` is OURS: the reference sent to the gateway as the order number.
 * `gatewayId` is the PAYMENT SYSTEM'S own id — the one its support asks for,
 * and until this sheet the one id the panel received and showed nowhere.
 * `id` is the database row. Each is shown in full, labelled, and copyable.
 *
 * ── Finding the payment a link names ───────────────────────────────────────
 *
 * A reference is looked up through the list endpoint's `q`, which matches all
 * three ids exactly. Our `paymentId` and the row `id` are unique; a gateway id
 * is unique only within its gateway, so two payment systems can in principle
 * hand out the same one. That case is said out loud and handed to the list,
 * rather than resolved by picking whichever row came back first.
 */
import type { ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { Loader2, Receipt, RefreshCw, User } from 'lucide-react'
import { toast } from 'sonner'

import { api } from '@/lib/api'
import { expectArray } from '@/lib/api-utils'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { getErrorMessage } from '@/lib/http-errors'
import { activeLocale } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { CopyableId } from '@/components/ui/copyable-id'
import { Separator } from '@/components/ui/separator'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { useHasPermission } from '@/features/rbac'
import { PermissionRequiredNotice } from './permission-required-notice'
import { paymentsRoutePermissions, useRouteAccess } from './payments-route-permissions'
import { InvoiceHistory, InvoiceInfo } from './invoice-operations'
import { CancelInvoiceAction, IssueCheckoutAction } from './payment-actions'
import { ProviderRefundSection } from './provider-refund'
import { RefundPaymentAction } from './refund-payment'
import { RefundDeclinedCard } from './refund-watch'
import { WebhookReplayControl } from './webhook-replay-control'
import { DelayGrantBadge } from './delay-grant'
import { WithheldBadge, WithheldConversionSection } from './withheld-conversion'
import { clientPaymentsHref, subscriptionPaymentsHref } from './payments-filters'
import {
  describeDelivery,
  gatewayLabel,
  formatPaymentAmount,
  importSourceName,
  isRefunded,
  manualReviewReasonKey,
  mergeEvents,
  readTransactionsList,
  resolvePayment,
  statusVariant,
  type PaymentResolution,
  type TransactionRow,
  type TransactionsList,
  type WebhookEventRow,
} from './payment-records'

const LOOKUP_LIMIT = '10'

export interface PaymentDetailsSheetProps {
  /** The payment to show — a paymentId, gatewayId or record id — or `null` for closed. */
  readonly reference: string | null
  /** The row, when the list on screen already holds it; saves a round trip. */
  readonly seed?: TransactionRow
  readonly onClose: () => void
  /** Narrows the list to every payment carrying `reference` (the ambiguous case). */
  readonly onShowMatches: (reference: string) => void
}

export function PaymentDetailsSheet({ reference, seed, onClose, onShowMatches }: PaymentDetailsSheetProps) {
  const { t } = useTranslation()
  const open = reference !== null
  const lookupParams = new URLSearchParams({ q: reference ?? '', limit: LOOKUP_LIMIT }).toString()

  const lookup = useQuery<TransactionsList>({
    queryKey: adminQueryKeys.payments.transactions.list(lookupParams),
    queryFn: async ({ signal }) =>
      readTransactionsList((await api.get(`/admin/payments/transactions?${lookupParams}`, { signal })).data),
    enabled: open && seed === undefined,
  })

  const resolution: PaymentResolution | undefined =
    reference === null
      ? undefined
      : seed !== undefined
        ? { kind: 'found', transaction: seed }
        : lookup.data !== undefined
          ? resolvePayment(lookup.data.items, reference)
          : undefined
  const transaction = resolution?.kind === 'found' ? resolution.transaction : undefined

  return (
    <Sheet open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-lg md:max-w-xl">
        <SheetHeader className="border-b px-6 py-4 text-left">
          <SheetTitle className="flex flex-wrap items-center gap-2 pr-6">
            {t('paymentsPage.details.title')}
            {transaction !== undefined && (
              <Badge variant={statusVariant(transaction.status)}>
                {String(t(`paymentsPage.statuses.${transaction.status}`, transaction.status))}
              </Badge>
            )}
            {transaction?.conversionWithheld ? <WithheldBadge mark={transaction.conversionWithheld} /> : null}
            {transaction?.delayGrant ? <DelayGrantBadge grant={transaction.delayGrant} /> : null}
            {transaction !== undefined && isRefunded(transaction) ? (
              <Badge variant="secondary">{t('paymentsPage.refund.badge')}</Badge>
            ) : null}
            {transaction?.refund?.declinedAt ? (
              <Badge variant="warning" title={t('paymentsPage.refund.watch.badgeHint')}>
                {t('paymentsPage.refund.watch.badge')}
              </Badge>
            ) : null}
            {transaction?.manualReview ? (
              <Badge variant="warning">{t('paymentsPage.manualReview.badge')}</Badge>
            ) : null}
          </SheetTitle>
          <SheetDescription className="break-all font-mono text-xs">
            {transaction !== undefined ? formatAmount(transaction) : (reference ?? '')}
          </SheetDescription>
        </SheetHeader>

        <div className="flex-1 overflow-y-auto px-6 py-4">
          {reference === null ? null : transaction !== undefined ? (
            <PaymentDetailsBody transaction={transaction} />
          ) : lookup.isError ? (
            <div role="alert" className="space-y-1 text-sm">
              <p className="font-medium">{t('paymentsPage.details.loadFailed')}</p>
              <p className="break-words text-muted-foreground">
                {getErrorMessage(lookup.error, t('paymentsPage.details.loadFailed'))}
              </p>
            </div>
          ) : resolution === undefined ? (
            <div className="space-y-3" aria-busy="true" aria-label={t('paymentsPage.details.loading')}>
              <Skeleton className="h-6 w-2/3" />
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-24 w-full" />
            </div>
          ) : resolution.kind === 'ambiguous' ? (
            <div className="space-y-3 text-sm">
              <p className="font-medium">{t('paymentsPage.details.ambiguous', { count: resolution.count })}</p>
              <p className="text-muted-foreground">{t('paymentsPage.details.ambiguousHint')}</p>
              <Button size="sm" variant="outline" onClick={() => onShowMatches(reference)}>
                {t('paymentsPage.details.showMatches')}
              </Button>
            </div>
          ) : (
            <div className="space-y-2 text-sm">
              <p className="font-medium">{t('paymentsPage.details.notFound')}</p>
              <p className="text-muted-foreground">{t('paymentsPage.details.notFoundHint')}</p>
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}

function PaymentDetailsBody({ transaction }: { readonly transaction: TransactionRow }) {
  const { t } = useTranslation()
  const canOpenClient = useHasPermission('users', 'view')
  const plan = readPlanSnapshot(transaction.planSnapshot)
  const lineItems = transaction.lineItemSubscriptionIds ?? []
  const clientName =
    [transaction.userName, transaction.userUsername ? `@${transaction.userUsername}` : null]
      .filter((part): part is string => typeof part === 'string' && part.length > 0)
      .join(' · ') || t('paymentsPage.details.clientUnnamed')

  return (
    <div className="space-y-5 text-sm">
      {transaction.conversionWithheld ? (
        <WithheldConversionSection transaction={transaction} mark={transaction.conversionWithheld} />
      ) : null}
      {/* A payment waiting for an operator: without this the row looks like an
          ordinary pending one and nobody knows why it never expires. */}
      {transaction.manualReview ? <ManualReviewSection review={transaction.manualReview} /> : null}
      {/* A payment still waiting for money: the provider can be asked now
          instead of waiting for the five-minute sweep. */}
      <InvoiceInfo row={transaction} />
      {transaction.status === 'PENDING' && !transaction.manualReview &&
        ['YOOKASSA', 'ANTILOPAY', 'CASHERA', 'PLATEGA'].includes(transaction.gatewayType) &&
        (transaction.gatewayType !== 'YOOKASSA' || !!transaction.gatewayId) ? <RecheckButton transactionId={transaction.id} /> : null}
      {/* The two things support gets asked for on an unpaid payment: clear the
          invoice the customer walked away from, or send them a new link. Each
          component decides whether the server would allow it (see its header). */}
      <div className="flex flex-wrap gap-2">
        <CancelInvoiceAction transaction={transaction} />
        <IssueCheckoutAction transaction={transaction} />
      </div>
      <section aria-labelledby="payment-details-ids" className="space-y-3">
        <h3 id="payment-details-ids" className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t('paymentsPage.details.idsTitle')}
        </h3>
        <IdLine
          label={t('paymentsPage.details.paymentId')}
          hint={t('paymentsPage.details.paymentIdHint')}
          value={transaction.paymentId}
        />
        <IdLine
          label={t('paymentsPage.details.gatewayId')}
          hint={t('paymentsPage.details.gatewayIdHint')}
          value={transaction.gatewayId}
          empty={t('paymentsPage.details.gatewayIdMissing')}
        />
        <IdLine
          label={t('paymentsPage.details.recordId')}
          hint={t('paymentsPage.details.recordIdHint')}
          value={transaction.id}
        />
      </section>

      <Separator />

      <section aria-labelledby="payment-details-summary" className="space-y-2">
        <h3 id="payment-details-summary" className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t('paymentsPage.details.summaryTitle')}
        </h3>
        <dl className="grid grid-cols-[minmax(0,10rem)_1fr] gap-x-3 gap-y-1.5">
          <Fact term={t('paymentsPage.details.amount')}>{formatAmount(transaction)}</Fact>
          <Fact term={t('paymentsPage.details.gateway')}>{gatewayLabel(transaction.gatewayType, t)}</Fact>
          <Fact term={t('paymentsPage.details.purchaseType')}>
            {t(`paymentsPage.purchaseTypes.${transaction.purchaseType}`, { defaultValue: transaction.purchaseType })}
          </Fact>
          {transaction.channel ? (
            <Fact term={t('paymentsPage.details.channel')}>
              {t(`paymentsPage.details.channels.${transaction.channel}`, { defaultValue: transaction.channel })}
            </Fact>
          ) : null}
          <Fact term={t('paymentsPage.details.createdAt')}>{formatInstant(transaction.createdAt)}</Fact>
          {transaction.updatedAt ? (
            <Fact term={t('paymentsPage.details.updatedAt')}>{formatInstant(transaction.updatedAt)}</Fact>
          ) : null}
          <Fact term={t('paymentsPage.details.fulfilledAt')}>
            <DeliveryText transaction={transaction} />
          </Fact>
        </dl>
      </section>

      {/* «Вернуть» — the refund the panel issues itself. The dialog decides
          whether this gateway and payment allow it; the section simply offers
          it where the operator holds `payments:refund` and no refund took the
          money back yet. */}
      {!isRefunded(transaction) ? <RefundSection transaction={transaction} /> : null}

      {/* «Отметить возврат» for a refund made at the provider; renders its own separator, or nothing. */}
      <ProviderRefundSection transaction={transaction} />

      {/* The refunds the panel knows of, once money went back. */}
      {transaction.refund ? <RefundJournal transaction={transaction} /> : null}

      {/* A refund the provider declined — or, at Platega, one the watch found
          had never gone through: the purchase may already be undone, so the
          operator is told, with the provider's last word and a re-ask. */}
      <RefundDeclinedCard transaction={transaction} />

      <Separator />

      <section aria-labelledby="payment-details-plan" className="space-y-2">
        <h3 id="payment-details-plan" className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t('paymentsPage.details.planTitle')}
        </h3>
        {plan === null ? (
          <p className="text-muted-foreground">{t('paymentsPage.details.planEmpty')}</p>
        ) : (
          <>
            <dl className="grid grid-cols-[minmax(0,10rem)_1fr] gap-x-3 gap-y-1.5">
              <Fact term={t('paymentsPage.details.planName')}>{plan.name ?? '—'}</Fact>
              {plan.days !== null ? (
                <Fact term={t('paymentsPage.details.planTerm')}>
                  {t('paymentsPage.details.planDays', { count: plan.days })}
                </Fact>
              ) : null}
            </dl>
            <details className="rounded-md border px-3 py-2">
              <summary className="cursor-pointer text-xs text-muted-foreground">
                {t('paymentsPage.details.planRaw')}
              </summary>
              <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px]">
                {JSON.stringify(transaction.planSnapshot, null, 2)}
              </pre>
            </details>
          </>
        )}
      </section>

      <Separator />

      <section aria-labelledby="payment-details-client" className="space-y-2">
        <h3 id="payment-details-client" className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t('paymentsPage.details.clientTitle')}
        </h3>
        <p className="font-medium">{clientName}</p>
        <dl className="grid grid-cols-[minmax(0,10rem)_1fr] gap-x-3 gap-y-1.5">
          <Fact term={t('paymentsPage.details.clientId')}>
            <CopyableId value={transaction.userId} label={t('paymentsPage.details.clientId')} />
          </Fact>
          {transaction.userTelegramId ? (
            <Fact term={t('paymentsPage.details.clientTelegram')}>
              <CopyableId value={transaction.userTelegramId} label={t('paymentsPage.details.clientTelegram')} />
            </Fact>
          ) : null}
          {transaction.userEmail ? (
            <Fact term={t('paymentsPage.details.clientEmail')}>
              <span className="break-all">{transaction.userEmail}</span>
            </Fact>
          ) : null}
        </dl>
        <div className="flex flex-wrap gap-2 pt-1">
          {canOpenClient ? (
            <Button asChild size="sm" variant="outline">
              <Link to={`/users/${encodeURIComponent(transaction.userId)}`}>
                <User className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                {t('paymentsPage.details.openClient')}
              </Link>
            </Button>
          ) : null}
          <Button asChild size="sm" variant="outline">
            <Link to={clientPaymentsHref(transaction.userId)}>
              <Receipt className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
              {t('paymentsPage.details.clientPayments')}
            </Link>
          </Button>
        </div>
      </section>

      <Separator />

      <section aria-labelledby="payment-details-subscription" className="space-y-2">
        <h3
          id="payment-details-subscription"
          className="text-xs font-semibold uppercase tracking-wide text-muted-foreground"
        >
          {t('paymentsPage.details.subscriptionTitle')}
        </h3>
        {transaction.subscriptionId ? (
          <SubscriptionLine subscriptionId={transaction.subscriptionId} />
        ) : lineItems.length > 0 ? (
          <>
            <p className="text-muted-foreground">
              {t('paymentsPage.details.combinedRenewal', { count: lineItems.length })}
            </p>
            {lineItems.map((subscriptionId) => (
              <SubscriptionLine key={subscriptionId} subscriptionId={subscriptionId} />
            ))}
          </>
        ) : (
          <p className="text-muted-foreground">{t('paymentsPage.details.subscriptionNone')}</p>
        )}
        {canOpenClient && (transaction.subscriptionId || lineItems.length > 0) ? (
          <p className="text-xs text-muted-foreground">{t('paymentsPage.details.subscriptionInCard')}</p>
        ) : null}
      </section>

      <Separator />

      <InvoiceHistory key={transaction.id} id={transaction.id} />
      <PaymentWebhookEvents transaction={transaction} />
    </div>
  )
}

function IdLine({
  label,
  hint,
  value,
  empty,
}: {
  readonly label: string
  readonly hint: string
  readonly value: string | null | undefined
  readonly empty?: string
}) {
  return (
    <div className="space-y-0.5">
      <p className="text-xs font-medium">{label}</p>
      <CopyableId value={value} label={label} empty={empty} className="text-xs" />
      <p className="text-[11px] text-muted-foreground">{hint}</p>
    </div>
  )
}

function Fact({ term, children }: { readonly term: string; readonly children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{term}</dt>
      <dd className="min-w-0">{children}</dd>
    </>
  )
}

function SubscriptionLine({ subscriptionId }: { readonly subscriptionId: string }) {
  const { t } = useTranslation()
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <CopyableId value={subscriptionId} label={t('paymentsPage.details.subscriptionId')} className="text-xs" />
      <Button asChild size="sm" variant="ghost" className="h-7 px-2 text-xs">
        <Link to={subscriptionPaymentsHref(subscriptionId)}>
          <Receipt className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
          {t('paymentsPage.details.subscriptionPayments')}
        </Link>
      </Button>
    </div>
  )
}

/**
 * The webhooks this payment received.
 *
 * Asked for by BOTH references a notification can carry: nearly every gateway
 * names our `paymentId`, but a YooKassa refund notice names the gateway's own
 * payment id (`payment-webhook-normalizer.service.ts`, `isYookassaRefundEvent`).
 * A gateway id is unique only within its gateway, so what that second query
 * returns is kept only for this payment's gateway.
 *
 * Guarded by `payment_webhooks:view`, which the list route demands and
 * `payments:view` does not include: without it nothing is requested and the
 * refusal says so, the rule the Webhooks tab already follows.
 */
function PaymentWebhookEvents({ transaction }: { readonly transaction: TransactionRow }) {
  const { t } = useTranslation()
  const canList = useRouteAccess(paymentsRoutePermissions.webhookEvents)
  const gatewayId = transaction.gatewayId ?? null

  const events = useQuery<ReadonlyArray<WebhookEventRow>>({
    queryKey: [...adminQueryKeys.payments.webhooks.all, 'payment', transaction.paymentId, gatewayId],
    queryFn: async ({ signal }) => {
      const fetchFor = async (paymentReference: string): Promise<WebhookEventRow[]> => {
        const params = new URLSearchParams({ paymentId: paymentReference, limit: '50' })
        return expectArray<WebhookEventRow>(
          (await api.get(`/admin/payments/webhooks/events?${params.toString()}`, { signal })).data,
        )
      }
      const [byPaymentId, byGatewayId] = await Promise.all([
        fetchFor(transaction.paymentId),
        gatewayId !== null && gatewayId !== transaction.paymentId ? fetchFor(gatewayId) : Promise.resolve([]),
      ])
      return mergeEvents(
        byPaymentId,
        byGatewayId.filter((event) => event.gatewayType === transaction.gatewayType),
      )
    },
    enabled: canList,
  })

  const delivery = describeDelivery(transaction)
  const timeline = [
    { at: transaction.createdAt, text: t('paymentGateways.diagnostics.invoice', { defaultValue: 'Счёт создан' }) },
    ...(canList && !events.isError ? (events.data ?? []).flatMap(event => [
      { at: event.receivedAt, text: t('paymentGateways.diagnostics.callback', { defaultValue: 'Событие шлюза' }) },
      ...(event.processedAt && event.status === 'PROCESSED' ? [{ at: event.processedAt, text: t('paymentGateways.diagnostics.processed', { defaultValue: 'Обработано' }) }] : []),
    ]) : []),
    ...(delivery.kind === 'delivered' ? [{ at: delivery.at, text: t('paymentGateways.diagnostics.delivered', { defaultValue: 'Покупка выдана' }) }] : []),
  ].sort((a,b)=>Date.parse(a.at)-Date.parse(b.at))

  return (
    <>
    <section className="space-y-2" aria-labelledby="payment-journey">
      <h3 id="payment-journey" className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('paymentGateways.diagnostics.history', { defaultValue: 'Путь платежа' })}</h3>
      <ol className="max-h-52 space-y-2 overflow-auto border-l pl-3 text-xs">
        {timeline.map((item, index)=><li className="flex flex-wrap justify-between gap-1" key={index}>
          <span>{item.text}</span><time dateTime={item.at} className="text-muted-foreground">{formatInstant(item.at)}</time>
        </li>)}
      </ol>
      <p className="text-xs">{t('paymentGateways.diagnostics.current', { defaultValue: 'Текущий статус' })} · {t('paymentsPage.statuses.'+transaction.status,{defaultValue:transaction.status})}</p>
    </section>
    <section aria-labelledby="payment-details-webhooks" className="space-y-2">
      <h3 id="payment-details-webhooks" className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {t('paymentsPage.details.webhooksTitle')}
      </h3>
      {!canList ? (
        <PermissionRequiredNotice
          permission={paymentsRoutePermissions.webhookEvents}
          title={t('paymentsAccess.webhookEvents.title')}
          description={t('paymentsPage.details.webhooksRestricted')}
        />
      ) : events.isLoading ? (
        <Skeleton className="h-16 w-full" />
      ) : events.isError || events.data === undefined ? (
        <p className="text-muted-foreground">{t('paymentsPage.details.webhooksFailed')}</p>
      ) : events.data.length === 0 ? (
        <p className="text-muted-foreground">{t('paymentsPage.details.webhooksEmpty')}</p>
      ) : (
        <ul className="space-y-2">
          {events.data.map((event) => (
            <li key={event.id} className="space-y-1 rounded-md border p-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant={event.status === 'FAILED' ? 'destructive' : 'outline'}>
                    {t(`paymentsReconciliation.events.${event.status}`, { defaultValue: event.status })}
                  </Badge>
                  {event.eventStatus ? <span className="font-mono">{event.eventStatus}</span> : null}
                  {event.gatewayType !== transaction.gatewayType ? (
                    <span className="text-muted-foreground">{gatewayLabel(event.gatewayType, t)}</span>
                  ) : null}
                </div>
                <WebhookReplayControl event={event} />
              </div>
              <p className="text-muted-foreground">
                {t('paymentsPage.details.webhookReceived', { time: formatInstant(event.receivedAt) })}
                {event.processedAt
                  ? ` · ${t('paymentsPage.details.webhookProcessed', { time: formatInstant(event.processedAt) })}`
                  : ''}
              </p>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-muted-foreground">{t('paymentsPage.details.webhookProviderEvent')}</span>
                <CopyableId
                  value={event.providerEventId}
                  label={t('paymentsPage.details.webhookProviderEvent')}
                  maxLength={24}
                />
              </div>
              {event.lastError ? (
                <p className="break-words text-destructive">
                  {t('paymentsPage.details.webhookLastError', { message: event.lastError })}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
    </>
  )
}

function formatAmount(transaction: TransactionRow): string {
  const amount = formatPaymentAmount(transaction.amount, transaction.currency, activeLocale())
  return transaction.paymentAsset ? `${amount} (${transaction.paymentAsset})` : amount
}

/**
 * «Вернуть» on the payment's own page.
 *
 * Rendered only where the operator holds `payments:refund`; the button itself
 * refuses again for a payment the gateway cannot refund, and says why in the
 * dialog (the server's `refund-eligibility` answer).
 */
function RefundSection({ transaction }: { readonly transaction: TransactionRow }) {
  const { t } = useTranslation()
  const canRefund = useHasPermission('payments', 'refund')
  if (!canRefund) return null
  return (
    <>
      <Separator />
      <section aria-labelledby="payment-details-refund" className="space-y-2">
        <h3
          id="payment-details-refund"
          className="text-xs font-semibold uppercase tracking-wide text-muted-foreground"
        >
          {t('paymentsPage.refund.sectionTitle')}
        </h3>
        <p className="text-muted-foreground">
          {t('paymentsPage.refund.sectionHint', { gateway: gatewayLabel(transaction.gatewayType, t) })}
        </p>
        <RefundPaymentAction
          transactionId={transaction.id}
          amount={String(transaction.amount ?? '')}
          currency={transaction.currency}
          texts="paymentsPage.refund"
          size="section"
        />
      </section>
    </>
  )
}

/**
 * The refunds recorded against a payment: when the money went back, what the
 * panel records as given back, and each refund by the provider's own id.
 *
 * The list used to show nothing at all: a refunded payment and an abandoned
 * checkout were the same CANCELED badge, and the journal lived in
 * `gatewayData`, read by analytics only.
 */
function RefundJournal({ transaction }: { readonly transaction: TransactionRow }) {
  const { t } = useTranslation()
  const refund = transaction.refund
  if (refund === null || refund === undefined) return null
  return (
    <>
      <Separator />
      <section aria-labelledby="payment-details-refunds" className="space-y-2">
        <h3
          id="payment-details-refunds"
          className="text-xs font-semibold uppercase tracking-wide text-muted-foreground"
        >
          {t('paymentsPage.refund.journalTitle')}
        </h3>
        <dl className="grid grid-cols-[minmax(0,10rem)_1fr] gap-x-3 gap-y-1.5">
          <Fact term={t('paymentsPage.refund.journalAt')}>{formatInstant(refund.refundedAt)}</Fact>
          {refund.refundedTotal !== null ? (
            <Fact term={t('paymentsPage.refund.journalTotal')}>
              {formatPaymentAmount(refund.refundedTotal, transaction.currency, activeLocale())}
            </Fact>
          ) : null}
        </dl>
        {refund.refunds.length > 0 ? (
          <ul className="space-y-1 text-xs">
            {refund.refunds.map((entry) => (
              <li key={`${entry.refundId}:${entry.at}`} className="flex flex-wrap items-center gap-2">
                <CopyableId value={entry.refundId} label={t('paymentsPage.refund.journalRefundId')} maxLength={20} />
                <span className="tabular-nums">
                  {formatPaymentAmount(entry.amount, transaction.currency, activeLocale())}
                </span>
                {entry.at ? <span className="text-muted-foreground">{formatInstant(entry.at)}</span> : null}
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </>
  )
}

/**
 * Why the payment is on an operator's desk, in the operator's language: the
 * provider reported money that does not match the invoice, or it refused to
 * confirm a completion the notification claimed.
 */
function ManualReviewSection({ review }: { readonly review: NonNullable<TransactionRow['manualReview']> }) {
  const { t } = useTranslation()
  return (
    <>
      <Separator />
      <div
        role="status"
        data-manual-review=""
        className="space-y-1 rounded-md border border-warning/50 bg-warning/10 p-3 text-xs"
      >
        <p className="font-medium">{t(manualReviewReasonKey(review))}</p>
        <p className="text-muted-foreground">{t('paymentsPage.manualReview.explain')}</p>
        <dl className="grid grid-cols-[minmax(0,10rem)_1fr] gap-x-3 gap-y-1 text-muted-foreground">
          {review.amountMismatchAt ? (
            <Fact term={t('paymentsPage.manualReview.at')}>{formatInstant(review.amountMismatchAt)}</Fact>
          ) : null}
          {review.notifiedAmount ? (
            <Fact term={t('paymentsPage.manualReview.notifiedAmount')}>{review.notifiedAmount}</Fact>
          ) : null}
          {review.providerStatus ? (
            <Fact term={t('paymentsPage.manualReview.providerStatus')}>{review.providerStatus}</Fact>
          ) : null}
          {review.providerVerificationReason ? (
            <Fact term={t('paymentsPage.manualReview.verificationReason')}>
              {review.providerVerificationReason}
            </Fact>
          ) : null}
        </dl>
      </div>
    </>
  )
}

/** What `POST …/recheck` answers (`PaymentRecheckResultInterface`). */
interface RecheckResult {
  readonly outcome: 'COMPLETED' | 'CANCELED' | 'AWAITING_CHARGE' | 'STILL_PENDING' | 'UNVERIFIED'
  readonly status: string
  readonly providerStatus: string | null
}

/**
 * «Перепросить статус»: ask the provider now instead of waiting for the
 * five-minute sweep — the answer to "the customer says they paid and we still
 * show PENDING". Only the four gateways the sweep itself can ask are offered;
 * the server refuses the rest by name, and the refusal is shown as it is.
 */
function RecheckButton({ transactionId }: { readonly transactionId: string }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const canRecheck = useHasPermission('payments', 'edit')
  const recheck = useMutation({
    mutationFn: async () =>
      (await api.post(`/admin/payments/transactions/${encodeURIComponent(transactionId)}/recheck`))
        .data as RecheckResult,
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: adminQueryKeys.payments.all })
      void queryClient.invalidateQueries({ queryKey: ['admin', 'users'] })
      const message = t(`paymentsPage.recheck.outcome.${result.outcome}`)
      if (result.outcome === 'UNVERIFIED') toast.warning(message)
      else toast.success(message)
    },
    onError: (error) => {
      void queryClient.invalidateQueries({ queryKey: adminQueryKeys.payments.all })
      toast.error(getErrorMessage(error, t('paymentsPage.recheck.failed')))
    },
  })
  if (!canRecheck) return null
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border p-3">
      <Button size="sm" variant="outline" disabled={recheck.isPending} onClick={() => recheck.mutate()}>
        {recheck.isPending ? (
          <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden="true" />
        ) : (
          <RefreshCw className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
        )}
        {t('paymentsPage.recheck.action')}
      </Button>
      <p className="text-xs text-muted-foreground">{t('paymentsPage.recheck.hint')}</p>
    </div>
  )
}

function DeliveryText({ transaction }: { readonly transaction: TransactionRow }) {
  const { t } = useTranslation()
  const delivery = describeDelivery(transaction)
  switch (delivery.kind) {
    case 'delivered':
      return <>{formatInstant(delivery.at)}</>
    case 'withheld':
      return <span className="text-muted-foreground">{t('paymentsPage.details.delivery.withheld')}</span>
    case 'notDelivered':
      return <span className="text-muted-foreground">{t('paymentsPage.details.delivery.notDelivered')}</span>
    case 'noStampImported':
      return (
        <span className="text-muted-foreground">
          {t('paymentsPage.details.delivery.noStampImported', { source: importSourceName(delivery.source) })}
        </span>
      )
    case 'awaitingPayment':
      return <span className="text-muted-foreground">{t('paymentsPage.details.delivery.awaitingPayment')}</span>
    case 'noStamp':
      return <span className="text-muted-foreground">{t('paymentsPage.details.delivery.noStamp')}</span>
  }
}

function formatInstant(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString(activeLocale())
}

interface PlanFacts {
  readonly name: string | null
  readonly days: number | null
}

/**
 * The two facts worth a line of their own from a plan snapshot. The snapshot
 * is whatever the checkout that wrote it recorded — a plan purchase, an add-on
 * receipt — so it is read defensively and shown in full underneath.
 */
function readPlanSnapshot(snapshot: unknown): PlanFacts | null {
  if (typeof snapshot !== 'object' || snapshot === null || Array.isArray(snapshot)) return null
  const record = snapshot as Record<string, unknown>
  if (Object.keys(record).length === 0) return null
  const name = [record['name'], record['receiptName']].find(
    (value): value is string => typeof value === 'string' && value.length > 0,
  )
  const days = [record['selectedDurationDays'], record['durationDays']].find(
    (value): value is number => typeof value === 'number' && Number.isFinite(value),
  )
  return { name: name ?? null, days: days ?? null }
}
