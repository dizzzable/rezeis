/**
 * «Ёмкость и трафик» — the reader of the per-node traffic and panel CPU/RAM
 * samples the collector has been writing every five minutes.
 *
 * WHAT THIS CARD ADDS. Until now the dashboard showed the panel's memory as a
 * LIVE number (`/system/stats`) and nothing else: `trafficUsedBytes` per node
 * was stored in every sample and read by nobody, and `memoryUsed/memoryTotal`
 * were written into the same rows and dropped on the floor. So "which node is
 * eating the month" and "is the panel's memory climbing" could not be answered
 * from the panel at all.
 *
 * WHAT IT DOES NOT CLAIM. The panel sends no per-node BILL and no currency, and
 * the per-node amount exists only on bill records it does not break down by
 * node — this card is traffic, not money. `trafficUsedBytes` is a CUMULATIVE
 * counter, so the number shown per node is what the window spent (last minus
 * first); when the counter fell inside the window the node was reset, and the
 * card says «сброс» rather than a negative spend.
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip as ChartTooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { Activity, Loader2 } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { activeLocale } from '@/lib/utils'

import {
  remnawaveApi,
  type RemnawaveNodeUsageSeries,
  type RemnawaveRange,
} from '../remnawave-api'
import { NodeFlag } from '../remnawave-flags'
import { KEYS } from '../remnawave-query-keys'
import { formatBytes, formatMemory, stripCountryPrefix } from '../remnawave-utils'

const REFETCH_MS = 5 * 60_000

export function DashboardCapacityCard() {
  const { t } = useTranslation()
  const [range, setRange] = useState<RemnawaveRange>('24h')
  const { data, isLoading } = useQuery({
    queryKey: KEYS.nodeUsage(range),
    queryFn: () => remnawaveApi.getNodeUsageTrend(range),
    refetchInterval: REFETCH_MS,
  })

  const points = data?.points ?? []
  const chartData = points.map((point) => ({
    label:
      range === '24h'
        ? new Date(point.time).toLocaleTimeString(activeLocale(), { hour: '2-digit', minute: '2-digit' })
        : new Date(point.time).toLocaleDateString(activeLocale(), { day: '2-digit', month: '2-digit' }),
    memoryUsedBytes: point.memoryUsedBytes,
  }))
  const hasMemory = points.some((point) => point.memoryUsedBytes !== null)
  const nodes = (data?.nodes ?? []).filter((node) => node.usedBytes !== null)

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-3 pb-2">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2 text-sm font-medium">
            <Activity className="h-4 w-4 text-muted-foreground" aria-hidden />
            {t('remnaWavePage.dashboard.usage.title')}
          </CardTitle>
          <CardDescription className="text-xs">
            {t('remnaWavePage.dashboard.usage.description', {
              bucket: data?.bucketMinutes ?? 5,
              samples: data?.sampleCount ?? 0,
            })}
          </CardDescription>
        </div>
        <div className="flex shrink-0 items-center gap-1" role="group" aria-label={t('remnaWavePage.dashboard.usage.range')}>
          {(['24h', '7d'] as const).map((key) => (
            <Button
              key={key}
              type="button"
              size="sm"
              variant={range === key ? 'secondary' : 'ghost'}
              className="h-7 px-2 text-xs"
              aria-pressed={range === key}
              onClick={() => setRange(key)}
            >
              {key === '24h' ? t('remnaWavePage.dashboard.usage.range24h') : t('remnaWavePage.dashboard.usage.range7d')}
            </Button>
          ))}
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {isLoading ? (
          <div className="flex h-24 items-center justify-center">
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-hidden />
          </div>
        ) : (data?.sampleCount ?? 0) === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {t('remnaWavePage.dashboard.usage.empty')}
          </p>
        ) : (
          <>
            <div>
              <p className="mb-1 text-xs font-medium text-muted-foreground">
                {t('remnaWavePage.dashboard.usage.memory')}
              </p>
              {hasMemory ? (
                <ResponsiveContainer width="100%" height={140}>
                  <AreaChart data={chartData} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" className="stroke-border/60" vertical={false} />
                    <XAxis dataKey="label" tick={{ fontSize: 10 }} minTickGap={40} tickLine={false} />
                    <YAxis
                      tick={{ fontSize: 10 }}
                      width={52}
                      tickLine={false}
                      tickFormatter={(value: number) => formatMemory(value)}
                    />
                    <ChartTooltip
                      formatter={(value) =>
                        typeof value === 'number' ? formatMemory(value) : '—'
                      }
                    />
                    <Area
                      type="monotone"
                      dataKey="memoryUsedBytes"
                      name={t('remnaWavePage.dashboard.usage.memoryUsed')}
                      stroke="#3b82f6"
                      fill="#3b82f6"
                      fillOpacity={0.15}
                      dot={false}
                      connectNulls={false}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              ) : (
                <p className="py-2 text-xs text-muted-foreground">
                  {t('remnaWavePage.dashboard.usage.memoryEmpty')}
                </p>
              )}
            </div>

            <div>
              <p className="mb-1 text-xs font-medium text-muted-foreground">
                {t('remnaWavePage.dashboard.usage.nodes')}
              </p>
              {nodes.length === 0 ? (
                <p className="py-2 text-xs text-muted-foreground">
                  {t('remnaWavePage.dashboard.usage.nodesEmpty')}
                </p>
              ) : (
                <ul className="max-h-64 divide-y divide-border/60 overflow-y-auto">
                  {nodes.map((node) => (
                    <NodeUsageRow key={node.uuid} node={node} />
                  ))}
                </ul>
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  )
}

function NodeUsageRow({ node }: { readonly node: RemnawaveNodeUsageSeries }) {
  const { t } = useTranslation()

  return (
    <li className="flex items-center gap-3 py-1.5">
      <NodeFlag code={node.countryCode} title={node.countryCode || undefined} className="h-3 w-4 shrink-0" />
      <p className="min-w-0 flex-1 truncate text-xs">
        {stripCountryPrefix(node.name, node.countryCode) || node.uuid}
      </p>
      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
        {t('remnaWavePage.dashboard.usage.used', { value: formatBytes(node.usedBytes) })}
      </span>
      {node.deltaBytes !== null ? (
        <Badge variant="secondary" className="shrink-0 px-1.5 text-[10px] font-normal tabular-nums">
          {t('remnaWavePage.dashboard.usage.spent', { value: formatBytes(node.deltaBytes) })}
        </Badge>
      ) : node.resetInWindow ? (
        <Badge variant="outline" className="shrink-0 px-1.5 text-[10px] font-normal">
          {t('remnaWavePage.dashboard.usage.reset')}
        </Badge>
      ) : null}
    </li>
  )
}
