import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { renderWithProviders } from '@/test/test-utils'
import { api } from '@/lib/api'
import { usePermissionStore } from '@/features/rbac'
import { i18n } from '@/i18n/i18n'
import { en } from '@/i18n/en'
import { ru } from '@/i18n/ru'

import { BrandingTab } from './settings-page'

/**
 * «Регистрация и вход по e-mail» — the operator's switch in the Branding card of
 * Settings, beside the cabinet's other sign-in policy. Stored in
 * `Settings.platformPolicy.emailRegistration`, default OFF.
 */

vi.mock('@/lib/api', () => ({
  api: { get: vi.fn(), patch: vi.fn() },
}))

function grant(tokens: readonly string[]): void {
  usePermissionStore.setState({
    loaded: true,
    loading: false,
    granted: new Set(tokens),
    mustChangePassword: false,
    // Not 'DEV': that role short-circuits every check.
    role: 'ADMIN',
    rbacRoleId: null,
    error: null,
  })
}

const SWITCH = 'Sign-up and sign-in by e-mail'

beforeEach(() => {
  vi.mocked(api.patch).mockReset()
  vi.mocked(api.patch).mockResolvedValue({ data: {} })
})

afterEach(() => {
  grant([])
})

describe('Settings → Branding: sign-up and sign-in by e-mail', () => {
  it('is OFF when the stored settings say nothing, and saves the operator’s ON', async () => {
    grant(['settings:view', 'settings:edit'])
    const user = userEvent.setup()
    renderWithProviders(<BrandingTab settings={{ platformBranding: { projectName: 'Rezeis' } }} />)

    const toggle = screen.getByRole('switch', { name: SWITCH })
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    await user.click(screen.getByRole('button', { name: 'Save Branding' }))

    expect(api.patch).toHaveBeenCalledTimes(1)
    expect(api.patch).toHaveBeenCalledWith('/admin/settings/platform', {
      platformBranding: expect.objectContaining({ emailRegistration: true, projectName: 'Rezeis' }),
    })
  })

  it('shows a stored ON as ON', () => {
    grant(['settings:view', 'settings:edit'])
    renderWithProviders(<BrandingTab settings={{ platformBranding: { emailRegistration: true } }} />)
    expect(screen.getByRole('switch', { name: SWITCH })).toHaveAttribute('aria-checked', 'true')
  })

  it('sends nothing without settings:edit — the switch and the save are disabled', async () => {
    grant(['settings:view'])
    const user = userEvent.setup()
    renderWithProviders(<BrandingTab settings={{ platformBranding: {} }} />)

    const toggle = screen.getByRole('switch', { name: SWITCH })
    const save = screen.getByRole('button', { name: 'Save Branding' })
    expect(toggle).toBeDisabled()
    expect(save).toBeDisabled()
    await user.click(toggle)
    await user.click(save)
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    expect(api.patch).not.toHaveBeenCalled()
  })
})

describe('the label and hint in both languages', () => {
  beforeEach(() => {
    i18n.addResourceBundle('ru', 'translation', ru, true, true)
    i18n.addResourceBundle('en', 'translation', en, true, true)
  })

  it('says what the switch turns on, and that the login path stays', () => {
    expect(i18n.t('settingsPage.branding.emailRegistration', { lng: 'ru' })).toBe(
      'Регистрация и вход по e-mail',
    )
    expect(i18n.t('settingsPage.branding.emailRegistration', { lng: 'en' })).toBe(SWITCH)

    const russian = i18n.t('settingsPage.branding.emailRegistrationHint', { lng: 'ru' })
    expect(russian).toContain('при регистрации обязательна почта')
    expect(russian).toContain('вместо логина можно ввести почту')
    expect(russian).toContain('Вход по логину работает всегда')

    const english = i18n.t('settingsPage.branding.emailRegistrationHint', { lng: 'en' })
    expect(english).toContain('sign-up requires an e-mail')
    expect(english).toContain('accepts an e-mail in place of the login')
    expect(english).toContain('Signing in with the login keeps working')
  })
})
