import { lazyWithChunkRecovery as lazy } from '@/lib/lazy-chunk'
import { Suspense, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { BarChart3, BookOpen, ShieldCheck, CircleHelp, Gamepad2, Gift, Star } from 'lucide-react'
import { Link, Navigate } from 'react-router'
import { ReadProblem } from '@/components/ui/read-problem'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { extensionsApi, type Settings, type Detail } from './extensions-api'
import { useLabels } from './use-extensions'
import StudioView from './studio-view'
import { NoticeCard } from './notice-card'

const icons = { chart: BarChart3, book: BookOpen, help: CircleHelp, game: Gamepad2, gift: Gift, star: Star }
const input = 'mt-1 block w-full min-w-0 rounded-md border bg-background p-2 text-sm'
type Style = NonNullable<Settings['tabStyle']>
type Audience = NonNullable<Settings['audience']>

export function TabStyle({ value, update }: { value: Style; update: (style: Style) => void }) {
  const { text } = useLabels()
  return <div className="grid gap-3 sm:grid-cols-2">
    <label>{text('tabIcon')}
      <select className={input} value={value.icon} onChange={e => update({ ...value, icon: e.target.value as Style['icon'] })}>
        {(Object.keys(icons) as Style['icon'][]).map(key => <option key={key} value={key}>{text(`${key}Icon`)}</option>)}
      </select>
    </label>
    <label>{text('placeOrder')}
      <input type="number" min={0} max={99} className={input} value={value.order}
        onChange={e => update({ ...value, order: Math.min(99, Math.max(0, Math.trunc(Number(e.target.value)))) })} />
    </label>
  </div>
}

export function TabFields({ ui, draft, change }: {
  ui: Detail['current']['ui']; draft: Settings; change: (next: Settings) => void
}) {
  const { text } = useLabels()
  if (!ui.tab) return null
  const filter: Audience = draft.audience ?? { subscription: 'all', language: 'all', users: [] }
  const update = (patch: Partial<Audience>) => change({ ...draft, audience: { ...filter, ...patch } })
  return <div className="grid gap-3 text-sm">
    <TabStyle value={draft.tabStyle ?? { icon: ui.tab.icon, order: ui.tab.order }} update={tabStyle => change({ ...draft, tabStyle })} />
    {ui.slots.includes('cabinet.tabs') && <>
      <h3 className="font-semibold">{text('tabAudience')}</h3>
      <label>{text('languageFilter')}
        <select className={input} value={filter.language} onChange={e => update({ language: e.target.value as Audience['language'] })}>
          <option value="all">{text('noFilter')}</option><option>RU</option><option>EN</option>
        </select>
      </label>
      <label>{text('subFilter')}
        <select className={input} value={filter.subscription} onChange={e => update({ subscription: e.target.value as Audience['subscription'] })}>
          <option value="all">{text('noFilter')}</option><option value="active">{text('hasActive')}</option><option value="inactive">{text('noActive')}</option>
        </select>
      </label>
      <label>{text('planFilter')}
        <input className={input} maxLength={96} value={filter.plan ?? ''} onChange={e => update({ plan: e.target.value.trim() || undefined })} />
      </label>
      <label>{text('testIds')}
        <textarea className={input} maxLength={4900} value={filter.users.join(',')}
          onChange={e => update({ users: e.target.value ? e.target.value.split(',').map(s => s.trim()) : [] })} />
      </label>
    </>}
  </div>
}

export function TabReport({ row }: { row: Detail }) {
  const { text, locale } = useLabels()
  const query = useQuery({
    queryKey: adminQueryKeys.extensions.report(row.id, row.generation), queryFn: () => extensionsApi.report(row.id),
    gcTime: 0, retry: false, refetchInterval: 30000,
  })
  const data = query.data
  return <section className="space-y-3 rounded-xl border bg-card p-4 text-sm">
    <h3 className="font-semibold">{text('tabResults')}</h3>
    {query.isError || (data && data.revision !== row.generation) ? text('loadError') : data &&
      row.current.ui.tab?.questions?.map((q, i) => <div key={i} className="grid gap-1 [overflow-wrap:anywhere]">
        <p className="font-medium">{q.label[locale]}</p>
        {q.choices.map((c, j) => <div key={j} className="flex justify-between gap-3">
          <span>{c[locale]}</span><b className="tabular-nums">{data.totals[i]?.[j] ?? 0}</b>
        </div>)}
      </div>)}
  </section>
}

const HotPanel = lazy(() => import('./hot-panel'))

export function AdminTabs({ selected }: { selected?: string }) {
  const [open, setOpen] = useState(false)
  const { t, i18n } = useTranslation()
  return <>
    {!selected && <div className="space-y-3">
      <button type="button" className="inline-flex min-h-10 items-center gap-2 rounded-lg border px-3 text-sm font-medium hover:bg-muted"
        aria-expanded={open} onClick={() => setOpen(v => !v)}>
        <ShieldCheck aria-hidden className="size-4 text-primary" />
        {t('extensions.hot.panel', { defaultValue: i18n.language.startsWith('ru') ? 'Изолированные плагины' : 'Sandboxed plugins' })}
      </button>
      {open && <Suspense fallback={null}><HotPanel /></Suspense>}
    </div>}
    <RegisteredTabs selected={selected} />
  </>
}

function RegisteredTabs({ selected }: { selected?: string }) {
  const { locale, text } = useLabels()
  const query = useQuery({
    queryKey: adminQueryKeys.extensions.placement('admin.tabs'), queryFn: () => extensionsApi.placement('admin.tabs'),
    gcTime: 0, staleTime: 0, retry: false, refetchInterval: 30_000, refetchOnWindowFocus: true,
  })
  const tabs = !query.isError && !query.isPaused && query.isFetchedAfterMount ? query.data : undefined
  const current = tabs?.find(tab => tab.id === selected)
  if (selected && (query.isError || query.isPaused)) {
    return <ReadProblem busy={query.isFetching} retry={() => void query.refetch()} />
  }
  if (selected && tabs && !current && !query.isFetching) return <Navigate to="/extensions" replace />
  if (!tabs?.length) return null
  return <div className="mb-4 space-y-4">
    <nav aria-label={text('tabScreens')} className="flex flex-wrap gap-2">
      {tabs.map(card => {
        const Icon = icons[card.tabStyle?.icon ?? 'star']
        return <Link key={card.id} to={'/extensions?tab=' + card.id} aria-current={card.id === selected ? 'page' : undefined}
          className="flex min-h-10 items-center gap-2 rounded-full border bg-card px-4 text-sm font-medium hover:bg-muted aria-[current=page]:border-primary [overflow-wrap:anywhere]">
          <Icon className="size-4 shrink-0 text-primary" />{card.title[locale]}
        </Link>
      })}
    </nav>
    {current && <>
      {current.app && current.revision ? <StudioView key={current.id + ':' + current.revision}
        scope={{ id: current.id, revision: current.revision, slot: 'admin.tabs' }}
        side="admin" locale={locale} app={current.app} state={current.state}
        save={async event => {
          try { return await extensionsApi.event(current.id, current.revision!, event) }
          finally { void query.refetch() }
        }} /> : <NoticeCard key={current.id + ':' + current.revision} {...current} inline />}
      <Link to={'/extensions?id=' + current.id} className="inline-flex min-h-10 items-center text-sm text-primary">{text('tabSetup')}</Link>
    </>}
  </div>
}
