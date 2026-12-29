import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation, useNavigate } from 'react-router'
import { ChevronDown, Download, Loader2, PanelRightOpen, X } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { useIsMobile } from '@/lib/use-is-mobile'
import { activeLocale, truncate } from '@/lib/utils'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { getErrorMessage } from '@/lib/http-errors'
import { Card, CardContent } from '@/components/ui/card'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { CopyableId } from '@/components/ui/copyable-id'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Skeleton } from '@/components/ui/skeleton'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { DatePicker } from '@/components/ui/date-picker'
import { PermissionGate, useHasPermission } from '@/features/rbac'
import { downloadCsv } from '@/features/partners/csv-download'

import { HUB_TABS } from '@/components/layout/admin-nav-config'
import { useTabSync } from '@/lib/use-tab-sync'
import { WebhooksTab } from './webhooks-tab'
import { InvoiceBadge } from './invoice-operations'
import { PaymentDetailsSheet } from './payment-details-sheet'
import { DelayGrantBadge } from './delay-grant'
import { WithheldBadge } from './withheld-conversion'
import {
  GATEWAY_LABELS,
  OPERATOR_GRANT_GATEWAY,
  PARTNER_BALANCE_GATEWAY,
  formatPaymentAmount,
  gatewayLabel,
  isRefunded,
  manualReviewReasonKey,
  readTransactionsList,
  statusVariant,
  type TransactionRow,
  type TransactionsList,
} from './payment-records'
import {
  EMPTY_PAYMENTS_FILTERS,
  OPEN_PAYMENT_PARAM,
  PAYMENT_STATUSES,
  PURCHASE_TYPES,
  dateToDay,
  dayToDate,
  filtersFromSearchParams,
  filtersToApiParams,
  hasActiveFilters,
  pageIndex,
  withFilters,
  type PaymentsFilters,
} from './payments-filters'
import { lazyWithChunkRecovery as lazy } from '@/lib/lazy-chunk'

const PaymentsAnalyticsTab = lazy(() => import('./payments-analytics-tab'))
const AutopayRegistryTab = lazy(() => import('./autopay-registry-tab'))
const MoyNalogReceiptsTab = lazy(() => import('./moy-nalog-receipts-tab'))

/**
 * Tab values addressable by `#hash`, and the fifth page to join the pattern
 * `useTabSync` already serves for `/admins`, `/audit`, `/partners` and
 * `/settings/panel`.
 *
 * Before this, `Tabs` was uncontrolled (`defaultValue="transactions"`) and
 * nothing read the URL — the same defect `hub-tab-anchors.test.tsx` was written
 * about, where "both hubs shipped with an uncontrolled `<Tabs defaultValue=…>`"
 * and every link into them was decorative. The one artefact that tried was
 * `features/payments/webhooks-page.tsx`, which redirected to
 * `/payments?tab=webhooks`: a query param this page never read, from a
 * component `router.tsx` never routed. It has been deleted rather than wired
 * up — a component whose whole job is to redirect to another spelling of the
 * same page is a second place for this list to go stale.
 *
 * PERMISSION-INDEPENDENT, deliberately. `webhooks` stays addressable for an
 * admin without `payment_webhooks:view`, so the deep link lands on the tab and
 * the tab says which token is missing. Dropping it from this list for such an
 * admin would silently land them on Transactions — "my link was wrong" and "I
 * am not allowed" rendering identically, which is the defect the refusal card
 * inside the tab exists to end.
 *
 * Now IN `HUB_TABS` (`components/layout/admin-nav-config.ts`), where the other
 * four pages keep their lists — the move this comment asked for. Panel search
 * sends operators to `/payments#analytics` and `/payments#webhooks`, and those
 * rows are checked against `HUB_TABS`, so the list had to become the one the
 * page actually uses rather than a second copy beside it.
 */
const ALLOWED_TABS = HUB_TABS['/payments']
type PaymentsTab = (typeof ALLOWED_TABS)[number]

const PAGE_SIZE = 50
/** How long the search boxes wait for typing to stop before they search. */
const SEARCH_DEBOUNCE_MS = 350

/**
 * Every gateway a payment can carry. The picker used to list twelve of the
 * eighteen: a WATA, AuraPay, RollyPay, SeverPay, Lava.top or partner-balance
 * payment could not be filtered to at all.
 */
const GATEWAY_FILTER_VALUES: readonly string[] = [
  ...Object.keys(GATEWAY_LABELS),
  PARTNER_BALANCE_GATEWAY,
  OPERATOR_GRANT_GATEWAY,
]

/** Characters an id keeps in a table cell; the rest is behind its reveal. */
const ID_CELL_LENGTH = 14

/**
 * Whether the operator has text selected. A click that ends a drag-to-select
 * inside a row is someone copying a value by hand, not asking to open it.
 */
function hasTextSelection(): boolean {
  const selection = window.getSelection()
  return selection !== null && !selection.isCollapsed && selection.toString().trim() !== ''
}

/** The select's stand-in for "no filter": Radix refuses an empty item value. */
const ALL = '__all__'

/**
 * The address bar as this page's state.
 *
 * Writes keep the path and the `#tab` hash — `setSearchParams` would drop the
 * hash and throw the operator off the Webhooks tab — and replace the entry, so
 * Back leaves the page instead of replaying every keystroke. Each write starts
 * from the NEWEST address, not the one the caller rendered with: a debounced
 * search that lands after a status change must not put the old status back.
 */
function usePaymentsAddress() {
  const location = useLocation()
  const navigate = useNavigate()
  const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search])
  const latest = useRef(location)
  useEffect(() => {
    latest.current = location
  }, [location])

  const update = useCallback(
    (mutate: (current: URLSearchParams) => URLSearchParams) => {
      const current = latest.current
      const next = mutate(new URLSearchParams(current.search)).toString()
      const search = next === '' ? '' : `?${next}`
      // Two writes in one tick must compose, not race.
      latest.current = { ...current, search }
      navigate({ pathname: current.pathname, search, hash: current.hash }, { replace: true })
    },
    [navigate],
  )

  return { searchParams, update }
}

export default function PaymentsPage() {
  const { t } = useTranslation()
  // An unknown or misspelt hash (`#wehbooks`) falls back to `transactions`
  // rather than rendering nothing, and `setTab` navigates with `replace`, so
  // Back leaves the page instead of walking the tabs the operator clicked.
  // Both are `useTabSync`'s behaviour, not this page's.
  const { activeTab, setTab } = useTabSync<PaymentsTab>(ALLOWED_TABS, 'transactions')

  return (
    <PermissionGate
      resource="payments"
      action="view"
      hideWhileLoading
      fallback={<PaymentsAccessDenied />}
    >
      <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">{t('paymentsPage.title')}</h1>
        <p className="text-muted-foreground">{t('paymentsPage.subtitle')}</p>
      </div>

      <PaymentsWorkspace activeTab={activeTab} setTab={setTab} />
      </div>
    </PermissionGate>
  )
}

/**
 * Everything behind the `payments:view` gate. Split out of the page so that
 * nothing here — the list, the details lookup — runs for an operator the gate
 * turned away.
 */
function PaymentsWorkspace({
  activeTab,
  setTab,
}: {
  readonly activeTab: PaymentsTab
  readonly setTab: (value: string) => void
}) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const { searchParams, update } = usePaymentsAddress()
  const filters = useMemo(() => filtersFromSearchParams(searchParams), [searchParams])
  const openReference = searchParams.get(OPEN_PAYMENT_PARAM)

  const setFilters = useCallback(
    (patch: Partial<PaymentsFilters>) =>
      update((current) => withFilters(current, { ...filtersFromSearchParams(current), ...patch })),
    [update],
  )
  const openPayment = useCallback(
    (reference: string) =>
      update((current) => {
        current.set(OPEN_PAYMENT_PARAM, reference)
        return current
      }),
    [update],
  )
  const closePayment = useCallback(
    () =>
      update((current) => {
        current.delete(OPEN_PAYMENT_PARAM)
        return current
      }),
    [update],
  )
  const showMatches = useCallback(
    (reference: string) =>
      update(() => withFilters(new URLSearchParams(), { ...EMPTY_PAYMENTS_FILTERS, q: reference })),
    [update],
  )

  // The row the operator clicked is already in the cache of the list they
  // clicked it in; the sheet starts from it instead of asking again.
  const listKey = adminQueryKeys.payments.transactions.list(
    filtersToApiParams(filters, PAGE_SIZE).toString(),
  )
  const seed =
    openReference === null
      ? undefined
      : queryClient
          .getQueryData<TransactionsList>(listKey)
          ?.items.find((item) => item.paymentId === openReference || item.id === openReference)

  return (
    <>
      <Tabs value={activeTab} onValueChange={setTab}>
        <TabsList className="flex-wrap">
          <TabsTrigger value="transactions">{t('paymentsPage.tabs.transactions')}</TabsTrigger>
          <TabsTrigger value="webhooks">{t('paymentsPage.tabs.webhooks')}</TabsTrigger>
          <TabsTrigger value="autopay">{t('paymentsPage.tabs.autopay')}</TabsTrigger>
          <TabsTrigger value="receipts">{t('paymentsPage.tabs.receipts')}</TabsTrigger>
          <TabsTrigger value="analytics">{t('paymentsPage.tabs.analytics')}</TabsTrigger>
        </TabsList>

        <TabsContent value="transactions">
          <TransactionsTab filters={filters} setFilters={setFilters} onOpenPayment={openPayment} />
        </TabsContent>
        <TabsContent value="webhooks">
          <WebhooksTab onOpenPayment={openPayment} />
        </TabsContent>
        <TabsContent value="autopay">
          <Suspense fallback={<Skeleton className="h-96 w-full mt-4" />}>
            <AutopayRegistryTab onOpenPayment={openPayment} />
          </Suspense>
        </TabsContent>
        <TabsContent value="receipts">
          <Suspense fallback={<Skeleton className="h-96 w-full mt-4" />}>
            <MoyNalogReceiptsTab />
          </Suspense>
        </TabsContent>
        <TabsContent value="analytics">
          <Suspense fallback={<Skeleton className="h-96 w-full mt-4" />}>
            <PaymentsAnalyticsTab />
          </Suspense>
        </TabsContent>
      </Tabs>

      <PaymentDetailsSheet
        reference={openReference}
        seed={seed}
        onClose={closePayment}
        onShowMatches={showMatches}
      />
    </>
  )
}

function PaymentsAccessDenied() {
  const { t } = useTranslation()
  return (
    <Card>
      <CardContent className="space-y-2 py-8">
        <h1 className="text-2xl font-bold tracking-tight">{t('paymentsPage.accessDeniedTitle')}</h1>
        <p className="text-muted-foreground">{t('paymentsPage.accessDeniedDescription')}</p>
      </CardContent>
    </Card>
  )
}

/**
 * A search box whose value lives in the address bar.
 *
 * Typing is local; it reaches the URL once the operator pauses (or presses
 * Enter). When the URL changes under it — a Cmd+K jump, a link, "reset" — the
 * box follows, so what it shows is always what the list is filtered by.
 */
function AddressSearchInput({
  id,
  value,
  placeholder,
  onCommit,
}: {
  readonly id: string
  readonly value: string
  readonly placeholder: string
  readonly onCommit: (value: string) => void
}) {
  const [draft, setDraft] = useState(value)
  const [committed, setCommitted] = useState(value)
  if (value !== committed) {
    setCommitted(value)
    setDraft(value)
  }

  useEffect(() => {
    if (draft.trim() === value) return
    const handle = window.setTimeout(() => onCommit(draft.trim()), SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(handle)
  }, [draft, value, onCommit])

  return (
    <Input
      id={id}
      value={draft}
      placeholder={placeholder}
      className="h-9"
      autoComplete="off"
      spellCheck={false}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') onCommit(draft.trim())
      }}
    />
  )
}

/** Keep purchase and refund qualifications identical in cards and in the table. */
function TransactionBadges({ tx }: { readonly tx: TransactionRow }) {
  const { t } = useTranslation()
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Badge variant={statusVariant(tx.status)}>{String(t(`paymentsPage.statuses.${tx.status}`, tx.status))}</Badge>
      {/* COMPLETED yet applied to nothing: without the mark
          this row reads as an ordinary sale. */}
      {tx.conversionWithheld ? <WithheldBadge mark={tx.conversionWithheld} /> : null}
      {/* COMPLETED for 0 because the first SBP charge waits:
          without the mark this row reads as a free purchase. */}
      {tx.delayGrant ? <DelayGrantBadge grant={tx.delayGrant} /> : null}
      {/* CANCELED covers a refund and an abandoned checkout:
          this is what tells them apart. */}
      {isRefunded(tx) ? (
        <Badge variant="secondary" title={t('paymentsPage.refund.badgeHint')}>
          {t('paymentsPage.refund.badge')}
        </Badge>
      ) : null}
      {/* A refund the provider declined: the panel had already
          booked it as money back, so the row must not read as
          a plain sale either. */}
      {tx.refund?.declinedAt ? (
        <Badge variant="warning" title={t('paymentsPage.refund.watch.badgeHint')}>
          {t('paymentsPage.refund.watch.badge')}
        </Badge>
      ) : null}
      <InvoiceBadge row={tx} />
      {/* Waiting for an operator — the sweep never takes it. */}
      {tx.manualReview ? (
        <Badge variant="warning" title={t(manualReviewReasonKey(tx.manualReview))}>
          {t('paymentsPage.manualReview.badge')}
        </Badge>
      ) : null}
    </div>
  )
}

function TransactionCard({ tx, onOpenPayment }: {
  readonly tx: TransactionRow
  readonly onOpenPayment: (reference: string) => void
}) {
  const { t } = useTranslation()
  const type = t(`paymentsPage.purchaseTypes.${tx.purchaseType}`, { defaultValue: tx.purchaseType })
  const plan = readPlanName(tx.planSnapshot)
  return (
    <li className="space-y-2 p-4 text-xs [overflow-wrap:anywhere]">
      <button
        type="button"
        onClick={() => onOpenPayment(tx.paymentId)}
        aria-label={t('paymentsPage.transactions.open', { id: tx.paymentId })}
        className="w-full space-y-1 rounded-md text-left focus-visible:outline-2 focus-visible:outline-ring"
      >
        <span className="flex flex-wrap items-center justify-between gap-2 text-sm font-medium">
          <span>{plan ?? type}</span>
          <span className="tabular-nums">{formatPaymentAmount(tx.amount, tx.currency, activeLocale())}</span>
        </span>
        <span className="flex items-center justify-between gap-2 text-muted-foreground">
          <span>{[plan && type, gatewayLabel(tx.gatewayType, t), new Date(tx.createdAt).toLocaleString(activeLocale())].filter(Boolean).join(' · ')}</span>
          <PanelRightOpen className="h-4 w-4 shrink-0" aria-hidden />
        </span>
      </button>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>{tx.userUsername ? `@${tx.userUsername}` : tx.userName?.trim() || tx.userTelegramId?.trim() || truncate(tx.userId, 8)}</span>
        <TransactionBadges tx={tx} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
        <span>{t('paymentsPage.transactions.paymentId')}</span>
        <CopyableId value={tx.paymentId} label={t('paymentsPage.transactions.paymentId')} maxLength={ID_CELL_LENGTH} ellipsis="middle" />
      </div>
      {tx.gatewayId && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
          <span>{t('paymentsPage.transactions.gatewayId')}</span>
          <CopyableId value={tx.gatewayId} label={t('paymentsPage.transactions.gatewayId')} maxLength={ID_CELL_LENGTH} ellipsis="middle" />
        </div>
      )}
    </li>
  )
}

function TransactionsTab({
  filters,
  setFilters,
  onOpenPayment,
}: {
  readonly filters: PaymentsFilters
  readonly setFilters: (patch: Partial<PaymentsFilters>) => void
  readonly onOpenPayment: (reference: string) => void
}) {
  const { t } = useTranslation()
  const mobile = useIsMobile()
  const [expanded, setExpanded] = useState(false)
  const extraCount = [
    filters.status, filters.gatewayType, filters.purchaseType, filters.refunded, filters.needsReview,
    filters.stuckPending, filters.missingWebhook, filters.dateFrom, filters.dateTo,
  ].filter(Boolean).length
  const apiParams = filtersToApiParams(filters, PAGE_SIZE)
  // Keep the address bookmarkable by page number. Only consecutive clicks have
  // a known boundary. A different filter or a direct link uses the normal offset.
  const seek = useRef<{ target: string; cursor: string; total: number } | null>(null)
  const target = apiParams.toString()
  const { data, isLoading, isError, error, isPlaceholderData } = useQuery<TransactionsList>({
    // The logical page is also the cache the payment details sheet reads.
    queryKey: adminQueryKeys.payments.transactions.list(target),
    queryFn: async ({ signal }) => {
      const read = async (params: string) => readTransactionsList(
        (await api.get('/admin/payments/transactions?' + params, { signal })).data,
      )
      // A boundary is a one-use hint for a click. Polls and invalidations
      // must re-read the numbered page, which may have shifted by then.
      const hint = seek.current
      seek.current = null
      if (hint?.target === target) {
        const adjacent = new URLSearchParams(target)
        adjacent.delete('offset')
        adjacent.set('cursor', hint.cursor)
        const result = await read(adjacent.toString())
        if (result.total === hint.total) return result
      }
      return read(target)
    },
    placeholderData: keepPreviousData,
  })

  const commitSearch = useCallback((q: string) => setFilters({ q, page: '' }), [setFilters])
  const commitUserSearch = useCallback(
    (userSearch: string) => setFilters({ userSearch, page: '' }),
    [setFilters],
  )

  const items = isError ? [] : (data?.items ?? [])
  const total = isError ? 0 : (data?.total ?? 0)
  const page = pageIndex(filters)
  const currentPage = Number.isNaN(page) ? 0 : page
  const totalPages = Math.ceil(total / PAGE_SIZE)

  function move(direction: 'next' | 'prev') {
    const page = String(direction === 'next' ? currentPage + 2 : Math.max(1, currentPage))
    const row = direction === 'next' ? items.at(-1) : items[0]
    const target = filtersToApiParams({ ...filters, page }, PAGE_SIZE).toString()
    seek.current = row && page !== '1' ? { target, total, cursor: [direction, row.createdAt, row.id].join('|') } : null
    setFilters({ page })
  }

  return (
    <div className="space-y-4 mt-4">
      {/* Filters */}
      <Card>
        <CardContent className="pt-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5">
            <div className="space-y-1 lg:col-span-2 xl:col-span-1">
              <Label htmlFor="payments-filter-reference" className="text-xs">{t('paymentsPage.filters.search')}</Label>
              <AddressSearchInput
                id="payments-filter-reference"
                value={filters.q}
                placeholder={t('paymentsPage.filters.searchPlaceholder')}
                onCommit={commitSearch}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="payments-filter-user" className="text-xs">{t('paymentsPage.filters.user')}</Label>
              <AddressSearchInput
                id="payments-filter-user"
                value={filters.userSearch}
                placeholder={t('paymentsPage.filters.userPlaceholder')}
                onCommit={commitUserSearch}
              />
            </div>
            <Button
              type="button"
              className="h-auto min-h-10 w-full flex-wrap justify-center whitespace-normal sm:hidden"
              aria-expanded={expanded}
              aria-controls="payments-more-filters"
              onClick={() => setExpanded((open) => !open)}
            >
              {t('paymentsPage.filters.moreFilters', { defaultValue: 'Фильтры' })}
              {extraCount > 0 && <Badge variant="secondary">{extraCount}</Badge>}
              <ChevronDown aria-hidden className={expanded ? 'rotate-180' : ''} />
            </Button>
            <div id="payments-more-filters" className={expanded ? 'contents' : 'hidden sm:contents'}>
              <div className="space-y-1">
                <Label className="text-xs">{t('paymentsPage.filters.status')}</Label>
                <Select value={filters.status || ALL} onValueChange={(v) => setFilters({ status: v === ALL ? '' : v, page: '' })}>
                  <SelectTrigger className="h-9" aria-label={t('paymentsPage.filters.status')}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL}>{t('paymentsPage.filters.all')}</SelectItem>
                    {PAYMENT_STATUSES.map((status) => (
                      <SelectItem key={status} value={status}>{t(`paymentsPage.statuses.${status}`)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">{t('paymentsPage.filters.gateway')}</Label>
                <Select value={filters.gatewayType || ALL} onValueChange={(v) => setFilters({ gatewayType: v === ALL ? '' : v, page: '' })}>
                  <SelectTrigger className="h-9" aria-label={t('paymentsPage.filters.gateway')}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL}>{t('paymentsPage.filters.all')}</SelectItem>
                    {GATEWAY_FILTER_VALUES.map((gateway) => (
                      <SelectItem key={gateway} value={gateway}>{gatewayLabel(gateway, t)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">{t('paymentsPage.filters.type')}</Label>
                <Select value={filters.purchaseType || ALL} onValueChange={(v) => setFilters({ purchaseType: v === ALL ? '' : v, page: '' })}>
                  <SelectTrigger className="h-9" aria-label={t('paymentsPage.filters.type')}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL}>{t('paymentsPage.filters.all')}</SelectItem>
                    {PURCHASE_TYPES.map((type) => (
                      <SelectItem key={type} value={type}>{t(`paymentsPage.purchaseTypes.${type}`)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">{t('paymentsPage.filters.refunded')}</Label>
                <Select
                  value={filters.refunded === 'true' ? 'true' : ALL}
                  onValueChange={(v) => setFilters({ refunded: v === ALL ? '' : v, page: '' })}
                >
                  <SelectTrigger className="h-9" aria-label={t('paymentsPage.filters.refunded')}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL}>{t('paymentsPage.filters.all')}</SelectItem>
                    <SelectItem value="true">{t('paymentsPage.filters.refundedOnly')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">{t('paymentsPage.filters.needsReview')}</Label>
                <Select
                  value={filters.needsReview === 'true' ? 'true' : ALL}
                  onValueChange={(v) => setFilters({ needsReview: v === ALL ? '' : v, page: '' })}
                >
                  <SelectTrigger className="h-9" aria-label={t('paymentsPage.filters.needsReview')}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL}>{t('paymentsPage.filters.all')}</SelectItem>
                    <SelectItem value="true">{t('paymentsPage.filters.needsReviewOnly')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">{t('paymentsPage.filters.stuckPending')}</Label>
                <Select
                  value={filters.stuckPending === 'true' ? 'true' : ALL}
                  onValueChange={(v) => setFilters({ stuckPending: v === ALL ? '' : v, page: '' })}
                >
                  <SelectTrigger className="h-9" aria-label={t('paymentsPage.filters.stuckPending')}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL}>{t('paymentsPage.filters.all')}</SelectItem>
                    <SelectItem value="true">{t('paymentsPage.filters.stuckPendingOnly')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">{t('paymentsPage.filters.missingWebhook')}</Label>
                <Select
                  value={filters.missingWebhook === 'true' ? 'true' : ALL}
                  onValueChange={(v) => setFilters({ missingWebhook: v === ALL ? '' : v, page: '' })}
                >
                  <SelectTrigger className="h-9" aria-label={t('paymentsPage.filters.missingWebhook')}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL}>{t('paymentsPage.filters.all')}</SelectItem>
                    <SelectItem value="true">{t('paymentsPage.filters.missingWebhookOnly')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">{t('paymentsPage.filters.dateFrom')}</Label>
                <DatePicker
                  value={dayToDate(filters.dateFrom)}
                  onChange={(d) => setFilters({ dateFrom: d ? dateToDay(d) : '', page: '' })}
                  placeholder={t('paymentsPage.filters.dateFrom')}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">{t('paymentsPage.filters.dateTo')}</Label>
                <DatePicker
                  value={dayToDate(filters.dateTo)}
                  onChange={(d) => setFilters({ dateTo: d ? dateToDay(d) : '', page: '' })}
                  placeholder={t('paymentsPage.filters.dateTo')}
                />
              </div>
            </div>
          </div>
          {!expanded && filters.status && (
            <button
              type="button"
              className="mt-2 inline-flex max-w-full items-center gap-1 rounded-full bg-muted px-3 py-1.5 text-xs sm:hidden"
              aria-label={t('paymentsPage.filters.clearStatus', { defaultValue: 'Сбросить фильтр статуса' })}
              onClick={() => setFilters({ status: '', page: '' })}
            >
              <span className="truncate">{t(`paymentsPage.statuses.${filters.status}`, { defaultValue: filters.status })}</span>
              <X className="size-3 shrink-0" aria-hidden />
            </button>
          )}
          {(filters.userId !== '' || filters.subscriptionId !== '') && (
            // The two filters a LINK sets and no control on this page can: the
            // user card's «Все платежи клиента», a subscription's payments.
            // Shown so the operator can see why the list is narrow, and undo it.
            <div className="mt-3 flex flex-wrap gap-2">
              {filters.userId !== '' && (
                <LinkedFilterChip
                  label={t('paymentsPage.filters.client')}
                  value={filters.userId}
                  removeLabel={t('paymentsPage.filters.removeClient')}
                  onRemove={() => setFilters({ userId: '', page: '' })}
                />
              )}
              {filters.subscriptionId !== '' && (
                <LinkedFilterChip
                  label={t('paymentsPage.filters.subscription')}
                  value={filters.subscriptionId}
                  removeLabel={t('paymentsPage.filters.removeSubscription')}
                  onRemove={() => setFilters({ subscriptionId: '', page: '' })}
                />
              )}
            </div>
          )}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>{isError ? '' : t('paymentsPage.filters.totalResults', { count: total })}</span>
            <div className="flex flex-wrap items-center gap-3">
              <ExportCsvButton filters={filters} />
              {hasActiveFilters(filters) && (
                <button
                  type="button"
                  className="text-primary hover:underline"
                  onClick={() => setFilters(EMPTY_PAYMENTS_FILTERS)}
                >
                  {t('paymentsPage.filters.reset')}
                </button>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Table */}
      {isLoading ? <Skeleton className="h-64 w-full" /> : (
        <Card>
          <CardContent className="p-0">
            {mobile && !isError && items.length > 0 ? (
              <ul className="divide-y">
                {items.map((tx) => <TransactionCard key={tx.id} tx={tx} onOpenPayment={onOpenPayment} />)}
              </ul>
            ) : (
              <Table>
                <TableHeader className="max-md:sr-only">
                  <TableRow>
                    <TableHead>{t('paymentsPage.transactions.paymentId')}</TableHead>
                    <TableHead>{t('paymentsPage.transactions.user')}</TableHead>
                    <TableHead>{t('paymentsPage.transactions.status')}</TableHead>
                    <TableHead>{t('paymentsPage.transactions.gateway')}</TableHead>
                    <TableHead>{t('paymentsPage.transactions.amount')}</TableHead>
                    <TableHead>{t('paymentsPage.transactions.plan')}</TableHead>
                    <TableHead>{t('paymentsPage.transactions.type')}</TableHead>
                    <TableHead>{t('paymentsPage.transactions.date')}</TableHead>
                    <TableHead className="w-10"><span className="sr-only">{t('paymentsPage.transactions.details')}</span></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {isError ? (
                    // Not the empty-state sentence: a refused or failed request is
                    // not "no transactions", and a malformed link must say which
                    // part of it the server refused.
                    <TableRow>
                      <TableCell colSpan={9} className="py-8 text-center">
                        <div role="alert" className="space-y-1">
                          <p className="font-medium">{t('paymentsPage.transactions.loadFailed')}</p>
                          <p className="break-words text-xs text-muted-foreground">
                            {getErrorMessage(error, t('paymentsPage.transactions.loadFailed'))}
                          </p>
                        </div>
                      </TableCell>
                    </TableRow>
                  ) : items.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={9} className="text-center py-8 text-muted-foreground">
                        {t('paymentsPage.transactions.empty')}
                      </TableCell>
                    </TableRow>
                  ) : items.map((tx) => (
                    <TableRow
                      key={tx.id}
                      className="cursor-pointer hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      // The row opens from the mouse and, focused, from Enter or
                      // Space. The button in the last cell stays the named control
                      // for a screen reader.
                      tabIndex={0}
                      onClick={() => {
                        if (!hasTextSelection()) onOpenPayment(tx.paymentId)
                      }}
                      onKeyDown={(event) => {
                        // The row's own keys only: Enter on the copy button inside
                        // it copies, it does not also open the payment.
                        if (event.target !== event.currentTarget) return
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault()
                          onOpenPayment(tx.paymentId)
                        }
                      }}
                    >
                      <TableCell className="text-xs">
                        <CopyableId
                          value={tx.paymentId}
                          label={t('paymentsPage.transactions.paymentId')}
                          maxLength={ID_CELL_LENGTH}
                          ellipsis="middle"
                        />
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-1 text-[11px] text-muted-foreground">
                          <span>{t('paymentsPage.transactions.gatewayId')}</span>
                          <CopyableId
                            value={tx.gatewayId}
                            label={t('paymentsPage.transactions.gatewayId')}
                            maxLength={ID_CELL_LENGTH}
                            ellipsis="middle"
                          />
                        </div>
                      </TableCell>
                      <TableCell className="text-xs">
                        <div>{tx.userUsername ? `@${tx.userUsername}` : tx.userName ?? '—'}</div>
                        {/* A transaction can carry neither identity (a gateway
                            row imported before the customer was linked), and the
                            bare optional chain rendered that as a blank cell —
                            indistinguishable from a rendering bug. */}
                        <div className="text-muted-foreground">{tx.userTelegramId ?? truncate(tx.userId, 8)}</div>
                      </TableCell>
                      <TableCell>
                        <TransactionBadges tx={tx} />
                      </TableCell>
                      <TableCell className="text-xs">{gatewayLabel(tx.gatewayType, t)}</TableCell>
                      <TableCell className="whitespace-nowrap text-sm tabular-nums">
                        {formatPaymentAmount(tx.amount, tx.currency, activeLocale())}
                      </TableCell>
                      <TableCell className="text-xs">{readPlanName(tx.planSnapshot) ?? '—'}</TableCell>
                      <TableCell><Badge variant="outline" className="text-xs">{t(`paymentsPage.purchaseTypes.${tx.purchaseType}`, { defaultValue: tx.purchaseType })}</Badge></TableCell>
                      <TableCell className="text-xs text-muted-foreground">{new Date(tx.createdAt).toLocaleString(activeLocale())}</TableCell>
                      <TableCell>
                        <Button
                          size="icon"
                          variant="ghost"
                          className="h-7 w-7"
                          aria-label={t('paymentsPage.transactions.open', { id: tx.paymentId })}
                          onClick={(event) => {
                            event.stopPropagation()
                            onOpenPayment(tx.paymentId)
                          }}
                        >
                          <PanelRightOpen className="h-3.5 w-3.5" aria-hidden="true" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
          {/* Pagination */}
          {totalPages > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3">
              <button
                type="button"
                disabled={currentPage === 0 || isPlaceholderData}
                onClick={() => move('prev')}
                className="text-sm text-primary disabled:opacity-40"
              >
                ← {t('paymentsPage.pagination.prev')}
              </button>
              <span className="text-xs text-muted-foreground">
                {t('paymentsPage.pagination.page', { current: currentPage + 1, total: totalPages })}
              </span>
              <button
                type="button"
                disabled={currentPage >= totalPages - 1 || isPlaceholderData}
                onClick={() => move('next')}
                className="text-sm text-primary disabled:opacity-40"
              >
                {t('paymentsPage.pagination.next')} →
              </button>
            </div>
          )}
        </Card>
      )}
    </div>
  )
}

function LinkedFilterChip({
  label,
  value,
  removeLabel,
  onRemove,
}: {
  readonly label: string
  readonly value: string
  readonly removeLabel: string
  readonly onRemove: () => void
}) {
  return (
    <span className="inline-flex max-w-full items-center gap-1 rounded-md border bg-muted/40 py-0.5 pl-2 pr-0.5 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <CopyableId value={value} label={label} maxLength={ID_CELL_LENGTH} ellipsis="middle" />
      <button
        type="button"
        aria-label={removeLabel}
        title={removeLabel}
        onClick={onRemove}
        className="inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </span>
  )
}

function readPlanName(snapshot: unknown): string | null {
  if (typeof snapshot !== 'object' || snapshot === null || Array.isArray(snapshot)) return null
  const name = (snapshot as Record<string, unknown>)['name']
  return typeof name === 'string' && name.length > 0 ? name : null
}

/**
 * The Payments list as a CSV file — the permission `payments:export`, which the
 * Finance role has always carried and no screen ever used.
 *
 * The file is built by the server from the SAME filters the page is showing
 * (`/admin/payments/transactions/export.csv`), so an operator exports exactly
 * what they narrowed to. It is streamed there, so the file is not limited to a
 * page.
 */
function ExportCsvButton({ filters }: { readonly filters: PaymentsFilters }) {
  const { t } = useTranslation()
  const canExport = useHasPermission('payments', 'export')
  const [busy, setBusy] = useState(false)
  if (!canExport) return null

  const exportNow = async (): Promise<void> => {
    setBusy(true)
    try {
      // No page: the file is every row the filter matches.
      const params = filtersToApiParams(filters, 1)
      params.delete('limit')
      params.delete('offset')
      await downloadCsv({
        path: '/admin/payments/transactions/export.csv',
        filename: 'payments.csv',
        params: Object.fromEntries(params.entries()),
      })
      toast.success(t('paymentsPage.export.started'))
    } catch (error) {
      toast.error(getErrorMessage(error, t('paymentsPage.export.failed')))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      className="h-7 text-xs"
      disabled={busy}
      onClick={() => void exportNow()}
    >
      {busy ? (
        <Loader2 className="mr-1 h-3 w-3 animate-spin" aria-hidden="true" />
      ) : (
        <Download className="mr-1 h-3 w-3" aria-hidden="true" />
      )}
      {t('paymentsPage.export.action')}
    </Button>
  )
}


