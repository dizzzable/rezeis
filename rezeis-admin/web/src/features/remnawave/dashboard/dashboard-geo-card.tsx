/**
 * «География онлайна» — the dashboard card that finally consumes B5.
 *
 * `GET metrics/geo-distribution` has existed since the redesigned page and had
 * no reader: `getGeoDistribution` was declared and exported in the SPA with no
 * caller, and the card its i18n keys belonged to was never written. This is
 * that card.
 *
 * The figures are the panel's live per-node `usersOnline`, grouped by the
 * node's country — the same numbers the nodes table shows, so the card and the
 * table cannot disagree. A country with no online user stays listed while it
 * has nodes; `percentage` is over the whole online population and is `0` when
 * nobody is online.
 */
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { Globe } from 'lucide-react'

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

import { remnawaveApi } from '../remnawave-api'
import { NodeFlag } from '../remnawave-flags'
import { KEYS } from '../remnawave-query-keys'

export function DashboardGeoCard() {
  const { t } = useTranslation()
  const { data, isLoading } = useQuery({
    queryKey: KEYS.geo,
    queryFn: remnawaveApi.getGeoDistribution,
  })

  const rows = data ?? []
  const totalOnline = rows.reduce((sum, row) => sum + row.usersOnline, 0)
  const totalNodes = rows.reduce((sum, row) => sum + row.nodesCount, 0)

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm font-medium">
          <Globe className="h-4 w-4 text-muted-foreground" aria-hidden />
          {t('remnaWavePage.geo.distributionTitle')}
          {rows.length > 0 ? (
            <span className="ml-auto text-xs font-normal tabular-nums text-muted-foreground">
              {t('remnaWavePage.geo.countries')}: {rows.length} · {t('remnaWavePage.geo.totalOnline')}: {totalOnline} ·{' '}
              {t('remnaWavePage.geo.totalNodes')}: {totalNodes}
            </span>
          ) : null}
        </CardTitle>
        <CardDescription className="text-xs">
          {t('remnaWavePage.geo.distributionDescription')}
        </CardDescription>
      </CardHeader>
      <CardContent className="px-0 pb-0">
        {isLoading ? (
          <div className="space-y-2 px-4 pb-4">
            {Array.from({ length: 3 }).map((_, index) => (
              <Skeleton key={index} className="h-8 w-full" />
            ))}
          </div>
        ) : rows.length === 0 ? (
          <p className="px-4 pb-4 text-sm text-muted-foreground">{t('remnaWavePage.geo.empty')}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('remnaWavePage.geo.columns.country')}</TableHead>
                <TableHead className="text-right">{t('remnaWavePage.geo.columns.nodes')}</TableHead>
                <TableHead className="text-right">{t('remnaWavePage.geo.columns.online')}</TableHead>
                <TableHead className="text-right">{t('remnaWavePage.geo.columns.share')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.country}>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <NodeFlag code={row.country} title={row.country} />
                      <span className="font-mono text-xs">{row.country}</span>
                    </div>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{row.nodesCount}</TableCell>
                  <TableCell className="text-right tabular-nums">{row.usersOnline}</TableCell>
                  <TableCell className="text-right tabular-nums">{row.percentage}%</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  )
}
