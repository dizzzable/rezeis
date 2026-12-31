import { useRef, useState, type PointerEvent } from 'react'
import { Copy, Eraser, ImagePlus, Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { Sprite37, Studio37 } from '../studio37'
import { useLabels } from '../use-extensions'
import { changeAt, clamp, nextId, removeSprite } from './model'
import { colors, paintCell, readSprite } from './pixels'
import { Choice, NumberField } from './fields'
import { Pixels } from './stage'

type Props = { config: Studio37; save: (next: Studio37) => void; busy: boolean; setBusy: (busy: boolean) => void }
export function Sprites({ config, save, busy, setBusy }: Props) {
  const ru = useLabels().locale === 'ru'
  const fileInput = useRef<HTMLInputElement>(null)
  const [picked, setPicked] = useState('')
  const [dimension, setDimension] = useState(16)
  const [error, setError] = useState(false)
  const list = config.sprites
  const sprite = list.find(s => s.id === picked) ?? list[0]
  const full = list.length >= 16
  function add(rows: string[]) {
    const id = nextId(list, 'sprite')
    save({ ...config, sprites: [...list, { id, fps: 6, frames: [rows] }] })
    setPicked(id)
    setError(false)
  }
  async function importPng(file: File) {
    setBusy(true)
    try { add(await readSprite(file)) }
    catch { setError(true) }
    finally { setBusy(false) }
  }
  const uses = config.scenes.flatMap(scene => scene.objects).filter(item => item.sprite === sprite?.id).length
  return <section className="space-y-4 rounded-xl border bg-card p-4">
    <div>
      <h3 className="font-semibold">{ru ? 'Спрайты' : 'Sprites'} · {list.length} / 16</h3>
      <p className="mt-1 text-sm text-muted-foreground">{ru ? 'Нарисуйте кадр или откройте PNG до 4 МиБ и 2048 × 2048. Изображение преобразуется локально в сетку до 32 × 32.' :
        'Draw a frame or open a PNG up to 4 MiB and 2048 × 2048. Conversion to a grid up to 32 × 32 happens locally.'}</p>
    </div>
    <div className="flex flex-wrap items-end gap-2">
      <div className="w-28"><Choice value={String(dimension)} change={id => setDimension(Number(id))}
        options={['8','16','24','32'].map(n => [n,n + ' × ' + n])} label={ru ? 'Сетка' : 'Grid'} /></div>
      <Button type="button" disabled={full || busy} onClick={() => add(Array<string>(dimension).fill('.'.repeat(dimension)))}>
        <Plus />{ru ? 'Новый спрайт' : 'New sprite'}
      </Button>
      <input type="file" accept="image/png" aria-label="PNG" hidden ref={fileInput} onChange={event => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (file && !full && !busy) void importPng(file)
      }} />
      <Button type="button" variant="outline" disabled={full || busy} onClick={() => fileInput.current?.click()}><ImagePlus />PNG</Button>
    </div>
    {error && <p role="alert">{ru ? 'Не удалось прочитать PNG. Проверьте размер и непрозрачные пиксели.' : 'Cannot read PNG. Check size and non-transparent pixels.'}</p>}
    {sprite && <>
      <div className="flex flex-wrap gap-2">
        {list.map(s => <button key={s.id} type="button" aria-pressed={s.id === sprite.id}
          className="flex min-w-0 items-center gap-2 rounded-lg border p-2 text-sm aria-pressed:border-primary aria-pressed:bg-muted"
          onClick={() => setPicked(s.id)}>
          <span className="block size-7 shrink-0"><Pixels rows={s.frames[0]} /></span>
          <bdi className="truncate">{s.id}</bdi>
        </button>)}
      </div>
      <PixelEditor key={sprite.id} value={sprite}
        change={next => save({ ...config, sprites: list.map(s => s === sprite ? next : s) })} />
      <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3">
        <p className="text-sm text-muted-foreground">{ru ? 'При удалении вернутся стандартные значки. Объектов' : 'Deleting restores default icons. Objects affected'} · {uses}</p>
        <Button type="button" variant="outline" onClick={() => save(removeSprite(config, sprite.id))}>
          <Trash2 />{ru ? 'Удалить спрайт' : 'Delete sprite'}
        </Button>
      </div>
    </>}
  </section>
}

function PixelEditor({ value, change }: { value: Sprite37; change: (next: Sprite37) => void }) {
  const ru = useLabels().locale === 'ru'
  const [frame, setFrame] = useState(0)
  const [paint, setPaint] = useState('1')
  const [cursor, setCursor] = useState([0,0])
  const [preview, setPreview] = useState<string[]>()
  const stroke = useRef<{ pointer: number; rows: string[] } | null>(null)
  const frames = value.frames
  const index = Math.min(frame, frames.length - 1)
  const rows = frames[index]
  const width = rows[0].length, height = rows.length
  const names = ru
    ? ['Прозрачный','Акцент','Приглушённый','Фон','Текст','Текст на акценте','Красный','Оранжевый','Жёлтый','Зелёный','Голубой','Синий','Фиолетовый','Розовый','Белый','Чёрный']
    : ['Transparent','Accent','Muted','Surface','Text','Accent text','Red','Orange','Yellow','Green','Cyan','Blue','Purple','Pink','White','Black']
  function commit(next: string[]) {
    if (next.some((row,i) => row !== rows[i])) change({ ...value, frames: changeAt(frames, index, next) })
  }
  function draw(event: PointerEvent<HTMLButtonElement>) {
    if (!stroke.current || stroke.current.pointer !== event.pointerId) return
    const box = event.currentTarget.getBoundingClientRect()
    const x = clamp(Math.floor((event.clientX - box.left) * width / box.width), 0, width - 1)
    const y = clamp(Math.floor((event.clientY - box.top) * height / box.height), 0, height - 1)
    stroke.current.rows = paintCell(stroke.current.rows, x, y, paint)
    setPreview(stroke.current.rows)
    setCursor([x,y])
  }
  function stop() {
    stroke.current = null
    setPreview(undefined)
  }
  return <div className="grid gap-4 md:grid-cols-2">
    <button type="button" aria-label={ru ? 'Рисование спрайта' : 'Draw sprite'}
      className="relative mx-auto block max-h-96 w-full max-w-96 touch-none select-none self-start border bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring"
      style={{ aspectRatio: width + '/' + height, maxWidth: Math.min(24, 24 * width / height) + 'rem' }}
      onPointerDown={e => {
        if (!e.isPrimary || e.button !== 0 || stroke.current) return
        stroke.current = { pointer: e.pointerId, rows }
        e.currentTarget.setPointerCapture(e.pointerId)
        draw(e)
      }} onPointerMove={draw}
      onPointerUp={e => {
        if (stroke.current?.pointer !== e.pointerId) return
        draw(e)
        commit(stroke.current.rows)
        stop()
      }} onPointerCancel={stop} onLostPointerCapture={stop}
      onClick={e => { if (!e.detail) commit(paintCell(rows, cursor[0], cursor[1], paint)) }}
      onKeyDown={e => {
        if (!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key)) return
        e.preventDefault()
        setCursor([clamp(cursor[0] + Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft'),0,width-1),
          clamp(cursor[1] + Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp'),0,height-1)])
      }}>
      <span className="absolute inset-0"><Pixels rows={preview ?? rows} /></span>
      <span className="absolute inset-0" style={{
        backgroundImage: 'linear-gradient(to right, var(--border) 1px, transparent 1px), linear-gradient(to bottom, var(--border) 1px, transparent 1px)',
        backgroundSize: (100/width) + '% ' + (100/height) + '%',
      }} />
      <span className="absolute border-2 border-foreground shadow-sm" style={{ left: cursor[0]*100/width + '%', top: cursor[1]*100/height + '%',
        width: 100/width + '%', height: 100/height + '%' }} />
    </button>
    <div className="min-w-0 space-y-3">
      <div className="flex flex-wrap gap-1.5">
        {Array.from('.123456789abcdef', (code,i) => <button key={code} type="button" aria-label={names[i]}
          title={names[i]} aria-pressed={paint === code} onClick={() => setPaint(code)}
          className={cn('grid size-9 place-items-center rounded-lg border', paint === code && 'ring-2 ring-ring ring-offset-2 ring-offset-card')}
          style={{ backgroundColor: colors[code] }}>{code === '.' && <Eraser className="size-4" aria-hidden />}</button>)}
      </div>
      <p className="text-xs text-muted-foreground">{ru ? 'Стрелки перемещают курсор, пробел рисует.' : 'Use arrows to move and the space bar to paint.'} {cursor[0]+1} × {cursor[1]+1}</p>
      <NumberField label={ru ? 'Кадров в секунду' : 'Frames per second'} value={value.fps} min={1} max={24} change={fps => change({ ...value, fps })} />
      <div className="flex flex-wrap gap-2">{frames.map((rows,i) =>
        <button key={i} type="button" className="grid size-11 place-items-center rounded-md border p-1 aria-pressed:border-primary"
          aria-pressed={index === i} aria-label={(ru ? 'Кадр ' : 'Frame ') + (i+1)} onClick={() => setFrame(i)}>
          <Pixels rows={rows} />
        </button>)}</div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" disabled={frames.length === 8} onClick={() => {
          change({ ...value, frames: [...frames, rows] })
          setFrame(frames.length)
        }}><Copy />{ru ? 'Копия кадра' : 'Copy frame'}</Button>
        <Button type="button" variant="outline" disabled={frames.length === 1} onClick={() => {
          change({ ...value, frames: frames.filter((_, n) => n !== index) })
          setFrame(Math.max(0,index-1))
        }}><Trash2 />{ru ? 'Удалить кадр' : 'Remove frame'}</Button>
      </div>
      {!rows.some(row => /[^.]/.test(row)) && <p role="status" className="text-sm">{ru ? 'Добавьте цветной пиксель.' : 'Paint at least one pixel.'}</p>}
    </div>
  </div>
}
