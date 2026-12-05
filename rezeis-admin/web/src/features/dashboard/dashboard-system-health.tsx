import { type JSX } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Cpu,
  HardDrive,
  MemoryStick,
  Activity,
  Server,
  Bot,
} from 'lucide-react'

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { RezeisLogo } from '@/components/branding/rezeis-logo'
import { ReiwaMark } from '@/features/branding/reiwa-mark'

import type { SystemHealthResponse } from './dashboard-api'
import { cn, formatBytes } from '@/lib/utils'

export function DashboardSystemHealth({
  health,
  loading,
  reiwaHealth,
  reiwaLoading,
}: {
  readonly health: SystemHealthResponse | null
  readonly loading: boolean
  readonly reiwaHealth: SystemHealthResponse | null
  readonly reiwaLoading: boolean
}): JSX.Element {
  const { t } = useTranslation()

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2">
          <Server className="h-4 w-4" />
          {t('dashboardPage.systemHealth.title')}
        </CardTitle>
        <CardDescription>
          {t('dashboardPage.systemHealth.description')}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {/* Outer tabs = the two services (Rezeis panel + Reiwa cabinet),
            each branded with its own logo. Works whether they share a VPS or
            run on separate hosts (Reiwa metrics are pulled over REIWA_URL). */}
        <Tabs defaultValue="rezeis">
          <TabsList className="mb-4">
            <TabsTrigger value="rezeis" className="gap-1.5">
              <RezeisLogo micro className="h-3.5 w-3.5" />
              {t('dashboardPage.systemHealth.rezeisTab')}
            </TabsTrigger>
            <TabsTrigger value="reiwa" className="gap-1.5">
              <ReiwaMark className="h-3.5 w-3.5 text-current" />
              {t('dashboardPage.systemHealth.reiwaTab')}
            </TabsTrigger>
          </TabsList>

          <TabsContent value="rezeis" className="mt-0">
            <ServerHealth health={health} loading={loading} />
          </TabsContent>

          <TabsContent value="reiwa" className="mt-0">
            <ServerHealth
              health={reiwaHealth}
              loading={reiwaLoading}
              unavailableMessage={t('dashboardPage.systemHealth.reiwaUnavailable')}
            />
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  )
}

/**
 * One server's health: a skeleton while loading, an "unavailable" note when
 * there's no data (e.g. Reiwa unreachable/unconfigured), otherwise the
 * existing VPS / process inner tabs.
 */
function ServerHealth({
  health,
  loading,
  unavailableMessage,
}: {
  readonly health: SystemHealthResponse | null
  readonly loading: boolean
  readonly unavailableMessage?: string
}): JSX.Element {
  const { t } = useTranslation()

  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-6 w-full" />
        <Skeleton className="h-6 w-full" />
        <Skeleton className="h-6 w-full" />
        <Skeleton className="h-6 w-full" />
      </div>
    )
  }

  if (!health) {
    return (
      <p className="py-6 text-center text-sm text-muted-foreground">
        {unavailableMessage ?? t('dashboardPage.systemHealth.reiwaUnavailable')}
      </p>
    )
  }

  return (
    <Tabs defaultValue="vps">
      <TabsList className="mb-4">
        <TabsTrigger value="vps" className="gap-1.5">
          <Server className="h-3.5 w-3.5" />
          {t('dashboardPage.systemHealth.vpsTab')}
        </TabsTrigger>
        <TabsTrigger value="process" className="gap-1.5">
          <Bot className="h-3.5 w-3.5" />
          {t('dashboardPage.systemHealth.processTab')}
        </TabsTrigger>
      </TabsList>

      <TabsContent value="vps" className="space-y-4 mt-0">
        <VpsMetrics health={health} />
      </TabsContent>

      <TabsContent value="process" className="space-y-4 mt-0">
        <ProcessMetrics health={health} />
      </TabsContent>
    </Tabs>
  )
}

/**
 * One absent metrics block must not take the dashboard down.
 *
 * `SystemHealthResponse` types `vps` and `process` as required, but nothing
 * enforces that at runtime: `dashboard-api.ts` reads the response with a bare
 * `api.get<SystemHealthResponse>` cast and no schema parse, so the type is a
 * promise about the contract rather than a fact about the payload. The panel
 * renders this same component for its OWN health and for reiwa's, fetched from
 * a separate service over the network (`getReiwaSystemHealth`), where a version
 * skew or a partial reply is an ordinary event rather than a bug.
 *
 * Dereferencing a missing block threw inside render with no error boundary
 * above it, so React unmounted the whole DashboardPage — the operator lost
 * every widget on the page because one metrics section was unavailable.
 */
function MetricsUnavailable(): JSX.Element {
  const { t } = useTranslation()
  return (
    <p className="py-6 text-center text-sm text-muted-foreground">
      {t('dashboardPage.systemHealth.sectionUnavailable')}
    </p>
  )
}

function VpsMetrics({ health }: { readonly health: SystemHealthResponse }): JSX.Element {
  const { t } = useTranslation()
  const { vps } = health

  if (!vps) return <MetricsUnavailable />

  // `loadAverage` and `network` are arrays in the contract; a partial payload
  // can still carry the block without them, and `[0]` on undefined throws just
  // as hard as the missing block did.
  const load = vps.loadAverage ?? []
  const network = vps.network ?? []
  const status = healthStatus(vps)

  return (
    <>
      <MetricRow
        icon={Cpu}
        label={t('dashboardPage.systemHealth.cpu')}
        value={`${vps.cpuUsagePercent}%`}
        percent={vps.cpuUsagePercent}
        sublabel={`${vps.cpuCoreCount} ${t('dashboardPage.systemHealth.cores')} · ${truncateModel(vps.cpuModel)}`}
      />
      <MetricRow
        icon={MemoryStick}
        label={t('dashboardPage.systemHealth.ram')}
        value={`${formatBytes(vps.ramUsedBytes)} / ${formatBytes(vps.ramTotalBytes)}`}
        percent={vps.ramUsagePercent}
      />
      <MetricRow
        icon={HardDrive}
        label={t('dashboardPage.systemHealth.disk')}
        value={`${formatBytes(vps.diskUsedBytes)} / ${formatBytes(vps.diskTotalBytes)}`}
        percent={vps.diskUsagePercent}
      />
      <div className="flex items-center justify-between text-sm">
        <div className="flex items-center gap-2 text-muted-foreground">
          <Activity className="h-4 w-4" />
          <span>{t('dashboardPage.systemHealth.loadAverage')}</span>
        </div>
        <span className="font-mono text-xs">
          {load[0] ?? '—'} / {load[1] ?? '—'} / {load[2] ?? '—'}
        </span>
      </div>
      <div className="flex items-center justify-between text-sm">
        <span className="text-muted-foreground">
          {t('dashboardPage.systemHealth.uptime')}
        </span>
        <span className="font-mono text-xs">{formatUptime(vps.uptimeSeconds)}</span>
      </div>
      {network.length > 0 && (
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground">
            {t('dashboardPage.systemHealth.network')}
          </span>
          <span className="font-mono text-xs">
            ↓{formatBytes(network[0]!.rxBytes)} ↑{formatBytes(network[0]!.txBytes)}
          </span>
        </div>
      )}
      <p className="flex items-center gap-1.5 pt-1 text-xs" data-health-status={status}>
        <span aria-hidden="true" className={cn('inline-block size-1.5 shrink-0 rounded-full', STATUS_DOT[status])} />
        <span className={STATUS_INK[status]}>{t(`dashboardPage.systemHealth.status.${status}`)}</span>
      </p>
    </>
  )
}

function ProcessMetrics({ health }: { readonly health: SystemHealthResponse }): JSX.Element {
  const { t } = useTranslation()
  const { process: proc } = health

  if (!proc) return <MetricsUnavailable />

  // This tab reads the VPS block too, for "share of total RAM". A payload
  // carrying `process` without `vps` is exactly the partial reply the guard
  // above exists for, so the share degrades to the bare figure rather than
  // taking a second tab down with the first.
  const ramTotalBytes = health.vps?.ramTotalBytes

  return (
    <>
      <MetricRow
        icon={Cpu}
        label={t('dashboardPage.systemHealth.processCpu')}
        value={`${proc.cpuUsagePercent}%`}
        percent={Math.min(proc.cpuUsagePercent, 100)}
      />
      <MetricRow
        icon={MemoryStick}
        label={t('dashboardPage.systemHealth.rss')}
        value={formatBytes(proc.rssBytes)}
        percent={ramTotalBytes ? (proc.rssBytes / ramTotalBytes) * 100 : undefined}
        sublabel={
          ramTotalBytes
            ? t('dashboardPage.systemHealth.ofTotal', { total: formatBytes(ramTotalBytes) })
            : undefined
        }
      />
      <div className="flex items-center justify-between text-sm">
        <span className="text-muted-foreground">
          {t('dashboardPage.systemHealth.heap')}
        </span>
        <span className="font-mono text-xs">
          {formatBytes(proc.heapUsedBytes)} / {formatBytes(proc.heapTotalBytes)}
        </span>
      </div>
      <div className="flex items-center justify-between text-sm">
        <span className="text-muted-foreground">
          {t('dashboardPage.systemHealth.eventLoopLag')}
        </span>
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <span className={`font-mono text-xs ${proc.eventLoopLagMs > 50 ? 'text-red-500' : proc.eventLoopLagMs > 10 ? 'text-yellow-500' : 'text-emerald-500'}`}>
                {proc.eventLoopLagMs}ms
              </span>
            </TooltipTrigger>
            <TooltipContent>
              {t('dashboardPage.systemHealth.eventLoopLagTooltip')}
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </div>
      <div className="flex items-center justify-between text-sm">
        <span className="text-muted-foreground">
          {t('dashboardPage.systemHealth.processUptime')}
        </span>
        <span className="font-mono text-xs">{formatUptime(proc.uptimeSeconds)}</span>
      </div>
      <div className="flex items-center justify-between text-sm">
        <span className="text-muted-foreground">
          {t('dashboardPage.systemHealth.nodeVersion')}
        </span>
        <span className="font-mono text-xs">{proc.nodeVersion}</span>
      </div>
      <div className="flex items-center justify-between text-sm">
        <span className="text-muted-foreground">PID</span>
        <span className="font-mono text-xs">{proc.pid}</span>
      </div>
      {/* The worker is a SEPARATE container and has its own Redis heartbeat.
          `kill -0 1` (its compose healthcheck) says only that PID 1 exists;
          this says whether scheduled work — backups, reconciliation — is
          actually running. Absent on reiwa's payload: no worker of ours. */}
      {health.worker ? (
        <div className="flex items-center justify-between text-sm" data-worker-heartbeat={health.worker.status}>
          <span className="text-muted-foreground">{t('dashboardPage.systemHealth.worker')}</span>
          <span
            className={cn(
              'font-mono text-xs',
              health.worker.status === 'up' ? 'text-emerald-500' : 'text-destructive',
            )}
          >
            {health.worker.lastTickSecondsAgo === null
              ? t('dashboardPage.systemHealth.workerMissing')
              : health.worker.status === 'up'
                ? t('dashboardPage.systemHealth.workerLastTick', {
                    seconds: health.worker.lastTickSecondsAgo,
                  })
                : t('dashboardPage.systemHealth.workerDown', {
                    seconds: health.worker.lastTickSecondsAgo,
                  })}
          </span>
        </div>
      ) : null}
    </>
  )
}

function MetricRow({
  icon: Icon,
  label,
  value,
  percent,
  sublabel,
}: {
  readonly icon: React.ComponentType<{ className?: string }>
  readonly label: string
  readonly value: string
  /** Omitted when the share is not derivable — the gauge is then left out
   *  rather than drawn empty, which would read as "idle" instead of
   *  "unknown". Happens when a partial payload carries this metric but not
   *  the VPS total it is a share of. */
  readonly percent?: number
  readonly sublabel?: string
}): JSX.Element {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-sm">
        <div className="flex items-center gap-2 text-muted-foreground">
          <Icon className="h-4 w-4" />
          <span>{label}</span>
        </div>
        <span className="font-mono text-xs font-medium">{value}</span>
      </div>
      {percent !== undefined && <Gauge percent={percent} />}
      {sublabel && (
        <p className="text-xs text-muted-foreground">{sublabel}</p>
      )}
    </div>
  )
}

/**
 * The board's monitoring scale (owner, 2026-11-22): twelve ticks, as many lit
 * as the percentage over a track of the text colour at a whisper, in the main
 * colour as every single series of the charts is. A rough read on purpose —
 * the figure beside it is exact — and decorative, because that figure is text
 * already: a screen reader hears «3,17 ГБ / 23,03 ГБ», not «eight of twelve».
 */
const GAUGE_TICKS = 12

function Gauge({ percent }: { readonly percent: number }): JSX.Element {
  const share = Math.min(100, Math.max(0, percent))
  // Any load at all lights one tick: an empty scale would read as idle.
  const lit = share <= 0 ? 0 : Math.max(1, Math.round((share / 100) * GAUGE_TICKS))
  return (
    <div className="flex items-center gap-[3px]" aria-hidden="true" data-gauge={lit}>
      {Array.from({ length: GAUGE_TICKS }, (_, index) => (
        <span
          key={index}
          data-gauge-tick={index < lit ? 'on' : 'off'}
          className={cn('h-2.5 w-[3px] rounded-[1px]', index < lit ? 'bg-primary' : 'bg-foreground/10')}
        />
      ))}
    </div>
  )
}

/**
 * How the server is doing, as the board says it under the scales: the worst of
 * the three shares that fill and empty. The thresholds are the ones the bars
 * carried — 75 % is worth watching, 90 % needs the operator — and the verdict
 * is a word with a dot, never colour alone.
 */
function healthStatus(vps: {
  readonly cpuUsagePercent?: number
  readonly ramUsagePercent?: number
  readonly diskUsagePercent?: number
}): 'normal' | 'warning' | 'critical' {
  const worst = Math.max(vps.cpuUsagePercent ?? 0, vps.ramUsagePercent ?? 0, vps.diskUsagePercent ?? 0)
  return worst > 90 ? 'critical' : worst > 75 ? 'warning' : 'normal'
}

const STATUS_DOT: Readonly<Record<'normal' | 'warning' | 'critical', string>> = {
  normal: 'bg-emerald-500',
  warning: 'bg-amber-500',
  critical: 'bg-destructive',
}

/** The verdict's ink — the status colours the panel's badges and dots already wear. */
const STATUS_INK: Readonly<Record<'normal' | 'warning' | 'critical', string>> = {
  normal: 'text-emerald-600 dark:text-emerald-400',
  warning: 'text-amber-600 dark:text-amber-400',
  critical: 'text-destructive',
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor((seconds % 86400) / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h ${minutes}m`
  return `${minutes}m`
}

function truncateModel(model: string): string {
  // Shorten long CPU model names
  return model.length > 30 ? model.slice(0, 27) + '…' : model
}
