import { useQuery } from '@tanstack/react-query'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { extensionsApi } from './extensions-api'
import { AdminTabs } from './extension-tabs'
import StudioView from './studio-view'
import { useLabels } from './use-extensions'
import { NoticeCard } from './notice-card'

export default function SectionPlacements({ slot, position }: { slot: string; position: 'before' | 'after' }) {
  if (slot === 'admin.tabs') return <AdminTabs />
  return <Placement slot={slot} position={position} />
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
