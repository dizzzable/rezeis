import { lazyWithChunkRecovery as lazy } from '@/lib/lazy-chunk'
import { Suspense, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { hints, eligible60, type Hint } from './launch-policy60'
import { api } from '@/lib/api'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { usePermissionStore } from '@/features/rbac/use-permission-store'
import { extensionsApi } from './extensions-api'
import { useLabels } from './use-extensions'

const Sandbox = lazy(() => import('./sandbox60').then(module => ({ default: module.Sandbox60 })))

const polling = { staleTime: 0, gcTime: 0, retry: false, refetchOnWindowFocus: true, refetchInterval: 30_000 } as const

function Preview({ selected }: { selected: Hint }) {
  const { locale } = useLabels()
  const query = useQuery({
    ...polling,
    queryKey: [...adminQueryKeys.extensions.all, 'fullstack-preview', selected.id, selected.generation],
    queryFn: () => extensionsApi.detail(selected.id),
    refetchInterval: false, // The cheap generation index below revokes or replaces this instance.
  })
  if (query.isPending && !query.isPaused) return <p role="status">{locale === 'ru' ? 'Проверяем доступ…' : 'Checking access…'}</p>
  const business = query.data && query.isFetchedAfterMount && !query.isPaused && !query.isError && eligible60(query.data, selected)
  if (!business) return <p role="status">{locale === 'ru' ? 'Предпросмотр недоступен.' : 'Preview unavailable.'}</p>
  return <Suspense fallback={null}><Sandbox business={business} installation={{id:selected.id,generation:selected.generation}}
    candidate={{id:selected.extensionId,version:selected.currentVersion,sha256:query.data!.current.sha256}} /></Suspense>
}

export default function Launches60() {
  const allowed = usePermissionStore(s => s.loaded && s.role === 'DEV' && !s.mustChangePassword && s.extensionsPreview)
  const { locale } = useLabels()
  const [active, setActive] = useState<string>()
  const [page,setPage] = useState(0)
  const query = useQuery({
    ...polling,
    enabled: allowed,
    queryKey: [...adminQueryKeys.extensions.all, 'fullstack-launches'],
    queryFn: async ({signal}) => hints.parse((await api.get('/admin/extensions/fullstack-launches', {signal})).data),
  })
  if (!allowed || !query.isFetchedAfterMount || query.isPaused || query.isError || !query.data?.length) return null
  const key = (item: Hint) => item.id + ':' + item.generation
  const last = Math.ceil(query.data.length/4)-1
  const index = Math.min(page,last)
  const visible = query.data.slice(index*4,index*4+4)
  const selected = visible.find(item => key(item) === active)
  function turn(next:number) {setActive(undefined);setPage(next)}
  return <section className="my-3 space-y-3 rounded-xl border bg-card p-3 text-sm">
    <div className="flex flex-wrap items-center gap-2">
      <span className="font-medium">{locale === 'ru' ? 'Пробный запуск' : 'Preview apps'}</span>
      {visible.map(item => <button key={key(item)} type="button" aria-expanded={item === selected}
        onClick={() => setActive(item === selected ? undefined : key(item))}
        className="min-h-11 rounded-lg border px-3 py-2 [overflow-wrap:anywhere] hover:bg-muted focus-visible:outline-2 aria-expanded:bg-primary aria-expanded:text-primary-foreground">
        <bdi>{item.extensionId}</bdi> · {item.currentVersion}
      </button>)}
    </div>
    {last>0 && <nav className="flex items-center justify-between gap-2" aria-label={locale==='ru'?'Страницы приложений':'App pages'}>
      <button type="button" className="min-h-10 rounded-lg border px-3 disabled:opacity-50" disabled={!index}
        onClick={()=>turn(index-1)}>{locale==='ru'?'Назад':'Previous'}</button>
      <span aria-live="polite">{index+1} / {last+1}</span>
      <button type="button" className="min-h-10 rounded-lg border px-3 disabled:opacity-50" disabled={index===last}
        onClick={()=>turn(index+1)}>{locale==='ru'?'Далее':'Next'}</button>
    </nav>}
    {selected && <Preview key={key(selected)} selected={selected} />}
  </section>
}
