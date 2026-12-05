/**
 * The Payments page's «Вебхуки» tab: what arrived, and what to do about it.
 * ─────────────────────────────────────────────────────────────────────────
 * The server has filtered and paged this list since it was written
 * (`ListPaymentWebhookEventsQueryDto`: gateway, status, payment, provider
 * event, period, `limit` up to 500, `offset` up to 2000). The tab asked for
 * `?limit=30` and drew the answer as-is — so a stuck event older than the last
 * thirty rows could not be seen, and therefore could not be replayed, although
 * the health card above counted it. The filters and the pager below fix that;
 * each row gained «Показать тело» (a reveal is written to the audit log)
 * beside «Повторить».
 *
 * It lives in its own file now: the tab had grown into a second screen inside
 * `payments-page.tsx`, and the page's own tests never rendered it.
 */
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { PanelRightOpen } from 'lucide-react'

import { api } from '@/lib/api'
import { expectArray } from '@/lib/api-utils'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { activeLocale } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { CopyableId } from '@/components/ui/copyable-id'
import { DatePicker } from '@/components/ui/date-picker'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

import { ReconciliationHealthCard } from './reconciliation-health-card'
import { WebhookPayloadButton } from './webhook-payload-dialog'
import { WebhookReplayControl } from './webhook-replay-control'
import { PermissionRequiredNotice } from './permission-required-notice'
import { paymentsRoutePermissions, useRouteAccess } from './payments-route-permissions'
import { GATEWAY_LABELS, PARTNER_BALANCE_GATEWAY, gatewayLabel, type WebhookEventRow } from './payment-records'

/** How many events one page shows (the route allows up to 500). */
const WEBHOOK_PAGE_SIZE = 100

/** The lifecycle statuses the route filters by (`PaymentWebhookLifecycleStatus`). */
const WEBHOOK_STATUSES = ['RECEIVED', 'ENQUEUED', 'PROCESSING', 'PROCESSED', 'FAILED'] as const

/** Every gateway a webhook can come from. */
const GATEWAY_FILTER_VALUES: readonly string[] = [...Object.keys(GATEWAY_LABELS), PARTNER_BALANCE_GATEWAY]

/** Characters an id keeps in a table cell; the rest is behind its reveal. */
const ID_CELL_LENGTH = 14

/** The select's stand-in for "no filter": Radix refuses an empty item value. */
const ALL = '__all__'

export function WebhooksTab({ onOpenPayment }: { readonly onOpenPayment: (reference: string) => void }) {
  const { t } = useTranslation()
  // The tab renders behind the page's `payments:view` gate, but the list route
  // is guarded by `payment_webhooks:view`
  // (admin-payment-webhooks.controller.ts:30). Holding only the first got the
  // operator through to a table whose body was empty because the request 403'd
  // — indistinguishable from an inbox with nothing in it.
  const canListEvents = useRouteAccess(paymentsRoutePermissions.webhookEvents)

  const [status, setStatus] = useState('')
  const [gatewayType, setGatewayType] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [offset, setOffset] = useState(0)

  const params = useMemo(() => {
    const query = new URLSearchParams({
      limit: String(WEBHOOK_PAGE_SIZE),
      offset: String(offset),
    })
    if (status !== '') query.set('status', status)
    if (gatewayType !== '') query.set('gatewayType', gatewayType)
    if (from !== '') query.set('from', from)
    if (to !== '') query.set('to', to)
    return query.toString()
  }, [status, gatewayType, from, to, offset])

  const { data, isLoading, isError } = useQuery<ReadonlyArray<WebhookEventRow>>({
    queryKey: [...adminQueryKeys.payments.webhooks.all, params],
    queryFn: async ({ signal }) =>
      expectArray<WebhookEventRow>(
        (await api.get(`/admin/payments/webhooks/events?${params}`, { signal })).data,
      ),
    enabled: canListEvents,
    // The previous page stays on screen while the next one loads: an empty
    // table between pages reads as "no events".
    placeholderData: keepPreviousData,
  })

  const events = data ?? []
  // Three outcomes, three sentences. The permission refusal is handled above;
  // down here a request that WENT OUT either came back with rows, came back
  // empty, or did not come back. Collapsing the last two is the convention
  // `array-endpoint-unavailable.test.tsx` exists to enforce, and the
  // empty-state row added below would otherwise have made it worse: before it,
  // a failed load drew a bare header; with it, a failed load would state
  // outright that no webhooks arrived.
  const unavailable = isError || data === undefined

  return (
    <div className="mt-4 space-y-4">
      {/* Aggregate health of the very rows listed below: what came in, and
          whether any of it is stuck unapplied. Served by
          `/admin/payments/reconciliation/health`, which needs `payments:view`
          — so it survives when the per-event list below does not, and the
          refusal below explains that split rather than leaving the operator to
          reconcile a populated card with an absent table. */}
      <ReconciliationHealthCard />
      {!canListEvents ? (
        <PermissionRequiredNotice
          permission={paymentsRoutePermissions.webhookEvents}
          title={t('paymentsAccess.webhookEvents.title')}
          description={t('paymentsAccess.webhookEvents.description')}
        />
      ) : (
        <>
          <Card>
            <CardContent className="pt-4">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div className="space-y-1">
                  <Label className="text-xs">{t('paymentsPage.webhooks.filterStatus')}</Label>
                  <Select
                    value={status || ALL}
                    onValueChange={(value) => {
                      setStatus(value === ALL ? '' : value)
                      setOffset(0)
                    }}
                  >
                    <SelectTrigger className="h-9" aria-label={t('paymentsPage.webhooks.filterStatus')}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={ALL}>{t('paymentsPage.filters.all')}</SelectItem>
                      {WEBHOOK_STATUSES.map((value) => (
                        <SelectItem key={value} value={value}>
                          {t(`paymentsReconciliation.events.${value}`, { defaultValue: value })}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">{t('paymentsPage.webhooks.filterGateway')}</Label>
                  <Select
                    value={gatewayType || ALL}
                    onValueChange={(value) => {
                      setGatewayType(value === ALL ? '' : value)
                      setOffset(0)
                    }}
                  >
                    <SelectTrigger className="h-9" aria-label={t('paymentsPage.webhooks.filterGateway')}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={ALL}>{t('paymentsPage.filters.all')}</SelectItem>
                      {GATEWAY_FILTER_VALUES.map((gateway) => (
                        <SelectItem key={gateway} value={gateway}>
                          {gatewayLabel(gateway, t)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">{t('paymentsPage.webhooks.filterFrom')}</Label>
                  <DatePicker
                    value={from === '' ? undefined : new Date(from)}
                    onChange={(day) => {
                      setFrom(day === undefined ? '' : startOfDayIso(day))
                      // A new period is a new result set: staying on page 4 of
                      // the old one would show an empty table that looks like
                      // "nothing matched".
                      setOffset(0)
                    }}
                    placeholder={t('paymentsPage.webhooks.filterFrom')}
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">{t('paymentsPage.webhooks.filterTo')}</Label>
                  <DatePicker
                    value={to === '' ? undefined : new Date(to)}
                    onChange={(day) => {
                      setTo(day === undefined ? '' : endOfDayIso(day))
                      setOffset(0)
                    }}
                    placeholder={t('paymentsPage.webhooks.filterTo')}
                  />
                </div>
              </div>
            </CardContent>
          </Card>
          {isLoading && data === undefined ? (
            <Skeleton className="h-48 w-full" />
          ) : (
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('paymentsPage.webhooks.gateway')}</TableHead>
                      <TableHead>{t('paymentsPage.webhooks.payment')}</TableHead>
                      <TableHead>{t('paymentsPage.webhooks.providerEvent')}</TableHead>
                      <TableHead>{t('paymentsPage.webhooks.status')}</TableHead>
                      <TableHead>{t('paymentsPage.webhooks.date')}</TableHead>
                      <TableHead className="text-right">
                        {t('paymentsReconciliation.replay.columnActions')}
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {unavailable ? (
                      <TableRow>
                        <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                          {t('paymentsReconciliation.events.unavailable')}
                        </TableCell>
                      </TableRow>
                    ) : events.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                          {t('paymentsReconciliation.events.empty')}
                        </TableCell>
                      </TableRow>
                    ) : events.map((ev) => (
                      <TableRow key={ev.id}>
                        <TableCell className="text-xs">{gatewayLabel(ev.gatewayType, t)}</TableCell>
                        <TableCell className="text-xs">
                          <span className="inline-flex items-center gap-0.5">
                            <CopyableId
                              value={ev.paymentId}
                              label={t('paymentsPage.webhooks.payment')}
                              maxLength={ID_CELL_LENGTH}
                              ellipsis="middle"
                            />
                            {ev.paymentId ? (
                              <Button
                                size="icon"
                                variant="ghost"
                                className="h-6 w-6"
                                aria-label={t('paymentsPage.webhooks.openPayment', { id: ev.paymentId })}
                                title={t('paymentsPage.webhooks.openPayment', { id: ev.paymentId })}
                                onClick={() => onOpenPayment(ev.paymentId)}
                              >
                                <PanelRightOpen className="h-3.5 w-3.5" aria-hidden="true" />
                              </Button>
                            ) : null}
                          </span>
                        </TableCell>
                        <TableCell className="text-xs">
                          <CopyableId
                            value={ev.providerEventId}
                            label={t('paymentsPage.webhooks.providerEvent')}
                            maxLength={16}
                          />
                        </TableCell>
                        <TableCell><Badge variant="outline">{ev.status}</Badge></TableCell>
                        <TableCell className="text-xs text-muted-foreground">{new Date(ev.receivedAt).toLocaleString(activeLocale())}</TableCell>
                        <TableCell className="text-right">
                          <div className="flex flex-wrap items-center justify-end gap-1">
                            <WebhookPayloadButton event={ev} />
                            <WebhookReplayControl event={ev} />
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
              {/* The route returns no total, so the pager offers the next page
                  only when this one came back full: a short page is the end. */}
              {!unavailable && (offset > 0 || events.length >= WEBHOOK_PAGE_SIZE) ? (
                <div className="flex items-center justify-between border-t px-4 py-3">
                  <button
                    type="button"
                    disabled={offset === 0}
                    onClick={() => setOffset(Math.max(0, offset - WEBHOOK_PAGE_SIZE))}
                    className="text-sm text-primary disabled:opacity-40"
                  >
                    ← {t('paymentsPage.pagination.prev')}
                  </button>
                  <span className="text-xs text-muted-foreground">
                    {t('paymentsPage.webhooks.page', { from: offset + 1, to: offset + events.length })}
                  </span>
                  <button
                    type="button"
                    disabled={events.length < WEBHOOK_PAGE_SIZE}
                    onClick={() => setOffset(offset + WEBHOOK_PAGE_SIZE)}
                    className="text-sm text-primary disabled:opacity-40"
                  >
                    {t('paymentsPage.pagination.next')} →
                  </button>
                </div>
              ) : null}
            </Card>
          )}
        </>
      )}
    </div>
  )
}

/** A picked day, at the operator's local midnight — what `from` means. */
function startOfDayIso(day: Date): string {
  const copy = new Date(day)
  copy.setHours(0, 0, 0, 0)
  return copy.toISOString()
}

/** …and its last millisecond — what `to` means. */
function endOfDayIso(day: Date): string {
  const copy = new Date(day)
  copy.setHours(23, 59, 59, 999)
  return copy.toISOString()
}

export default WebhooksTab
