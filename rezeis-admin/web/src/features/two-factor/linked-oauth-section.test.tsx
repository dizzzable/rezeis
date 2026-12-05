import { beforeAll, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { api } from '@/lib/api'
import { loadFeatureBundle } from '@/i18n/i18n'
import { renderWithProviders } from '@/test/test-utils'
import { LinkedOAuthSection } from './two-factor-page'

/**
 * B5 — the linked identities are visible and revocable from the panel.
 * A2 — linking starts a redirect and demands the current password first.
 */
vi.mock('@/lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))

beforeAll(async () => {
  await loadFeatureBundle('twoFactor')
  vi.mocked(api.get).mockResolvedValue({
    data: [
      {
        id: 'link-1',
        providerType: 'GITHUB',
        providerUserId: 'github-42',
        providerEmail: 'root@example.com',
        providerName: 'root',
        linkedAt: '2026-12-05T10:00:00.000Z',
        lastUsedAt: null,
      },
    ],
  })
  vi.mocked(api.delete).mockResolvedValue({ data: { ok: true } })
  vi.mocked(api.post).mockResolvedValue({
    // A hash-only target keeps jsdom from attempting a real navigation.
    data: { url: '#oauth-link-started' },
  })
})

describe('linked OAuth identities', () => {
  it('lists the linked provider and revokes it from the panel', async () => {
    const user = userEvent.setup()
    renderWithProviders(<LinkedOAuthSection />)

    expect(await screen.findByText('GITHUB')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Unlink GITHUB' }))

    await waitFor(() =>
      expect(vi.mocked(api.delete)).toHaveBeenCalledWith('/admin/oauth/links/GITHUB'),
    )
  })

  it('asks for the current password before starting the link redirect', async () => {
    const user = userEvent.setup()
    renderWithProviders(<LinkedOAuthSection />)

    await user.click(await screen.findByRole('button', { name: 'Link GitHub' }))
    await user.type(screen.getByLabelText('Current password'), 'current-password')
    await user.click(screen.getByRole('button', { name: 'Continue to GitHub' }))

    await waitFor(() =>
      expect(vi.mocked(api.post)).toHaveBeenCalledWith(
        '/admin/oauth/links/GITHUB/authorize',
        { password: 'current-password' },
        { submitsCredential: true },
      ),
    )
  })
})
