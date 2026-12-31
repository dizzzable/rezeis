import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { api } from '@/lib/api'
import { renderWithProviders } from '@/test/test-utils'
import { PlatformSettings } from './platform50-settings'
import type { Platform50 } from './platform-spec50'

const app: Platform50 = {
  storage: { version: 1, maxBytes: 4096, maxRows: 100, tables: [
    { name: 'tasks', columns: [{ name: 'done', type: 'bool' }] },
  ] }, ui: 'dom', routes: [
    { name: 'list', trigger: 'api', scope: 'personal', operations: [{ op: 'list', table: 'tasks' }] },
    { name: 'visit', trigger: 'login', scope: 'personal', operations: [{ op: 'list', table: 'tasks' }], webhook: 'audit' },
  ],
}
const data = { generation: 3, disabled: [], quota: 60, calls: 5, elapsed: 40,
  storage: { version: 1, rows: 4, bytes: 420, maxRows: 100, maxBytes: 4096 },
  destinations: [], recent: [], deliveries: {}, wasm: null }
function mount(enabled: boolean, generation = 3) {
  vi.spyOn(api, 'get').mockResolvedValue({ data })
  const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { generation: 4 } })
  renderWithProviders(<PlatformSettings id="example" app={app} enabled={enabled}
    generation={generation} approved locked={false} />)
  return post
}
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
it('requires confirmation, exact generation and a fresh policy for route restrictions', async () => {
  const post = mount(false)
  const route = await screen.findByRole('checkbox', { name: /list/ })
  expect(route).toBeChecked()
  fireEvent.click(route)
  const save = screen.getByRole('button', { name: 'Save access' })
  expect(save).toBeDisabled()
  fireEvent.click(screen.getByRole('checkbox', { name: /Confirm changes/ }))
  fireEvent.click(save)
  await waitFor(() => expect(post).toHaveBeenCalledWith('/admin/extensions/installations/example/platform', {
    action: 'configure', generation: 3, quota: 60, disabled: ['list'], confirm: true, endpoints: [],
  }))
})
it('does not edit active routes or offer a restore while running', async () => {
  mount(true)
  expect(await screen.findByRole('checkbox', { name: /list/ })).toBeDisabled()
  expect(screen.queryByRole('button', { name: 'Restore' })).toBeNull()
})
it('fails closed on a stale status response', async () => {
  mount(false, 4)
  expect(await screen.findByRole('alert')).toBeInTheDocument()
  expect(screen.queryByRole('checkbox')).toBeNull()
})

it('does not silently approve service access or a discount, and previews only the selected hook', async () => {
  const full: Platform50 = { ...app, fullstack: {
    trust: 'server', service: { id: 'offers', version: '1.0.0' },
    hooks: [{ id: 'welcome', currency: 'RUB', discountBps: 1200, on: 'purchase' },
      { id: 'other', currency: 'RUB', discountBps: 5000, on: 'purchase' }],
  } }
  vi.spyOn(api, 'get').mockResolvedValue({ data })
  const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { generation: 4 } })
  renderWithProviders(<PlatformSettings id="example" app={full} enabled={false} generation={3} approved locked={false} />)
  const save = await screen.findByRole('button', { name: 'Save access' })
  fireEvent.click(screen.getByRole('checkbox', { name: /Confirm changes/ }))
  expect(save).toBeDisabled()
  fireEvent.click(screen.getByText('Simulate price without payment'))
  expect(screen.getByText(/100.00 RUB/)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('checkbox', { name: /welcome/ }))
  expect(screen.getByText(/88.00 RUB/)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('checkbox', { name: /Approve this access/ }))
  fireEvent.click(save)
  await waitFor(() => expect(post).toHaveBeenCalledWith('/admin/extensions/installations/example/platform', {
    action: 'configure', generation: 3, quota: 60, disabled: [], confirm: true, endpoints: [],
    fullstack: { trust: 'server', maxRows: 100, maxBytes: 4096, tables: 1, columns: 1, routes: 2, hooks: ['welcome'], control: [] },
  }))
})

it('limits overrides to the selected places, with a separate opt-in for replacement and a remaining entry', async () => {
  const full: Platform50 = { ...app, fullstack: { trust: 'trusted', replace: true } }
  vi.spyOn(api, 'get').mockResolvedValue({ data })
  const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { generation: 4 } })
  renderWithProviders(<PlatformSettings id="example" app={full} places={['home','admin','support']}
    enabled={false} generation={3} approved locked={false} />)
  const save = await screen.findByRole('button', { name: 'Save access' })
  const home = within(screen.getByRole('group', { name: 'Home' }))
  const help = within(screen.getByRole('group', { name: 'Support' }))
  expect(screen.getAllByRole('combobox')).toHaveLength(2)
  expect(home.getByRole('checkbox')).not.toBeChecked()
  fireEvent.click(help.getByRole('checkbox'))
  fireEvent.change(help.getByRole('combobox'), { target: { value: 'hidden' } })
  fireEvent.change(home.getByRole('combobox'), { target: { value: 'hidden' } })
  fireEvent.click(screen.getByRole('checkbox', { name: /Confirm changes/ }))
  fireEvent.click(screen.getByRole('checkbox', { name: /Approve this access/ }))
  expect(save).toBeDisabled()
  expect(screen.getByRole('alert')).toHaveTextContent('Keep at least one')
  fireEvent.change(home.getByRole('combobox'), { target: { value: 'before' } })
  fireEvent.click(home.getByRole('checkbox'))
  fireEvent.change(home.getByRole('spinbutton'), { target: { value: '100' } })
  expect(save).toBeDisabled()
  fireEvent.change(home.getByRole('spinbutton'), { target: { value: '0' } })
  fireEvent.click(save)
  await waitFor(() => expect(post).toHaveBeenCalledWith('/admin/extensions/installations/example/platform',
    expect.objectContaining({ fullstack: expect.objectContaining({ layout: [
      { place: 'home', position: 'before', order: 0, replace: true },
      { place: 'support', position: 'hidden', order: 90, replace: false },
    ] }) })))
})
