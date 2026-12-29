import { Suspense, useEffect, useRef, useState, type JSX, type ReactNode } from 'react'
import { useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, Loader2, LayoutDashboard } from 'lucide-react'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { PageTitle } from '@/components/layout/page-title'
import { AnimatedContent } from '@/components/effects/AnimatedContent'
import { adminQueryKeys } from '@/lib/admin-query-keys'

import {
  dashboardApi,
  type DashboardSummaryInterface,
  type SystemHealthResponse,
} from './dashboard-api'
import { DashboardKpiGrid } from './dashboard-kpi-grid'
import { DashboardQuickActions } from './dashboard-quick-actions'
import { DashboardSystemHealth } from './dashboard-system-health'
import { DashboardActivityFeed } from './dashboard-activity-feed'
import { lazyWithChunkRecovery as lazy } from '@/lib/lazy-chunk'

// Charts pull Recharts (~439 KB). They sit below the KPI fold, so lazy-load
// them off the dashboard's critical path — Recharts no longer blocks first
// paint of the default `/` route.
const DashboardSubscriptionChart = lazy(() =>
  import('./dashboard-subscription-chart').then((m) => ({ default: m.DashboardSubscriptionChart })),
)
const DashboardOnlineTrend = lazy(() =>
  import('./dashboard-online-trend').then((m) => ({ default: m.DashboardOnlineTrend })),
)
import { DashboardAttentionSection } from './dashboard-attention'
import { DashboardTimelinesSection } from './dashboard-timelines'
import { usePermissionStore } from '@/features/rbac/use-permission-store'
import { activeLocale } from '@/lib/utils'
import { extensionsApi } from '@/features/extensions/extensions-api'
import { ComputeCard } from '@/features/extensions/compute-card'
import StudioView from '@/features/extensions/studio-view'
import { DashboardExtensionPage, NoticeCard } from '@/features/extensions/notice-card'

/**
 * Whether this operator gets the «Онлайн пользователей» card. Its data sits
 * behind `remnawave:view`; without it the card does not render, and the
 * subscription card takes the whole row instead of leaving a hole beside it.
 */
function useCanViewOnline(): boolean {
  return usePermissionStore((s) => s.hasPermission('remnawave', 'view'))
}

export default function DashboardPage(): JSX.Element {
  const [params] = useSearchParams()
  const pageId = params.get('extensionPage')
  const canView = usePermissionStore((s) => s.loaded && s.hasPermission('dashboard', 'view'))
  if (pageId !== null) return <DashboardNotices pageId={pageId} />
  return canView ? <DashboardHome /> : <DashboardUnavailable />
}

function DashboardUnavailable(): JSX.Element {
  const { t } = useTranslation()
  return (
    <Alert variant="destructive" className="max-w-3xl">
      <AlertTriangle className="h-4 w-4" />
      <AlertTitle>{t('dashboardPage.errorTitle')}</AlertTitle>
      <AlertDescription>{t('dashboardPage.errorDescription')}</AlertDescription>
    </Alert>
  )
}

// Only a temporary failure may leave the last snapshot on screen. Discard
// the cached answer on a refusal too, so a later network error cannot revive it.
async function readSummary(): Promise<DashboardSummaryInterface | null> {
  try {
    return await dashboardApi.getSummary()
  } catch (error) {
    const failure = error as { response?: { status?: number }; status?: number } | null
    const status = failure?.response?.status ?? failure?.status
    if (status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429) {
      return null
    }
    throw error
  }
}

function DashboardHome(): JSX.Element {
  const { t } = useTranslation()

  const summaryQuery = useQuery({
    queryKey: adminQueryKeys.dashboard.summary,
    queryFn: readSummary,
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
  })

  const healthQuery = useQuery({
    queryKey: adminQueryKeys.dashboard.systemHealth,
    queryFn: () => dashboardApi.getSystemHealth(),
    refetchInterval: 10_000,
    refetchIntervalInBackground: false,
  })

  const reiwaHealthQuery = useQuery({
    queryKey: adminQueryKeys.dashboard.reiwaSystemHealth,
    queryFn: () => dashboardApi.getReiwaSystemHealth(),
    refetchInterval: 10_000,
    refetchIntervalInBackground: false,
  })

  if (summaryQuery.isLoading) {
    return <DashboardLoadingState />
  }

  if (!summaryQuery.data) return <DashboardUnavailable />

  return (
    <DashboardContent
      summary={summaryQuery.data}
      health={healthQuery.data ?? null}
      healthLoading={healthQuery.isLoading}
      reiwaHealth={reiwaHealthQuery.data ?? null}
      reiwaHealthLoading={reiwaHealthQuery.isLoading}
    >
      {(summaryQuery.isRefetchError || summaryQuery.isPaused) && (
        <Alert role="status" className="flex flex-wrap items-center justify-between gap-2">
          <AlertDescription>
            {t('dashboardPage.refreshFailed', {
              defaultValue: 'Could not refresh the summary. Showing data as of {{time}}.',
              time: new Date(summaryQuery.data.checkedAt).toLocaleString(activeLocale()),
            })}
          </AlertDescription>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={summaryQuery.isFetching || summaryQuery.isPaused}
            onClick={() => void summaryQuery.refetch({ cancelRefetch: false })}
          >
            {t('dashboardPage.retrySummary', { defaultValue: 'Retry refresh' })}
          </Button>
        </Alert>
      )}
    </DashboardContent>
  )
}

function DashboardContent({
  children,
  summary,
  health,
  healthLoading,
  reiwaHealth,
  reiwaHealthLoading,
}: {
  readonly children: ReactNode
  readonly summary: DashboardSummaryInterface
  readonly health: SystemHealthResponse | null
  readonly healthLoading: boolean
  readonly reiwaHealth: SystemHealthResponse | null
  readonly reiwaHealthLoading: boolean
}): JSX.Element {
  const { enabled, notices } = useDashboardNotices()
  const layout = enabled && notices.isFetchedAfterMount && !notices.isError && !notices.isPaused
    ? notices.data?.find(item => item.component === 'notice' && item.home?.admin) : undefined
  const { i18n } = useTranslation()
  const replacement = enabled && notices.isFetchedAfterMount && !notices.isError && !notices.isPaused
    ? notices.data?.find(item => item.component === 'notice' && item.app?.replaceActions) : undefined
  const order = (layout?.component === 'notice' && layout.home?.admin) ||
    ['metrics', 'actions', 'charts', 'health', 'attention', 'timeline'] as const
  const delay = (name: typeof order[number]) => (2 + order.indexOf(name)) / 20
  const groups = {
    metrics: (
      <AnimatedContent key="metrics" delay={delay('metrics')}>
        <DashboardKpiGrid summary={summary} />
      </AnimatedContent>
    ),
    actions: (
      <AnimatedContent key="actions" delay={delay('actions')}>
        {replacement?.component === 'notice' && replacement.app ?
          <StudioView key={replacement.id + ':' + replacement.revision} app={replacement.app} side="admin"
            scope={replacement.revision ? { id: replacement.id, revision: replacement.revision, slot: 'admin.dashboard' } : undefined}
            locale={i18n.language.startsWith('ru') ? 'ru' : 'en'} /> : <DashboardQuickActions />}
      </AnimatedContent>
    ),
    charts: (
      <AnimatedContent key="charts" delay={delay('charts')}>
        <DashboardCharts summary={summary} />
      </AnimatedContent>
    ),
    health: (
      <AnimatedContent key="health" delay={delay('health')}>
        <div className="grid gap-4 lg:grid-cols-2">
          <DashboardSystemHealth
            health={health}
            loading={healthLoading}
            reiwaHealth={reiwaHealth}
            reiwaLoading={reiwaHealthLoading}
          />
          <DashboardActivityFeed />
        </div>
      </AnimatedContent>
    ),
    attention: (
      <AnimatedContent key="attention" delay={delay('attention')}>
        <DashboardAttentionSection summary={summary} />
      </AnimatedContent>
    ),
    timeline: (
      <AnimatedContent key="timeline" delay={delay('timeline')}>
        <DashboardTimelinesSection summary={summary} />
      </AnimatedContent>
    ),
  }
  return (
    <div className="space-y-6">
      <DashboardHeader summary={summary}>{children}</DashboardHeader>
      <NoticeGrid enabled={enabled} notices={notices} />
      {order.map(key => groups[key])}
    </div>
  )
}

function DashboardCharts({ summary }: { readonly summary: DashboardSummaryInterface }): JSX.Element {
  const { t } = useTranslation()
  const canViewOnline = useCanViewOnline()
  const row = useRef<HTMLDivElement>(null)
  const [ready, setReady] = useState(() => typeof IntersectionObserver !== 'function')

  // Start loading just before the charts scroll into view. Once mounted they
  // keep their selected range, live queries and animation state on scroll.
  useEffect(() => {
    if (ready || !row.current) return
    const show = () => setReady(true)
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) show()
    }, { rootMargin: '96px 0px' })
    observer.observe(row.current)
    window.addEventListener('beforeprint', show)
    return () => {
      observer.disconnect()
      window.removeEventListener('beforeprint', show)
    }
  }, [ready])

  const onlineLoading = <Skeleton aria-hidden className="h-72 w-full" />
  const subscriptionsLoading = (
    <Skeleton aria-hidden className={canViewOnline ? 'h-72 w-full' : 'h-72 w-full xl:col-span-2'} />
  )
  // Only from xl can the subscription rings sit beside the trend without
  // stretching the latter to the height of the stacked legends.
  return (
    <div ref={row} className="grid gap-4 xl:grid-cols-2">
      {ready ? (
        <>
          {canViewOnline && (
            <Suspense fallback={onlineLoading}>
              <DashboardOnlineTrend />
            </Suspense>
          )}
          <Suspense fallback={subscriptionsLoading}>
            <DashboardSubscriptionChart summary={summary} className={canViewOnline ? undefined : 'xl:col-span-2'} />
          </Suspense>
        </>
      ) : (
        <>
          <button type="button" className="sr-only focus:not-sr-only" onClick={() => setReady(true)}>
            {t('dashboardPage.loadCharts', { defaultValue: 'Load charts' })}
          </button>
          {canViewOnline && onlineLoading}
          {subscriptionsLoading}
        </>
      )}
    </div>
  )
}

function useDashboardNotices() {
  const enabled = usePermissionStore(s => s.loaded && s.extensionsPreview)
  const notices = useQuery({
    queryKey: adminQueryKeys.extensions.dashboard,
    queryFn: extensionsApi.dashboard,
    enabled,
    // A card can be revoked while its dashboard response is still fresh.
    staleTime: 0,
    gcTime: 0,
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
  })
  return { enabled, notices }
}

function DashboardNotices({ pageId }: { pageId?: string }) {
  const { enabled, notices } = useDashboardNotices()
  if (pageId !== undefined) {
    const current = enabled && notices.isFetchedAfterMount && !notices.isError && !notices.isPaused
    return <DashboardExtensionPage loading={enabled && notices.isFetching && !notices.isFetchedAfterMount}
      card={current ? notices.data?.filter(item => item.component === 'notice').find(card => card.id === pageId) : undefined} />
  }
  return <NoticeGrid enabled={enabled} notices={notices} />
}

function NoticeGrid({ enabled, notices }: ReturnType<typeof useDashboardNotices>) {
  const { i18n } = useTranslation()
  if (!enabled || !notices.isFetchedAfterMount || notices.isPaused || notices.isError || !notices.data?.length) return null
  return (
    <div className="grid gap-3 lg:grid-cols-[repeat(auto-fit,minmax(min(100%,24rem),1fr))]">
      {notices.data.map(notice => notice.component === 'compute'
        ? <ComputeCard key={notice.id + ':' + notice.revision} {...notice} />
        : notice.app ? !notice.app.replaceActions && <StudioView key={notice.id + ':' + notice.revision}
          scope={notice.revision ? { id: notice.id, revision: notice.revision, slot: 'admin.dashboard' } : undefined}
          app={notice.app} side="admin" locale={i18n.language.startsWith('ru') ? 'ru' : 'en'} />
        : <NoticeCard key={notice.id + ':' + notice.revision} {...notice} />)}
    </div>
  )
}

function DashboardHeader({ summary, children }: {
  readonly summary: DashboardSummaryInterface
  readonly children: ReactNode
}): JSX.Element {
  const { t } = useTranslation()
  return (
    <div className="flex flex-col gap-1">
      <PageTitle title={t('dashboardPage.title')} icon={LayoutDashboard} />
      {children || (
        <p className="text-sm text-muted-foreground">
          {t('dashboardPage.snapshotAt', { time: new Date(summary.checkedAt).toLocaleString(activeLocale()) })}
        </p>
      )}
    </div>
  )
}

function DashboardLoadingState(): JSX.Element {
  const { t } = useTranslation()
  const canViewOnline = useCanViewOnline()
  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        <span>{t('dashboardPage.loading')}</span>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 8 }).map((_, index) => (
          <Skeleton key={index} className="h-[78px] w-full rounded-lg" />
        ))}
      </div>
      {/* The chart row's placeholder, on the loaded row's breakpoint: side by
          side only from `xl`, so the page does not reflow the other way when
          the summary answers. */}
      <div data-testid="dashboard-chart-row-skeleton" className="grid gap-4 xl:grid-cols-2">
        {canViewOnline ? <Skeleton className="h-64 w-full rounded-xl" /> : null}
        <Skeleton className={canViewOnline ? 'h-64 w-full rounded-xl' : 'h-64 w-full rounded-xl xl:col-span-2'} />
      </div>
    </div>
  )
}
