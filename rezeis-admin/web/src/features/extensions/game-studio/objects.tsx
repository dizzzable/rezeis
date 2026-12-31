import { useRef, useState, type PointerEvent } from 'react'
import { ArrowDown, ArrowUp, Copy, Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { useLabels } from '../use-extensions'
import type { Object37, Scene37, Sprite37 } from '../studio37'
import { clamp, makeObject, moveAt, nextId } from './model'
import { Choice, NumberField } from './fields'
import { Stage } from './stage'

interface Props {
  scene: Scene37; sprites: Sprite37[]; selection: number
  save: (scene: Scene37, item?: number) => void; select: (item: number) => void
}

export function Objects({ scene, sprites, selection, select, save }: Props) {
  const ru = useLabels().locale === 'ru'
  const [timeline, setTimeline] = useState<number>()
  const [drag, setDrag] = useState<{ x: number; y: number }>()
  const center = useRef<{ id: number; pointer: number; dx: number; dy: number } | null>(null)
  const { objects } = scene
  const item = objects[selection]
  const kinds = {
    target: ru ? 'Цель' : 'Target', hazard: ru ? 'Ловушка' : 'Hazard',
    wall: ru ? 'Стена' : 'Wall', decoration: ru ? 'Декор' : 'Decoration',
  }
  function patch(changes: Partial<Object37>, index = selection) {
    save({ ...scene, objects: objects.map((obj,i) => i === index ? { ...obj, ...changes } : obj) }, index)
  }
  function locate(e: PointerEvent<HTMLButtonElement>) {
    const box = e.currentTarget.getBoundingClientRect()
    return { x: (e.clientX - box.left) * 1000 / box.width, y: (e.clientY - box.top) * 1000 / box.height }
  }
  function slide(e: PointerEvent<HTMLButtonElement>) {
    const first = center.current
    if (!first || first.pointer !== e.pointerId) return
    const { x, y } = locate(e)
    const current = objects[first.id]
    if (!current) return
    return {
      x: clamp(x - first.dx, Math.ceil(current.w/2), Math.floor(1000-current.w/2)),
      y: clamp(y - first.dy, Math.ceil(current.h/2), Math.floor(1000-current.h/2)),
    }
  }
  function stop() {
    center.current = null
    setDrag(undefined)
  }
  const editing = timeline === undefined
  return <section className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,1.15fr)_minmax(20rem,1fr)]">
    <div className="min-w-0 space-y-3 rounded-xl border bg-card p-3 sm:p-4 xl:sticky xl:top-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="min-w-0 font-semibold [overflow-wrap:anywhere]">{scene.title[ru ? 'ru' : 'en'] || scene.id}</h3>
        <span className="text-xs tabular-nums text-muted-foreground">1000 × 1000</span>
      </div>
      <button type="button" aria-label={ru ? 'Поле сцены' : 'Scene canvas'} disabled={!editing}
        className="relative mx-auto block aspect-square w-full max-w-[32rem] touch-none select-none rounded-xl focus-visible:ring-2 focus-visible:ring-ring enabled:cursor-grab enabled:active:cursor-grabbing"
        onPointerDown={e => {
          if (!e.isPrimary || e.button !== 0 || !editing) return
          const p = locate(e)
          const reverseIndex = objects.slice().reverse().findIndex(o => o.shape === 'box'
            ? Math.abs(o.x-p.x) <= o.w/2 && Math.abs(o.y-p.y) <= o.h/2
            : Math.hypot(o.x-p.x, o.y-p.y) <= o.w/2)
          if (reverseIndex < 0) return
          const index = objects.length - reverseIndex - 1
          select(index)
          center.current = { pointer: e.pointerId, id: index, dx: p.x-objects[index].x, dy: p.y-objects[index].y }
          e.currentTarget.setPointerCapture(e.pointerId)
        }} onPointerMove={e => {
          const point = slide(e)
          if (point) setDrag(point)
        }} onPointerUp={e => {
          const point = slide(e)
          if (point && center.current) patch(point, center.current.id)
          stop()
        }} onPointerCancel={stop} onLostPointerCapture={stop}
        onKeyDown={e => {
          const step = e.shiftKey ? 50 : 5
          if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)) return
          e.preventDefault()
          patch({
            x: clamp(item.x + step * (Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft')),0,1000),
            y: clamp(item.y + step * (Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp')),0,1000),
          })
        }}>
        <Stage scene={scene} sprites={sprites} selected={item.id} drag={drag} time={timeline} />
      </button>
      <p className="text-xs leading-relaxed text-muted-foreground">{editing ?
        (ru ? 'Перетаскивайте объекты или используйте стрелки. Shift увеличивает шаг.' : 'Drag objects or use arrow keys. Hold Shift for larger steps.') :
        (ru ? 'Показано положение в игре. Вернитесь к редактированию для перемещения.' : 'Showing in-game positions. Return to editing to move objects.')}</p>
      <div className="flex flex-wrap items-center gap-2">
        <input type="range" min={0} max={scene.seconds*1000 - 1} step={1} value={timeline ?? 0}
          aria-label={ru ? 'Время в сцене' : 'Scene time'} onChange={e => setTimeline(Number(e.target.value))}
          className="h-10 min-w-0 flex-1 basis-36 accent-primary" />
        <span className="text-xs tabular-nums">{((timeline ?? 0)/1000).toFixed(2)} / {scene.seconds} {ru ? 'с' : 's'}</span>
        {!editing && <Button variant="outline" type="button" onClick={() => setTimeline(undefined)}>{ru ? 'К правке' : 'Edit'}</Button>}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {(Object.keys(kinds) as Object37['kind'][]).map(kind => <Button key={kind} type="button" variant="outline" size="sm"
          disabled={objects.length >= 40} onClick={() => {
            setTimeline(undefined)
            save({ ...scene, objects: [...objects, makeObject(scene, kind)] }, objects.length)
          }}><Plus />{kinds[kind]}</Button>)}
      </div>
    </div>
    <div className="min-w-0 space-y-4 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1 basis-44">
          <Choice label={(ru ? 'Объекты' : 'Objects') + ' · ' + objects.length + ' / 40'}
            value={String(selection)}
            options={objects.map((o,i) => [String(i), (i+1) + '. ' + kinds[o.kind] + ' · ' + o.id])}
            change={id => select(Number(id))} />
        </div>
        <div className="flex gap-1">
          {([-1,1] as const).map(d => {
            const Icon = d < 0 ? ArrowUp : ArrowDown
            const label = d < 0 ? (ru ? 'Сдвинуть назад' : 'Move backward') : (ru ? 'Сдвинуть вперёд' : 'Move forward')
            return <Button key={d} variant="outline" type="button" size="icon" aria-label={label} title={label}
              disabled={!objects[selection+d]} onClick={() => save({ ...scene, objects: moveAt(objects,selection,d) },selection+d)}>
              <Icon />
            </Button>
          })}
          <Button type="button" variant="outline" size="icon" disabled={objects.length === 40}
            aria-label={ru ? 'Копия объекта' : 'Copy object'} onClick={() => {
              const copy = { ...item, id: nextId(objects, 'item'), x: clamp(item.x + (item.x > 700 ? -120 : 120),0,1000) }
              save({ ...scene, objects: [...objects, copy] }, objects.length)
            }}><Copy /></Button>
          <Button type="button" size="icon" variant="outline" disabled={objects.length === 1}
            aria-label={ru ? 'Удалить объект' : 'Delete object'}
            onClick={() => save({ ...scene, objects: objects.filter(o => o !== item) }, Math.max(0, selection-1))}><Trash2 /></Button>
        </div>
      </div>
      <div key={selection} className="grid min-w-0 grid-cols-2 gap-3">
        <label className="col-span-2 grid gap-1 text-xs text-muted-foreground">{ru ? 'Идентификатор объекта' : 'Object ID'}
          <Input className="text-foreground" maxLength={32} value={item.id} autoComplete="off"
            aria-invalid={!/^[a-z][a-z0-9_-]{0,31}$/.test(item.id) || objects.filter(o => o.id === item.id).length !== 1}
            onChange={e => patch({ id: e.target.value })} /></label>
        <Choice label={ru ? 'Тип объекта' : 'Object type'} value={item.kind}
          options={(Object.keys(kinds) as Object37['kind'][]).map(key => [key, kinds[key]])}
          change={kind => patch({ kind, points: kind === 'target' || kind === 'hazard' ? item.points || 10 : 0 })} />
        <Choice label={ru ? 'Форма' : 'Shape'} value={item.shape} options={[['circle',ru ? 'Круг' : 'Circle'],['box',ru ? 'Прямоугольник' : 'Rectangle']]}
          change={shape => patch({ shape, h: shape === 'circle' ? item.w : item.h })} />
        <NumberField label="X" max={1000} value={item.x} change={x => patch({ x })} />
        <NumberField label="Y" max={1000} value={item.y} change={y => patch({ y })} />
        <NumberField label={item.shape === 'circle' ? ru ? 'Диаметр' : 'Diameter' : ru ? 'Ширина' : 'Width'} min={10} max={1000} value={item.w}
          change={w => patch({ w, h: item.shape === 'circle' ? w : item.h })} />
        {item.shape === 'box' && <NumberField label={ru ? 'Высота' : 'Height'} min={10} max={1000} value={item.h} change={h => patch({ h })} />}
        {(item.kind === 'target' || item.kind === 'hazard') && <NumberField
          label={item.kind === 'hazard' ? ru ? 'Штраф' : 'Penalty' : ru ? 'Очки' : 'Points'} max={5000} value={item.points} change={points => patch({ points })} />}
        <Choice label={ru ? 'Изображение' : 'Sprite'} value={item.sprite ?? ''}
          options={[['',ru ? 'По умолчанию' : 'Default'], ...sprites.map(s => [s.id,s.id] as const)]}
          change={sprite => patch({ sprite: sprite || undefined })} />
        <Choice label={ru ? 'Цвет' : 'Colour'} value={item.tone} change={tone => patch({ tone })}
          options={[['accent',ru ? 'Акцент' : 'Accent'],['ink',ru ? 'Приглушённый' : 'Muted'],['text',ru ? 'Текст' : 'Text'],['surface',ru ? 'Фон' : 'Surface']]} />
        <Choice label={ru ? 'Анимация' : 'Animation'} value={item.motion} change={motion => patch({ motion })}
          options={[['none',ru ? 'Выключена' : 'Off'],['pulse',ru ? 'Пульсация' : 'Pulse'],['spin',ru ? 'Вращение' : 'Spin'],['float',ru ? 'Парение' : 'Float']]} />
        <div className="col-span-2 border-t pt-3 font-medium">{ru ? 'Движение и время' : 'Motion and timing'}</div>
        <NumberField label={ru ? 'Скорость X, ед/с' : 'X speed, units/s'} min={-1500} max={1500} value={item.vx} change={vx => patch({ vx })} />
        <NumberField label={ru ? 'Скорость Y, ед/с' : 'Y speed, units/s'} min={-1500} max={1500} value={item.vy} change={vy => patch({ vy })} />
        <NumberField label={ru ? 'Появление, мс' : 'Appear at, ms'} max={scene.seconds*1000-1} value={item.fromMs} change={fromMs => patch({ fromMs })} />
        <NumberField label={ru ? 'Исчезновение, мс' : 'Disappear at, ms'} min={1} max={180000} value={item.toMs} change={toMs => patch({ toMs })} />
      </div>
    </div>
  </section>
}

export function SceneRules({ scene, save, reserved }: { reserved: string[]; scene: Scene37; save: (scene: Scene37) => void }) {
  const ru = useLabels().locale === 'ru'
  function patch(next: Partial<Scene37>) { save({ ...scene, ...next }) }
  return <section className="grid min-w-0 gap-3 rounded-xl border bg-card p-4 sm:grid-cols-2 lg:grid-cols-3">
    <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">{ru ? 'Идентификатор сцены' : 'Scene ID'}
      <Input value={scene.id} maxLength={32} className="text-foreground" autoComplete="off"
        onChange={event => { if (!reserved.includes(event.target.value)) patch({ id: event.target.value }) }} />
    </label>
    {(['ru','en'] as const).map(lang => <label key={lang} className="grid min-w-0 gap-1 text-xs text-muted-foreground">
      {ru ? 'Название' : 'Title'} · {lang.toUpperCase()}
      <Input value={scene.title[lang]} className="text-foreground" maxLength={64} lang={lang}
        onChange={event => patch({ title: { ...scene.title, [lang]: event.target.value } })} />
    </label>)}
    <NumberField label={ru ? 'Длительность, с' : 'Duration, s'} min={5} max={180} value={scene.seconds}
      change={seconds => patch({ seconds, objects: scene.objects.map(o => o.toMs === scene.seconds*1000 ? { ...o, toMs: seconds*1000 } : o) })} />
    <NumberField label={ru ? 'Действий за серию' : 'Actions per round'} min={1} max={200} value={scene.shots} change={shots => patch({ shots })} />
    <NumberField label={ru ? 'Цель в очках' : 'Score goal'} min={1} max={1_000_000} value={scene.goal} change={goal => patch({ goal })} />
    <Choice label={ru ? 'Жест' : 'Gesture'} value={scene.gesture} change={gesture => patch({ gesture })}
      options={[['tap',ru ? 'Касание' : 'Tap'],['hold',ru ? 'Удержание' : 'Hold'],['swipe',ru ? 'Свайп' : 'Swipe'],['launch',ru ? 'Бросок' : 'Launch']]} />
    <NumberField label={ru ? 'Интервал, мс' : 'Interval, ms'} min={100} max={5000} value={scene.intervalMs} change={intervalMs => patch({ intervalMs })} />
    {scene.gesture === 'hold' && <NumberField label={ru ? 'Удержание, мс' : 'Hold duration, ms'} min={100} max={2500} value={scene.holdMs} change={holdMs => patch({ holdMs })} />}
    {scene.gesture === 'launch' && <>
      <div className="col-span-full border-t pt-3 font-medium">{ru ? 'Физика броска' : 'Launch physics'}</div>
      <NumberField label={ru ? 'Гравитация, ед/с²' : 'Gravity, units/s²'} min={-2000} max={2000} value={scene.gravity} change={gravity => patch({ gravity })} />
      <NumberField label={ru ? 'Ветер, ед/с²' : 'Wind, units/s²'} min={-1000} max={1000} value={scene.wind} change={wind => patch({ wind })} />
      <NumberField label={ru ? 'Отскок, %' : 'Bounce, %'} max={100} value={scene.bounce} change={bounce => patch({ bounce })} />
    </>}
    <p className={cn('col-span-full text-xs text-muted-foreground', scene.shots * Math.max(scene.intervalMs, scene.gesture === 'hold' ? scene.holdMs : 0) > scene.seconds*1000 && 'text-destructive')}>
      {ru ? 'Все действия с интервалами и удержанием должны поместиться в одну серию.' :
        'All actions, including intervals and holds, must fit in one round.'}
    </p>
  </section>
}
