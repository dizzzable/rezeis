import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { TrendingUp, ShoppingBag, Users } from 'lucide-react'

import { api } from '@/lib/api'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Badge } from '@/components/ui/badge'
import {
  StatsPeriodFilter,
  type StatsPeriod,
} from '@/features/shared/stats-period-filter'

interface AddOnsStatsResponse {
  totals: {
    purchases: number
    uniqueBuyers: number
    revenueByCurrency: Record<string, string>
  }
  topBuyers: Array<{
    userId: string
    displayName: string
    username: string | null
    telegramId: string | null
    purchases: number
    revenueByCurrency: Record<string, string>
  }>
  timeline: Array<{
    bucket: string
    purchases: number
    revenueByCurrency: Record<string, string>
  }>
  /**
   * Completed purchases split by the part of a two-part subscription they were
   * bought for, as the checkout recorded it. `UNPARTED` is a subscription of one
   * part, a device add-on, and every sale made before the parts were told apart.
   * Absent from a panel that predates the split — and partial for one that knows
   * fewer buckets than this page does.
   */
  partBreakdown?: Partial<Record<'UNPARTED' | 'PRIMARY' | 'SECONDARY', {
    purchases: number
    revenueByCurrency: Record<string, string>
  }>>
}

/**
 * The parts an add-on can be bought for, in the order they are read: the first,
 * the second, then the purchases that name none. Rendered only when at least
 * one sale names a part — on an install with no two-part plans this card would
 * be a row of zeroes.
 */
const PART_ROWS = [
  { key: 'PRIMARY', labelKey: 'addOnsPage.stats.parts.primary', fallback: 'Первая часть' },
  { key: 'SECONDARY', labelKey: 'addOnsPage.stats.parts.secondary', fallback: 'Вторая часть' },
  { key: 'UNPARTED', labelKey: 'addOnsPage.stats.parts.unparted', fallback: 'Без части' },
] as const

function buildQuery(period: StatsPeriod): string {
  const parts: string[] = []
  if (period.from) parts.push(`from=${period.from.toISOString()}`)
  if (period.to) parts.push(`to=${period.to.toISOString()}`)
  return parts.length > 0 ? `?${parts.join('&')}` : ''
}

function formatRevenue(map: Record<string, string>): string {
  const entries = Object.entries(map)
  if (entries.length === 0) return '0'
  return entries.map(([currency, amount]) => `${amount} ${currency}`).join(' · ')
}

export function AddOnsStatsTab() {
  const { t } = useTranslation()
  const [period, setPeriod] = useState<StatsPeriod>({})

  const { data, isLoading } = useQuery({
    queryKey: ['admin', 'add-ons', 'stats', period.from?.toISOString(), period.to?.toISOString()],
    queryFn: async () =>
      (await api.get<AddOnsStatsResponse>(`/admin/add-ons/stats${buildQuery(period)}`)).data,
  })

  if (isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-20 w-full" />
        <div className="grid gap-3 grid-cols-2 sm:grid-cols-3">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
        <Skeleton className="h-64 w-full" />
      </div>
    )
  }

  const stats = data ?? {
    totals: { purchases: 0, uniqueBuyers: 0, revenueByCurrency: {} },
    topBuyers: [],
    timeline: [],
  }

  // Only the split that has something to say: a sale for a part of a two-part
  // subscription. Anything else is the ordinary tab, unchanged.
  const partRows = (() => {
    const breakdown = stats.partBreakdown
    if (breakdown === undefined) return []
    const parted = (breakdown.PRIMARY?.purchases ?? 0) + (breakdown.SECONDARY?.purchases ?? 0)
    if (parted === 0) return []
    return PART_ROWS.flatMap((row) => {
      const line = breakdown[row.key]
      return line === undefined || line.purchases === 0
        ? []
        : [{ ...row, purchases: line.purchases, revenueByCurrency: line.revenueByCurrency }]
    })
  })()

  return (
    <div className="space-y-4">
      <StatsPeriodFilter value={period} onChange={setPeriod} />

      <div className="grid gap-3 grid-cols-1 sm:grid-cols-3">
        <SummaryTile
          label={t('addOnsPage.stats.totals.purchases')}
          value={stats.totals.purchases.toString()}
          icon={<ShoppingBag className="h-4 w-4 text-blue-500" />}
        />
        <SummaryTile
          label={t('addOnsPage.stats.totals.revenue')}
          value={formatRevenue(stats.totals.revenueByCurrency)}
          icon={<TrendingUp className="h-4 w-4 text-emerald-500" />}
        />
        <SummaryTile
          label={t('addOnsPage.stats.totals.uniqueBuyers')}
          value={stats.totals.uniqueBuyers.toString()}
          icon={<Users className="h-4 w-4 text-purple-500" />}
        />
      </div>

      {partRows.length === 0 ? null : (
        <Card>
          <CardContent className="p-0">
            <div className="px-4 py-3 border-b">
              <p className="text-sm font-semibold">
                {t('addOnsPage.stats.parts.title', { defaultValue: 'По частям подписки' })}
              </p>
              <p className="text-xs text-muted-foreground">
                {t('addOnsPage.stats.parts.subtitle', {
                  defaultValue: 'Покупки доп. услуг, купленных на определённую часть тарифа из двух частей',
                })}
              </p>
            </div>
            <div className="divide-y">
              {partRows.map((row) => (
                <div
                  key={row.key}
                  className="px-4 py-2.5 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium">
                      {t(row.labelKey, { defaultValue: row.fallback })}
                    </p>
                    <p className="text-xs font-mono text-muted-foreground">{row.key}</p>
                  </div>
                  <div className="flex items-center gap-3 text-xs whitespace-nowrap">
                    <Badge variant="secondary" className="font-mono">
                      {row.purchases}
                    </Badge>
                    <span className="font-mono text-foreground">
                      {formatRevenue(row.revenueByCurrency)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="p-0">
          <div className="px-4 py-3 border-b">
            <p className="text-sm font-semibold">{t('addOnsPage.stats.topBuyers.title')}</p>
            <p className="text-xs text-muted-foreground">
              {t('addOnsPage.stats.topBuyers.subtitle')}
            </p>
          </div>
          {stats.topBuyers.length === 0 ? (
            <div className="px-4 py-8 text-center text-sm text-muted-foreground">
              {t('addOnsPage.stats.empty')}
            </div>
          ) : (
            <div className="divide-y">
              {stats.topBuyers.map((row, idx) => (
                <div
                  key={row.userId}
                  className="px-4 py-2.5 flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-xs font-mono text-muted-foreground w-6">
                      #{idx + 1}
                    </span>
                    <div className="min-w-0">
                      <p className="font-medium text-sm truncate">{row.displayName}</p>
                      <p className="text-xs text-muted-foreground truncate">
                        {row.username && `@${row.username}`}
                        {row.username && row.telegramId && ' · '}
                        {row.telegramId && `tg:${row.telegramId}`}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-3 text-xs whitespace-nowrap">
                    <Badge variant="secondary" className="font-mono">
                      {t('addOnsPage.stats.topBuyers.purchases', { count: row.purchases })}
                    </Badge>
                    <span className="font-mono text-foreground">
                      {formatRevenue(row.revenueByCurrency)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

function SummaryTile({
  label,
  value,
  icon,
}: {
  label: string
  value: string
  icon: React.ReactNode
}) {
  return (
    <div className="rounded-lg border bg-card p-3">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        {icon}
        {label}
      </div>
      <p className="mt-1 text-xl font-bold font-mono">{value}</p>
    </div>
  )
}
