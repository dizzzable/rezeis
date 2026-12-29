import type { PackageStats } from './operations-data'
import { imageAsset, fontAsset } from './studio'

const mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', woff2: 'font/woff2' }

export function assetSlice(file: Blob, path: string, start: number, end: number) {
  const extension = path.split('.').at(-1) as keyof typeof mime
  return file.slice(start, end, mime[extension])
}

// Use only the server-validated STORE index. Never inflate user-controlled ZIPs
// or look up a file by the extension's own offsets, URLs or content types.
export function reviewedAssets(file: File, stats?: PackageStats) {
  if (!stats?.entries || !stats.assets || stats.bytes !== file.size || stats.entries.length !== stats.files) return
  const files = new Map<string, Blob>()
  let offset = 0, central = 22
  for (const { path, bytes } of stats.entries) {
    if (!/^[a-zA-Z0-9_./-]{1,180}$/.test(path) || !bytes) return
    offset += 30 + path.length
    central += 46 + path.length
    if (path.startsWith('assets/')) {
      const font = fontAsset.safeParse(path).success
      if ((!font && !imageAsset.safeParse(path).success) || bytes > (font ? 1 : 8) * 1024 * 1024) return
      files.set(path, assetSlice(file, path, offset, offset + bytes))
    }
    offset += bytes
  }
  if (offset + central !== file.size || files.size !== stats.assets) return
  return files
}
