import { studio37, type Object37, type Scene37, type Sprite37, type Studio37 } from '../studio37'

export const limit = 256 * 1024
export const sourceLimit = 1024 * 1024
export const size = (text: string) => new TextEncoder().encode(text).byteLength
export const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(n)))

export function nextId(items: readonly { id: string }[], prefix: string) {
  const used = new Set(items.map(item => item.id))
  let n = 1
  while (used.has(prefix + n)) n++
  return prefix + n
}

export function changeAt<T>(items: readonly T[], i: number, value: T) {
  return items.map((item, index) => index === i ? value : item)
}

export function moveAt<T>(items: readonly T[], i: number, direction: -1 | 1) {
  const copy = items.slice()
  if (i + direction < 0 || i + direction >= items.length) return copy
  const [item] = copy.splice(i, 1)
  copy.splice(i + direction, 0, item)
  return copy
}

export function makeObject(scene: Pick<Scene37, 'objects' | 'seconds'>, kind: Object37['kind']): Object37 {
  const n = scene.objects.length
  const wall = kind === 'wall'
  return {
    id: nextId(scene.objects, 'item'), kind,
    x: 200 + (n % 3) * 300, y: 200 + (Math.floor(n / 3) % 3) * 300,
    w: wall ? 300 : 180, h: wall ? 48 : 180,
    vx: 0, vy: 0, shape: wall ? 'box' : 'circle',
    fromMs: 0, toMs: scene.seconds * 1000, points: kind === 'target' ? 10 : kind === 'hazard' ? 5 : 0,
    tone: kind === 'target' ? 'accent' : kind === 'hazard' ? 'text' : 'ink', motion: 'none',
  }
}

export function makeScene(scenes: readonly Scene37[]): Scene37 {
  const id = nextId(scenes, 'scene')
  const n = id.slice(5)
  const first = makeObject({ objects: [], seconds: 30 }, 'target')
  return {
    id, title: { ru: 'Сцена ' + n, en: 'Scene ' + n },
    seconds: 30, shots: 5, goal: 30, intervalMs: 250, gesture: 'tap', holdMs: 500,
    gravity: 480, wind: 0, bounce: 50, objects: [{ ...first, x: 500, y: 500 }],
  }
}

export function starter(): Studio37 {
  const sprite: Sprite37 = {
    id: 'star', fps: 3,
    frames: [
      ['...88...', '...88...', '..8888..', '88e88888', '.888888.', '..8888..', '..8..8..', '.8....8.'],
      ['...88...', '...88...', '..8e88..', '88888888', '.888888.', '..8888..', '..8..8..', '.8....8.'],
    ],
  }
  const scene = makeScene([])
  const item = scene.objects[0]
  return {
    scenes: [{
      ...scene, title: { ru: 'Звёздный дождь', en: 'Star shower' },
      objects: [
        { ...item, id: 'star1', x: 270, y: 285, w: 230, h: 230, sprite: 'star', motion: 'float' },
        { ...item, id: 'star2', x: 740, y: 430, w: 210, h: 210, sprite: 'star', vx: 90, points: 15 },
        { ...item, id: 'star3', x: 485, y: 760, sprite: 'star', motion: 'pulse' },
        { ...item, id: 'trap', x: 365, y: 555, w: 135, h: 135, kind: 'hazard', tone: 'text', points: 5 },
      ],
    }],
    sprites: [sprite], tournament: { days: 7, scoring: 'best', prizes: [2,3,4] },
  }
}

export function replaceScene(config: Studio37, index: number, scene: Scene37): Studio37 {
  const prior = config.scenes[index].id
  const next = { ...config, scenes: changeAt(config.scenes, index, scene) }
  const tournament = config.tournament
  if (prior === scene.id || !tournament?.sceneIds) return next
  const sceneIds = tournament.sceneIds.map(id => id === prior ? scene.id : id)
  return { ...next, tournament: { ...tournament, sceneIds } }
}

export function removeScene(config: Studio37, index: number): Studio37 {
  if (config.scenes.length === 1) return config
  const scenes = config.scenes.filter((_, n) => n !== index)
  const tournament = config.tournament
  if (!tournament?.sceneIds) return { ...config, scenes }
  const sceneIds = tournament.sceneIds.filter(id => id !== config.scenes[index].id)
  // Removing the final selected scene must not silently open every other scene to prizes.
  return { ...config, scenes, tournament: sceneIds.length ? { ...tournament, sceneIds } : undefined }
}

export function removeSprite(config: Studio37, id: string): Studio37 {
  return {
    ...config,
    sprites: config.sprites.filter(sprite => sprite.id !== id),
    scenes: config.scenes.map(scene => ({
      ...scene,
      objects: scene.objects.map(item => {
        if (item.sprite !== id) return item
        const { sprite: _sprite, ...rest } = item
        return rest
      }),
    })),
  }
}

export function parseStudio(text: string): Studio37 | null {
  if (size(text) > sourceLimit) return null
  try {
    const raw = JSON.parse(text)
    // Reject oversized collections before constructing per-item validation issues.
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.scenes) ||
        raw.scenes.length > 8 || !Array.isArray(raw.sprites) || raw.sprites.length > 16 ||
        raw.tournament?.prizes?.length > 10 || raw.tournament?.sceneIds?.length > 8) return null
    for (const scene of raw.scenes) if (!Array.isArray(scene?.objects) || scene.objects.length > 40) return null
    for (const sprite of raw.sprites) {
      if (!Array.isArray(sprite?.frames) || sprite.frames.length > 8) return null
      for (const frame of sprite.frames) if (!Array.isArray(frame) || frame.length > 32) return null
    }
    const parsed = studio37.safeParse(raw)
    return parsed.success && size(JSON.stringify(parsed.data)) <= limit ? parsed.data : null
  } catch {
    return null
  }
}

export function downloadStudio(config: Studio37) {
  const json = JSON.stringify(studio37.parse(config))
  if (size(json) > limit) return
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = 'studio.json'
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
