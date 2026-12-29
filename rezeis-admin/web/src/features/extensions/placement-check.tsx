import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowUpRight, ListChecks, LoaderCircle } from 'lucide-react'
import { Link } from 'react-router'
import { canShowNavItem, navItemMap } from '@/components/layout/admin-nav-config'
import { Button } from '@/components/ui/button'
import { usePermissionStore } from '@/features/rbac'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { adminRoutes, placementLabel } from './extension-slots'
import type { Detail } from './extensions-api'
import { operations } from './operations-data'
import { Conflicts } from './operations-view'
import { useLabels } from './use-extensions'

type Slot = Detail['current']['ui']['slots'][number]

function Destination({ slot, id, active }: { slot: Slot; id: string; active: boolean }) {
  const { text } = useLabels()
  // Only link to registered panel routes. An archive cannot supply a URL.
  const path = slot === 'admin.tabs' ? '/extensions' : slot === 'admin.dashboard' ? '/'
    : Object.entries(adminRoutes).find(([, place]) => place === slot)?.[0]
  const item = Array.from(navItemMap.values()).find(entry => entry.path === path)
  const visible = usePermissionStore(state => !!item && state.loaded && state.extensionsPreview &&
    (slot !== 'admin.dashboard' || state.hasPermission('dashboard', 'view')) &&
    canShowNavItem(item, state.loaded, state.hasPermission, state.extensionsPreview))
  const label = text(placementLabel(slot))
  return active && visible && path ? (
    <Link to={slot === 'admin.tabs' ? path + '?tab=' + id : path}
      className="inline-flex min-h-9 items-center gap-1 rounded-md bg-muted px-3 font-medium underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring">
      {label}<ArrowUpRight aria-hidden className="size-4" />
    </Link>
  ) : <span className="inline-flex min-h-9 items-center rounded-md bg-muted px-3">{label}</span>
}

export function PlacementCheck({ row, busy, onError, reload }: {
  row: Detail; busy: boolean; onError: (error: unknown) => void; reload: () => void
}) {
  const { text } = useLabels()
  const [checked, setChecked] = useState(false)
  // Opt in to the server's full registry scan, never infer conflicts from a filtered list.
  const check = useQuery({
    queryKey: adminQueryKeys.extensions.diagnostics(''),
    queryFn: async ({ signal }) => {
      try {
        return await operations.check('', signal)
      } catch (error) {
        if (!signal.aborted) onError(error)
        throw error
      }
    },
    enabled: checked && !busy, gcTime: 0, retry: false, staleTime: 0,
  })
  const report = checked && !check.isError && !check.isPaused && check.isFetchedAfterMount ? check.data : undefined
  const result = report?.items.find(item => item.id === row.id && item.generation === row.generation)
  const { ui, manifest, unsupported } = row.current
  const placement = row.effectiveSettings.placement ?? ui.placement
  const tab = row.effectiveSettings.tabStyle ?? ui.tab
  const granted = manifest.permissions.filter(permission => row.grants.includes(permission)).length
  const warning = !checked ? undefined
    : check.isError || check.isPaused ? 'loadError'
    : report?.recovery ? 'recoveryActive'
    : report && !result ? 'placementChanged'
    : result?.broken ? 'broken'
    : result?.incompatible ? 'incompatible'
    : result?.waiting ? 'unsupported' : undefined
  const active = row.enabled && granted === manifest.permissions.length && granted === row.grants.length &&
    !busy && !unsupported.length && !warning
  return (
    <section aria-label={text('placement')} className="space-y-3 rounded-xl border bg-card p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-semibold">{text('placement')}</h3>
          <p className="mt-1 text-xs tabular-nums text-muted-foreground">
            {text('revision')} {row.generation} · {text('approvedCount')} {granted}/{manifest.permissions.length}
          </p>
        </div>
        <Button type="button" variant="outline" disabled={busy || check.isFetching}
          onClick={() => checked ? void check.refetch() : setChecked(true)}>
          {check.isFetching ? <LoaderCircle aria-hidden className="motion-safe:animate-spin" /> : <ListChecks aria-hidden />}
          {text('placementCheck')}
        </Button>
      </div>
      <ul className="flex flex-wrap items-center gap-2">
        {ui.slots.map(slot => <li key={slot}><Destination slot={slot} id={row.id} active={active} /></li>)}
      </ul>
      {placement && <p>{text(placement.position === 'before' ? 'placeBefore' : 'placeAfter')} · {text('placeOrder')} {placement.order}</p>}
      {tab && <p>{text('placeOrder')} {tab.order}</p>}
      {ui.auth && <p className="text-muted-foreground">{text('entryOverlap')}</p>}
      <div role="status" className="empty:hidden">
        {checked && !busy && (check.isFetching ? text('placementChecking')
          : warning ? text(warning)
          : result?.conflicts?.length === 0 ? text('placementReady') : null)}
      </div>
      {!busy && !check.isFetching && warning === 'placementChanged' &&
        <Button type="button" variant="outline" onClick={reload}>{text('reload')}</Button>}
      {!busy && !check.isFetching && !!result?.conflicts?.length && (
        <div className="motion-safe:animate-in motion-safe:fade-in motion-safe:duration-200">
          <Conflicts items={result.conflicts} />
        </div>
      )}
    </section>
  )
}
