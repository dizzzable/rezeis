import { afterEach, describe, expect, it, vi } from 'vitest'

// Run the actual registration and activation code with two successive manifests.
// Workbox owns network I/O; observe which caches its routes are allowed to use.
const hooks = vi.hoisted(() => ({
  precache: vi.fn(),
  fallback: vi.fn(),
  matchPrecache: vi.fn(),
  route: vi.fn(),
}))

vi.mock('workbox-precaching', () => ({
  precache: hooks.precache,
  cleanupOutdatedCaches: vi.fn(),
  addRoute: vi.fn(),
  matchPrecache: hooks.matchPrecache,
}))
vi.mock('workbox-routing', () => ({
  Route: class {
    constructor(readonly matches: unknown, readonly strategy: unknown) {}
  },
  registerRoute: hooks.route,
  setCatchHandler: hooks.fallback,
}))
vi.mock('workbox-strategies', () => ({
  NetworkFirst: class {
    constructor(readonly options: { cacheName: string }) {}
  },
  NetworkOnly: class {},
  CacheFirst: class {},
}))
vi.mock('workbox-expiration', () => ({ ExpirationPlugin: class {} }))
vi.mock('workbox-cacheable-response', () => ({ CacheableResponsePlugin: class {} }))

const origin = 'https://panel.test'
const path = (pathname: string) => new URL(pathname, origin)
const request = (pathname: string) => ({
  url: path(pathname),
  sameOrigin: true,
  request: { url: path(pathname).href, mode: 'navigate' },
})

async function install(revision: string | null) {
  vi.resetModules()
  vi.clearAllMocks()
  const listen = vi.fn()
  vi.stubGlobal('self', {
    location: { origin },
    __WB_MANIFEST: [{ url: 'index.html', revision }, '/api', 'api/admin/users', '/assets/base.js'],
    addEventListener: listen,
    clients: { claim: vi.fn() },
  })
  await import('./sw')
  const [navigation, assets] = hooks.route.mock.calls.map(([route]) => route)
  return {
    navigation,
    assets,
    cacheName: navigation.strategy.options?.cacheName,
    fallback: hooks.fallback.mock.calls[0][0],
    activate: listen.mock.calls.find(([event]) => event === 'activate')?.[1],
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('offline admin document', () => {
  it('discards older HTML on upgrade and falls back to the installed index on a cold sign-in', async () => {
    const prior = await install('old-build')
    const next = await install('active-build')
    expect(next.cacheName).toBeTruthy()
    expect(prior.cacheName).not.toBe(next.cacheName)
    const remove = vi.fn()
    vi.stubGlobal('caches', {
      keys: async () => ['other-site', 'rezeis-static-v1', 'rezeis-navigations-v1', prior.cacheName, next.cacheName],
      delete: remove,
    })
    const waitUntil = vi.fn()
    next.activate({ waitUntil })
    await waitUntil.mock.calls[0][0]
    expect(remove.mock.calls).toEqual([['rezeis-navigations-v1'], [prior.cacheName]])
    const currentShell = new Response('active-build')
    hooks.matchPrecache.mockResolvedValue(currentShell)
    expect(await next.fallback(request('/sign-in?next=/users'))).toBe(currentShell)
    expect(hooks.matchPrecache).toHaveBeenCalledWith('/index.html')
  })

  it('never caches the API, even if an endpoint slips into the manifest', async () => {
    const worker = await install('active-build')
    expect(hooks.precache).toHaveBeenCalledWith([{ url: 'index.html', revision: 'active-build' }, '/assets/base.js'])
    expect(worker.navigation.matches(request('/sign-in'))).toBe(true)
    for (const endpoint of ['/api', '/api/admin/users']) {
      const probe = request(endpoint)
      expect(worker.navigation.matches(probe)).toBe(false)
      expect(worker.assets.matches({ ...probe, request: { mode: 'cors', destination: 'script' } })).toBe(false)
      expect((await worker.fallback(probe)).type).toBe('error')
    }
    expect(hooks.matchPrecache).not.toHaveBeenCalled()
  })

  it('does not share cached navigation documents without an index revision', async () => {
    expect((await install(null)).cacheName).toBeUndefined()
  })
})
