import { ExtensionSelect } from './game-studio/select'
import { Diagnostics } from './operations-view'
import { Resources } from './package-resources'
import { AdminTabs } from './extension-tabs'
import { placementLabel } from './extension-slots'
import { useReadAccess } from '@/lib/use-read-access'
import { ReadProblem } from '@/components/ui/read-problem'
import { lazyWithChunkRecovery as lazy } from '@/lib/lazy-chunk'
import { Suspense, useRef, useState } from 'react'
import { Navigate, useSearchParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { Activity, Blocks, Boxes, ChevronRight, CodeXml, Copy, Gamepad2, PackageOpen, Search, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { PageTitle } from '@/components/layout/page-title'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { usePermissionStore } from '@/features/rbac'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { copyTextToClipboard } from '@/lib/copy-to-clipboard'
import { extensionsApi, type Summary } from './extensions-api'
import { PackageDialog } from './extension-review'
import { ExtensionSettings } from './extension-settings'
import { useLabels, useOperationsWords } from './use-extensions'

const GameStudio = lazy(() => import('./game-studio/editor'))
const DeveloperCenter60 = lazy(() => import('./developer-center60'))
const Builder = lazy(() => import('./extension-builder'))

function statuses(row: Summary) {
  if (!row.name) return ['broken'] as const
  if (row.removed) return ['removed'] as const
  if (!row.enabled && row.autoDisabled) return ['wasmStopped', 'disabled'] as const
  const state = row.enabled ? 'enabled' : 'disabled'
  if (row.incompatible) return ['incompatible', state] as const
  if (row.waiting ?? row.slots.some(place => place.startsWith('cabinet.'))) return ['waiting', state] as const
  return [state] as const
}

function Registry({ rows, open }: { rows: Summary[]; open: (id: string) => void }) {
  const { text, locale } = useLabels()
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('all')
  const [place, setPlace] = useState('')
  const [kind, setKind] = useState('')
  const matches = rows.map(row => ({ row, states: statuses(row) })).filter(({ row, states }) =>
    (!place || row.slots.some(slot => slot === place)) && (!kind || row.kind === kind) &&
    (filter === 'all' || states.some(state => state === filter)) &&
    [row.extensionId, row.name?.ru, row.name?.en].some(s => s?.toLowerCase().includes(search.trim().toLowerCase())))
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap justify-between gap-3">
        <div className="relative w-full sm:max-w-sm">
          <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input type="search" className="pl-9" placeholder={text('search')} aria-label={text('search')}
            value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <ExtensionSelect aria-label={text('allPlaces')} value={place} onChange={e => setPlace(e.target.value)}>
          <option value="">{text('allPlaces')}</option>
          {Array.from(new Set(rows.flatMap(r => r.slots))).sort().map(slot =>
            <option key={slot} value={slot}>{text(placementLabel(slot))}</option>)}
        </ExtensionSelect>
        <ExtensionSelect aria-label={text('allKinds')} value={kind} onChange={e => setKind(e.target.value)}>
          <option value="">{text('allKinds')}</option><option value="declarative">{text('kindNotice')}</option>
          <option value="module">{text('kindModule')}</option><option value="hotfix">{text('hotfix')}</option>
        </ExtensionSelect>
        <ExtensionSelect aria-label={text('filter')}
          value={filter} onChange={e => setFilter(e.target.value)}>
          {(['all', 'enabled', 'disabled', 'wasmStopped', 'waiting', 'incompatible', 'removed', 'broken'] as const).map(key =>
            <option key={key} value={key}>{text(key)}</option>)}
        </ExtensionSelect>
      </div>
      <div className="divide-y overflow-hidden rounded-xl border bg-card">
        <div className="hidden gap-3 px-4 py-3 text-xs text-muted-foreground lg:grid lg:grid-cols-[2fr_1fr_1fr_5rem_1rem]">
          <span>{text('name')}</span><span>{text('placement')}</span><span>{text('status')}</span><span>{text('version')}</span>
        </div>
        {matches.map(({ row, states: [status, state] }) => (
          <button key={row.id} className="grid w-full grid-cols-[1fr_auto] items-center gap-3 p-4 text-left text-sm hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring lg:grid-cols-[2fr_1fr_1fr_5rem_1rem]"
            onClick={() => open(row.id)}>
            <span className="col-span-2 flex min-w-0 items-center gap-3 lg:col-span-1">
              <span className="rounded-xl border bg-muted/50 p-2.5"><Activity className="size-5" /></span>
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <bdi className="font-semibold">{row.name?.[locale] ?? text('broken')}</bdi>
                <code className="mt-1 block text-xs text-muted-foreground">{row.extensionId}</code>
              </span>
            </span>
            <span className="text-muted-foreground">{row.kind === 'hotfix' ? text('hotfix') :
              !row.slots.length ? '—' :
              row.slots.map(slot => text(placementLabel(slot))).join(', ')}</span>
            <span className="grid w-fit gap-1 text-xs">
              <span className="inline-flex items-center gap-2 rounded-md bg-muted px-2 py-1">
                <span aria-hidden className={status === 'enabled' ? 'size-2 shrink-0 rounded-full bg-primary' : 'size-2 shrink-0 rounded-full border border-muted-foreground'} />
                {text(status)}
              </span>
              {state && <span className="px-2 text-muted-foreground">{text(state)}</span>}
            </span>
            <code className="text-xs">{row.currentVersion}</code>
            <ChevronRight className="size-4 justify-self-end text-muted-foreground" />
          </button>
        ))}
        {!matches.length && <p className="p-6 text-center text-sm">{text('noResults')}</p>}
      </div>
    </div>
  )
}

function DeveloperKit({ expanded = false }: { expanded?: boolean }) {
  const { text } = useLabels()
  const words = useOperationsWords()
  const [template, setTemplate] = useState('station-modes')
  const examples = {
    'fullstack-guide': words('guide60', 'Путеводитель', 'Guide') + ' · SDK 6.0',
    'fullstack-offers': words('offers60', 'Правила скидок', 'Discount rules') + ' · SDK 6.0',
    'platform-tasks': text('platformTasks') + ' · SDK 5.0',
    'platform-diary': text('platformDiary') + ' · SDK 5.0',
    'runtime-pulse': 'Canvas · SDK 4.0',
    'runtime-referral': text('bizReferral') + ' · SDK 4.0',
    'runtime-cup': text('bizCode') + ' · SDK 4.0',
    'runtime-portal': 'Interface API · SDK 4.0',
    'studio-arcade': 'Game Studio · SDK 3.7',
    'treasure-island': text('bizTemplate'),
    'compute-chain': text('wasmTemplate'),
    'studio-gallery': text('galleryTemplate'),
    'compute-example': text('computeTemplate'),
    'entry-layout': text('placeCabinetAuth'),
    'renewal-guide': text('placeCabinetRenew'),
    'data-planner': text('dataPlanner'),
    'capacity-planner': text('capacityPlanner'),
    'transaction-links': text('transactionSearch'),
    'partner-links': text('partnersSearch'),
    'withdrawal-links': text('withdrawalsSearch'),
    'station-modes': text('gameTemplate'),
    'club-settings': text('clubTemplate'),
    'search-fix': text('fixSearch'),
    'csv-header': text('fixCsv'),
    'operator-notes': text('dashboard'),
    'home-layout': text('homeLayout'),
    'club-tab': text('clubTab'),
    'adaptive-entry': text('adaptiveEntry'),
    'split-entry': text('placeCabinetAuth') + ' · ' + text('entrySplit'),
    'club-actions': text('actionTemplate'),
  }
  const commands = [
    'cd extension-kit',
    'npm ci --ignore-scripts',
    'node src/cli.mjs create my-plugin ' + template,
    'node src/cli.mjs validate my-plugin',
    'node src/cli.mjs preview my-plugin',
    ...(['fullstack-guide', 'fullstack-offers', 'platform-tasks', 'platform-diary', 'runtime-pulse', 'runtime-referral', 'runtime-cup'].includes(template) ? ['node src/cli.mjs simulate my-plugin @my-plugin/scenario.json'] : []),
    ...(template === 'treasure-island' ? ['node src/cli.mjs simulate my-plugin 1 77'] : []),
    ...(template === 'compute-chain' ? ['node src/cli.mjs simulate my-plugin 5'] : []),
    ...(template === 'station-modes' ? ['node src/cli.mjs simulate my-plugin 0,1 ice'] : []),
    ...(template === 'data-planner' ? ['node src/cli.mjs simulate my-plugin 60,30,2'] : []),
    ...(template === 'capacity-planner' ? ['node src/cli.mjs simulate my-plugin 1200,35'] : []),
    ...(template === 'transaction-links' ? ['node src/cli.mjs simulate my-plugin tx:Example'] : []),
    ...(['search-fix', 'partner-links', 'withdrawal-links'].includes(template) ? ['node src/cli.mjs simulate my-plugin https://t.me/Example/'] : []),
    'node src/cli.mjs build my-plugin',
  ]
  const brief = (expanded ? text('template') + ' · examples/' + template + '. ' : '') + text('brief')
  async function copy() {
    if (await copyTextToClipboard(brief)) toast.success(text('copied'))
    else toast.error(text('copyFailed'))
  }
  return (
    <section className="space-y-4 rounded-xl border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-4">
        <CodeXml className="size-5" aria-hidden />
        <div className="min-w-0 flex-1 basis-60">
          <h2 className="font-semibold">{text('kit')}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{text('kitHint')}</p>
        </div>
        <Button variant="outline" className="h-auto whitespace-normal" onClick={copy}><Copy />{text('copy')}</Button>
      </div>
      {expanded && <>
        <p className="text-sm">{text('limits')}</p>
        <label className="grid gap-2 text-sm font-medium">
          {text('template')}
          <ExtensionSelect value={template}
            onChange={event => setTemplate(event.target.value)}>
            {Object.entries(examples).map(([id, label]) => <option key={id} value={id}>{label} · {id}</option>)}
          </ExtensionSelect>
        </label>
        <p className="text-sm text-muted-foreground">{text('editProject')}</p>
        <pre className="overflow-auto rounded-lg border bg-background p-4 text-xs">{commands.join('\n')}</pre>
        <p className="rounded-lg bg-muted/50 p-4 text-sm">{brief}</p>
      </>}
    </section>
  )
}

function Workspace() {
  const words = useOperationsWords()
  const { text } = useLabels()
  const [params, setParams] = useSearchParams()
  const id = params.get('id') ?? ''
  const [studioOpened, setStudioOpened] = useState(false)
  const [builderOpened, setBuilderOpened] = useState(false)
  const [workspaceTab, setWorkspaceTab] = useState('installed')
  const [file, setFile] = useState<File>()
  const input = useRef<HTMLInputElement>(null)
  // ExtensionPreviewGuard also returns 404 when preview is switched off.
  const access = useReadAccess(adminQueryKeys.extensions.all, { denyMissing: true })
  const list = useQuery({
    queryKey: adminQueryKeys.extensions.list,
    queryFn: ({ signal }) => access.read(extensionsApi.list(), signal),
    enabled: !id && !access.denied,
    staleTime: 0, refetchOnWindowFocus: true,
    refetchInterval: 30_000,
  })
  const detail = useQuery({
    queryKey: adminQueryKeys.extensions.detail(id),
    queryFn: ({ signal }) => access.read(extensionsApi.detail(id), signal),
    enabled: !!id && !access.denied, gcTime: 0,
    staleTime: 0, refetchOnWindowFocus: true,
    refetchInterval: 30_000,
  })
  const upload = () => input.current?.click()
  const back = () => { setWorkspaceTab('installed'); setParams({}) }
  const query = id ? detail : list
  if (access.denied) return <ReadProblem denied />
  if (!id && params.get('tab')) return <AdminTabs selected={params.get('tab')!} />
  const stale = !!id && !!detail.data && detail.isError
  return (
    <div className="min-w-0 space-y-6">
      <input ref={input} type="file" accept=".rzx" hidden aria-label={text('choose')}
        onChange={e => { setFile(e.target.files?.[0]); e.target.value = '' }} />
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <PageTitle title={text('title')} icon={Blocks} />
          {!id && <p className="mt-2 text-sm text-muted-foreground">{text('subtitle')}</p>}
        </div>
        {!id && <Button onClick={upload}><Upload />{text('upload')}</Button>}
      </header>
      {stale && <ReadProblem stale busy={detail.isFetching} retry={() => void detail.refetch()} />}
      {query.isError && !stale ? (
        <div role="alert" className="space-y-3 rounded-xl border p-5">
          <p>{text('loadError')}</p>
          {id && <Button variant="ghost" onClick={back}>{text('back')}</Button>}
          <Button variant="outline" onClick={() => void query.refetch()}>{text('retry')}</Button>
        </div>
      ) : query.isPending ? <Skeleton className="h-48" /> : id && detail.data ? (
        <ExtensionSettings key={id} row={detail.data} stale={stale} onError={access.onError} upload={upload} back={back}
          reload={() => void detail.refetch()} />
      ) : (
        <Tabs value={workspaceTab} onValueChange={v => {
          setWorkspaceTab(v)
          if (v === 'builder') setBuilderOpened(true)
          if (v === 'game-studio') setStudioOpened(true)
        }}>
          <TabsList className="max-w-full flex-wrap">
            <TabsTrigger value="installed" className="gap-2"><Boxes className="size-4" />{text('installed')}</TabsTrigger>
            <TabsTrigger value="diagnostics">{words('title','Диагностика','Diagnostics')}</TabsTrigger>
            <TabsTrigger value="resources">{text('packageResources')}</TabsTrigger>
            <TabsTrigger value="builder">{text('builder')}</TabsTrigger>
            <TabsTrigger value="game-studio" className="gap-2"><Gamepad2 className="size-4" aria-hidden />Game Studio</TabsTrigger>
            <TabsTrigger value="developers" className="gap-2"><CodeXml className="size-4" />{text('developers')}</TabsTrigger>
          </TabsList>
          <TabsContent value="installed" className="mt-5 space-y-5">
            <AdminTabs />
            {list.data?.length ? <Registry rows={list.data} open={id => setParams({ id })} /> : (
              <section className="space-y-4 rounded-xl border border-dashed bg-card px-5 py-12 text-center hover:border-primary"
                onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); setFile(e.dataTransfer.files[0]) }}>
                <PackageOpen className="mx-auto size-9 text-muted-foreground" />
                <h2 className="text-lg font-semibold">{text('empty')}</h2>
                <p className="text-sm text-muted-foreground">{text('drop')}</p>
                <Button onClick={upload}>{text('choose')}</Button>
                <p className="mx-auto max-w-md text-sm text-muted-foreground">{text('initial')}</p>
              </section>
            )}
            <DeveloperKit />
          </TabsContent>
          <TabsContent value="diagnostics" className="mt-5">
            <Diagnostics open={id => setParams({ id })} />
          </TabsContent>
          <TabsContent value="resources" className="mt-5"><Resources open={id => setParams({ id })} /></TabsContent>
          {builderOpened && <TabsContent value="builder" forceMount hidden={workspaceTab !== 'builder'} className="mt-5 data-[state=inactive]:hidden">
            <Suspense fallback={null}><Builder inspect={setFile} /></Suspense>
          </TabsContent>}
          {studioOpened && <TabsContent value="game-studio" forceMount hidden={workspaceTab !== 'game-studio'} className="mt-5 data-[state=inactive]:hidden">
            <Suspense fallback={<Skeleton className="h-48" />}><GameStudio active={workspaceTab === 'game-studio'} /></Suspense>
          </TabsContent>}
          <TabsContent value="developers" className="mt-5">
            <Suspense fallback={null}><DeveloperCenter60 inspect={setFile} /></Suspense>
            <DeveloperKit expanded />
          </TabsContent>
        </Tabs>
      )}
      {file && !query.isError && <PackageDialog file={file} expectedId={id} onError={access.onError} onCancel={() => setFile(undefined)}
        onSaved={nextId => { setFile(undefined); setParams({ id: nextId }, { replace: !!id }) }} />}
    </div>
  )
}

export default function ExtensionsPage() {
  const allowed = usePermissionStore(s => s.loaded && s.extensionsPreview)
  return allowed ? <Workspace /> : <Navigate replace to="/" />
}
