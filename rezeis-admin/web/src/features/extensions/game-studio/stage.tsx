import { memo, useMemo } from 'react'
import { Ban, Flag, Hexagon, Shield } from 'lucide-react'
import { cn } from '@/lib/utils'
import { position37, type Scene37, type Sprite37 } from '../studio37'
import { colors, framePaths } from './pixels'

const icons = { target: Flag, hazard: Ban, decoration: Hexagon, wall: Shield }
const tones = {
  accent: 'border-primary bg-primary/20 text-primary',
  ink: 'border-muted-foreground bg-muted-foreground/10 text-muted-foreground',
  text: 'border-foreground bg-foreground/10 text-foreground',
  surface: 'border-border bg-card text-card-foreground',
}

export const Pixels = memo(function Pixels({ rows }: { rows: string[] }) {
  const paths = useMemo(() => framePaths(rows), [rows])
  return <svg viewBox={'0 0 ' + rows[0].length + ' ' + rows.length} aria-hidden className="size-full" shapeRendering="crispEdges">
    {paths.map(([code, d]) => <path key={code} fill={colors[code]} d={d} />)}
  </svg>
})

type Point = { x: number; y: number }
export function Stage({ scene, sprites, time, seed = 1200, selected, drag, trace, reduced = false }: {
  scene: Scene37; sprites: Sprite37[]; time?: number; seed?: number; selected?: string
  drag?: Point; trace?: Point[]; reduced?: boolean
}) {
  const at = time ?? 0
  return <span aria-hidden className="pointer-events-none absolute inset-0 block overflow-hidden rounded-xl border bg-muted/40">
    <svg className="absolute inset-0 size-full text-muted-foreground/15" viewBox="0 0 1000 1000">
      {Array.from({ length: 9 }, (_, i) => (i+1)*100).map(n =>
        <path key={n} d={'M0 ' + n + 'h1000M' + n + ' 0v1000'} stroke="currentColor" fill="none" strokeWidth="2" />)}
    </svg>
    {scene.objects.map((item, index) => {
      const point = time !== undefined ? position37(item, at, seed) : item.id === selected && drag ? drag : item
      if ('visible' in point && !point.visible) return null
      const sprite = sprites.find(s => s.id === item.sprite)
      const Glyph = icons[item.kind]
      const animation = reduced ? 0 : at
      const transform = item.motion === 'spin' ? 'rotate(' + animation * .1 + 'deg)' :
        item.motion === 'pulse' ? 'scale(' + (1 + Math.sin(animation / 220) * .075) + ')' : undefined
      return <span key={item.id + ':' + index} className={cn('absolute grid place-items-center border',
        item.shape === 'circle' ? 'rounded-full' : 'rounded-md', tones[item.tone],
        item.id === selected && 'ring-2 ring-ring ring-offset-2 ring-offset-background')}
        style={{ left: (point.x - item.w/2)/10 + '%', top: (point.y - item.h/2)/10 + '%',
          width: item.w/10 + '%', height: item.h/10 + '%' }}>
        <span className="absolute inset-0 grid place-items-center" style={{ transform }}>
          {sprite ? <Pixels rows={sprite.frames[Math.floor(animation / 1000 * sprite.fps) % sprite.frames.length]} /> :
            <Glyph className="size-1/2" />}
        </span>
      </span>
    })}
    {trace?.length ? <svg className="absolute inset-0 size-full text-foreground" viewBox="0 0 1000 1000">
      <polyline stroke="currentColor" points={trace.map(p => p.x + ',' + p.y).join(' ')}
        fill="none" strokeWidth="6" strokeDasharray="12 9" />
      <circle cx={trace.at(-1)?.x} cy={trace.at(-1)?.y} r={13} fill="currentColor" />
    </svg> : null}
  </span>
}
