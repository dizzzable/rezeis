import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, within } from '@testing-library/react'
import { renderWithProviders } from '@/test/test-utils'
import { api } from '@/lib/api'
import { usePermissionStore } from '@/features/rbac'
import { navItemMap, canShowNavItem } from '@/components/layout/admin-nav-config'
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

  it('compares operator and subscriber messages and refuses a live switch of audience', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: [] })
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {
      ...pkg, manifest: { ...manifest, version: '2.0.0', permissions: ['ui.cabinet.profile'] },
      ui: { component: 'notice', slots: ['cabinet.profile'], blocks: [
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
    expect(screen.getByText('Staff').closest('article')).toHaveTextContent(message.en)
    expect(screen.getByText('Tier').closest('article')).toHaveTextContent('Public notice')
    expect(screen.getByText('Подробнее').closest('details')).toHaveAttribute('open')
    expect(screen.getAllByRole('progressbar')).toHaveLength(2)
    expect(screen.getByText('Публичный текст')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Update' })).toBeDisabled()
    expect(post).toHaveBeenCalledTimes(1)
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
