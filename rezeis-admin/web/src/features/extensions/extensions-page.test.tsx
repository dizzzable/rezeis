import { unzipSync, strFromU8 } from 'fflate'
import Builder from './extension-builder'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderWithProviders } from '@/test/test-utils'
import { api } from '@/lib/api'
import { usePermissionStore } from '@/features/rbac'
import { navItemMap, canShowNavItem } from '@/components/layout/admin-nav-config'
import DashboardPage from '@/features/dashboard/dashboard-page'
import { ComputeCard } from './compute-card'
import { NoticeCard } from './notice-card'
import ExtensionsPage from './extensions-page'
import { extensionsApi } from './extensions-api'

const id = 'f570c878-9375-4c64-8235-0ca546afd082'
const name = { ru: 'Памятка', en: 'Operator notes' }
const message = { ru: 'Открытые обращения', en: 'Check support tickets' }
const manifest = { id: 'org.example.notes', name, publisher: 'example', version: '1.0.0', permissions: ['ui.admin.dashboard'] }
const pkg = {
  manifest, ui: { component: 'notice', slots: ['admin.dashboard'] },
  sha256: 'a'.repeat(64), unsupported: [],
}
const page = {
  label: { ru: 'Уровни', en: 'Tiers' },
  title: { ru: 'Клуб', en: 'Club' },
  message: { ru: 'Описание клуба', en: 'About the club' },
  code: 'DEMO_25',
}
const effectiveSettings = { tone: 'info', message }
const row = {
  id, current: pkg, extensionId: manifest.id, generation: 1, currentVersion: '1.0.0', previousVersion: null,
  grants: [], enabled: false, removed: false, effectiveSettings,
}

describe('Extensions pilot', () => {
  beforeEach(() => {
    usePermissionStore.setState({ loaded: true, role: 'DEV', extensionsPreview: true })
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    usePermissionStore.getState().reset()
  })

  it('authors independent SDK 2 screens and keeps preview state outside the package', async () => {
    const inspect = vi.fn<(file: File) => void>()
    renderWithProviders(<Builder inspect={inspect} />)
    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'runStudio' } })
    for (const input of screen.getAllByRole('textbox')) {
      if (!(input as HTMLInputElement).value) fireEvent.change(input, { target: { value: 'Demo' } })
    }
    fireEvent.click(screen.getByRole('button', { name: 'Rezeis' }))
    fireEvent.change(screen.getByLabelText('Accent'), { target: { value: '#7654cc' } })
    fireEvent.click(screen.getByRole('button', { name: 'Next step' }))
    expect(screen.getByRole('progressbar')).toHaveAttribute('value', '1')
    fireEvent.click(screen.getByRole('button', { name: 'Reiwa' }))
    expect(screen.getByRole('progressbar')).toHaveAttribute('value', '0')
    fireEvent.click(screen.getByRole('button', { name: 'Review and install' }))
    const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result as ArrayBuffer)
      reader.onerror = reject
      reader.readAsArrayBuffer(inspect.mock.calls[0][0])
    })
    const archive = unzipSync(new Uint8Array(bytes))
    const { studio } = JSON.parse(strFromU8(archive['ui.json']))
    expect(studio.admin.theme.accent).toBe('#7654cc')
    expect(studio.cabinet.theme.accent).toBeUndefined()
    expect(studio.admin.initial).toEqual([0])
    expect(JSON.parse(strFromU8(archive['manifest.json']))).toMatchObject({
      apiVersion: '2.0',
      permissions: ['ui.admin.tabs', 'ui.cabinet.tabs', 'run.studio', 'store.admin.state', 'store.self.state'],
    })
  })

  it('builds a bilingual questionnaire locally with exact permissions and no side effects', async () => {
    const inspect = vi.fn<(file: File) => void>()
    renderWithProviders(<Builder inspect={inspect} />)
    const submit = screen.getByRole('button', { name: 'Review and install' })
    expect(submit).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Add question' }))
    for (const input of screen.getAllByRole('textbox')) {
      if (!(input as HTMLInputElement).value) fireEvent.change(input, { target: { value: 'Demo' } })
    }
    fireEvent.change(screen.getByLabelText('Correct choice'), { target: { value: '0' } })
    fireEvent.click(submit)
    const file = inspect.mock.calls[0][0]
    const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result as ArrayBuffer)
      reader.onerror = reject
      reader.readAsArrayBuffer(file)
    })
    const archive = unzipSync(new Uint8Array(bytes))
    expect(JSON.parse(strFromU8(archive['manifest.json'])).permissions)
      .toEqual(['ui.admin.tabs', 'ui.cabinet.tabs', 'store.self.answers'])
    expect(JSON.parse(strFromU8(archive['ui.json'])).tab.questions[0].correct).toBe(0)
  })

  it('requires explicit public screen approval and exposes editable login options', async () => {
    const auth = { layout: 'providers-first', buttons: 'rows', order: ['TELEGRAM'], collapse: true }
    const current = { ...pkg, manifest: { ...manifest, permissions: ['ui.cabinet.login'] },
      ui: { component: 'notice', slots: ['cabinet.login'], auth } }
    vi.spyOn(api, 'get').mockResolvedValue({ data: { ...row, current } })
    renderWithProviders(<ExtensionsPage />, { route: '/extensions?id=' + id })
    expect(await screen.findByText('ui.cabinet.login')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Sign-in options' })).toHaveValue('rows')
    fireEvent.click(screen.getByRole('button', { name: 'Grant and enable' }))
    const dialog = within(await screen.findByRole('dialog'))
    const check = dialog.getByRole('checkbox', { name: /Allow changes/ })
    expect(dialog.getByRole('button', { name: 'Grant and enable' })).toBeDisabled()
    fireEvent.click(check)
    expect(dialog.getByRole('button', { name: 'Grant and enable' })).toBeEnabled()
  })

  it('keeps unsaved settings on 503, requires explicit conflict resolution and clears the draft on 403', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const key = adminQueryKeys.extensions.detail(id)
    const refresh = () => act(async () => { await client.invalidateQueries({ queryKey: key }) })
    vi.spyOn(api, 'get').mockResolvedValueOnce({ data: row })
      .mockRejectedValueOnce({ response: { status: 503 } })
      .mockResolvedValueOnce({ data: row })
      .mockResolvedValueOnce({ data: { ...row, generation: 2, effectiveSettings: {
        ...effectiveSettings, message: { ...message, ru: 'New generation' },
      } } })
      .mockRejectedValueOnce({ response: { status: 403 } })
    renderWithProviders(<QueryClientProvider client={client}><ExtensionsPage /></QueryClientProvider>,
      { route: '/extensions?id=' + id })

    const input = await screen.findByDisplayValue(message.ru)
    const save = screen.getByRole('button', { name: 'Save draft' })
    fireEvent.change(input, { target: { value: 'Local changes' } })
    expect(save).toBeEnabled()
    await refresh()
    const warning = await screen.findByRole('alert')
    expect(input).toHaveValue('Local changes')
    expect(save).toBeDisabled()
    fireEvent.click(within(warning).getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(save).toBeEnabled())
    expect(screen.getByDisplayValue('Local changes')).toBe(input)

    await refresh()
    const discard = await screen.findByRole('button', { name: 'Discard edits and open the current version' })
    expect(save).toBeDisabled()
    expect(screen.getByDisplayValue('Local changes')).toBe(input)
    fireEvent.click(discard)
    expect(screen.getByDisplayValue('New generation')).toBeInTheDocument()
    fireEvent.change(input, { target: { value: 'Private draft' } })
    await refresh()
    await screen.findByText('You no longer have access to this data.')
    expect(screen.queryByDisplayValue('Private draft')).toBeNull()
    expect(client.getQueryData(key)).toBeUndefined()
  })

  it.each([403, 404])('closes the editor when a command loses access (%s)', async status => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: row })
    vi.spyOn(api, 'post').mockRejectedValue({ response: { status } })
    renderWithProviders(<ExtensionsPage />, { route: '/extensions?id=' + id })
    const input = await screen.findByDisplayValue(message.ru)
    fireEvent.change(input, { target: { value: 'Private draft' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }))
    await screen.findByText('You no longer have access to this data.')
    expect(screen.queryByDisplayValue('Private draft')).toBeNull()
  })

  it('hides the route and entry when the server omits the preview', async () => {
    usePermissionStore.getState().reset()
    vi.spyOn(api, 'get').mockResolvedValue({ data: { role: 'DEV', permissions: [] } })
    await usePermissionStore.getState().loadPermissions()
    const list = vi.spyOn(extensionsApi, 'list')
    renderWithProviders(<ExtensionsPage />, { route: '/extensions' })
    expect(list).not.toHaveBeenCalled()
    expect(screen.queryByRole('heading', { name: 'Extensions' })).toBeNull()
    const nav = navItemMap.get('extensions')!
    expect(canShowNavItem(nav, true, () => true)).toBe(false)
    expect(canShowNavItem(nav, false, () => true, true)).toBe(false)
    expect(canShowNavItem(nav, true, () => true, true)).toBe(true)
  })

  it('provides template-specific commands for authors', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: [] })
    renderWithProviders(<ExtensionsPage />, { route: '/extensions' })
    fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Developers' }), { button: 0 })
    const template = await screen.findByRole('combobox', { name: 'Starter project' })
    expect(screen.getByText(/simulate my-plugin 0,1 ice/)).toBeInTheDocument()
    fireEvent.change(template, { target: { value: 'csv-header' } })
    expect(screen.getByText(/create my-plugin csv-header/)).toBeInTheDocument()
    expect(screen.queryByText(/simulate my-plugin/)).toBeNull()
  })

  it('uploads the reviewed bytes with their ticket and requires a separate grant confirmation', async () => {
    const file = new File(['demo'], 'notes.rzx')
    const post = vi.spyOn(api, 'post').mockResolvedValueOnce({ data: {
      ...pkg, operation: 'install', review: 'ticket', installationId: null, currentVersion: null, effectiveSettings,
    } }).mockResolvedValueOnce({ data: { id, generation: 1 } }).mockResolvedValueOnce({ data: { id, generation: 2 } })
    vi.spyOn(api, 'get').mockImplementation(async url => ({
      data: url.endsWith(id) ? { ...row, enabled: post.mock.calls.length === 3, generation: post.mock.calls.length - 1 } : [],
    }))
    renderWithProviders(<ExtensionsPage />)
    await screen.findByText('Install your first extension')
    fireEvent.change(screen.getByLabelText('Choose file', { selector: 'input' }), { target: { files: [file] } })
    fireEvent.click(screen.getByRole('button', { name: 'Review extension' }))
    expect(await screen.findByText(message.ru)).toBeInTheDocument()
    expect(post).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Install disabled' }))
    const enable = await screen.findByRole('button', { name: 'Grant and enable' })
    const form = post.mock.calls[1][1] as FormData
    expect(form.get('file')).toBe(file)
    expect(form.get('review')).toBe('ticket')
    expect(post).toHaveBeenCalledTimes(2)
    fireEvent.click(enable)
    const modal = within(screen.getByRole('dialog'))
    expect(modal.getByText(message.en)).toBeInTheDocument()
    expect(post).toHaveBeenCalledTimes(2)
    fireEvent.click(modal.getByRole('button', { name: 'Grant and enable' }))
    await screen.findByText('Enabled')
    expect(post.mock.calls[2]).toEqual([`/admin/extensions/installations/${id}/commands`, {
      action: 'activate', generation: 1, sha256: pkg.sha256, grants: manifest.permissions, requestId: expect.any(String),
    }])
  })

  it('uses the dashboard endpoint and rejects late results from an older revision', async () => {
    const field = { label: name, min: 1, max: 30, initial: 5 }
    const compute = { action: { en: 'Calculate', ru: 'Расчёт' }, inputs: [field], outputs: [{ label: name }] }
    vi.spyOn(api, 'get').mockResolvedValue({ data: [
      { id, ...effectiveSettings, component: 'compute', revision: 3, title: name, compute },
    ] })
    const [tool] = await extensionsApi.dashboard()
    if (tool.component !== 'compute') throw Error('missing tool')
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { revision: 2, results: [90] } })
    renderWithProviders(<ComputeCard {...tool} />)
    const input = screen.getByRole('spinbutton')
    const run = screen.getByRole('button', { name: 'Calculate' })
    fireEvent.change(input, { target: { value: '100' } })
    expect(run).toBeDisabled()
    fireEvent.change(input, { target: { value: '7' } })
    fireEvent.click(run)
    expect(await screen.findByRole('alert')).toHaveTextContent('Calculation unavailable')
    expect(post).toHaveBeenCalledWith('/admin/extensions/dashboard/' + id + '/compute', { revision: 3, inputs: [7] })
    expect(screen.queryByText('90')).toBeNull()
  })

  it('reports automatically stopped extensions separately and includes them in the disabled filter', async () => {
    vi.spyOn(api, 'get').mockImplementation(async path => ({ data: path.endsWith('/installations')
      ? [{ ...row, autoDisabled: true, name, slots: ['admin.dashboard'] }] : [] }))
    renderWithProviders(<ExtensionsPage />, { route: '/extensions' })
    const stopped = await screen.findByRole('button', { name: /Automatically disabled/ })
    const filter = screen.getByRole('option', { name: 'Automatically disabled' }).closest('select')!
    fireEvent.change(filter, { target: { value: 'disabled' } })
    expect(stopped).toBeVisible()
    fireEvent.change(filter, { target: { value: 'enabled' } })
    expect(stopped).not.toBeInTheDocument()
  })

  it('reviews the exact WASM sequence and requires fresh consent after automatic shutdown', async () => {
    const modules = ['modules/weeks.wasm', 'modules/bonus.wasm']
    const compute = { action: message, inputs: [{ label: name, min: 1, max: 30, initial: 5 }],
      parameters: [], outputs: [{ label: name }], modules }
    const current = { ...pkg, manifest: { ...manifest, apiVersion: '3.4', permissions: ['ui.admin.dashboard', 'run.module.compute'] },
      ui: { component: 'compute', slots: ['admin.dashboard'], compute } }
    vi.spyOn(api, 'get').mockResolvedValue({ data: { ...row, current, autoDisabled: true } })
    const post = vi.spyOn(api, 'post')
    renderWithProviders(<ExtensionsPage />, { route: '/extensions?id=' + id })
    expect(await screen.findByText('Automatically disabled')).toBeVisible()
    expect(screen.getByRole('alert')).toHaveTextContent('test and enable')
    fireEvent.click(screen.getByRole('button', { name: 'Grant and enable' }))
    const modal = within(screen.getByRole('dialog'))
    expect(modal.getAllByRole('listitem').map(item => item.textContent)).toEqual(modules)
    expect(modal.getByRole('button', { name: 'Grant and enable' })).toBeDisabled()
    expect(post).not.toHaveBeenCalled()
  })

  it('tests a saved formula only on demand and validates operator settings before activation', async () => {
    const field = { label: { en: 'Days', ru: 'Дни' }, min: 1, max: 30, initial: 5 }
    const compute = { action: { en: 'Calculate', ru: 'Расчёт' }, inputs: [field],
      parameters: [{ ...field, key: 'rate', label: { en: 'Rate', ru: 'Ставка' } }], outputs: [{ label: name }] }
    const current = { ...pkg, manifest: { ...manifest, permissions: ['ui.admin.dashboard', 'run.module.compute'] },
      ui: { component: 'compute', slots: ['admin.dashboard'], compute } }
    vi.spyOn(api, 'get').mockResolvedValue({ data: { ...row, current } })
    const post = vi.spyOn(api, 'post').mockResolvedValueOnce({ data: { revision: 1, results: [25] } })
    renderWithProviders(<ExtensionsPage />, { route: '/extensions?id=' + id })
    const run = await screen.findByRole('button', { name: 'Calculate' })
    expect(post).not.toHaveBeenCalled()
    fireEvent.click(run)
    expect(await screen.findByText('25')).toBeInTheDocument()
    expect(post).toHaveBeenCalledWith('/admin/extensions/installations/' + id + '/try', { revision: 1, inputs: [5] })
    fireEvent.click(screen.getByRole('button', { name: 'Grant and enable' }))
    const modal = within(screen.getByRole('dialog'))
    expect(modal.getByRole('button', { name: 'Grant and enable' })).toBeDisabled()
    fireEvent.click(modal.getByRole('checkbox'))
    expect(modal.getByRole('button', { name: 'Grant and enable' })).toBeEnabled()
    fireEvent.click(modal.getByRole('button', { name: 'Cancel' }))
    const rate = screen.getByRole('spinbutton', { name: /Rate/ })
    fireEvent.change(rate, { target: { value: '' } })
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeDisabled()
    fireEvent.change(rate, { target: { value: '12' } })
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeEnabled()
    expect(run).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Grant and enable' })).toBeDisabled()
  })

  it('shows search rules, asks for consent and blocks activation on a different panel version', async () => {
    const hotfix = { target: 'users.search', panelVersion: '0.9.7.86',
      rules: [{ prefix: 't.me/', field: 'username', stripTrailingSlash: true }] }
    const current = { ...pkg, manifest: { ...manifest, permissions: ['fix.users.search'] },
      ui: { component: 'hotfix', slots: [], hotfix }, panelVersion: hotfix.panelVersion }
    const get = vi.spyOn(api, 'get').mockResolvedValue({ data: { ...row, current } })
    const mounted = renderWithProviders(<ExtensionsPage />, { route: '/extensions?id=' + id })
    expect(await screen.findByText('t.me/Example/')).toBeInTheDocument()
    const input = screen.getByRole('textbox', { name: 'Test search input' })
    expect(screen.getAllByRole('textbox')).toHaveLength(1)
    fireEvent.change(input, { target: { value: 't.me/Someone/' } })
    expect(screen.getByText(/→ Someone/)).toBeInTheDocument()
    fireEvent.change(input, { target: { value: 'other' } })
    expect(screen.getByText('Built-in search')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Grant and enable' }))
    const modal = within(screen.getByRole('dialog'))
    expect(modal.getByRole('button', { name: 'Grant and enable' })).toBeDisabled()
    fireEvent.click(modal.getByRole('checkbox'))
    expect(modal.getByRole('button', { name: 'Grant and enable' })).toBeEnabled()
    mounted.unmount()
    get.mockResolvedValue({ data: { ...row, current: { ...current, panelVersion: '0.9.7.87' } } })
    renderWithProviders(<ExtensionsPage />, { route: '/extensions?id=' + id })
    expect(await screen.findByRole('alert')).toHaveTextContent('Fix inactive')
    expect(screen.getByRole('button', { name: 'Grant and enable' })).toBeDisabled()
  })

  it('changes the route in the draft and plays it locally before publishing', async () => {
    const choices = [{ label: message, next: 1, score: 1 }, { label: name, next: 1, score: 0 }]
    const scenario = {
      label: { ru: 'Маршрут', en: 'Route' }, base: name,
      options: [{ id: 'alternate', label: message, flow: [{ text: { ru: 'Иной путь', en: 'Other path' }, choices }] }],
    }
    const current = { ...pkg, manifest: { ...manifest, permissions: ['ui.cabinet.profile', 'run.cabinet.flow'] },
      ui: { component: 'flow', slots: ['cabinet.profile'], flow: [{ text: name, choices }], fields: { scenario } } }
    vi.spyOn(api, 'get').mockResolvedValue({ data: { ...row, current, effectiveSettings: { ...effectiveSettings, passPercent: 75 } } })
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { id, generation: 2 } })
    renderWithProviders(<ExtensionsPage />, { route: '/extensions?id=' + id })
    const route = await screen.findByRole('combobox', { name: /Route/ })
    fireEvent.change(route, { target: { value: 'alternate' } })
    fireEvent.click(screen.getByRole('button', { name: 'Test game' }))
    expect(screen.getByText('Other path')).toBeInTheDocument()
    expect(screen.getByText('1. Other path')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: message.en }))
    expect(screen.getByText('Pass mark reached · 1/1')).toBeInTheDocument()
    expect(post).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Restore package values' }))
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeDisabled()
    expect(screen.queryByText('Other path')).toBeNull()
    fireEvent.change(route, { target: { value: 'alternate' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }))
    await vi.waitFor(() => expect(post).toHaveBeenCalledWith(
      '/admin/extensions/installations/' + id + '/commands',
      expect.objectContaining({ action: 'configure', settings: { ...effectiveSettings, passPercent: 75, values: { scenario: 'alternate' } } }),
    ))
  })

  it('validates form inputs and previews the configured page and goal', async () => {
    const fields = { title: name, pageMessage: message, pageCode: { ru: 'Код', en: 'Event code' }, goal: { ru: 'Цель', en: 'Points' } }
    const current = { ...pkg, ui: { component: 'notice', slots: ['cabinet.profile'], page, fields,
      pointsGoal: { target: 200, below: name, reached: message } } }
    vi.spyOn(api, 'get').mockResolvedValue({ data: { ...row, current } })
    renderWithProviders(<ExtensionsPage />, { route: '/extensions?id=' + id })
    const goal = await screen.findByRole('spinbutton')
    const save = screen.getByRole('button', { name: 'Save draft' })
    fireEvent.change(goal, { target: { value: '0' } })
    expect(save).toBeDisabled()
    fireEvent.change(goal, { target: { value: '650' } })
    expect(screen.getAllByText(/· 650/)).toHaveLength(2)
    const code = screen.getByRole('textbox', { name: /Event code/ })
    fireEvent.change(code, { target: { value: 'invalid code' } })
    expect(save).toBeDisabled()
    fireEvent.change(code, { target: { value: 'EVENT-26' } })
    expect(screen.getAllByText('EVENT-26')).toHaveLength(2)
    expect(save).toBeEnabled()
  })

  it('requires specific consent for header-first CSV and never shows search rules for this target', async () => {
    const hotfix = { target: 'users.csv', panelVersion: '0.9.7.86', bom: false }
    const current = { ...pkg, manifest: { ...manifest, permissions: ['fix.users.csv'] },
      ui: { component: 'hotfix', slots: [], hotfix }, panelVersion: hotfix.panelVersion }
    vi.spyOn(api, 'get').mockResolvedValue({ data: { ...row, current } })
    renderWithProviders(<ExtensionsPage />, { route: '/extensions?id=' + id })
    expect(await screen.findByText('username,email')).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Grant and enable' }))
    const modal = within(screen.getByRole('dialog'))
    expect(modal.getByRole('button', { name: 'Grant and enable' })).toBeDisabled()
    fireEvent.click(modal.getByRole('checkbox', { name: /user CSV header/ }))
    expect(modal.getByRole('button', { name: 'Grant and enable' })).toBeEnabled()
  })

  it('flags an impossible pass mark and recalculates it in the draft', async () => {
    const current = { ...pkg, manifest: { ...manifest, permissions: ['ui.cabinet.profile', 'run.cabinet.flow'] },
      ui: { component: 'flow', slots: ['cabinet.profile'], flow: [
        { text: name, choices: [{ label: message, next: 1, score: 0 }, { label: name, next: 1, score: 0 }] },
        { text: name, choices: [{ label: message, next: 2, score: 1 }, { label: name, next: 2, score: 0 }] },
      ] } }
    vi.spyOn(api, 'get').mockResolvedValue({ data: { ...row, current, effectiveSettings: { ...effectiveSettings, passPercent: 51 } } })
    renderWithProviders(<ExtensionsPage />, { route: '/extensions?id=' + id })
    expect(await screen.findByText('No route reaches this pass mark.')).toBeInTheDocument()
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '50' } })
    expect(screen.queryByText('No route reaches this pass mark.')).toBeNull()
  })

  it('reviews all module choices and validates the operator threshold before saving', async () => {
    const current = { ...pkg, manifest: { ...manifest, permissions: ['ui.cabinet.profile', 'run.cabinet.flow'] },
      ui: { component: 'flow', slots: ['cabinet.profile'], flow: [
        { text: name, choices: [{ label: message, next: 1, score: 1 }, { label: name, next: 1, score: 0 }] },
      ] } }
    vi.spyOn(api, 'get').mockResolvedValue({ data: { ...row, current, effectiveSettings: { ...effectiveSettings, passPercent: 75 } } })
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { id, generation: 2 } })
    renderWithProviders(<ExtensionsPage />, { route: '/extensions?id=' + id })
    const threshold = await screen.findByRole('spinbutton')
    expect(screen.getAllByText(/\+1 → Result/)).toHaveLength(2)
    fireEvent.change(threshold, { target: { value: '101' } })
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeDisabled()
    fireEvent.change(threshold, { target: { value: '55' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }))
    await vi.waitFor(() => expect(post).toHaveBeenCalledWith(
      '/admin/extensions/installations/' + id + '/commands',
      expect.objectContaining({ action: 'configure', settings: { ...effectiveSettings, passPercent: 55 } }),
    ))
  })

  it('shows the exact navigation grants and previews inert host labels in package order', async () => {
    const actions = ['plans', 'quests', 'exchange']
    const permissions = ['ui.cabinet.profile', ...actions.map(action => 'open.' + action)]
    vi.spyOn(api, 'get').mockResolvedValue({ data: {
      ...row, current: { ...pkg, manifest: { ...manifest, permissions },
        ui: { component: 'notice', slots: ['cabinet.profile'], actions } },
    } })
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { id, generation: 2 } })
    renderWithProviders(<ExtensionsPage />, { route: '/extensions?id=' + id })
    fireEvent.click(await screen.findByRole('button', { name: 'Grant and enable' }))
    const modal = within(screen.getByRole('dialog'))
    for (const grant of permissions) expect(modal.getByText(grant)).toBeInTheDocument()
    const previews = modal.getAllByRole('button').filter(button => button.hasAttribute('disabled'))
    expect(previews.map(button => button.textContent)).toEqual([
      'Смотреть тарифы', 'Открыть задания', 'К обмену баллов', 'View plans', 'View quests', 'View exchange options',
    ])
    expect(post).not.toHaveBeenCalled()
    fireEvent.click(modal.getByRole('button', { name: 'Grant and enable' }))
    await vi.waitFor(() => expect(post).toHaveBeenCalledWith(
      '/admin/extensions/installations/' + id + '/commands', expect.objectContaining({ grants: permissions }),
    ))
  })

  it('previews both goal outcomes and requires fresh explicit consent before activation', async () => {
    const permissions = ['ui.cabinet.profile', 'display.self.points']
    const pointsGoal = { target: 500, below: { ru: 'Ещё немного', en: 'Almost' }, reached: { ru: 'Готово', en: 'Done' } }
    vi.spyOn(api, 'get').mockResolvedValue({ data: {
      ...row, current: { ...pkg, manifest: { ...manifest, permissions },
        ui: { component: 'notice', slots: ['cabinet.profile'], pointsGoal } },
    } })
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { id, generation: 2 } })
    renderWithProviders(<ExtensionsPage />, { route: '/extensions?id=' + id })
    const enable = await screen.findByRole('button', { name: 'Grant and enable' })
    fireEvent.click(enable)
    const modal = within(screen.getByRole('dialog'))
    expect(modal.getByText('Ещё немного')).toBeInTheDocument()
    expect(modal.getByText('Done')).toBeInTheDocument()
    expect(modal.getByRole('button', { name: 'Grant and enable' })).toBeDisabled()
    fireEvent.click(modal.getByRole('checkbox'))
    fireEvent.click(modal.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(enable)
    const reopened = within(screen.getByRole('dialog'))
    expect(reopened.getByRole('checkbox')).not.toBeChecked()
    fireEvent.click(reopened.getByRole('checkbox'))
    fireEvent.click(reopened.getByRole('button', { name: 'Grant and enable' }))
    await vi.waitFor(() => expect(post).toHaveBeenCalledWith(
      '/admin/extensions/installations/' + id + '/commands', expect.objectContaining({ grants: permissions }),
    ))
  })

  it('compares operator and subscriber messages and refuses a live switch of audience', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: [] })
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {
      ...pkg, manifest: { ...manifest, version: '2.0.0', permissions: ['ui.cabinet.profile'] },
      ui: { component: 'notice', slots: ['cabinet.profile'], page, blocks: [
        { type: 'metric', label: name, value: { ru: 'Уровень', en: 'Tier' } },
        { type: 'progress', label: name, percent: 65 },
        { type: 'details', label: name, body: { ru: 'Подробнее', en: 'More' } },
      ] },
      operation: 'update', review: 'review', installationId: id, currentVersion: '1.0.0',
      previousAudience: { enabled: true, settings: effectiveSettings, title: name,
        blocks: [{ type: 'list', items: [{ ru: 'Сотрудники', en: 'Staff' }] }] },
      effectiveSettings: { tone: 'info', message: { ru: 'Публичный текст', en: 'Public notice' } },
    } })
    renderWithProviders(<ExtensionsPage />)
    await screen.findByText('Install your first extension')
    fireEvent.change(screen.getByLabelText('Choose file', { selector: 'input' }), {
      target: { files: [new File(['fixture'], 'update.rzx')] },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Review extension' }))
    expect(await screen.findByText('Public notice')).toBeInTheDocument()
    expect(screen.getByText(message.ru)).toBeInTheDocument()
    expect(screen.getByText(message.en)).toBeInTheDocument()
    expect(screen.getByText('Клуб').closest('article')).toHaveTextContent('Публичный текст')
    expect(screen.getByText('About the club').closest('article')).toHaveTextContent('Public notice')
    expect(screen.getAllByRole('button', { name: 'Copy code' })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: 'Copy code' })[0]).toBeDisabled()
    expect(screen.getByText('Staff').closest('article')).toHaveTextContent(message.en)
    expect(screen.getByText('Tier').closest('article')).toHaveTextContent('Public notice')
    expect(screen.getByText('Подробнее').closest('details')).toHaveAttribute('open')
    expect(screen.getAllByRole('progressbar')).toHaveLength(2)
    expect(screen.getByText('Публичный текст')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Update' })).toBeDisabled()
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('opens only the local active card page and copies the displayed code on demand', async () => {
    const card = { ...effectiveSettings, tone: 'info' as const, id, component: 'notice' as const, title: name, page }
    const { unmount } = renderWithProviders(<NoticeCard {...card} />)
    const href = screen.getByRole('link', { name: 'Tiers' }).getAttribute('href')!
    expect(href).toBe('/?extensionPage=' + id)
    unmount()
    vi.spyOn(api, 'get').mockResolvedValue({ data: [card] })
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    try {
      renderWithProviders(<DashboardPage />, { route: href })
      expect(await screen.findByRole('heading', { name: 'Club' })).toBeVisible()
      expect(writeText).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: 'Copy code' }))
      expect(await screen.findByText('Code copied')).toBeInTheDocument()
      expect(writeText).toHaveBeenCalledWith(page.code)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('rechecks a fresh dashboard cache immediately on opening a page', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: false } } })
    const card = { ...effectiveSettings, id, component: 'notice', title: name, page }
    client.setQueryData(adminQueryKeys.extensions.dashboard, [{ ...card, page: { ...page, code: 'OLD' } }])
    const fetch = vi.spyOn(api, 'get').mockResolvedValue({ data: [card] })
    const { unmount } = renderWithProviders(
      <QueryClientProvider client={client}><DashboardPage /></QueryClientProvider>,
      { route: '/?extensionPage=' + id },
    )
    try {
      expect(screen.queryByText('OLD')).toBeNull()
      expect(await screen.findByText('DEMO_25')).toBeVisible()
      expect(fetch).toHaveBeenCalledTimes(1)
    } finally {
      unmount()
      client.clear()
    }
  })

  it('keeps a return path for a revoked page', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: [] })
    renderWithProviders(<DashboardPage />, { route: '/?extensionPage=' + id })
    expect(await screen.findByText('This extension page is unavailable.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Back to dashboard' })).toHaveAttribute('href', '/')
  })

  it('shows incompatible notices as text and never offers working activation for a missing Reiwa slot', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: {
      ...row, current: { ...pkg, unsupported: ['cabinet.profile'] },
      effectiveSettings: { tone: 'info', message: { ...message, en: '<b>Untrusted</b>' } },
    } })
    renderWithProviders(<ExtensionsPage />, { route: `/extensions?id=${id}` })
    expect(await screen.findByText('Waiting for Reiwa')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Grant and enable' })).toBeDisabled()
    expect(screen.getByText('<b>Untrusted</b>', { selector: 'p' })).toBeInTheDocument()
  })
})
