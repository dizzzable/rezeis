import { useMemo, useState } from 'react'
import { useLabels } from './use-extensions'
import type { Business35 } from './business35'
import { mockProvider, previewView } from './platform-preview50'
import Runtime40 from './runtime40'

// No installation id, authenticated API client or user context is passed to the renderer.
export function Sandbox60({ business }: { business: Business35 }) {
  const { locale } = useLabels()
  const ru = locale === 'ru'
  const [epoch] = useState(() => Date.now())
  const [turn, setTurn] = useState({ sequence: 0, index: 0 })
  const { runtime, platform } = business
  const provider = useMemo(() => platform && mockProvider(platform, '{}'), [platform])
  if (!runtime || !platform?.fullstack || !provider) return null
  return <section className="space-y-3 rounded-xl border bg-card p-3 text-sm sm:p-4">
    <p className="text-muted-foreground">{ru
      ? 'Пробный запуск. Записи хранятся в памяти до закрытия стенда. Ходы выполняются без сервера и наград.'
      : 'Local preview. Data stays in memory until you close the preview. Moves run without server processing or rewards.'}</p>
    <Runtime40 locale={locale} app={{ ...runtime, platform: previewView(platform), serverNow: epoch,
      inventoryValues: Array(runtime.inventory).fill(0), lastMoveAt: null,
      room: runtime.rooms ? { id: 1, version: 0, values: Array(8).fill(0) } : null }}
      onPlatform={provider} locked={false} remaining={100} state={[0,0,0]} moveCount={business.moves.length}
      sequence={turn.sequence} onMove={index => setTurn(last => ({ sequence:last.sequence+1, index }))} />
    {turn.index > 0 && <p role="status">{ru ? 'Ход' : 'Move'} {turn.sequence} · <bdi>{business.moves[turn.index-1]?.label[locale]}</bdi></p>}
  </section>
}
