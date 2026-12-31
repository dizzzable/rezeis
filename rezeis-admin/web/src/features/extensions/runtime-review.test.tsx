import { cleanup, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import { businessGrants35, type Business35 } from './business35'
import { extensionsApi } from './extensions-api'
import { RuntimeReview } from './runtime-review'
import { renderWithProviders } from '@/test/test-utils'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
const label = { ru: 'Ритм', en: 'Rhythm' }
const app = {
  js: '/* <script> */', html: '<p>Hello</p>', css: '', placements: ['admin', 'profile', 'home'],
  width: 480, height: 320, rooms: 1, inventory: 2, inputs: [], audio: true, surface: '2d',
} satisfies NonNullable<Business35['runtime']>
const business: Business35 = {
  runtime: app, schema: 1, moves: [{ label, cost: 0 }], rewards: [], events: [],
  readUser: false, readSubscription: false, leaderboard: false,
}
const manifest = {
  id: 'org.test.pulse', publisher: 'test', apiVersion: '4.0', name: label, version: '1.0.0',
  permissions: ['ui.cabinet.profile', 'run.module.compute', ...businessGrants35(business)],
}
const response = {
  manifest, ui: { business, slots: ['cabinet.profile'], component: 'compute',
    compute: { modules: ['modules/main.wasm'], action: label, parameters: [],
      inputs: [{ label, initial: 1, min: 1, max: 1 }], outputs: Array.from({ length: 4 }, () => ({ label })) } },
  sha256: 'a'.repeat(64), unsupported: [], review: 'local', operation: 'install', installationId: null,
  currentVersion: null, effectiveSettings: { tone: 'info', message: label },
}
it('displays the program as inert text during inspection', () => {
  const result = renderWithProviders(<RuntimeReview app={app} inspect />)
  expect(screen.getByText('Plugin SDK 4.0')).toBeTruthy()
  expect(screen.getByText(app.html)).toBeTruthy()
  expect(result.container.querySelector('iframe,script,canvas')).toBeNull()
})
it('refuses runtimes disguised as old games and rejects an incomplete permission list', async () => {
  const post = vi.spyOn(api, 'post')
  const file = new File([], 'pulse.rzx')
  post.mockResolvedValueOnce({ data: response })
  expect((await extensionsApi.inspect(file)).ui.business?.runtime).toEqual(app)
  for (const bad of [{ ...manifest, apiVersion: '3.5' }, ...manifest.permissions.map(p =>
    ({ ...manifest, permissions: manifest.permissions.filter(g => g !== p) }))]) {
    post.mockResolvedValueOnce({ data: { ...response, manifest: bad } })
    await expect(extensionsApi.inspect(file)).rejects.toThrow()
  }
})

it('shows platform handlers without executing them, and will not downgrade them to 4.0', async () => {
  const platform: NonNullable<Business35['platform']> = {
    ui: 'dom', storage: { version: 1, maxBytes: 8192, maxRows: 100,
      tables: [{ name: 'items', columns: [{ name: 'status', type: 'text' }] }] },
    routes: [{ trigger: 'api', scope: 'personal', name: 'inventory', operations: [{ op: 'list', table: 'items' }] }],
  }
  const game = { ...business, platform }
  const permissions = ['ui.cabinet.profile', 'run.module.compute', ...businessGrants35(game)]
  const post = vi.spyOn(api, 'post')
  const file = new File([], 'test.rzx')
  const data = { ...response, manifest: { ...manifest, permissions, apiVersion: '5.0' },
    ui: { ...response.ui, business: game } }
  post.mockResolvedValueOnce({ data })
  expect((await extensionsApi.inspect(file)).ui.business?.platform).toEqual(platform)
  post.mockResolvedValueOnce({ data: { ...data, manifest } })
  await expect(extensionsApi.inspect(file)).rejects.toThrow()
  const rendered = renderWithProviders(<RuntimeReview app={app} platform={platform} inspect />)
  expect(screen.getByText('Plugin SDK 5.0')).toBeTruthy()
  expect(screen.getByText('inventory')).toBeTruthy()
  expect(rendered.container.querySelector('iframe,script,canvas')).toBeNull()
})

it('reviews SDK 8 forms, required fields and recipients without rendering live controls', async () => {
  const platform: NonNullable<Business35['platform']> = {
    ui: 'dom', storage: { version: 1, maxBytes: 8192, maxRows: 100,
      tables: [{ name: 'items', columns: [{ name: 'active', type: 'bool' }] }] },
    routes: [],
    fullstack: {
      trust: 'server', integrations: [{ route: 'send', fields: ['topic'], result: ['status'] }],
      forms: [
        { id: 'help', title: label, fields: [{ name: 'picture', label, type: 'image', required: false }] },
        { id: 'team', title: label, route: 'send', fields: [
          { name: 'topic', label, type: 'select', required: true, options: ['First','Second'] },
        ] },
      ],
    },
  }
  const runtime = { ...app, rooms: 0, inventory: 0 }
  const spec = { ...business, app: true as const, sdk70: true as const, moves: [], runtime, platform }
  const permissions = ['ui.cabinet.profile', ...businessGrants35(spec)]
  const post = vi.spyOn(api, 'post')
  const file = new File([], 'forms.rzx')
  const data = { ...response, manifest: { ...manifest, permissions, apiVersion: '8.0' },
    ui: { business: spec, slots: ['cabinet.profile'], component: 'app' } }
  post.mockResolvedValueOnce({ data })
  expect((await extensionsApi.inspect(file)).ui.business?.platform).toEqual(platform)
  post.mockResolvedValueOnce({ data: { ...data, manifest: { ...data.manifest, apiVersion: '7.0' } } })
  await expect(extensionsApi.inspect(file)).rejects.toThrow()
  const { container } = renderWithProviders(
    <RuntimeReview app={runtime} platform={platform} sdk70 sdkVersion="8.0" simple inspect />,
  )
  expect(screen.getByText('Plugin SDK 8.0')).toBeTruthy()
  expect(screen.getByText('send')).toBeTruthy()
  expect(screen.getByText('First / Second')).toBeTruthy()
  expect(container.textContent).toMatch(/Panel only|Только в панели/)
  expect(container.textContent).toMatch(/Required|Обязательно/)
  expect(container.textContent).toMatch(/Optional|Необязательно/)
  expect(container.querySelector('input,form,select,iframe,script,canvas')).toBeNull()
})
