import type { Plugin } from 'vite'

type Chunk = {
  fileName: string
  isEntry: boolean
  moduleIds: readonly string[]
  imports: readonly string[]
  viteMetadata?: { importedCss: ReadonlySet<string> }
}

// The delayed registration runs on every launch, including offline reloads.
// Its Workbox client is itself a dynamic import, so both need to be roots.
// Keep the two out of the initial script graph and cache them at install time.
function isShellModule(id: string): boolean {
  const path = id.replaceAll('\\', '/')
  return path.endsWith('/@vite-plugin-pwa/virtual:pwa-register')
    || path.includes('/node_modules/workbox-window/')
    || /\/src\/(features\/auth\/sign-in-page\.tsx|i18n\/(ru|en)\.ts)$/.test(path)
}

export function shellFiles(chunks: readonly Chunk[]): Set<string> {
  const byName = new Map(chunks.map(chunk => [chunk.fileName, chunk]))
  const files = new Set<string>()
  function visit(chunk: Chunk) {
    if (files.has(chunk.fileName)) return
    files.add(chunk.fileName)
    for (const css of chunk.viteMetadata?.importedCss ?? []) files.add(css)
    for (const name of chunk.imports) {
      const dependency = byName.get(name)
      if (dependency) visit(dependency)
    }
  }
  for (const chunk of chunks) {
    if (chunk.isEntry || chunk.moduleIds.some(isShellModule)) visit(chunk)
  }
  return files
}

export function adminPrecache() {
  let files = new Set<string>()
  const plugin: Plugin = {
    name: 'rezeis-admin-precache',
    apply: 'build',
    enforce: 'post',
    generateBundle(_, bundle) {
      const chunks = Object.values(bundle).filter(entry => entry.type === 'chunk')
      files = shellFiles(chunks)
    },
  }
  return {
    plugin,
    filter<T extends { url: string }>(entries: T[]) {
      if (!files.size) throw new Error('Missing admin shell build graph')
      return {
        manifest: entries.filter(({ url }) => !url.startsWith('assets/') || url.endsWith('.woff2') || files.has(url)),
        warnings: [],
      }
    },
  }
}
