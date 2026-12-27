import { useTranslation } from 'react-i18next'
import { useMemo } from 'react'
import {
  Activity,
  BarChart3,
  CircleDollarSign,
  Clock,
  Download,
  Handshake,
  Settings,
  TrendingUp,
} from 'lucide-react'
import { toast } from 'sonner'

import PartnerSettingsPage from '@/features/settings/partner-settings-page'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { ReadProblem } from '@/components/ui/read-problem'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { FadeIn, StaggerList } from '@/lib/motion'
import { useTabSync } from '@/lib/use-tab-sync'
import { HUB_TABS } from '@/components/layout/admin-nav-config'
import { useRealtimeEvent } from '@/lib/realtime/use-realtime-updates'

import {
  formatKopecks,
  formatKopecksCompact,
  formatNumber,
} from './partner-formatters'
import { AnimatedCounter } from './animated-counter'
import { Sparkline } from './sparkline'
import PartnersAnalyticsTab from './partners-analytics-tab'
import PartnersListTab from './partners-list-tab'
import PartnersWithdrawalsTab from './partners-withdrawals-tab'
import { downloadCsv } from './csv-download'
import { usePartnerStats, useTimeseries } from './partners-queries'

const ALLOWED_TABS = HUB_TABS['/partners']
type PartnersTab = (typeof ALLOWED_TABS)[number]

export default function PartnersPage() {
  const { t } = useTranslation()
  const { activeTab, setTab } = useTabSync<PartnersTab>(ALLOWED_TABS, 'partners')
  const summary = usePartnerStats()
  const { data: stats, isLoading: statsLoading } = summary
  const range30d = useMemo(() => {
    const to = new Date()
    const from = new Date(to.getTime() - 30 * 24 * 60 * 60 * 1000)
    return { from: from.toISOString(), to: to.toISOString(), granularity: 'day' as const }
  }, [])
  const { data: timeseries } = useTimeseries(range30d)
  const sparkValues = useMemo(
    () => (timeseries?.points ?? []).map((p) => p.earnings),
    [timeseries],
  )
  // The endpoint returns daily buckets in ascending order. Both tiles show
  // earnings, while withdrawalsApproved counts individual payouts.
  const weeklyEarnings = useMemo(() => sparkValues.slice(-7), [sparkValues])

  // Live partner.earning toasts while the operator has the partners
  // page open. The global hook (mounted in `<AdminShell>`) only surfaces
  // WARNING/ERROR; we hook a page-local handler for partner-program
  // INFO events that operators care about.
  useRealtimeEvent('PARTNER', (event) => {
    if (event.type === 'partner.earning') {
      const earning =
        typeof event.metadata?.earning === 'number' ? event.metadata.earning : null
      if (earning !== null) {
        toast.success(
          t('partnersPage.realtime.earning', {
            amount: formatKopecksCompact(earning),
          }),
          { description: event.message },
        )
      }
    } else if (event.type === 'partner.withdrawal_requested') {
      toast.info(t('partnersPage.realtime.withdrawalRequested'), {
        description: event.message,
      })
    }
  })

  async function handleExportPartners() {
    try {
      await downloadCsv({
        path: '/admin/partners/export/partners.csv',
        filename: `partners-${new Date().toISOString().slice(0, 10)}.csv`,
      })
      toast.success(t('partnersAnalytics.export.success'))
    } catch {
      toast.error(t('partnersAnalytics.export.failed'))
    }
  }

  async function handleExportWithdrawals() {
    try {
      await downloadCsv({
        path: '/admin/partners/export/withdrawals.csv',
        filename: `partner-withdrawals-${new Date().toISOString().slice(0, 10)}.csv`,
      })
      toast.success(t('partnersAnalytics.export.success'))
    } catch {
      toast.error(t('partnersAnalytics.export.failed'))
    }
  }

  return (
    <div className="space-y-6">
      <FadeIn>
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          <div className="min-w-0 sm:flex-1 sm:basis-60">
            <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
              <Handshake className="h-6 w-6" />
              {t('partnersPage.title')}
            </h1>
            <p className="text-muted-foreground">{t('partnersPage.subtitle')}</p>
          </div>
          <div className="grid gap-2 sm:flex sm:flex-wrap sm:items-center sm:justify-end">
            <Button variant="outline" size="sm" onClick={handleExportPartners}>
              <Download className="h-3.5 w-3.5 mr-1.5" />
              {t('partnersPage.export.partners')}
            </Button>
            <Button variant="outline" size="sm" onClick={handleExportWithdrawals}>
              <Download className="h-3.5 w-3.5 mr-1.5" />
              {t('partnersPage.export.withdrawals')}
            </Button>
          </div>
        </div>
      </FadeIn>

      {/* AnimatedCounter rounds each frame. Keep currency in integer kopecks until formatting. */}
      {summary.isError && <ReadProblem busy={summary.isFetching} retry={() => void summary.refetch()} />}
      {!summary.isError && <StaggerList className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
        <StatCard
          icon={<Handshake className="h-4 w-4 text-muted-foreground" />}
          label={t('partnersPage.stats.total')}
          numericValue={statsLoading ? null : stats?.totalPartners ?? 0}
          formatter={formatNumber}
        />
        <StatCard
          icon={<TrendingUp className="h-4 w-4 text-emerald-500" />}
          label={t('partnersPage.stats.active')}
          numericValue={statsLoading ? null : stats?.activePartners ?? 0}
          formatter={formatNumber}
        />
        <StatCard
          icon={<CircleDollarSign className="h-4 w-4 text-blue-500" />}
          label={t('partnersPage.stats.totalBalance')}
          numericValue={statsLoading ? null : stats?.totalBalance ?? 0}
          formatter={formatKopecksCompact}
        />
        <StatCard
          icon={<Activity className="h-4 w-4 text-emerald-500" />}
          label={t('partnersPage.stats.earnings30d')}
          numericValue={statsLoading ? null : stats?.earningsLast30d ?? 0}
          formatter={formatKopecksCompact}
          accent="emerald"
          sparkline={sparkValues}
        />
        <StatCard
          icon={<Activity className="h-4 w-4 text-blue-500" />}
          label={t('partnersPage.stats.earnings7d')}
          numericValue={statsLoading ? null : stats?.earningsLast7d ?? 0}
          formatter={formatKopecksCompact}
          sparkline={weeklyEarnings}
        />
        <StatCard
          icon={<Clock className="h-4 w-4 text-yellow-500" />}
          label={t('partnersPage.stats.pendingWithdrawals')}
          numericValue={statsLoading ? null : stats?.pendingWithdrawals ?? 0}
          formatter={formatNumber}
          accent={stats && stats.pendingWithdrawals > 0 ? 'warning' : undefined}
        />
      </StaggerList>}

      {!summary.isError && stats && stats.totalEarned > 0 && (
        <Card>
          <CardContent className="pt-4 grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
            <ProgramSummaryRow
              label={t('partnersPage.summary.totalEarned')}
              value={formatKopecks(stats.totalEarned)}
            />
            <ProgramSummaryRow
              label={t('partnersPage.summary.totalWithdrawn')}
              value={formatKopecks(stats.totalWithdrawn)}
            />
            <ProgramSummaryRow
              label={t('partnersPage.summary.completed30d')}
              value={formatNumber(stats.completedLast30d)}
            />
            <ProgramSummaryRow
              label={t('partnersPage.summary.rejectedTotal')}
              value={formatNumber(stats.rejectedWithdrawals)}
            />
          </CardContent>
        </Card>
      )}

      <Tabs value={activeTab} onValueChange={setTab}>
        <TabsList className="flex-wrap">
          <TabsTrigger value="partners">
            <Handshake className="h-3.5 w-3.5 mr-1.5" />
            {t('partnersPage.tabs.partners')}
          </TabsTrigger>
          <TabsTrigger value="withdrawals">
            <CircleDollarSign className="h-3.5 w-3.5 mr-1.5" />
            {t('partnersPage.tabs.withdrawals')}
          </TabsTrigger>
          <TabsTrigger value="analytics">
            <BarChart3 className="h-3.5 w-3.5 mr-1.5" />
            {t('partnersPage.tabs.analytics')}
          </TabsTrigger>
          <TabsTrigger value="settings">
            <Settings className="h-3.5 w-3.5 mr-1.5" />
            {t('partnersPage.tabs.settings')}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="partners">
          <PartnersListTab />
        </TabsContent>
        <TabsContent value="withdrawals">
          <PartnersWithdrawalsTab />
        </TabsContent>
        <TabsContent value="analytics">
          <PartnersAnalyticsTab />
        </TabsContent>
        <TabsContent value="settings" className="pt-4">
          <PartnerSettingsPage />
        </TabsContent>
      </Tabs>
    </div>
  )
}

function StatCard({
  icon,
  label,
  numericValue,
  formatter,
  accent,
  sparkline,
}: {
  readonly icon: React.ReactNode
  readonly label: string
  readonly numericValue: number | null
  readonly formatter: (value: number) => string
  readonly accent?: 'emerald' | 'warning'
  readonly sparkline?: ReadonlyArray<number>
}) {
  const accentClass =
    accent === 'emerald'
      ? 'text-emerald-500'
      : accent === 'warning'
        ? 'text-yellow-500'
        : ''
  return (
    <Card className="min-w-0">
      <CardContent className="@container px-3 pt-4 xl:px-5">
        <div className="flex min-h-8 items-center gap-2 text-muted-foreground [overflow-wrap:anywhere]">
          {icon}
          <p className="text-[10px] uppercase tracking-wide">{label}</p>
        </div>
        {numericValue === null ? (
          <Skeleton className={sparkline ? "mt-1 h-14 w-full @[11rem]:h-8" : "mt-1 h-8 w-full"} />
        ) : (
          <div className="flex flex-col items-start @[11rem]:flex-row @[11rem]:items-end @[11rem]:justify-between">
            <p className={`mt-1 text-xl leading-8 font-bold tabular-nums [overflow-wrap:anywhere] @[11rem]:text-2xl ${accentClass}`}>
              <AnimatedCounter value={numericValue} format={formatter} />
            </p>
            {sparkline && (
              <Sparkline
                className="max-w-full shrink-0"
                values={sparkline}
                stroke={accent === 'warning' ? '#facc15' : 'var(--primary)'}
                fill={
                  accent === 'warning'
                    ? 'hsl(48 95% 60% / 0.15)'
                    : 'color-mix(in oklab, var(--primary) 15%, transparent)'
                }
              />
            )}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

function ProgramSummaryRow({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div>
      <p className="text-[11px] text-muted-foreground uppercase">{label}</p>
      <p className="text-base font-semibold tabular-nums mt-1">{value}</p>
    </div>
  )
}
