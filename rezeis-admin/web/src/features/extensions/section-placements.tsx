import { lazyWithChunkRecovery as lazy } from '@/lib/lazy-chunk'
import { Suspense } from 'react'
import { useQuery } from '@tanstack/react-query'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { extensionsApi } from './extensions-api'
import { AdminTabs } from './extension-tabs'
import StudioView from './studio-view'
import { useLabels } from './use-extensions'
import { NoticeCard } from './notice-card'

const Launches = lazy(() => import('./launches60'))

export default function SectionPlacements({ slot, position }: { slot: string; position: 'before' | 'after' }) {
  const showPreview = position === 'before' && ['admin.tabs', 'admin.users', 'admin.subscriptions'].includes(slot)
  return <>
    {slot === 'admin.tabs' ? <AdminTabs /> : <Placement slot={slot} position={position} />}
    {showPreview && <Suspense fallback={null}><Launches /></Suspense>}
  </>
}

function Placement({slot, position}: {slot: string; position: string}) {
  const { locale } = useLabels()
  const query = useQuery({
    queryKey: adminQueryKeys.extensions.placement(slot),
    queryFn: () => extensionsApi.placement(slot),
    gcTime: 0, staleTime: 0, retry: false, refetchInterval: position === 'before' ? 30_000 : false, refetchOnWindowFocus: true,
  })
  const cards = query.isFetchedAfterMount && !query.isError && !query.isPaused ? query.data : undefined
  return cards?.filter(card => (card.placement?.position ?? 'before') === position)
      .map(card => <div key={card.id + ':' + card.revision} className="my-3">
        {card.app ? <StudioView app={card.app} side="admin" locale={locale}
          scope={card.revision ? { id: card.id, revision: card.revision, slot } : undefined} /> : <NoticeCard {...card} inline />}
      </div>)
}
