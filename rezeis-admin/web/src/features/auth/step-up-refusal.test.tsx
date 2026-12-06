import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { usePermissionStore } from '@/features/rbac'
import { ApiTokensPage } from '@/features/settings/api-tokens-page'
import { settingsApi } from '@/features/settings/settings-api'
import { i18n, loadFeatureBundle } from '@/i18n/i18n'
import { renderWithProviders } from '@/test/test-utils'

import { stepUpRefusalMessage } from './step-up-field'

const toastError = vi.hoisted(() => vi.fn())
vi.mock('sonner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('sonner')>()
  return { ...actual, toast: { ...actual.toast, error: toastError, success: vi.fn() } }
})

const refusal = (factor: string) => ({
  response: { status: 401, data: { code: 'reauth_failed', factor, message: 'Re-authentication failed' } },
})

describe('stepUpRefusalMessage', () => {
  it('names the factor that was wrong', () => {
    expect(stepUpRefusalMessage(refusal('password'), i18n.t)).toBe('Wrong password')
    expect(stepUpRefusalMessage(refusal('totp'), i18n.t)).toBe('Wrong 2FA code')
  })

  it('stays silent for every other error, so the caller keeps its own wording', () => {
    expect(stepUpRefusalMessage(null, i18n.t)).toBeNull()
    expect(stepUpRefusalMessage(new Error('boom'), i18n.t)).toBeNull()
    expect(stepUpRefusalMessage({ response: { data: { code: 'reauth_required', factor: 'password' } } }, i18n.t)).toBeNull()
    expect(stepUpRefusalMessage({ response: { data: { code: 'other' } } }, i18n.t)).toBeNull()
  })
})

describe('API token creation with a wrong password', () => {
  beforeAll(async () => {
    await loadFeatureBundle('platformSettings')
  })
  beforeEach(() => {
    usePermissionStore.getState().reset()
    vi.restoreAllMocks()
    toastError.mockReset()
  })

  it('says the password is wrong instead of the generic failure', async () => {
    const user = userEvent.setup()
    vi.spyOn(settingsApi, 'listApiTokens').mockResolvedValue([])
    vi.spyOn(settingsApi, 'createApiToken').mockRejectedValue(refusal('password'))
    usePermissionStore.setState({
      loaded: true,
      loading: false,
      granted: new Set(['api_tokens:view', 'api_tokens:create']),
      mustChangePassword: false,
      role: 'ADMIN',
      rbacRoleId: 'role-1',
      error: null,
    })

    renderWithProviders(<ApiTokensPage />)
    await user.type(screen.getByLabelText('Token name'), 'Monitor')
    await user.type(await screen.findByLabelText('Your current password'), 'wrong-one')
    await user.click(screen.getByRole('button', { name: 'Create API token' }))

    await vi.waitFor(() => expect(toastError).toHaveBeenCalledWith('Wrong password'))
  })
})
