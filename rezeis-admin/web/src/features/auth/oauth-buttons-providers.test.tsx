import { beforeAll, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'

import { api } from '@/lib/api'
import { renderWithProviders } from '@/test/test-utils'
import { OAuthButtons } from './oauth-buttons'

/**
 * A1 — the sign-in page only offers a provider it can actually finish with.
 *
 * Every provider except GitHub navigated to
 * `/api/admin/oauth/<type>/authorize`, a route that is not registered; Telegram
 * was a stub that posted an empty body to the verify route. Even if an older
 * server answered with such a provider, this component must not render the
 * dead button.
 */
vi.mock('./auth-provider', () => ({ useAuth: () => ({ login: vi.fn() }) }))
vi.mock('@/lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))

beforeAll(() => {
  vi.mocked(api.get).mockResolvedValue({
    data: [
      { type: 'GITHUB', displayName: 'GitHub', isEnabled: true },
      { type: 'YANDEX', displayName: 'Yandex', isEnabled: true },
      { type: 'TELEGRAM', displayName: 'Telegram', isEnabled: true },
    ],
  })
})

describe('sign-in provider buttons', () => {
  it('renders the implemented provider and hides the rest', async () => {
    renderWithProviders(<OAuthButtons />)

    expect(await screen.findByRole('button', { name: /Continue with GitHub/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Continue with Yandex/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Continue with Telegram/ })).not.toBeInTheDocument()
  })
})
