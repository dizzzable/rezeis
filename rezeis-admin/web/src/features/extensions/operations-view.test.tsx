import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, within, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@/test/test-utils'
import { api } from '@/lib/api'
import { ArchiveTools, Diagnostics, PackagePreview, PreflightNotes } from './operations-view'
import type { Detail } from './extensions-api'
import HotPanel from './hot-panel'

const id = '69743c9b-e0b4-484c-96d2-deee1e00565a'
const sha256 = 'd'.repeat(64)
const target = { version: '1.0.0', sha256 }
const item = {
  id,
  extensionId: 'org.example.tool',
  enabled: false,
  removed: false,
  currentVersion: '2.0.0',
  generation: 7,
  versions: 2,
  bytes: 2450,
  required: '0.9.7.91',
  usage: { calls: 10, totalMs: 1000, errors: 2, maxMs: 123, lastAt: '2026-10-10T00:00:00Z' },
}
const history = {
  generation: 7,
  versions: [{ ...target, bytes: 1200, createdAt: '2026-10-10T00:00:00Z' }],
  next: null,
}
const label = { en: 'Sample', ru: 'Образец' }
const row: Detail = {
  ...item,
  previousVersion: null,
  grants: [],
  current: {
    manifest: {
      id: item.extensionId,
      version: item.currentVersion,
      name: label,
      publisher: 'example',
      permissions: ['ui.admin.dashboard'],
    },
    ui: { component: 'notice', slots: ['admin.dashboard'] },
    sha256,
    unsupported: [],
  },
  effectiveSettings: { message: label, tone: 'info' },
}
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('isolates package preview from the browser theme and shows slot pressure before installation', () => {
  const before = document.documentElement.className
  renderWithProviders(
    <>
      <PackagePreview>
        <div>demo</div>
      </PackagePreview>
      <PreflightNotes
        data={{
          invalidUpdate: false,
          conflicts: [{ slot: 'admin.dashboard', limit: 4, used: 4, occupants: ['org.sample.book'] }],
        }}
      />
    </>,
  )
  fireEvent.change(screen.getByLabelText('Preview width'), { target: { value: '320' } })
  fireEvent.change(screen.getByLabelText('Preview theme'), { target: { value: 'dark' } })
  expect(document.querySelector('[data-extension-preview]')).toHaveClass('dark')
  expect(document.querySelector('[data-extension-preview]')).toHaveStyle({ width: '320px' })
  expect(document.documentElement.className).toBe(before)
  expect(screen.getByText('org.sample.book')).toBeInTheDocument()
  expect(screen.getByText('Includes sandbox cards')).toBeInTheDocument()
})

it('requests a server comparison for a valid panel version and shows process metrics', async () => {
  const post = vi.spyOn(api, 'post')
  const get = vi.spyOn(api, 'get').mockImplementation(async (_url, opts) => {
    const requested = (opts?.params as { panelVersion?: string } | undefined)?.panelVersion ?? '0.9.7.91'
    return {
      data: {
        recovery: false,
        current: '0.9.7.91',
        target: requested,
        items: [{ ...item, incompatible: requested !== item.required }],
      },
    }
  })
  renderWithProviders(<Diagnostics open={vi.fn()} />)
  expect(await screen.findByText('Calls 10')).toBeInTheDocument()
  const input = screen.getByLabelText('Target Rezeis version')
  fireEvent.change(input, { target: { value: 'invalid' } })
  expect(screen.getByRole('button', { name: 'Check' })).toBeDisabled()
  fireEvent.change(input, { target: { value: '0.9.7.93' } })
  fireEvent.click(screen.getByRole('button', { name: 'Check' }))
  expect(await screen.findByText(/→ 0.9.7.93/)).toBeInTheDocument()
  expect(get).toHaveBeenLastCalledWith(
    '/admin/extensions/diagnostics',
    expect.objectContaining({ params: { panelVersion: '0.9.7.93' } }),
  )
  expect(post).not.toHaveBeenCalled()
})

it('fetches package history only on request, pins the selected digest and requires confirmation', async () => {
  const get = vi.spyOn(api, 'get').mockResolvedValue({ data: history })
  const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { id, generation: 8 } })
  renderWithProviders(<ArchiveTools row={row} locked={false} onError={vi.fn()} />)
  expect(get).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Package history'))
  fireEvent.click(await screen.findByRole('button', { name: /1\.0\.0/ }))
  expect(post).not.toHaveBeenCalled()
  const dialog = within(screen.getByRole('dialog'))
  expect(dialog.getByText('SHA-256 ' + sha256)).toBeInTheDocument()
  fireEvent.click(dialog.getByRole('button', { name: 'Restore' }))
  await waitFor(() =>
    expect(post).toHaveBeenCalledWith('/admin/extensions/installations/' + id + '/commands', {
      action: 'rollback',
      target,
      generation: 7,
      requestId: expect.any(String),
    }),
  )
})

it('refuses to roll back a stale history response', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({ data: { ...history, generation: 6 } })
  renderWithProviders(<ArchiveTools row={row} locked={false} onError={vi.fn()} />)
  fireEvent.click(screen.getByText('Package history'))
  expect(await screen.findByRole('alert')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /1\.0\.0/ })).not.toBeInTheDocument()
})

it('retains the step-up requirement and selected digest when restoring a sandbox package', async () => {
  const saved = {
    ...item,
    installationId: id,
    title: label,
    message: label,
    permissions: ['sandbox.execute'],
    version: '2.0.0',
    operations: [],
    publisher: 'example',
  }
  vi.spyOn(api, 'get').mockImplementation(async (path) => ({
    data:
      path === '/admin/extensions/hot'
        ? { items: [saved] }
        : path.endsWith('/versions')
          ? history
          : { enabled: false },
  }))
  const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {} })
  renderWithProviders(<HotPanel />)
  fireEvent.click(await screen.findByText('Package history'))
  fireEvent.click(await screen.findByRole('button', { name: /1\.0\.0/ }))
  const modal = within(await screen.findByRole('dialog'))
  const submit = modal.getByRole('button', { name: 'Roll back' })
  expect(submit).toBeDisabled()
  fireEvent.change(document.getElementById('hot-confirm')!, { target: { value: 'synthetic' } })
  fireEvent.click(submit)
  await waitFor(() =>
    expect(post).toHaveBeenCalledWith(
      '/admin/extensions/hot/' + id + '/command',
      { command: { action: 'rollback', target, generation: 7 }, confirmPassword: 'synthetic' },
      { submitsCredential: true },
    ),
  )
})
