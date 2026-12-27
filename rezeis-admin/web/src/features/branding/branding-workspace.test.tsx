import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@/test/test-utils'
import { i18n, i18nReady } from '@/i18n/i18n'
import api from '@/lib/api'
import { createInitialBrandingDraft } from './branding-form-schema'
import WebReiwaPage from './branding-page'

vi.mock('./branding-preview', () => ({
  BrandingPreview: ({ viewport }: { viewport?: { width: number } }) => (
    <div data-testid="stage">{viewport?.width}</div>
  ),
}))
vi.mock('@/features/plans/plans-api', () => ({ usePlans: () => ({ data: [] }) }))
vi.mock('./card-effect-section', () => ({ CardEffectSection: () => null, CardEffectPicker: () => null }))
beforeAll(async () => {
  await i18nReady
  await i18n.changeLanguage('en')
})
afterEach(() => {
  vi.restoreAllMocks()
})

const draft = createInitialBrandingDraft()
const revision = 'a'.repeat(64)
const click = async (name: string, role = 'button') =>
  fireEvent.click(await screen.findByRole(role, { name }, { timeout: 10000 }))
const logo = () => screen.getByLabelText('Logo')
it('groups form edits, previews two breakpoints, stages a prior version and saves only its diff with a precondition', async () => {
  vi.spyOn(api, 'get').mockImplementation(async (path) => {
    if (path === '/admin/settings/branding/revisions')
      return { data: [{ id: 7, createdAt: '2026-10-12T12:00:00Z', fields: ['logoUrl'] }] }
    if (path === '/admin/settings/branding/revisions/7')
      return { data: { ...draft, logoUrl: '/uploads/branding/previous.png' } }
    return { data: draft, headers: { 'x-branding-revision': revision } }
  })
  const patch = vi.spyOn(api, 'patch').mockResolvedValue({ data: draft })
  renderWithProviders(<WebReiwaPage />)
  const field = await screen.findByLabelText('Logo')
  fireEvent.change(field, { target: { value: '/uploads/branding/live.png' } })
  await waitFor(() => expect(screen.getByRole('button', { name: 'Undo change' })).toBeEnabled())
  await click('Undo change')
  expect(logo()).toHaveValue('')
  await click('Redo change')
  expect(logo()).toHaveValue('/uploads/branding/live.png')
  await click('Versions & compare')
  await click('Tablet')
  expect(screen.getAllByText('768')).toHaveLength(2)
  await click('Desktop')
  expect(screen.getAllByText('1200')).toHaveLength(2)
  await userEvent.setup().click(screen.getByRole('tab', { name: 'History' }))
  await click('Compare')
  await click('Load into editor')
  expect(logo()).toHaveValue('/uploads/branding/previous.png')
  expect(patch).not.toHaveBeenCalled()
  await click('Save')
  await waitFor(() =>
    expect(patch).toHaveBeenCalledWith(
      '/admin/settings/branding',
      { logoUrl: '/uploads/branding/previous.png' },
      { headers: { 'X-Branding-Revision': revision } },
    ),
  )
}, 30000)

it('keeps unsaved changes on conflict and only retries against a refreshed baseline on request', async () => {
  let fresh = false
  vi.spyOn(api, 'get').mockImplementation(async () => ({
    data: { ...draft, brandName: fresh ? 'Another administrator' : 'Original' },
    headers: { 'x-branding-revision': fresh ? 'b'.repeat(64) : revision },
  }))
  const patch = vi
    .spyOn(api, 'patch')
    .mockRejectedValueOnce({ response: { status: 409 } })
    .mockResolvedValue({ data: draft })
  renderWithProviders(<WebReiwaPage />)
  const field = await screen.findByLabelText('Logo')
  fireEvent.change(field, { target: { value: '/uploads/branding/edited.png' } })
  await click('Save')
  const refresh = await screen.findByRole('button', { name: 'Refresh and keep edits' })
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  fresh = true
  fireEvent.click(refresh)
  await screen.findByDisplayValue('Another administrator')
  expect(logo()).toHaveValue('/uploads/branding/edited.png')
  await click('Save')
  await waitFor(() =>
    expect(patch).toHaveBeenLastCalledWith(
      '/admin/settings/branding',
      { logoUrl: '/uploads/branding/edited.png' },
      { headers: { 'X-Branding-Revision': 'b'.repeat(64) } },
    ),
  )
}, 30000)

it('does not silently rebase a dirty draft when a background invalidation gets a newer revision', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  let fresh = false
  vi.spyOn(api, 'get').mockImplementation(async () => ({
    data: {
      ...draft,
      brandName: fresh ? 'Concurrent brand' : 'Baseline',
      logoUrl: fresh ? '/uploads/branding/other.png' : null,
    },
    headers: { 'x-branding-revision': fresh ? 'b'.repeat(64) : revision },
  }))
  const patch = vi.spyOn(api, 'patch').mockResolvedValue({ data: draft })
  renderWithProviders(
    <QueryClientProvider client={client}>
      <WebReiwaPage />
    </QueryClientProvider>,
  )
  await screen.findByDisplayValue('Baseline')
  fireEvent.change(logo(), { target: { value: '/uploads/branding/mine.png' } })
  fresh = true
  await act(async () => {
    await client.invalidateQueries({ queryKey: ['admin', 'branding'] })
  })
  const refresh = await screen.findByRole('button', { name: 'Refresh and keep edits' })
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  expect(logo()).toHaveValue('/uploads/branding/mine.png')
  expect(screen.getByDisplayValue('Baseline')).toBeInTheDocument()
  await click('Save')
  expect(patch).not.toHaveBeenCalled()
  fireEvent.click(refresh)
  await screen.findByDisplayValue('Concurrent brand')
  expect(logo()).toHaveValue('/uploads/branding/mine.png')
  await click('Save')
  await waitFor(() =>
    expect(patch).toHaveBeenLastCalledWith(
      '/admin/settings/branding',
      { logoUrl: '/uploads/branding/mine.png' },
      { headers: { 'X-Branding-Revision': 'b'.repeat(64) } },
    ),
  )
}, 30000)
