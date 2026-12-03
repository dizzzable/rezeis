/**
 * «Удержание»: who is about to go, how each signup month keeps paying, and
 * what a paying customer is worth over their lifetime. None of it depends on
 * the period buttons — each card says its own horizon.
 *
 * «Истекают в ближайшие 30 дней» is the one to act on: the paid subscriptions
 * that will end with nothing charged are the list for reminders and offers,
 * drawn at the bottom of every bar in the strongest colour.
 */
import { type JSX, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { CalendarClock, Grid3x3, Layers, RefreshCw } from 'lucide-react'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { TFunction } from 'i18next'

import { cn } from '@/lib/utils'

import {
  type AutopayOutcomes,
  type AutopayReport,
  type CohortRow,
  type ExpiringReport,
  getAnalyticsCohorts,
  getAutopayReport,
  getExpiring,
  getLtvDistribution,
  getPaidCohorts,
  type LtvReport,
  type PaidCohortReport,
} from './analytics-api'
import {
  ChartCard,
  DataTable,
  EmptyState,
  MoneyNote,
  QueryBody,
  type SegmentShapeProps,
  StackSegment,
  TooltipCard,
  ZoneNote,
} from './analytics-chart-kit'
import {
  AXIS_LINE,
  AXIS_TICK,
  BAR_CURSOR,
  BAR_MAX,
  COUNT_AXIS_WIDTH,
  GRID_DASH,
  GRID_STROKE,
  hoveredRow,
  type RechartsTooltipProps,
  SWEEP_MS,
  useChartEntrance,
} from './analytics-chart-support'
import { FirstPaymentLtvCard } from './analytics-first-payment-ltv-card'
import { formatCohortMonth, formatCount, formatDay, formatMoney, formatPercent } from './analytics-format'
import { ACCENT, EXPIRING_COLORS, GHOST, heatColor, heatInk } from './analytics-palette'

/** Bottom to top: the subscriptions that need the operator sit on the baseline. */
const SEGMENTS = ['manual', 'autopay', 'trial'] as const
type Segment = (typeof SEGMENTS)[number]

export function RetentionTab({ played }: { readonly played: Set<string> }): JSX.Element {
  const expiring = useQuery({ queryKey: ['analytics', 'expiring'], queryFn: getExpiring, staleTime: 60_000 })
  const autopay = useQuery({ queryKey: ['analytics', 'autopay'], queryFn: getAutopayReport, staleTime: 5 * 60_000 })
  const cohorts = useQuery({ queryKey: ['analytics', 'cohorts'], queryFn: getAnalyticsCohorts, staleTime: 5 * 60_000 })
  const paidCohorts = useQuery({ queryKey: ['analytics', 'paid-cohorts'], queryFn: getPaidCohorts, staleTime: 5 * 60_000 })
  const ltv = useQuery({ queryKey: ['analytics', 'ltv'], queryFn: getLtvDistribution, staleTime: 5 * 60_000 })

  return (
    <div className="@container space-y-4" data-analytics-tab="retention">
      <ZoneNote fallback={expiring.data?.timeZoneFallback === true} />
      <ExpiringCard query={expiring} played={played} />
      <AutopayCard query={autopay} />
      <CohortCard query={cohorts} />
      <PaidCohortCard query={paidCohorts} />
      <LtvCard query={ltv} played={played} />
      <FirstPaymentLtvCard played={played} />
    </div>
  )
}

// ── Ending in the coming 30 days ────────────────────────────────────────────

type ExpiringRow = { readonly index: number; readonly axis: string; readonly heading: string } & Record<Segment, number>

function ExpiringCard({
  query,
  played,
}: {
  readonly query: { readonly data: ExpiringReport | undefined; readonly isLoading: boolean; readonly isError: boolean }
  readonly played: Set<string>
}): JSX.Element {
  const { t } = useTranslation()
  const title = t('analyticsPage.retention.expiring.title')
  const report = query.data
  const rows: ExpiringRow[] = useMemo(
    () =>
      (report?.days ?? []).map((day, index) => ({
        index,
        axis: formatDay(day.date, 'axis'),
        heading: formatDay(day.date, 'full'),
        manual: day.manual,
        autopay: day.autopay,
        trial: day.trial,
      })),
    [report],
  )
  const label = (segment: Segment): string => t(`analyticsPage.retention.expiring.${segment}`)
  const total = report === undefined ? 0 : report.totals.manual + report.totals.autopay + report.totals.trial

  return (
    <ChartCard
      id="retention-expiring"
      title={title}
      icon={<CalendarClock className="size-4 text-muted-foreground" aria-hidden="true" />}
      info={t('analyticsPage.retention.expiring.info')}
      description={t('analyticsPage.retention.expiring.description')}
      table={
        report === undefined || total === 0 ? undefined : (
          <DataTable
            caption={title}
            columns={[
              { key: 'day', label: t('analyticsPage.common.day') },
              ...SEGMENTS.map((segment) => ({ key: segment, label: label(segment), numeric: true })),
            ]}
            rows={rows
              .filter((row) => row.manual + row.autopay + row.trial > 0)
              .map((row) => ({
                key: String(row.index),
                day: row.heading,
                manual: formatCount(row.manual),
                autopay: formatCount(row.autopay),
                trial: formatCount(row.trial),
              }))}
          />
        )
      }
    >
      <QueryBody query={query} height="h-72">
        {(data) =>
          total === 0 ? (
            <EmptyState className="h-72">{t('analyticsPage.retention.expiring.empty', { count: data.horizonDays })}</EmptyState>
          ) : (
            <ExpiringChart rows={rows} report={data} played={played} label={label} />
          )
        }
      </QueryBody>
    </ChartCard>
  )
}

function ExpiringChart({
  rows,
  report,
  played,
  label,
}: {
  readonly rows: readonly ExpiringRow[]
  readonly report: ExpiringReport
  readonly played: Set<string>
  readonly label: (segment: Segment) => string
}): JSX.Element {
  const { t } = useTranslation()
  const chartRef = useRef<HTMLDivElement>(null)
  const entrance = useChartEntrance('retention.expiring', played, chartRef)
  return (
    <div className="space-y-3">
      <ul className="grid grid-cols-1 gap-x-6 gap-y-2 @min-[40rem]:grid-cols-3" data-expiring-totals="">
        {SEGMENTS.map((segment) => (
          <li key={segment} className="flex items-baseline gap-2" data-expiring-segment={segment}>
            <span aria-hidden="true" className="size-2.5 shrink-0 translate-y-px rounded-[2px]" style={{ backgroundColor: EXPIRING_COLORS[segment] }} />
            <span className="text-xl font-semibold">{formatCount(report.totals[segment])}</span>{' '}
            <span className="text-xs text-muted-foreground">{label(segment)}</span>
          </li>
        ))}
      </ul>
      <div ref={chartRef} className="h-64" data-chart="retention-expiring">
        {entrance.show && (
          <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0}>
            <BarChart data={rows as ExpiringRow[]} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barCategoryGap="20%">
              <CartesianGrid vertical={false} stroke={GRID_STROKE} strokeDasharray={GRID_DASH} />
              <XAxis dataKey="axis" tick={AXIS_TICK} tickLine={false} axisLine={AXIS_LINE} minTickGap={16} />
              <YAxis tick={AXIS_TICK} tickLine={false} axisLine={false} width={COUNT_AXIS_WIDTH} allowDecimals={false} tickFormatter={(value: number) => formatCount(value, { compact: true })} />
              <Tooltip
                cursor={BAR_CURSOR}
                isAnimationActive={false}
                content={(props: RechartsTooltipProps) => {
                  const row = hoveredRow<ExpiringRow>(props)
                  if (row === null) return null
                  const sum = row.manual + row.autopay + row.trial
                  return (
                    <TooltipCard
                      heading={row.heading}
                      rows={[...SEGMENTS].reverse().map((segment) => ({
                        key: segment,
                        name: label(segment),
                        value: formatCount(row[segment]),
                        color: EXPIRING_COLORS[segment],
                        shape: 'rect' as const,
                      }))}
                      footer={t('analyticsPage.retention.expiring.dayTotal', { count: sum })}
                    />
                  )
                }}
              />
              {SEGMENTS.map((segment) => (
                <Bar
                  key={segment}
                  dataKey={segment}
                  name={label(segment)}
                  stackId="expiring"
                  fill={EXPIRING_COLORS[segment]}
                  shape={(props: SegmentShapeProps) => <StackSegment {...props} order={SEGMENTS} segment={segment} />}
                  maxBarSize={BAR_MAX}
                  isAnimationActive={entrance.animate}
                  animationDuration={SWEEP_MS}
                />
              ))}
            </BarChart>
          </ResponsiveContainer>
        )}
      </div>
    </div>
  )
}

// ── Autopay ──────────────────────────────────────────────────────────────────

const OUTCOMES = ['early', 'firstDays', 'later', 'gone'] as const

function outcomeTotal(outcomes: AutopayOutcomes): number {
  return outcomes.early + outcomes.firstDays + outcomes.later + outcomes.gone
}

/**
 * «Автоплатёж»: the share of paying clients with autopay on, and — for the paid
 * periods that ended a month to four months ago — what the client did next,
 * side by side for the ones that had autopay when the period ended and the ones
 * that did not.
 */
function AutopayCard({
  query,
}: {
  readonly query: { readonly data: AutopayReport | undefined; readonly isLoading: boolean; readonly isError: boolean }
}): JSX.Element {
  const { t } = useTranslation()
  const report = query.data
  return (
    <ChartCard
      id="retention-autopay"
      title={t('analyticsPage.retention.autopay.title')}
      icon={<RefreshCw className="size-4 text-muted-foreground" aria-hidden="true" />}
      info={t('analyticsPage.retention.autopay.info', { from: report?.fromDaysAgo ?? 120, to: report?.toDaysAgo ?? 30 })}
      description={t('analyticsPage.retention.autopay.description')}
    >
      <QueryBody query={query} height="h-64">
        {(data) =>
          data.payingClients === 0 && outcomeTotal(data.withAutopayPeriods) + outcomeTotal(data.withoutAutopayPeriods) === 0 ? (
            <EmptyState className="h-40">{t('analyticsPage.retention.autopay.empty', { from: data.fromDaysAgo, to: data.toDaysAgo })}</EmptyState>
          ) : (
            <AutopayBody report={data} />
          )
        }
      </QueryBody>
    </ChartCard>
  )
}

function AutopayBody({ report }: { readonly report: AutopayReport }): JSX.Element {
  const { t } = useTranslation()
  const share = report.payingClients === 0 ? 0 : report.withAutopay / report.payingClients
  const groups = [
    { key: 'with', label: t('analyticsPage.retention.autopay.withAutopay'), outcomes: report.withAutopayPeriods, color: ACCENT },
    { key: 'without', label: t('analyticsPage.retention.autopay.withoutAutopay'), outcomes: report.withoutAutopayPeriods, color: GHOST },
  ] as const
  const outcomeLabel = (outcome: (typeof OUTCOMES)[number]): string => {
    switch (outcome) {
      case 'early':
        return t('analyticsPage.retention.autopay.early')
      case 'firstDays':
        return t('analyticsPage.retention.autopay.firstDays', { count: report.firstDays })
      case 'later':
        return t('analyticsPage.retention.autopay.later', { from: report.firstDays + 1, to: report.laterDays })
      case 'gone':
        return t('analyticsPage.retention.autopay.gone', { count: report.laterDays })
    }
  }
  return (
    <div className="space-y-4" data-autopay="">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1" data-autopay-share="">
        <span className="text-3xl font-semibold tabular-nums">{formatPercent(share)}</span>
        <span className="text-sm text-muted-foreground">
          {t('analyticsPage.retention.autopay.shareOf', { with: formatCount(report.withAutopay), total: formatCount(report.payingClients) })}
        </span>
      </div>
      <div className="grid gap-x-8 gap-y-5 @min-[40rem]:grid-cols-2">
        {groups.map((group) => {
          const total = outcomeTotal(group.outcomes)
          return (
            <section key={group.key} aria-label={group.label} data-autopay-group={group.key} className="space-y-2">
              <h4 className="flex flex-wrap items-baseline justify-between gap-x-2 text-sm font-medium">
                <span className="flex items-center gap-2">
                  <span aria-hidden="true" className="size-2.5 shrink-0 rounded-[2px]" style={{ backgroundColor: group.color }} />
                  {group.label}
                </span>
                <span className="text-xs font-normal text-muted-foreground">{t('analyticsPage.retention.autopay.periods', { count: total })}</span>
              </h4>
              <ul className="space-y-2">
                {OUTCOMES.map((outcome) => {
                  const count = group.outcomes[outcome]
                  const ratio = total === 0 ? 0 : count / total
                  return (
                    <li key={outcome} data-autopay-outcome={outcome}>
                      <div className="flex items-baseline justify-between gap-3 text-sm">
                        <span>{outcomeLabel(outcome)}</span>
                        <span className="tabular-nums">
                          <span className="font-medium">{total === 0 ? '—' : formatPercent(ratio)}</span>{' '}
                          <span className="text-xs text-muted-foreground">{formatCount(count)}</span>
                        </span>
                      </div>
                      <div aria-hidden="true" className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
                        <div className="h-full rounded-full" style={{ width: `${Math.round(ratio * 100)}%`, backgroundColor: group.color }} />
                      </div>
                    </li>
                  )
                })}
              </ul>
            </section>
          )
        })}
      </div>
      <p className="text-xs text-muted-foreground" data-autopay-footnote="">
        {t('analyticsPage.retention.autopay.footnote')}
      </p>
    </div>
  )
}

// ── Cohorts as a heatmap ─────────────────────────────────────────────────────

function CohortCard({
  query,
}: {
  readonly query: { readonly data: readonly CohortRow[] | undefined; readonly isLoading: boolean; readonly isError: boolean }
}): JSX.Element {
  const { t } = useTranslation()
  return (
    <ChartCard
      id="retention-cohorts"
      title={t('analyticsPage.retention.cohorts.title')}
      icon={<Grid3x3 className="size-4 text-muted-foreground" aria-hidden="true" />}
      info={t('analyticsPage.retention.cohorts.info')}
      rule="money"
      description={t('analyticsPage.retention.cohorts.description')}
    >
      <QueryBody query={query} height="h-72">
        {(rows) =>
          rows.every((row) => row.cohortSize === 0) ? (
            <EmptyState className="h-48">{t('analyticsPage.retention.cohorts.empty')}</EmptyState>
          ) : (
            <CohortHeatmap
              kind="registration"
              rows={rows.map((row) => ({ cohort: row.cohort, cohortSize: row.cohortSize, cells: row.retentionByMonth }))}
              firstMonth={0}
              labels={{
                title: t('analyticsPage.retention.cohorts.title'),
                cohortColumn: t('analyticsPage.retention.cohorts.cohortColumn'),
                sizeColumn: t('analyticsPage.retention.cohorts.sizeColumn'),
                monthAfter: (count) => t('analyticsPage.retention.cohorts.monthAfter', { count }),
                monthsAfter: t('analyticsPage.retention.cohorts.monthsAfter'),
                notYet: '',
              }}
            />
          )
        }
      </QueryBody>
    </ChartCard>
  )
}

/**
 * «Удержание по месяцу первой оплаты»: the same table, the other cohort — the
 * clients of each month of first payment, and the share still covered by a paid
 * subscription 1…12 months on.
 */
function PaidCohortCard({
  query,
}: {
  readonly query: { readonly data: PaidCohortReport | undefined; readonly isLoading: boolean; readonly isError: boolean }
}): JSX.Element {
  const { t } = useTranslation()
  return (
    <ChartCard
      id="retention-paid-cohorts"
      title={t('analyticsPage.retention.paidCohorts.title')}
      icon={<Grid3x3 className="size-4 text-muted-foreground" aria-hidden="true" />}
      info={t('analyticsPage.retention.paidCohorts.info', { grace: query.data?.graceDays ?? 4 })}
      rule="money"
      description={t('analyticsPage.retention.paidCohorts.description')}
    >
      <QueryBody query={query} height="h-72">
        {(report) =>
          report.cohorts.every((row) => row.cohortSize === 0) ? (
            <EmptyState className="h-48">{t('analyticsPage.retention.paidCohorts.empty')}</EmptyState>
          ) : (
            <CohortHeatmap
              kind="first-payment"
              rows={report.cohorts.map((row) => ({ cohort: row.cohort, cohortSize: row.cohortSize, cells: row.retentionByMonth }))}
              firstMonth={1}
              labels={{
                title: t('analyticsPage.retention.paidCohorts.title'),
                cohortColumn: t('analyticsPage.retention.paidCohorts.cohortColumn'),
                sizeColumn: t('analyticsPage.retention.paidCohorts.sizeColumn'),
                monthAfter: (count) => t('analyticsPage.retention.paidCohorts.monthAfter', { count }),
                monthsAfter: t('analyticsPage.retention.paidCohorts.monthsAfter'),
                notYet: t('analyticsPage.retention.paidCohorts.notYet'),
              }}
            />
          )
        }
      </QueryBody>
    </ChartCard>
  )
}

interface HeatmapRow {
  readonly cohort: string
  readonly cohortSize: number
  /** `cells[k]` is the share `firstMonth + k` months after the cohort's event; `null`: that date has not come. */
  readonly cells: readonly (number | null)[]
}

interface HeatmapLabels {
  readonly title: string
  readonly cohortColumn: string
  readonly sizeColumn: string
  readonly monthAfter: (count: number) => string
  readonly monthsAfter: string
  /** What an empty cell stands for, for a screen reader; empty when the table has no such cell. */
  readonly notYet: string
}

/**
 * A table, because it is one: every cell prints its percentage, and the colour
 * behind it only helps the eye find the strong and the weak months. The shade
 * is relative to the strongest cell of the table (said in the scale below it).
 */
function CohortHeatmap({
  rows,
  firstMonth,
  labels,
  kind,
}: {
  readonly rows: readonly HeatmapRow[]
  /** The month number of the first column: 0 for sign-ups (the same month), 1 for first payments. */
  readonly firstMonth: number
  readonly labels: HeatmapLabels
  readonly kind: 'registration' | 'first-payment'
}): JSX.Element {
  const months = Math.max(1, ...rows.map((row) => row.cells.length))
  const max = Math.max(0, ...rows.flatMap((row) => row.cells.map((cell) => cell ?? 0)))
  // A month nobody signed up in has nothing to show.
  const visible = rows.filter((row) => row.cohortSize > 0)
  return (
    <div className="space-y-3">
      {/* `relative`: the screen-reader labels of the month columns are positioned
          boxes, and without a positioned scroll box they escape it — on a phone
          the far columns' labels widened the whole page by 335 px. */}
      <div className="relative overflow-x-auto">
        <table className="w-full border-separate border-spacing-0.5 text-xs" data-cohort-table="" data-cohort-kind={kind}>
          <caption className="sr-only">{labels.title}</caption>
          <thead>
            <tr className="text-muted-foreground">
              <th scope="col" className="px-2 py-1.5 text-left font-medium">{labels.cohortColumn}</th>
              <th scope="col" className="px-2 py-1.5 text-right font-medium">{labels.sizeColumn}</th>
              {Array.from({ length: months }, (_, index) => (
                <th key={index} scope="col" className="min-w-11 px-1 py-1.5 text-center font-medium tabular-nums">
                  <span className="sr-only">{labels.monthAfter(firstMonth + index)}</span>
                  <span aria-hidden="true">{firstMonth + index}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => (
              <tr key={row.cohort} data-cohort={row.cohort}>
                <th scope="row" className="whitespace-nowrap px-2 py-1.5 text-left font-medium">{formatCohortMonth(row.cohort)}</th>
                <td className="px-2 py-1.5 text-right tabular-nums text-muted-foreground">{formatCount(row.cohortSize)}</td>
                {Array.from({ length: months }, (_, index) => {
                  const value = row.cells[index]
                  if (value === undefined || value === null) {
                    return <td key={index} aria-hidden="true" title={labels.notYet === '' ? undefined : labels.notYet} />
                  }
                  return (
                    <td
                      key={index}
                      className={cn('rounded-[3px] px-1 py-1.5 text-center tabular-nums', value === 0 && 'text-muted-foreground')}
                      style={{ backgroundColor: heatColor(max === 0 ? 0 : value / max), color: heatInk(max === 0 ? 0 : value / max) }}
                      data-cohort-cell={firstMonth + index}
                    >
                      {formatPercent(value)}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground" data-cohort-scale="">
        <span>{labels.monthsAfter}</span>
        <span className="ml-auto flex items-center gap-2">
          <span>{formatPercent(0)}</span>
          <span
            aria-hidden="true"
            className="h-2.5 w-28 rounded-[2px]"
            style={{
              backgroundImage: `linear-gradient(to right, ${heatColor(0.000001)}, ${heatColor(1)})`,
            }}
          />
          <span>{formatPercent(max)}</span>
        </span>
      </div>
    </div>
  )
}

// ── Lifetime value ──────────────────────────────────────────────────────────

interface LtvRow {
  readonly index: number
  readonly axis: string
  readonly heading: string
  readonly users: number
}

function LtvCard({
  query,
  played,
}: {
  readonly query: { readonly data: LtvReport | undefined; readonly isLoading: boolean; readonly isError: boolean }
  readonly played: Set<string>
}): JSX.Element {
  const { t } = useTranslation()
  const title = t('analyticsPage.retention.ltv.title')
  return (
    <ChartCard
      id="retention-ltv"
      title={title}
      icon={<Layers className="size-4 text-muted-foreground" aria-hidden="true" />}
      info={t('analyticsPage.retention.ltv.info')}
      rule="money"
      description={t('analyticsPage.retention.ltv.description')}
      table={
        query.data === undefined || query.data.buckets.length === 0 ? undefined : (
          <DataTable
            caption={title}
            columns={[
              { key: 'range', label: t('analyticsPage.retention.ltv.rangeColumn') },
              { key: 'users', label: t('analyticsPage.retention.ltv.usersColumn'), numeric: true },
            ]}
            rows={ltvRows(query.data, t).map((row) => ({ key: String(row.index), range: row.heading, users: formatCount(row.users) }))}
          />
        )
      }
    >
      <QueryBody query={query} height="h-64">
        {(report) =>
          report.buckets.length === 0 ? (
            <EmptyState className="h-48">{t('analyticsPage.retention.ltv.empty')}</EmptyState>
          ) : (
            <div className="grid gap-6 @min-[56rem]:grid-cols-[minmax(0,1fr)_14rem]">
              <LtvChart report={report} played={played} />
              <LtvStats report={report} />
            </div>
          )
        }
      </QueryBody>
    </ChartCard>
  )
}

function ltvRows(report: LtvReport, t: TFunction): LtvRow[] {
  const currency = report.money.currency
  return report.buckets.map((bucket, index) => {
    const from = formatMoney(bucket.from, currency, { compact: true })
    const to = bucket.to === null ? null : formatMoney(bucket.to, currency, { compact: true })
    return {
      index,
      axis: to === null ? t('analyticsPage.retention.ltv.fromShort', { from }) : from,
      heading: to === null ? t('analyticsPage.retention.ltv.from', { from }) : t('analyticsPage.retention.ltv.range', { from, to }),
      users: bucket.users,
    }
  })
}

function LtvChart({ report, played }: { readonly report: LtvReport; readonly played: Set<string> }): JSX.Element {
  const { t } = useTranslation()
  const chartRef = useRef<HTMLDivElement>(null)
  const entrance = useChartEntrance('retention.ltv', played, chartRef)
  const rows = useMemo(() => ltvRows(report, t), [report, t])
  return (
    <div className="space-y-2">
      <MoneyNote money={report.money} />
      <div ref={chartRef} className="h-56" data-chart="retention-ltv">
        {entrance.show && (
          <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0}>
            {/* A histogram: equal bins that touch, 2 px of card between them. */}
            <BarChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barCategoryGap={2}>
              <CartesianGrid vertical={false} stroke={GRID_STROKE} strokeDasharray={GRID_DASH} />
              <XAxis dataKey="axis" tick={AXIS_TICK} tickLine={false} axisLine={AXIS_LINE} interval="preserveStartEnd" minTickGap={8} />
              <YAxis tick={AXIS_TICK} tickLine={false} axisLine={false} width={COUNT_AXIS_WIDTH} allowDecimals={false} tickFormatter={(value: number) => formatCount(value, { compact: true })} />
              <Tooltip
                cursor={BAR_CURSOR}
                isAnimationActive={false}
                content={(props: RechartsTooltipProps) => {
                  const row = hoveredRow<LtvRow>(props)
                  if (row === null) return null
                  return (
                    <TooltipCard
                      heading={row.heading}
                      rows={[
                        {
                          key: 'users',
                          name: t('analyticsPage.retention.ltv.usersColumn'),
                          value: formatCount(row.users),
                          color: ACCENT,
                          shape: 'rect',
                          note: formatPercent(report.stats.payers === 0 ? 0 : row.users / report.stats.payers),
                        },
                      ]}
                    />
                  )
                }}
              />
              <Bar
                dataKey="users"
                name={t('analyticsPage.retention.ltv.usersColumn')}
                fill={ACCENT}
                radius={[4, 4, 0, 0]}
                isAnimationActive={entrance.animate}
                animationDuration={SWEEP_MS}
              />
            </BarChart>
          </ResponsiveContainer>
        )}
      </div>
    </div>
  )
}

function LtvStats({ report }: { readonly report: LtvReport }): JSX.Element {
  const { t } = useTranslation()
  const currency = report.money.currency
  const money = (value: number | null): string => (value === null ? '—' : formatMoney(value, currency))
  const stats = [
    { key: 'payers', label: t('analyticsPage.retention.ltv.payers'), value: formatCount(report.stats.payers) },
    { key: 'median', label: t('analyticsPage.retention.ltv.median'), value: money(report.stats.median) },
    { key: 'mean', label: t('analyticsPage.retention.ltv.mean'), value: money(report.stats.mean) },
    { key: 'p90', label: t('analyticsPage.retention.ltv.p90'), value: money(report.stats.p90) },
  ]
  return (
    <dl className="grid grid-cols-2 content-start gap-x-4 gap-y-3 @min-[56rem]:grid-cols-1" data-ltv-stats="">
      {stats.map((stat) => (
        <div key={stat.key}>
          <dt className="text-xs text-muted-foreground">{stat.label}</dt>
          <dd className="text-lg font-semibold">{stat.value}</dd>
        </div>
      ))}
    </dl>
  )
}
