import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { usePermissionStore } from '@/features/rbac'
import { api } from '@/lib/api'
import { renderWithProviders } from '@/test/test-utils'
import { businessGrants35, type Business35 } from './business35'
import { extensionsApi } from './extensions-api'
import { emptyPolicy, requested, type BusinessSnapshot, type Policy35 } from './business-data'
import ExtensionsPage from './extensions-page'

const id = 'f570c878-9375-4c64-8235-0ca546afd082'
const entryId = 'eef602c0-367a-4862-9f2d-8459befce473'
const title = { en: 'Island', ru: 'Остров' }
const label = { en: 'Open chest', ru: 'Открыть сундук' }
const game: Business35 = {
  schema: 3, moves: [{ label, cost: 5 }],
  rewards: [{ kind: 'subscription.extend', amount: 3, label: { en: 'Prize', ru: 'Приз' } }],
  events: ['birthday', 'refund', 'schedule'], readUser: true, readSubscription: true, leaderboard: true,
}
const manifest = {
  id: 'org.test.game', publisher: 'test', apiVersion: '3.5', name: title, version: '1.0.0',
  permissions: ['ui.cabinet.profile', 'run.module.compute', ...businessGrants35(game)],
}
const current = {
  manifest, ui: { business: game, slots: ['cabinet.profile'], component: 'compute',
    compute: { modules: ['modules/main.wasm'], action: label, parameters: [],
      inputs: [{ label, initial: 1, min: 1, max: 1 }], outputs: Array.from({ length: 4 }, () => ({ label })) } },
  sha256: 'a'.repeat(64), unsupported: [],
}
const url = '/admin/extensions/installations/' + id + '/business'
const base = { generation: 1, plans: [{ id: 'p', name: 'Diamond' }], policy: null, paused: false, journal: [] }
function setup(overrides: Partial<BusinessSnapshot> = {}, enabled = false) {
  let snapshot: BusinessSnapshot = { ...base, ...overrides }
  vi.spyOn(api, 'get').mockImplementation(async path => ({ data: path === url ? snapshot : {
    id, extensionId: manifest.id, currentVersion: manifest.version, previousVersion: null, current,
    enabled, removed: false, generation: snapshot.generation, grants: enabled ? manifest.permissions : [],
    effectiveSettings: { tone: 'info', message: title },
  } }))
  const post = vi.spyOn(api, 'post').mockImplementation(async (path, body) => {
    if (path === url) snapshot = { ...snapshot, policy: (body as { policy: Policy35 }).policy, generation: 2 }
    return { data: snapshot }
  })
  renderWithProviders(<ExtensionsPage />, { route: '/extensions?id=' + id })
  return post
}
const tab = async (name: string) => {
  fireEvent.mouseDown(await screen.findByRole('tab', { name }), { button: 0 })
}
const approval = () => screen.getByRole('button', { name: 'Grant and enable' })

describe('game permissions and economy', () => {
  beforeEach(() => {
    usePermissionStore.setState({ loaded: true, role: 'DEV', extensionsPreview: true })
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    usePermissionStore.getState().reset()
  })

  it('starts unapproved, validates budgets, saves separately and binds enablement to the new generation', async () => {
    const post = setup()
    await screen.findByText(/Select each permission/)
    expect(approval()).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Open chest' })).toBeNull()
    await tab('Permissions and economy')
    const save = await screen.findByRole('button', { name: 'Save permissions and limits' })
    expect(save).toBeDisabled()
    for (const grant of requested(game)) {
      const box = screen.getByRole('checkbox', { name: new RegExp(grant + '$') })
      expect(box).not.toBeChecked()
      fireEvent.click(box)
    }
    const cap = screen.getAllByRole('spinbutton', { name: 'Per operation' })[0]
    fireEvent.change(cap, { target: { value: '4' } })
    expect(save).toBeDisabled()
    fireEvent.change(cap, { target: { value: '2' } })
    expect(screen.getByText(/Some operations exceed/)).toBeVisible()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Diamond' }))
    expect(save).toBeEnabled()
    fireEvent.click(save)
    await waitFor(() => expect(post).toHaveBeenCalledWith(url, { generation: 1, policy: expect.objectContaining({
      grants: requested(game), planIds: ['p'], budgets: [expect.objectContaining({ kind: 'subscription.extend', perAction: 2 }),
        expect.objectContaining({ kind: 'points.debit', perAction: 5 })],
    }) }))
    await tab('Settings')
    await waitFor(() => expect(approval()).toBeEnabled())
    fireEvent.click(approval())
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.getByText(/Allowed plans · Diamond/)).toBeVisible()
    const activate = dialog.getByRole('button', { name: 'Grant and enable' })
    expect(activate).toBeDisabled()
    fireEvent.click(dialog.getByRole('checkbox'))
    fireEvent.click(activate)
    await waitFor(() => expect(post).toHaveBeenLastCalledWith(url.replace('/business', '/commands'), expect.objectContaining({
      generation: 2, grants: manifest.permissions, sha256: current.sha256, action: 'activate',
    })))
  })

  it('previews virtual actions and refunds without approving permissions or touching the live calculator', async () => {
    const post = setup()
    await tab('Plugin Playground')
    const test = await screen.findByRole('button', { name: 'Test action' })
    post.mockResolvedValueOnce({ data: { state: [42, 0, 0], reward: 1, cost: 5, reason: null } })
    fireEvent.click(test)
    const next = await screen.findByRole('button', { name: 'Continue with this state' })
    expect(post).toHaveBeenCalledWith(url + '/preview', expect.objectContaining({ generation: 1, move: 1, event: null, roll: 77 }))
    fireEvent.click(next)
    fireEvent.change(screen.getByRole('combobox', { name: 'Action or event' }), { target: { value: 'refund' } })
    post.mockResolvedValueOnce({ data: { state: [0, 0, 0], reward: 0, cost: 0, reason: 'reversal' } })
    fireEvent.click(test)
    expect(await screen.findByText(/Refunds and chargebacks grant/)).toBeVisible()
    expect(post).toHaveBeenLastCalledWith(url + '/preview', expect.objectContaining({
      event: 'refund', move: 0, points: 95, attempts: 1, state: [42, 0, 0], daysLeft: 33,
    }))
    expect(post).toHaveBeenCalledTimes(2)
    await tab('Settings')
    expect(approval()).toBeDisabled()
  })

  it('requires explicit settlement, renders private IDs only for manual review and blocks activation', async () => {
    const entry = { at: '2026-01-03T11:00:00Z', kind: 'points.credit', event: 'chargeback', amount: 6, cost: 0 } as const
    const post = setup({
      policy: { ...emptyPolicy(game), grants: requested(game) }, paused: true,
      journal: [{ ...entry, id: entryId, status: 'manual', userId: 'player', sourceId: 'tx-12' },
        { ...entry, id: 'old', status: 'reversed', userId: 'private', sourceId: 'dont-show' }],
    })
    await screen.findByText(/Operations paused/)
    expect(approval()).toBeDisabled()
    await tab('Game log')
    expect(await screen.findByText('tx-12')).toBeVisible()
    expect(screen.queryByText('dont-show')).toBeNull()
    expect(screen.queryByText('private')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Mark as reviewed' }))
    const sheet = within(screen.getByRole('dialog'))
    const resolve = sheet.getByRole('button', { name: 'Mark as reviewed' })
    expect(resolve).toBeDisabled()
    fireEvent.click(sheet.getByRole('checkbox'))
    fireEvent.click(resolve)
    await waitFor(() => expect(post).toHaveBeenCalledWith(url + '/resolve', { id: entryId, generation: 1 }))
  })

  it('rejects invalid birthdays and submits day/month only for a named participant', async () => {
    const post = setup({}, true)
    await tab('Game log')
    fireEvent.click(await screen.findByText('Birthday'))
    const save = screen.getByRole('button', { name: 'Save date' })
    const user = screen.getByRole('textbox', { name: 'Participant ID' })
    fireEvent.change(user, { target: { value: 'local' } })
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Month' }), { target: { value: 2 } })
    const day = screen.getByRole('spinbutton', { name: 'Day' })
    fireEvent.change(day, { target: { value: '30' } })
    expect(save).toBeDisabled()
    fireEvent.change(day, { target: { value: '29' } })
    post.mockResolvedValueOnce({ data: { ok: true } })
    fireEvent.click(save)
    await waitFor(() => expect(post).toHaveBeenCalledWith(url + '/birthday', { generation: 1, userId: 'local', month: 2, day: 29 }))
    await waitFor(() => expect(user).toHaveValue(''))
  })

  it('refuses game capabilities on a legacy package, excess rights and an unexpected game surface', async () => {
    const response = vi.spyOn(api, 'post')
    for (const candidate of [
      { ...current, manifest: { ...manifest, apiVersion: '3.4' } },
      { ...current, manifest: { ...manifest, permissions: [...manifest.permissions, 'discount.grant'] } },
      { ...current, ui: { ...current.ui, slots: ['admin.dashboard'] } },
    ]) {
      response.mockResolvedValueOnce({ data: {
        ...candidate, review: 'local', installationId: null, currentVersion: null,
        effectiveSettings: { tone: 'info', message: title }, operation: 'install',
      } })
      await expect(extensionsApi.inspect(new File([], 'sample.rzx'))).rejects.toThrow('SDK 3.5')
    }
  })
})
