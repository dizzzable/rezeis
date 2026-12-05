/**
 * The Payments page's «Автоплатежи» tab: everyone on automatic charging, across
 * customers.
 *
 * The panel could answer "how many per gateway" (the three counters in the
 * gateway dialog) and "what does this one customer have" (their card), and
 * nothing in between — so "who is on autopay, and whose last charge failed" was
 * answered by opening customer cards one at a time. The route behind this tab
 * is `GET admin/payments/autopay/subscriptions`.
 *
 * The price column carries the one comparison an operator cannot make from a
 * row: `listAmount` is what the plan cost when the payer signed up, and a price
 * change applies to new sign-ups only — so a payment at an old price looks
 * perfectly ordinary printed as `amount` alone.
 */
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { AlertTriangle } from 'lucide-react'

import { api } from '@/lib/api'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { activeLocale } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

import { GATEWAY_LABELS, PARTNER_BALANCE_GATEWAY, formatPaymentAmount, gatewayLabel } from './payment-records'
import { clientPaymentsHref } from './payments-filters'

/** How many subscriptions one page shows (the route allows up to 200). */
const AUTOPAY_PAGE_SIZE = 50

/** The statuses a live autopay can be in (`ProviderSubscriptionStatus`). */
const AUTOPAY_STATUSES = ['ACTIVE', 'PAST_DUE'] as const

/** Every gateway an autopay can run on. */
const GATEWAY_FILTER_VALUES: readonly string[] = [...Object.keys(GATEWAY_LABELS), PARTNER_BALANCE_GATEWAY]

/** The select's stand-in for "no filter": Radix refuses an empty item value. */
const ALL = '__all__'

/** One row of `GET admin/payments/autopay/subscriptions`. */
interface AutopayRow {
  readonly id: string
  readonly gatewayType: string
  readonly status: string
  readonly userId: string | null
  readonly userTelegramId: string | null
  readonly userUsername: string | null
  readonly userName: string | null
  readonly userEmail: string | null
  readonly subscriptionId: string | null
  readonly planName: string | null
  readonly durationDays: number
  readonly amount: string
  readonly currency: string
  readonly listAmount: string | null
  readonly onOldPrice: boolean
  readonly nextChargeAt: string | null
  readonly lastChargeAt: string | null
  readonly method: string | null
  readonly providerStatus: string | null
  readonly createdAt: string
}

interface AutopayList {
  readonly items: ReadonlyArray<AutopayRow>
  readonly total: number
}

export function AutopayRegistryTab({ onOpenPayment }: { readonly onOpenPayment: (reference: string) => void }) {
  const { t } = useTranslation()
  const [gatewayType, setGatewayType] = useState('')
  const [status, setStatus] = useState('')
  const [onOldPrice, setOnOldPrice] = useState('')
  const [offset, setOffset] = useState(0)

  const params = useMemo(() => {
    const query = new URLSearchParams({
      limit: String(AUTOPAY_PAGE_SIZE),
      offset: String(offset),
    })
    if (gatewayType !== '') query.set('gatewayType', gatewayType)
    if (status !== '') query.set('status', status)
    if (onOldPrice === 'true') query.set('onOldPrice', 'true')
    return query.toString()
  }, [gatewayType, status, onOldPrice, offset])

  const { data, isLoading, isError } = useQuery<AutopayList>({
    queryKey: [...adminQueryKeys.payments.autopay.all, params],
    queryFn: async ({ signal }) => {
      const body = (await api.get(`/admin/payments/autopay/subscriptions?${params}`, { signal })).data
      const record = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : null
      if (record === null || !Array.isArray(record['items']) || typeof record['total'] !== 'number') {
        throw new Error('The autopay registry answered with something that is not a list.')
      }
      return { items: record['items'] as AutopayRow[], total: record['total'] }
    },
    // The previous page stays on screen while the next one loads.
    placeholderData: keepPreviousData,
  })

  const rows = data?.items ?? []
  const total = data?.total ?? 0
  const totalPages = Math.ceil(total / AUTOPAY_PAGE_SIZE)
  const page = Math.floor(offset / AUTOPAY_PAGE_SIZE)

  return (
    <div className="mt-4 space-y-4">
      <Card>
        <CardContent className="pt-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-1">
              <Label className="text-xs">{t('paymentsPage.autopay.filterGateway')}</Label>
              <Select
                value={gatewayType || ALL}
                onValueChange={(value) => {
                  setGatewayType(value === ALL ? '' : value)
                  setOffset(0)
                }}
              >
                <SelectTrigger className="h-9" aria-label={t('paymentsPage.autopay.filterGateway')}>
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
              <Label className="text-xs">{t('paymentsPage.autopay.filterStatus')}</Label>
              <Select
                value={status || ALL}
                onValueChange={(value) => {
                  setStatus(value === ALL ? '' : value)
                  setOffset(0)
                }}
              >
                <SelectTrigger className="h-9" aria-label={t('paymentsPage.autopay.filterStatus')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>{t('paymentsPage.filters.all')}</SelectItem>
                  {AUTOPAY_STATUSES.map((value) => (
                    <SelectItem key={value} value={value}>
                      {t(`paymentsPage.autopay.statuses.${value}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">{t('paymentsPage.autopay.filterOldPrice')}</Label>
              <Select
                value={onOldPrice === 'true' ? 'true' : ALL}
                onValueChange={(value) => {
                  setOnOldPrice(value === ALL ? '' : value)
                  setOffset(0)
                }}
              >
                <SelectTrigger className="h-9" aria-label={t('paymentsPage.autopay.filterOldPrice')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>{t('paymentsPage.filters.all')}</SelectItem>
                  <SelectItem value="true">{t('paymentsPage.autopay.filterOldPriceOnly')}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <p className="mt-3 text-xs text-muted-foreground">
            {isError ? '' : t('paymentsPage.autopay.total', { count: total })}
          </p>
        </CardContent>
      </Card>

      {isLoading && data === undefined ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('paymentsPage.autopay.customer')}</TableHead>
                  <TableHead>{t('paymentsPage.autopay.gateway')}</TableHead>
                  <TableHead>{t('paymentsPage.autopay.plan')}</TableHead>
                  <TableHead>{t('paymentsPage.autopay.amount')}</TableHead>
                  <TableHead>{t('paymentsPage.autopay.nextCharge')}</TableHead>
                  <TableHead>{t('paymentsPage.autopay.lastCharge')}</TableHead>
                  <TableHead>{t('paymentsPage.autopay.status')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isError ? (
                  <TableRow>
                    <TableCell colSpan={7} className="py-8 text-center text-muted-foreground">
                      {t('paymentsPage.autopay.unavailable')}
                    </TableCell>
                  </TableRow>
                ) : rows.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={7} className="py-8 text-center text-muted-foreground">
                      {t('paymentsPage.autopay.empty')}
                    </TableCell>
                  </TableRow>
                ) : (
                  rows.map((row) => (
                    <TableRow key={row.id}>
                      <TableCell className="text-xs">
                        {row.userId === null ? (
                          <span className="text-muted-foreground">{t('paymentsPage.autopay.deletedCustomer')}</span>
                        ) : (
                          <div className="space-y-0.5">
                            <div>{row.userUsername ? `@${row.userUsername}` : row.userName ?? row.userId}</div>
                            <div className="text-muted-foreground">
                              {row.userTelegramId ?? row.userEmail ?? t('paymentsPage.autopay.noContact')}
                            </div>
                            <div className="flex flex-wrap gap-2">
                              <Link className="text-primary hover:underline" to={clientPaymentsHref(row.userId)}>
                                {t('paymentsPage.autopay.openPayments')}
                              </Link>
                              {row.userTelegramId ? (
                                <Link
                                  className="text-primary hover:underline"
                                  to={`/users/${encodeURIComponent(row.userTelegramId)}`}
                                >
                                  {t('paymentsPage.autopay.openCustomer')}
                                </Link>
                              ) : null}
                            </div>
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="text-xs">{gatewayLabel(row.gatewayType, t)}</TableCell>
                      <TableCell className="text-xs">
                        <div>{row.planName ?? '—'}</div>
                        <div className="text-muted-foreground">
                          {t('paymentsPage.autopay.term', { count: row.durationDays })}
                        </div>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-sm tabular-nums">
                        {formatPaymentAmount(row.amount, row.currency, activeLocale())}
                        {row.onOldPrice ? (
                          <div className="flex items-center gap-1 text-[11px] text-amber-600">
                            <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                            {t('paymentsPage.autopay.oldPrice', {
                              amount:
                                row.listAmount === null
                                  ? '—'
                                  : formatPaymentAmount(row.listAmount, row.currency, activeLocale()),
                            })}
                          </div>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {row.nextChargeAt === null
                          ? '—'
                          : new Date(row.nextChargeAt).toLocaleString(activeLocale())}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {row.lastChargeAt === null
                          ? '—'
                          : new Date(row.lastChargeAt).toLocaleString(activeLocale())}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap items-center gap-1">
                          <Badge variant={row.status === 'PAST_DUE' ? 'warning' : 'success'}>
                            {t(`paymentsPage.autopay.statuses.${row.status}`, { defaultValue: row.status })}
                          </Badge>
                          {row.providerStatus ? (
                            <Badge variant="outline" className="text-[10px]">
                              {row.providerStatus}
                            </Badge>
                          ) : null}
                        </div>
                        {row.subscriptionId ? (
                          <Button
                            size="sm"
                            variant="link"
                            className="h-auto px-0 text-[11px]"
                            onClick={() => onOpenPayment(row.subscriptionId!)}
                          >
                            {t('paymentsPage.autopay.openPayment')}
                          </Button>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </CardContent>
          {totalPages > 1 ? (
            <div className="flex items-center justify-between border-t px-4 py-3">
              <button
                type="button"
                disabled={offset === 0}
                onClick={() => setOffset(Math.max(0, offset - AUTOPAY_PAGE_SIZE))}
                className="text-sm text-primary disabled:opacity-40"
              >
                ← {t('paymentsPage.pagination.prev')}
              </button>
              <span className="text-xs text-muted-foreground">
                {t('paymentsPage.pagination.page', { current: page + 1, total: totalPages })}
              </span>
              <button
                type="button"
                disabled={page >= totalPages - 1}
                onClick={() => setOffset(offset + AUTOPAY_PAGE_SIZE)}
                className="text-sm text-primary disabled:opacity-40"
              >
                {t('paymentsPage.pagination.next')} →
              </button>
            </div>
          ) : null}
        </Card>
      )}
    </div>
  )
}

export default AutopayRegistryTab
