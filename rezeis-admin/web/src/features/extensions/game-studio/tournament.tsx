import { useState } from 'react'
import { Award, Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useLabels } from '../use-extensions'
import { seasonWindow37, type Scene37, type Studio37 } from '../studio37'
import { Choice, NumberField } from './fields'
import { changeAt } from './model'

type Season = NonNullable<Studio37['tournament']>

export function Tournament({ value, change, scenes }: { scenes: Scene37[]; value?: Season; change: (season?: Season) => void }) {
  const { locale } = useLabels()
  const ru = locale === 'ru'
  const [openedAt] = useState(() => Date.now())
  const period = value && (!value.startsOn || /^\d{4}-\d{2}-\d{2}$/.test(value.startsOn))
    ? seasonWindow37(value, openedAt) : undefined
  return <section className="space-y-4 rounded-xl border bg-card p-4">
    <label className="flex items-center gap-2 font-semibold">
      <Award className="size-5" aria-hidden />
      {ru ? 'Сезонный турнир' : 'Seasonal tournament'}
      <input type="checkbox" className="ms-auto size-5 accent-primary" checked={!!value} onChange={event =>
        change(event.target.checked ? { days: 7, scoring: 'best', prizes: [2,3,4] } : undefined)} />
    </label>
    <p className="text-sm text-muted-foreground">{ru ?
      'Рейтинг общий для выбранных сцен. Настройте сопоставимые награды и сложность. Призы за прошлый сезон игроки забирают в течение следующего.' :
      'Selected scenes share one ranking. Balance their rewards and difficulty. Players can claim prizes during the following season.'}</p>
    {value && <>
      <div className="grid gap-3 sm:grid-cols-2">
        <NumberField label={ru ? 'Длительность, дней' : 'Season length, days'} value={value.days} min={1} max={90} change={days => change({ ...value, days })} />
        <Choice label={ru ? 'Как считать очки' : 'Scoring'} value={value.scoring} change={scoring => change({ ...value, scoring })}
          options={[['best',ru ? 'Лучшая серия' : 'Best round'],['sum',ru ? 'Сумма серий' : 'Total of rounds']]} />
      </div>
      <div className="grid gap-3 sm:grid-cols-2 sm:items-end">
        <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
          {ru ? 'Дата начала турнира, UTC' : 'Tournament start date, UTC'}
          <input type="date" min="1970-01-01" max="9999-12-31" value={value.startsOn ?? ''}
            className="h-10 w-full min-w-0 appearance-none rounded-md border bg-background px-2 text-base text-foreground sm:text-sm dark:[color-scheme:dark]"
            onChange={event => change({ ...value, startsOn: event.target.value || undefined })} />
        </label>
        {period && Number.isFinite(period.start) && Number.isFinite(period.end) && <p className="text-sm">
          {period.active ? ru ? 'Текущий сезон' : 'Current season' : ru ? 'Первый сезон' : 'First season'} ·
          {' '}{new Date(period.start).toISOString().slice(0,10)} — {new Date(period.end).toISOString().slice(0,10)} 00:00 UTC
        </p>}
      </div>
      <fieldset className="grid min-w-0 gap-2 rounded-lg border p-3 sm:grid-cols-2">
        <legend className="px-1 font-medium">{ru ? 'Сцены для рейтинга' : 'Ranked scenes'}</legend>
        <label className="col-span-full flex min-h-9 items-center gap-2 border-b pb-2">
          <input type="checkbox" className="size-4 accent-primary" checked={!value.sceneIds}
            onChange={e => change({ ...value, sceneIds: e.target.checked ? undefined : scenes.map(s => s.id) })} />
          {ru ? 'Все сцены, включая будущие' : 'All scenes, including future additions'}
        </label>
        {scenes.map(scene => {
          const selected = value.sceneIds ?? scenes.map(s => s.id)
          const checked = selected.includes(scene.id)
          return <label key={scene.id} className="flex min-h-10 items-center gap-2 [overflow-wrap:anywhere]">
            <input type="checkbox" className="size-4 shrink-0 accent-primary" checked={checked}
              disabled={checked && selected.length === 1}
              onChange={e => change({ ...value, sceneIds: e.target.checked
                ? [...selected, scene.id] : selected.filter(id => id !== scene.id) })} />
            <bdi>{scene.title[locale]} · {scene.id}</bdi>
          </label>
        })}
      </fieldset>
      <h4 className="font-medium">{ru ? 'Призовые места' : 'Prize places'}</h4>
      <p className="text-sm text-muted-foreground">{ru ? 'Задайте номера призов. На вкладке «Сборка» выберите срок для каждого кода. Одинаковые номера означают одинаковый приз. В шаблоне CLI studio-arcade номера 2, 3 и 4 дают коды на 7, 3 и 1 день.' :
        'Assign prize IDs, then set the days per code on the Build tab. Equal IDs mean the same prize. In the studio-arcade CLI template, entries 2, 3 and 4 issue codes for 7, 3 and 1 day.'}</p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {value.prizes.map((id,i) => <div key={i} className="flex min-w-0 items-end gap-2">
          <div className="min-w-0 flex-1"><NumberField label={(ru ? 'Место ' : 'Place ') + (i+1) + (ru ? ' · № награды' : ' · reward #')}
            value={id} min={1} max={16} change={next => change({ ...value, prizes: changeAt(value.prizes, i, next) })} /></div>
          <Button type="button" variant="outline" aria-label={(ru ? 'Удалить место ' : 'Delete place ') + (i+1)}
            size="icon" disabled={value.prizes.length === 1}
            onClick={() => change({ ...value, prizes: value.prizes.filter((_, n) => n !== i) })}><Trash2 /></Button>
        </div>)}
      </div>
      <Button type="button" variant="outline" disabled={value.prizes.length >= 10}
        onClick={() => change({ ...value, prizes: [...value.prizes, value.prizes.at(-1)!] })}>
        <Plus />{ru ? 'Добавить место' : 'Add place'}
      </Button>
      {value.prizes.some(i => i === 1 || i > 4) && <p role="status" className="text-sm text-muted-foreground">
        {ru ? 'При сборке через CLI проверьте список наград и соответствие номеров вашему WASM.' :
          'When building with the CLI, check your reward list and WASM indexes.'}
      </p>}
    </>}
  </section>
}
