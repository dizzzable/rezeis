import { strToU8, zipSync } from 'fflate'
import { imageAsset, fontAsset, type StudioApp } from './studio'
import { assetSlice } from './reviewed-assets'
import { interactive33 } from './interactive33'

export const studioKinds = ['page', 'theme', 'game', 'module'] as const
export type StudioKind = typeof studioKinds[number]
export type Assets = ReadonlyMap<string, Blob>
const mib = 1024 * 1024
const ceilings = { page: 20, theme: 10, game: 50, module: 50 }

export function selectAssets(current: Assets, chosen: File[]) {
  const next = new Map(current)
  const names = new Set([...current.keys()].map(path => path.toLowerCase()))
  let fonts = [...names].filter(path => path.endsWith('.woff2')).length
  let total = [...current.values()].reduce((sum, blob) => sum + blob.size, 0)
  for (const file of chosen) {
    const path = 'assets/' + file.name
    const font = fontAsset.safeParse(path).success
    if ((!font && !imageAsset.safeParse(path).success) || /^(?:aux|con|prn|nul|com\d|lpt\d)\./i.test(file.name)) return 'assetNameError'
    if (names.has(path.toLowerCase())) return 'assetDuplicate'
    total += file.size
    if (font) fonts++
    if (fonts > 4 || !file.size || file.size > (font ? 1 : 8) * mib || total > 50 * mib || names.size >= 253) return 'assetSizeError'
    next.set(path, assetSlice(file, path, 0, file.size))
    names.add(path.toLowerCase())
  }
  return next
}

type Studio = { admin?: StudioApp; cabinet?: StudioApp }
export function studioFiles(studio: Studio, assets: Assets) {
  const paths = new Set<string>()
  const pages: Record<string, Uint8Array> = {}
  function split(side: string, app: StudioApp) {
    if (app.theme?.fontAsset) paths.add(app.theme.fontAsset)
    if (app.theme?.backgroundAsset) paths.add(app.theme.backgroundAsset)
    return { ...app, pages: app.pages.map((page, index) => {
      for (const item of page.items) {
        if (item.iconAsset) paths.add(item.iconAsset)
        if (item.type === 'image') paths.add(item.asset)
      }
      const path = 'pages/' + side + '-' + (index + 1) + '.json'
      pages[path] = strToU8(JSON.stringify(page))
      return { $ref: path }
    }) }
  }
  const screens = {
    admin: studio.admin && split('admin', studio.admin),
    cabinet: studio.cabinet && split('cabinet', studio.cabinet),
  }
  const interactive = Object.values(studio).some(interactive33)
  const missing = [...paths].filter(path => !assets.has(path))
  return { screens, pages, paths, missing, interactive }
}

function readFile(file: Blob) {
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer))
    reader.onerror = reader.onabort = () => reject(new Error('asset read failed'))
    reader.readAsArrayBuffer(file)
  })
}

export function prepareStudioArchive(
  name: string, kind: StudioKind, manifest: object, ui: object,
  files: ReturnType<typeof studioFiles>, assets: Assets,
) {
  const head = {
    'manifest.json': strToU8(JSON.stringify(manifest)),
    'ui.json': strToU8(JSON.stringify({ ...ui, studio: files.screens })),
  }
  const paths = [...Object.keys(files.pages), ...files.paths].sort()
  const json = [...Object.values(head), ...Object.values(files.pages)].reduce((sum, bytes) => sum + bytes.length, 0)
  // ZIP STORE, no extra fields. Every ASCII name appears twice in the archive.
  const length = json + [...files.paths].reduce((sum, path) => sum + (assets.get(path)?.size ?? 0), 0)
    + 22 + [...Object.keys(head), ...paths].reduce((sum, path) => sum + 76 + 2 * path.length, 0)
  if (files.missing.length || paths.length > 254 || json > mib || length > ceilings[kind] * mib ||
      strToU8(JSON.stringify(ui)).length > 512 * 1024) return
  // Defer reading and packing the binaries until the operator explicitly requests a file.
  return {
    length, count: paths.length + 2,
    async pack() {
      const entries: Record<string, Uint8Array> = { ...head }
      for (const path of paths) entries[path] = files.pages[path] ?? await readFile(assets.get(path)!)
      const bytes = zipSync(entries, { level: 0, mtime: new Date(2000, 0, 1) })
      return new File([new Uint8Array(bytes)], name, { type: 'application/zip' })
    },
  }
}
