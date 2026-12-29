import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { usePermissionStore } from '@/features/rbac'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { api } from '@/lib/api'
import { renderWithProviders } from '@/test/test-utils'
import { extensionsChanged, useExtensionSync } from './extension-sync'
import { AdminTabs } from './extension-tabs'
import { extensionsApi, type Notice } from './extensions-api'
import ExtensionsPage from './extensions-page'
import SectionPlacements from './section-placements'

const id = '6038386d-d05e-4d86-b66d-f6107ac6269c'
const extensionId = 'org.example.metrics'
const title = { en: 'Account summary', ru: 'Сводка' }
const message = { en: 'Overview', ru: 'Обзор' }
const card: Notice = { id, title, component: 'notice', tone: 'info', message }
const permissions = ['ui.admin.users']
const row = {
  id, extensionId, currentVersion: '1.0.0', previousVersion: null, removed: false,
  enabled: true, grants: permissions, generation: 1, effectiveSettings: { tone: 'info', message },
  current: {
    sha256: 'a'.repeat(64), unsupported: [],
    manifest: { id: extensionId, name: title, publisher: 'example', version: '1.0.0', permissions },
    ui: { component: 'notice', slots: ['admin.users'], placement: { position: 'after', order: 2 } },
  },
}

function Sync() {
  useExtensionSync()
  return null
}

const clients: QueryClient[] = []
function browserTab() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } })
  clients.push(client)
  return client
}

beforeEach(() => {
  usePermissionStore.setState({ loaded: true, role: 'DEV', extensionsPreview: true })
})

afterEach(() => {
  cleanup()
  for (const client of clients.splice(0)) client.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  usePermissionStore.getState().reset()
})

it('disables and re-enables a package without stale actions in this window or a second window', async () => {
  const peers = new Set<Channel>()
  const messages: unknown[] = []
  class Channel {
    onmessage?: (event: { data: unknown }) => void
    constructor() { peers.add(this) }
    postMessage(data: unknown) {
      messages.push(data)
      for (const peer of peers) if (peer !== this) peer.onmessage?.({ data })
    }
    close() { peers.delete(this) }
  }
  vi.stubGlobal('BroadcastChannel', Channel)
  let state = row
  vi.spyOn(api, 'get').mockImplementation(async path => {
    if (path.endsWith('/' + id)) return { data: state }
    if (path.endsWith('/admin.users')) return { data: state.enabled ? [{ ...card, placement: row.current.ui.placement }] : [] }
    throw new Error('Unexpected request')
  })
  const post = vi.spyOn(api, 'post').mockImplementation(async (_path, body) => {
    const enabled = (body as { action: string }).action === 'activate'
    state = { ...state, enabled, generation: state.generation + 1, grants: enabled ? permissions : [] }
    return { data: { id, generation: state.generation } }
  })
  const operator = browserTab()
  const other = browserTab()
  renderWithProviders(
    <QueryClientProvider client={operator}><Sync /><ExtensionsPage /></QueryClientProvider>,
    { route: '/extensions?id=' + id },
  )
  const target = renderWithProviders(
    <QueryClientProvider client={other}>
      <Sync /><SectionPlacements slot="admin.users" position="after" />
    </QueryClientProvider>,
  )
  const section = within(target.container)
  expect(await section.findByText(title.en)).toBeVisible()
  const coverage = () => within(screen.getByRole('region', { name: 'Placement' }))
  expect(coverage().getByRole('link')).toHaveAttribute('href', '/users')
  for (const client of [operator, other]) client.setQueryData(adminQueryKeys.extensions.dashboard, [])
  async function confirm(name: string) {
    fireEvent.click(screen.getByRole('button', { name }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  }
  await confirm('Disable')
  await waitFor(() => expect(section.queryByText(title.en)).toBeNull())
  expect(coverage().queryByRole('link')).toBeNull()
  expect(coverage().getByText(/Revision 2 · Permissions granted 0\/1/)).toBeVisible()
  for (const client of [operator, other]) expect(client.getQueryState(adminQueryKeys.extensions.dashboard)?.isInvalidated).toBe(true)
  await confirm('Grant and enable')
  expect(await section.findByText(title.en)).toBeVisible()
  expect(coverage().getByRole('link')).toHaveAttribute('href', '/users')
  expect(post.mock.calls[1][1]).toMatchObject({ generation: 2, grants: permissions, sha256: row.current.sha256 })
  expect(messages).toEqual(['refresh', 'refresh'])
  target.unmount()
  expect(peers.size).toBe(1)
  act(() => usePermissionStore.getState().reset())
  expect(peers.size).toBe(0)
})

it('rechecks a fresh tab before use and closes the view when revoked', async () => {
  const client = browserTab()
  const key = adminQueryKeys.extensions.placement('admin.tabs')
  client.setQueryData(key, [{ ...card, title: { en: 'Cached', ru: 'Кэш' } }])
  const placement = vi.spyOn(extensionsApi, 'placement').mockResolvedValueOnce([card]).mockResolvedValueOnce([])
  renderWithProviders(<QueryClientProvider client={client}><AdminTabs selected={id} /></QueryClientProvider>)
  expect(screen.queryByText('Cached')).toBeNull()
  expect(await screen.findByRole('link', { name: title.en })).toBeVisible()
  await act(async () => { await extensionsChanged(client) })
  await waitFor(() => expect(screen.queryByRole('link', { name: title.en })).toBeNull())
  expect(placement).toHaveBeenCalledTimes(2)
})

it('discards a late placement read even if there was no cached value when the write finished', async () => {
  const client = browserTab()
  let release!: (value: Notice[]) => void
  const pending = new Promise<Notice[]>(resolve => { release = resolve })
  const placement = vi.spyOn(extensionsApi, 'placement').mockReturnValueOnce(pending).mockResolvedValueOnce([])
  renderWithProviders(<QueryClientProvider client={client}>
    <SectionPlacements slot="admin.users" position="before" />
  </QueryClientProvider>)
  expect(placement).toHaveBeenCalledTimes(1)
  await act(async () => {
    const refreshed = extensionsChanged(client)
    release([card])
    await refreshed
  })
  expect(placement).toHaveBeenCalledTimes(2)
  expect(client.getQueryData(adminQueryKeys.extensions.placement('admin.users'))).toEqual([])
  expect(screen.queryByText(title.en)).toBeNull()
})

it('checks shared entry conflicts on request and does not display results from another revision', async () => {
  const entry = {
    ...row, enabled: false, grants: [], current: {
      ...row.current, manifest: { ...row.current.manifest, permissions: ['ui.cabinet.auth'] },
      ui: { component: 'notice', slots: ['cabinet.auth'], auth: { layout: 'form-first', buttons: 'rows', order: [], collapse: false } },
    },
  }
  const issue = { slot: 'cabinet.auth', used: 1, limit: 1, occupants: ['org.example.register'] }
  const report = (generation: number) => ({
    target: '0.9.7.93', current: '0.9.7.93', recovery: false,
    items: [{ ...entry, generation, usage: null, conflicts: [issue] }],
  })
  const get = vi.spyOn(api, 'get').mockResolvedValueOnce({ data: entry })
    .mockResolvedValueOnce({ data: report(1) }).mockResolvedValueOnce({ data: report(2) })
  const post = vi.spyOn(api, 'post')
  renderWithProviders(<ExtensionsPage />, { route: '/extensions?id=' + id })
  const check = await screen.findByRole('button', { name: 'Check placements' })
  expect(get).toHaveBeenCalledTimes(1)
  expect(screen.getByText(/A shared layout covers/)).toBeVisible()
  fireEvent.click(check)
  expect(await screen.findByText('org.example.register')).toBeVisible()
  fireEvent.click(check)
  expect(await screen.findByText(/The server has a different revision/)).toBeVisible()
  expect(screen.queryByText('org.example.register')).toBeNull()
  expect(post).not.toHaveBeenCalled()
})

it('keeps the activation state visible and filterable while Reiwa is unavailable', async () => {
  const item = { ...row, name: title, slots: ['cabinet.login'], grants: ['ui.cabinet.login'], waiting: true }
  vi.spyOn(api, 'get').mockImplementation(async path => ({ data: path.endsWith('/installations') ? [item] : [] }))
  renderWithProviders(<ExtensionsPage />, { route: '/extensions' })
  const filter = await screen.findByRole('combobox', { name: 'Filter by status' })
  for (const value of ['waiting', 'enabled']) {
    fireEvent.change(filter, { target: { value } })
    const result = screen.getByRole('button', { name: /Account summary/ })
    expect(result).toHaveTextContent('Waiting for Reiwa')
    expect(result).toHaveTextContent('Enabled')
  }
  fireEvent.change(filter, { target: { value: 'disabled' } })
  expect(screen.queryByRole('button', { name: /Account summary/ })).toBeNull()
})
