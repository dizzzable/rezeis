import { ArrowUp } from 'lucide-react'
import type { Settings } from './extensions-api'
import { useLabels } from './use-extensions'

type Home = NonNullable<Settings['home']>
const labels = {
  metrics: 'homeMetrics', actions: 'homeActions', charts: 'homeCharts', attention: 'homeAttention',
  health: 'homeHealth', timeline: 'homeTimeline', connect: 'homeConnect', upgrade: 'homeUpgrade',
  renew: 'homeRenew', topUp: 'homeTopUp',
} as const

export function HomeFields({ home, update }: { home: Home; update?: (next: Home) => void }) {
  const { text } = useLabels()
  function order<T extends keyof typeof labels>(items: T[], set: (next: T[]) => void) {
    return <ol className="divide-y rounded-lg border px-3">{items.map((key,i) =>
      <li key={key} className="flex items-center justify-between py-1">
        {i+1}. {text(labels[key])}
        {update && <button type="button" disabled={!i} aria-label={text('moveEarlier') + ' ' + text(labels[key])}
          className="rounded-md p-2 hover:bg-muted disabled:opacity-30" onClick={() => {
            const next = [...items]
            next.splice(i-1, 0, ...next.splice(i, 1))
            set(next)
          }}><ArrowUp className="size-4" /></button>}
      </li>)}</ol>
  }
  const cabinet = home.cabinet
  return <div className="grid gap-3 text-sm">
    {home.admin && <><h3 className="font-semibold">{text('adminHome')}</h3>
      {order(home.admin, admin => update?.({ ...home, admin }))}</>}
    {cabinet && <><h3 className="font-semibold">{text('cabinetHome')}</h3>
      {order(cabinet.order, next => update?.({ ...home, cabinet: { ...cabinet, order: next } }))}
      <label>{text('homeColumns')} {update
        ? <select className="rounded-md border bg-background p-2" value={cabinet.columns}
            onChange={e => update({ ...home, cabinet: { ...cabinet, columns: e.target.value === '2' ? 2 : 4 } })}>
            <option>2</option><option>4</option>
          </select>
        : cabinet.columns}</label></>}
  </div>
}
