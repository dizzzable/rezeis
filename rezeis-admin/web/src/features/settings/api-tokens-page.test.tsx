import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { usePermissionStore } from '@/features/rbac'
import { loadFeatureBundle } from '@/i18n/i18n'
import { renderWithProviders } from '@/test/test-utils'
import { settingsApi } from './settings-api'
import { ApiTokensPage } from './api-tokens-page'

describe('ApiTokensPage RBAC gating', () => {
  beforeAll(async () => {
    await loadFeatureBundle('platformSettings')
  })

  beforeEach(() => {
    usePermissionStore.getState().reset()
    vi.restoreAllMocks()
  })

  it('does not fetch or render token management controls without api_tokens:view', async () => {
    const listSpy = vi.spyOn(settingsApi, 'listApiTokens').mockResolvedValue([])
    grantPermissions([])

    renderWithProviders(<ApiTokensPage />)

    expect(await screen.findByText('API token access is restricted')).toBeInTheDocument()
    expect(listSpy).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Create API token' })).not.toBeInTheDocument()
  })

  it('shows read-only token list when create and delete grants are absent', async () => {
    vi.spyOn(settingsApi, 'listApiTokens').mockResolvedValue([
      {
        id: 'token-1',
        name: 'Reiwa',
        prefix: 'abcdef',
        audience: 'rezeis-internal-api',
        createdBy: 'admin-1',
        lastUsedAt: null,
        expiresAt: '2026-12-01T00:00:00.000Z',
        createdAt: '2026-06-03T00:00:00.000Z',
      },
    ])
    grantPermissions([{ resource: 'api_tokens', action: 'view' }])

    renderWithProviders(<ApiTokensPage />)

    expect(await screen.findByText('Reiwa')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Create API token' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Revoke' })).not.toBeInTheDocument()
  })

  it('shows create and revoke controls only with matching grants', async () => {
    vi.spyOn(settingsApi, 'listApiTokens').mockResolvedValue([
      {
        id: 'token-1',
        name: 'Reiwa',
        prefix: 'abcdef',
        audience: 'rezeis-internal-api',
        createdBy: 'admin-1',
        lastUsedAt: null,
        expiresAt: '2026-12-01T00:00:00.000Z',
        createdAt: '2026-06-03T00:00:00.000Z',
      },
    ])
    grantPermissions([
      { resource: 'api_tokens', action: 'view' },
      { resource: 'api_tokens', action: 'create' },
      { resource: 'api_tokens', action: 'delete' },
    ])

    renderWithProviders(<ApiTokensPage />)

    expect(await screen.findByText('Reiwa')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Create API token' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Revoke' })).toBeInTheDocument()
  })

  it('names the one-time API token copy action for assistive technology', async () => {
    const user = userEvent.setup()
    vi.spyOn(settingsApi, 'listApiTokens').mockResolvedValue([])
    vi.spyOn(settingsApi, 'createApiToken').mockResolvedValue({
      id: 'token-1',
      name: 'Reiwa',
      token: 'ruid.test.secret',
      prefix: 'ruid',
      expiresAt: '2026-12-01T00:00:00.000Z',
      createdAt: '2026-06-03T00:00:00.000Z',
    })
    grantPermissions([
      { resource: 'api_tokens', action: 'view' },
      { resource: 'api_tokens', action: 'create' },
    ])

    renderWithProviders(<ApiTokensPage />)

    await user.type(screen.getByLabelText('Token name'), 'Reiwa')
    // Issuing a token is a step-up action: the server chooses the factor, and
    // with no 2FA enrolled the field asks for the current password.
    await user.type(await screen.findByLabelText('Your current password'), 'Q7v!mZ2#rT9p')
    await user.click(screen.getByRole('button', { name: 'Create API token' }))

    expect(await screen.findByRole('button', { name: 'Copy' })).toBeInTheDocument()
  })

  it('warns before expiry instead of only after the token has stopped working', async () => {
    // B6: the badge used to appear only once `expiresAt` was already in the
    // past, i.e. after the cabinet or the bot had started failing auth.
    vi.spyOn(settingsApi, 'listApiTokens').mockResolvedValue([
      {
        id: 'token-1',
        name: 'Reiwa',
        prefix: 'abcdef',
        expiresAt: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString(),
        createdAt: '2026-06-03T00:00:00.000Z',
      },
    ])
    grantPermissions([{ resource: 'api_tokens', action: 'view' }])

    renderWithProviders(<ApiTokensPage />)

    expect(await screen.findByText('Expiring soon: 1')).toBeInTheDocument()
    expect(screen.getByText('Expires in 5 d.')).toBeInTheDocument()
  })

  it('sends the chosen lifetime with the create request', async () => {
    const user = userEvent.setup()
    vi.spyOn(settingsApi, 'listApiTokens').mockResolvedValue([])
    const createSpy = vi.spyOn(settingsApi, 'createApiToken').mockResolvedValue({
      id: 'token-1',
      name: 'Monitor',
      token: 'secret',
      prefix: 'sec',
      expiresAt: '2026-12-01T00:00:00.000Z',
      createdAt: '2026-06-03T00:00:00.000Z',
    })
    grantPermissions([
      { resource: 'api_tokens', action: 'view' },
      { resource: 'api_tokens', action: 'create' },
    ])

    renderWithProviders(<ApiTokensPage />)

    await user.type(screen.getByLabelText('Token name'), 'Monitor')
    await user.type(await screen.findByLabelText('Your current password'), 'Q7v!mZ2#rT9p')
    await user.click(screen.getByRole('button', { name: 'Create API token' }))

    await vi.waitFor(() =>
      expect(createSpy).toHaveBeenCalledWith(
        { name: 'Monitor', expiresInDays: 180, confirmPassword: 'Q7v!mZ2#rT9p' },
        expect.anything(),
      ),
    )
  })

  it('refuses to issue a token without the step-up credential', async () => {
    const user = userEvent.setup()
    vi.spyOn(settingsApi, 'listApiTokens').mockResolvedValue([])
    const createSpy = vi.spyOn(settingsApi, 'createApiToken').mockResolvedValue({
      id: 'token-1',
      name: 'Monitor',
      token: 'secret',
      prefix: 'sec',
      expiresAt: '2026-12-01T00:00:00.000Z',
      createdAt: '2026-06-03T00:00:00.000Z',
    })
    grantPermissions([
      { resource: 'api_tokens', action: 'view' },
      { resource: 'api_tokens', action: 'create' },
    ])

    renderWithProviders(<ApiTokensPage />)

    await user.type(screen.getByLabelText('Token name'), 'Monitor')
    await user.click(screen.getByRole('button', { name: 'Create API token' }))

    // The request is not sent at all: a token is a credential for every
    // internal route, and the server would answer 401 without the factor.
    await screen.findByLabelText('Your current password')
    expect(createSpy).not.toHaveBeenCalled()
  })
})

function grantPermissions(permissions: ReadonlyArray<{ resource: string; action: 'view' | 'create' | 'delete' }>): void {
  usePermissionStore.setState({
    loaded: true,
    loading: false,
    granted: new Set(permissions.map((permission) => `${permission.resource}:${permission.action}`)),
    mustChangePassword: false,
    role: 'ADMIN',
    rbacRoleId: 'role-1',
    error: null,
  })
}
