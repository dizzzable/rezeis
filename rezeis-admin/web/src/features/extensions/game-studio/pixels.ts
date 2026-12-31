import type { Sprite37 } from '../studio37'

export const colors: Record<string, string> = {
  '.': 'transparent', '1': 'var(--primary)', '2': 'var(--muted-foreground)', '3': 'var(--card)',
  '4': 'var(--foreground)', '5': 'var(--primary-foreground)',
  '6': '#ef4444', '7': '#f97316', '8': '#facc15', '9': '#22c55e',
  a: '#06b6d4', b: '#3b82f6', c: '#a855f7', d: '#ec4899', e: '#ffffff', f: '#000000',
}
const fixed = Object.entries(colors).filter(([id]) => !'.12345'.includes(id)).map(([id, hex]) => ({
  id, rgb: [1,3,5].map(i => Number.parseInt(hex.slice(i,i+2),16)),
}))

export function framePaths(rows: string[]) {
  // A run of adjacent pixels needs only one segment, even in a 32 × 32 sprite.
  const paths = new Map<string, string>()
  for (const [y, row] of rows.entries()) {
    let x = 0
    while (x < row.length) {
      const code = row[x]
      let end = x+1
      while (row[end] === code) end++
      if (code !== '.') paths.set(code, (paths.get(code) ?? '') + 'M' + x + ' ' + y + 'h' + (end-x) + 'v1H' + x + 'Z')
      x = end
    }
  }
  return [...paths]
}

export function paintCell(rows: string[], x: number, y: number, color: string) {
  return rows.map((row, i) => i === y ? row.slice(0,x) + color + row.slice(x+1) : row)
}

export function quantize(rgba: Uint8ClampedArray, width: number, height: number) {
  return Array.from({ length: height }, (_, y) => Array.from({ length: width }, (_, x) => {
    const index = (x + y*width) * 4
    if (rgba[index+3] < 128) return '.'
    let best = Infinity, color = '.'
    for (const { id, rgb } of fixed) {
      const distance = rgb.reduce((sum, channel, i) => sum + (rgba[index+i] - channel)**2, 0)
      if (distance < best) { best = distance; color = id }
    }
    return color
  }).join(''))
}

export async function readSprite(file: File): Promise<Sprite37['frames'][number]> {
  if (!file.size || file.size > 4 * 1024 * 1024) throw Error()
  const header = new DataView(await file.slice(0, 24).arrayBuffer())
  if (header.byteLength < 24 || header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a ||
      header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452) throw Error()
  const w = header.getUint32(16), h = header.getUint32(20)
  if (w < 1 || h < 1 || w > 2048 || h > 2048) throw Error()
  const bitmap = await createImageBitmap(new Blob([file], { type: 'image/png' }))
  try {
    if (bitmap.width !== w || bitmap.height !== h) throw Error()
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, 32 / Math.max(w,h))
    const width = canvas.width = Math.max(1, Math.round(w * scale))
    const height = canvas.height = Math.max(1, Math.round(h * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw Error()
    ctx.drawImage(bitmap, 0, 0, width, height)
    const result = quantize(ctx.getImageData(0, 0, width, height).data, width, height)
    if (!result.some(row => /[^.]/.test(row))) throw Error()
    return result
  } finally { bitmap.close() }
}
