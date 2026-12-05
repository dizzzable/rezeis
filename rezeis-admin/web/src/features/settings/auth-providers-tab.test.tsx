import { describe, expect, it, vi, beforeEach } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { usePermissionStore } from '@/features/rbac'
import { api } from '@/lib/api'
import { renderWithProviders } from '@/test/test-utils'
import AuthProvidersTab from './auth-providers-tab'

describe('AuthProvidersTab RBAC gating', () => {
  beforeEach(() => {
    usePermissionStore.getState().reset()
    vi.restoreAllMocks()
  })

  it('does not fetch or render OAuth provider controls without auth_providers:view', async () => {
    const getSpy = vi.spyOn(api, 'get').mockResolvedValue({ data: [] })
    grantPermissions([])

    renderWithProviders(<AuthProvidersTab />)

    expect(await screen.findByText('Authentication provider access is restricted')).toBeInTheDocument()
    expect(getSpy).not.toHaveBeenCalled()
    expect(screen.queryByText('GitHub')).not.toBeInTheDocument()
  })

  it('shows provider status read-only when edit grant is absent', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: [providerConfig()] })
    grantPermissions([{ resource: 'auth_providers', action: 'view' }])

    renderWithProviders(<AuthProvidersTab />)

    expect(await screen.findByText('GitHub')).toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: 'Toggle GitHub' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument()
  })

  it('shows provider edit controls only with auth_providers:edit', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: [providerConfig()] })
    grantPermissions([
      { resource: 'auth_providers', action: 'view' },
      { resource: 'auth_providers', action: 'edit' },
    ])

    renderWithProviders(<AuthProvidersTab />)

    expect(await screen.findByText('GitHub')).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Toggle GitHub' })).toBeInTheDocument()
  })

  it('blocks invalid OAuth provider settings before submitting', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'get').mockResolvedValue({ data: [providerConfig()] })
    const putSpy = vi.spyOn(api, 'put').mockResolvedValue({ data: providerConfig() })
    grantPermissions([
      { resource: 'auth_providers', action: 'view' },
      { resource: 'auth_providers', action: 'edit' },
    ])

    renderWithProviders(<AuthProvidersTab />)

    await user.click(await screen.findByRole('button', { name: /GitHub/ }))
    await user.clear(screen.getByPlaceholderText('admin@example.com, dev@example.com'))
    await user.type(screen.getByPlaceholderText('admin@example.com, dev@example.com'), 'bad-email')
    await user.clear(screen.getByPlaceholderText('https://api.example.com'))
    await user.type(screen.getByPlaceholderText('https://api.example.com'), 'not-a-url')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByText('Enter valid email addresses separated by commas.')).toBeInTheDocument()
    expect(screen.getByText('Enter a valid HTTP(S) URL.')).toBeInTheDocument()
    expect(putSpy).not.toHaveBeenCalled()
  })

  it('refuses to enable a provider whose sign-in flow does not exist', async () => {
    // A1: only GitHub has a registered authorize/callback pair. Enabling a card
    // without one put a button on the sign-in page that navigated to a 404.
    vi.spyOn(api, 'get').mockResolvedValue({
      data: [{ ...providerConfig(), type: 'YANDEX', displayName: 'Yandex' }],
    })
    grantPermissions([
      { resource: 'auth_providers', action: 'view' },
      { resource: 'auth_providers', action: 'edit' },
    ])

    renderWithProviders(<AuthProvidersTab />)

    expect(await screen.findByText('Yandex')).toBeInTheDocument()
    expect(screen.getByText('Sign-in not implemented')).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Toggle Yandex' })).toBeDisabled()
  })

  it('submits normalized OAuth provider settings after validation passes', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'get').mockResolvedValue({ data: [providerConfig()] })
    const putSpy = vi.spyOn(api, 'put').mockResolvedValue({ data: providerConfig() })
    grantPermissions([
      { resource: 'auth_providers', action: 'view' },
      { resource: 'auth_providers', action: 'edit' },
    ])

    renderWithProviders(<AuthProvidersTab />)

    await user.click(await screen.findByRole('button', { name: /GitHub/ }))
    await user.clear(screen.getByPlaceholderText('admin@example.com, dev@example.com'))
    await user.type(screen.getByPlaceholderText('admin@example.com, dev@example.com'), ' ops@example.com, dev@example.com ')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    expect(putSpy).toHaveBeenCalledWith('/admin/oauth/config/GITHUB', expect.objectContaining({
      allowedEmails: ['ops@example.com', 'dev@example.com'],
      backendDomain: 'https://api.example.com',
      frontendDomain: 'admin.example.com',
    }))
  })
})

function grantPermissions(permissions: ReadonlyArray<{ resource: string; action: 'view' | 'edit' }>): void {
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

function providerConfig() {
  return {
    id: 'provider-1',
    type: 'GITHUB',
    isEnabled: false,
    displayName: 'GitHub',
    clientId: 'client-id',
    frontendDomain: 'admin.example.com',
    backendDomain: 'https://api.example.com',
    authorizationUrl: null,
    tokenUrl: null,
    realm: null,
    providerDomain: null,
    usePkce: false,
    allowedEmails: [],
    allowedTelegramIds: [],
  }
}
