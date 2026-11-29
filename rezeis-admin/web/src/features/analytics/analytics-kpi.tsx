/**
 * A KPI tile, as the charts board draws it (owner, 22.11.2026): the label, the
 * change against the previous window of the same length as a badge in the
 * corner, the figure, and the window as a filled sparkline that ends in a dot.
 *
 * The change is coloured by whether it is good news — up is good for revenue,
 * bad for churn — and always carries an arrow and a signed number, so it never
 * rests on colour alone. What it is compared with («к предыдущим 30 дням») is
 * part of the badge for a screen reader and in its title for the pointer; the
 * page's period switch states the window for the eye. The sparkline is
 * decoration (the number and the change say it all) and is hidden from screen
 * readers.
 */
import { type ComponentType, type JSX, type ReactNode, type SVGProps, useId } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react'

import { Card } from '@/components/ui/card'
import { InfoTip } from '@/components/ui/info-tip'
import { cn } from '@/lib/utils'

import type { Delta } from './analytics-format'
import { type AnalyticsRule, GHOST_DASH, withRule } from './analytics-chart-support'
import { ACCENT, GHOST } from './analytics-palette'

/**
 * The badge per tone. Good and bad are statuses and keep their colours on every
 * theme — the green, and the theme's own `--destructive`; a change that is
 * neither good nor bad is the muted ink.
 */
const BADGE_CLASS: Readonly<Record<Delta['tone'], string>> = {
  good: 'border-emerald-600/30 bg-emerald-500/10 text-emerald-700 dark:border-emerald-400/30 dark:text-emerald-400',
  bad: 'border-destructive/35 bg-destructive/10 text-destructive',
  neutral: 'border-border bg-muted/60 text-muted-foreground',
}

export interface KpiTileProps {
  readonly label: string
  readonly info?: string
  /** The counting rule the figure follows, appended to its (i). */
  readonly rule?: AnalyticsRule
  /** Drawn in the corner when there is no change to put there. */
  readonly icon: ComponentType<SVGProps<SVGSVGElement>>
  /** The figure, formatted. `null` draws a dash (and `subtitle` says why). */
  readonly value: string | null
  /** Left out for a figure that has nothing to be compared with. */
  readonly delta?: Delta
  /** `points` for a rate: «+2,5 п. п.». */
  readonly deltaUnit?: 'percent' | 'points'
  /** «к предыдущим 30 дням». */
  readonly comparison?: string
  readonly subtitle?: ReactNode
  readonly current?: readonly (number | null)[]
  readonly previous?: readonly (number | null)[]
  /** `auto` for a stock that never nears zero (subscriptions in force). */
  readonly baseline?: 'zero' | 'auto'
  readonly id: string
}

export function KpiTile({
  label,
  info,
  rule,
  icon: Icon,
  value,
  delta,
  deltaUnit = 'percent',
  comparison,
  subtitle,
  current,
  previous,
  baseline = 'zero',
  id,
}: KpiTileProps): JSX.Element {
  const { t } = useTranslation()
  return (
    <Card className="flex min-w-0 flex-col gap-1.5 p-4" data-kpi={id} data-kpi-rule={rule}>
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {/* Wraps rather than cuts: a label is never «Получили пробный пер…». */}
          <p className="text-[13px] font-medium leading-tight text-muted-foreground">{label}</p>
          {info !== undefined && <InfoTip label={t('analyticsPage.common.aboutLabel', { title: label })}>{withRule(t, info, rule)}</InfoTip>}
        </div>
        {delta !== undefined ? (
          <DeltaBadge delta={delta} unit={deltaUnit} comparison={comparison ?? ''} />
        ) : (
          <Icon className="size-4 shrink-0 text-muted-foreground/70" aria-hidden="true" />
        )}
      </div>
      <p className="truncate text-2xl font-semibold leading-tight tracking-[-0.02em] tabular-nums" data-kpi-value="">
        {value ?? '—'}
      </p>
      {current !== undefined && <Sparkline current={current} previous={previous} baseline={baseline} className="mt-1 h-10 w-full" />}
      {subtitle !== undefined && <p className="text-xs text-muted-foreground">{subtitle}</p>}
    </Card>
  )
}

/** The change as words: «+12 %», «+2,5 п. п.», «раньше не было», «без изменений», «не с чем сравнить». */
function deltaText(t: TFunction, delta: Delta, unit: 'percent' | 'points'): string {
  switch (delta.kind) {
    case 'up':
    case 'down':
      return unit === 'points' ? t('analyticsPage.delta.points', { value: delta.text }) : delta.text
    case 'new':
      return t('analyticsPage.delta.new')
    case 'flat':
      return t('analyticsPage.delta.flat')
    default:
      return t('analyticsPage.delta.none')
  }
}

/**
 * The change in the tile's corner. Its words are the whole sentence for a
 * screen reader — «+10 % к предыдущим 30 дням», a real space between the two,
 * or read aloud it is one word — and the comparison is in its title too.
 */
export function DeltaBadge({
  delta,
  unit,
  comparison,
}: {
  readonly delta: Delta
  readonly unit: 'percent' | 'points'
  readonly comparison: string
}): JSX.Element {
  const { t } = useTranslation()
  const Arrow = delta.kind === 'up' || delta.kind === 'new' ? ArrowUpRight : delta.kind === 'down' ? ArrowDownRight : Minus
  const text = deltaText(t, delta, unit)
  const compared = delta.kind !== 'none' && comparison !== ''
  return (
    <p
      className={cn(
        'inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-[11px] font-medium leading-4 tabular-nums',
        // Figures in the mono face, as everywhere on the charts; words in the text face.
        (delta.kind === 'up' || delta.kind === 'down') && 'font-mono',
        BADGE_CLASS[delta.tone],
      )}
      title={compared ? `${text} ${comparison}` : text}
      data-kpi-delta={delta.kind}
      data-kpi-tone={delta.tone}
    >
      {delta.kind !== 'none' && <Arrow className="size-3 shrink-0" aria-hidden="true" />}
      <span>{text}</span>
      {compared && <span className="sr-only">{` ${comparison}`}</span>}
    </p>
  )
}

/** A point of the sparkline on its 0–100 × 0–30 box. */
interface SparkPoint {
  readonly x: number
  readonly y: number
}

/**
 * The runs of `values` with no gap in them, as points on the box: a missing
 * value ends a run, so neither the line nor the area bridges it.
 */
function sparkRuns(values: readonly (number | null)[], length: number, low: number, high: number): SparkPoint[][] {
  const span = high - low || 1
  const step = length <= 1 ? 0 : 100 / (length - 1)
  const runs: SparkPoint[][] = []
  let run: SparkPoint[] = []
  values.forEach((value, index) => {
    if (value === null || !Number.isFinite(value)) {
      if (run.length > 0) runs.push(run)
      run = []
      return
    }
    run.push({ x: index * step, y: 29 - ((value - low) / span) * 26 })
  })
  if (run.length > 0) runs.push(run)
  return runs
}

const num = (value: number): string => value.toFixed(2)
const xy = (point: SparkPoint): string => `${num(point.x)} ${num(point.y)}`

/**
 * The curve through one run after its first point, as the board draws its
 * lines: a monotone cubic (Fritsch–Carlson), which bends smoothly between the
 * values yet never overshoots them — a day with no sales never dips below zero
 * on its way to the next one, as a free spline's would.
 */
function curveThrough(run: readonly SparkPoint[]): string {
  const n = run.length
  if (n < 2) return ''
  if (n === 2) return `L${xy(run[1] as SparkPoint)}`
  const at = (index: number): SparkPoint => run[index] as SparkPoint
  const dx: number[] = []
  const slope: number[] = []
  for (let index = 0; index < n - 1; index += 1) {
    dx.push(at(index + 1).x - at(index).x)
    slope.push((at(index + 1).y - at(index).y) / (dx[index] || 1))
  }
  const tangent: number[] = run.map((_, index) => {
    if (index === 0) return slope[0] as number
    if (index === n - 1) return slope[n - 2] as number
    const before = slope[index - 1] as number
    const after = slope[index] as number
    return before * after <= 0 ? 0 : (before + after) / 2
  })
  for (let index = 0; index < n - 1; index += 1) {
    const s = slope[index] as number
    if (s === 0) {
      tangent[index] = 0
      tangent[index + 1] = 0
      continue
    }
    const a = (tangent[index] as number) / s
    const b = (tangent[index + 1] as number) / s
    const h = a * a + b * b
    if (h > 9) {
      const k = 3 / Math.sqrt(h)
      tangent[index] = k * a * s
      tangent[index + 1] = k * b * s
    }
  }
  let path = ''
  for (let index = 0; index < n - 1; index += 1) {
    const from = at(index)
    const to = at(index + 1)
    const third = (dx[index] as number) / 3
    path += `C${num(from.x + third)} ${num(from.y + (tangent[index] as number) * third)} ${num(to.x - third)} ${num(to.y - (tangent[index + 1] as number) * third)} ${xy(to)} `
  }
  return path.trim()
}

function linePath(runs: readonly SparkPoint[][]): string {
  return runs.map((run) => `M${xy(run[0] as SparkPoint)} ${curveThrough(run)}`.trim()).join(' ')
}

/** Each run closed down to the bottom of the box: the fill under the line. A lone point has no area. */
function areaPath(runs: readonly SparkPoint[][]): string {
  return runs
    .filter((run) => run.length > 1)
    .map((run) => {
      const first = run[0] as SparkPoint
      const last = run[run.length - 1] as SparkPoint
      return `M${num(first.x)} 30 L${xy(first)} ${curveThrough(run)} L${num(last.x)} 30 Z`
    })
    .join(' ')
}

/**
 * Both windows on one scale: the current one in the accent over a fill that
 * fades to the card, ending in a dot at its newest value; the previous one as a
 * faint dashed line behind it, aligned bar for bar.
 *
 * The box stretches to the tile (`preserveAspectRatio="none"`), which would
 * squash a circle drawn in it into an ellipse: the dot is a round box of its
 * own, placed over the svg at the end point's share of the width and height.
 */
export function Sparkline({
  current,
  previous,
  baseline,
  className,
}: {
  readonly current: readonly (number | null)[]
  readonly previous?: readonly (number | null)[]
  readonly baseline: 'zero' | 'auto'
  readonly className?: string
}): JSX.Element {
  // `useId` spells ids with characters a `url(#…)` reference does not take.
  const fillId = `kpi-spark-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const values = [...current, ...(previous ?? [])].filter((value): value is number => value !== null && Number.isFinite(value))
  const high = values.length === 0 ? 1 : Math.max(...values)
  const lowest = values.length === 0 ? 0 : Math.min(...values)
  const low = baseline === 'zero' ? Math.min(0, lowest) : lowest - (high - lowest) * 0.15
  const length = Math.max(current.length, previous?.length ?? 0)
  const runs = sparkRuns(current, length, low, high)
  const end = runs.at(-1)?.at(-1)
  return (
    <div className={cn('relative', className)} aria-hidden="true" data-sparkline="">
      <svg viewBox="0 0 100 30" preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible">
        <defs>
          <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={ACCENT} stopOpacity={0.24} />
            <stop offset="100%" stopColor={ACCENT} stopOpacity={0} />
          </linearGradient>
        </defs>
        {previous !== undefined && (
          <path
            d={linePath(sparkRuns(previous, length, low, high))}
            fill="none"
            stroke={GHOST}
            strokeOpacity={0.5}
            strokeWidth={1.25}
            strokeDasharray={GHOST_DASH}
            vectorEffect="non-scaling-stroke"
            strokeLinejoin="round"
            data-sparkline-previous=""
          />
        )}
        <path d={areaPath(runs)} fill={`url(#${fillId})`} stroke="none" data-sparkline-area="" />
        <path
          d={linePath(runs)}
          fill="none"
          stroke={ACCENT}
          strokeWidth={1.75}
          vectorEffect="non-scaling-stroke"
          strokeLinejoin="round"
          strokeLinecap="round"
          data-sparkline-current=""
        />
      </svg>
      {end !== undefined && (
        <span
          className="absolute size-[7px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary ring-2 ring-card"
          style={{ left: `${end.x}%`, top: `${(end.y / 30) * 100}%` }}
          data-sparkline-end=""
        />
      )}
    </div>
  )
}
