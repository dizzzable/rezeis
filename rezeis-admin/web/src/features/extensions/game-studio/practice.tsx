import { useEffect, useRef, useState, useSyncExternalStore, type PointerEvent } from 'react'
import { Play, RotateCcw, Timer } from 'lucide-react'
import { useReducedMotion } from 'motion/react'
import { Button } from '@/components/ui/button'
import { replay37, shot37, type Sample37, type Scene37, type Sprite37 } from '../studio37'
import { useLabels } from '../use-extensions'
import { NumberField } from './fields'
import { clamp } from './model'
import { Stage } from './stage'

function panelMotion(change: () => void) {
  const observer = new MutationObserver(change)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-animations'] })
  return () => observer.disconnect()
}
const disabledMotion = () => document.documentElement.dataset.animations === 'off'

interface Preview {
  samples: Sample37[]
  seed: number
  sceneId: string
}

type Point = { x: number; y: number }
const offset = (e: PointerEvent<HTMLButtonElement>): Point => {
  const box = e.currentTarget.getBoundingClientRect()
  return { x: clamp((e.clientX - box.left) * 1000 / box.width, 0, 1000),
    y: clamp((e.clientY - box.top) * 1000 / box.height, 0, 1000) }
}

export function Practice({ scene, sprites, onReady, disabled = false }: {
  scene: Scene37; sprites: Sprite37[]; disabled?: boolean; onReady?: (preview?: Preview) => void
}) {
  const ru = useLabels().locale === 'ru'
  const reduceSystem = useReducedMotion()
  const reducePanel = useSyncExternalStore(panelMotion, disabledMotion, () => true)
  const reduced = reduceSystem || reducePanel
  const [seed, setSeed] = useState(1200)
  const [start, setStart] = useState<number>()
  const [time, setTime] = useState(0)
  const [samples, setSamples] = useState<Sample37[]>([])
  const [score, setScore] = useState(0)
  const [trace, setTrace] = useState<Point[]>()
  const [error, setError] = useState('')
  const [last, setLast] = useState<number>()
  const [manual, setManual] = useState([500, 500, 500, 200])
  const down = useRef<(Point & { at: number; pointer: number }) | null>(null)
  const duration = scene.seconds * 1000
  const ended = samples.length === scene.shots
  const playing = start !== undefined && !ended && time < duration
  const drag = scene.gesture === 'swipe' || scene.gesture === 'launch'
  const hint = {
    tap: ru ? 'Нажимайте на цели' : 'Tap the targets',
    swipe: ru ? 'Проведите через цель' : 'Swipe through a target',
    hold: (ru ? 'Удерживайте цель ' : 'Hold a target for ') + scene.holdMs + (ru ? ' мс' : ' ms'),
    launch: ru ? 'Проведите в сторону броска и отпустите' : 'Drag forward to launch and release',
  }[scene.gesture]

  useEffect(() => {
    if (!playing || start === undefined) return
    let frame = 0, previous = -Infinity
    function tick(now: number) {
      if (now - previous >= 32) {
        setTime(clamp(now - start!, 0, duration))
        previous = now
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [start, playing, duration])

  function reset(next?: number) {
    down.current = null
    setTime(0)
    setStart(next)
    setSamples([])
    setTrace(undefined)
    setLast(undefined)
    setScore(0)
    setError('')
    onReady?.()
  }
  function submit(sample: Sample37) {
    const previous = samples.at(-1)?.[5]
    if (previous !== undefined && (sample[4] < previous || sample[5] < previous + scene.intervalMs)) {
      setError((ru ? 'Интервал между действиями — ' : 'Minimum interval between actions · ') + scene.intervalMs + (ru ? ' мс' : ' ms'))
      return
    }
    const result = shot37(scene, sample, seed)
    if (!result) {
      setError(ru ? 'Жест не засчитан. Проверьте длину и время.' : 'Gesture rejected. Check distance and timing.')
      return
    }
    const next = samples.concat([sample])
    setSamples(next)
    setTrace(result.path)
    setTime(sample[5])
    setLast(result.delta)
    setError('')
    setScore(total => Math.max(0, total + result.delta))
    if (next.length === scene.shots) {
      const result = replay37(scene, next, sample[5], seed)
      if (!result) {
        setError(ru ? 'Серия не прошла проверку.' : 'The replay could not be verified.')
        return
      }
      setScore(result.score)
      onReady?.({ samples: next, seed, sceneId: scene.id })
    }
  }
  function manualShot() {
    const [x,y,u,v] = manual
    const length = scene.gesture === 'hold' ? scene.holdMs : drag ? 100 : 0
    const previous = samples.at(-1)?.[5]
    const end = previous === undefined ? length : previous + Math.max(length, scene.intervalMs)
    submit([x,y, drag ? u : x, drag ? v : y, end-length, end])
  }
  return <section className="space-y-3 rounded-xl border bg-card p-3 text-sm sm:p-4">
    <div className="flex flex-wrap items-center justify-between gap-2 font-medium tabular-nums">
      <span className="inline-flex items-center gap-1"><Timer className="size-4" aria-hidden />{Math.ceil((duration-time)/1000)} {ru ? 'с' : 's'}</span>
      <span>{samples.length} / {scene.shots}</span>
      <span>{ru ? 'Очки' : 'Score'} · {score} / {scene.goal}</span>
    </div>
    <p className="text-sm text-muted-foreground">{hint}</p>
    <button type="button" aria-label={hint} disabled={!playing || disabled}
      className="relative mx-auto block aspect-square w-full max-w-[28rem] touch-none select-none rounded-xl focus-visible:ring-2 focus-visible:ring-ring enabled:cursor-crosshair"
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0 || !playing || start === undefined || down.current) return
        const point = offset(event)
        event.currentTarget.setPointerCapture(event.pointerId)
        down.current = { ...point, pointer: event.pointerId, at: Math.max(0, Math.round(performance.now()-start)) }
        setTrace([point])
      }}
      onPointerMove={event => {
        const first = down.current
        if (first?.pointer === event.pointerId) setTrace([first, offset(event)])
      }}
      onPointerCancel={() => { down.current = null }}
      onLostPointerCapture={() => { down.current = null }}
      onPointerUp={event => {
        const first = down.current
        if (!playing || start === undefined || first?.pointer !== event.pointerId) return
        down.current = null
        const { x, y } = offset(event)
        submit([first.x, first.y, x, y, first.at, Math.max(first.at, Math.round(performance.now()-start))])
      }}>
      <Stage scene={scene} sprites={sprites} time={time} seed={seed} reduced={!!reduced} trace={trace} />
    </button>
    <div role="status" className="text-sm">
      {error || (ended ? score >= scene.goal ? (ru ? 'Цель достигнута' : 'Goal reached') : (ru ? 'Цель не достигнута' : 'Goal missed') :
        time >= duration ? (ru ? 'Время вышло' : 'Time is up') :
        last !== undefined ? (last > 0 ? '+' : '') + last : null)}
    </div>
    <div className="flex flex-wrap items-end gap-2">
      <Button type="button" disabled={disabled || playing} onClick={() => reset(performance.now())}>
        <Play />{ru ? 'Начать серию' : 'Play round'}
      </Button>
      <Button type="button" variant="outline" disabled={disabled} onClick={() => reset()}><RotateCcw />{ru ? 'Сбросить' : 'Reset'}</Button>
      <fieldset disabled={disabled || start !== undefined || samples.length > 0} className="min-w-0 max-w-40">
        <NumberField label={ru ? 'Ключ движения' : 'Motion seed'} min={1} max={2147483647} value={seed} change={setSeed} />
      </fieldset>
    </div>
    <details className="rounded-lg border p-3">
      <summary className="cursor-pointer font-medium">{ru ? 'Проверка по координатам' : 'Test by coordinates'}</summary>
      <p className="my-2 text-xs text-muted-foreground">{ru ? 'Без таймера. Сначала сбросьте начатую серию.' : 'No countdown. Reset any active round first.'}</p>
      <fieldset disabled={disabled || start !== undefined || ended} className="grid min-w-0 grid-cols-2 gap-2">
        {['X', 'Y', 'X₂', 'Y₂'].slice(0, drag ? 4 : 2).map((label, index) => <NumberField
          key={label} label={label} max={1000} value={manual[index]}
          change={n => setManual(manual.map((v,i) => i === index ? n : v))} />)}
        <Button type="button" className="col-span-2" variant="outline" onClick={manualShot}>
          {ru ? 'Добавить действие' : 'Add action'}
        </Button>
      </fieldset>
    </details>
  </section>
}
