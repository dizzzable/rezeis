import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { renderWithProviders } from '@/test/test-utils'
import { api } from '@/lib/api'
import { usePermissionStore } from '@/features/rbac'

import { BrandingTab } from './settings-page'

/**
 * «ЭКРАН ВХОДА» in Settings → Branding (owner, 04.12.2026): which blocks the
 * cabinet's sign-in and sign-up show, the operator's own two texts, and the
 * shape of the sheet.
 *
 * Stored as ONE nested object in `Settings.platformPolicy.entry`; the panel sends
 * the whole object on every save and the server merges it key by key, so a
 * control this SPA does not know cannot be reset by an older build.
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

function settingsWithEntry(entry: Record<string, unknown> | undefined) {
  return { platformBranding: { projectName: 'Rezeis', entry } }
}

beforeEach(() => {
  vi.mocked(api.patch).mockReset()
  vi.mocked(api.patch).mockResolvedValue({ data: {} })
  grant(['settings:view', 'settings:edit'])
})

afterEach(() => {
  grant([])
})

describe('Settings → Branding: the entry screen', () => {
  it('draws the shipped composition when the stored section is absent', () => {
    renderWithProviders(<BrandingTab settings={settingsWithEntry(undefined)} />)

    for (const name of ['Logo above the form', 'Line under the heading', 'Sign-in providers', 'Support capsule']) {
      expect(screen.getByRole('switch', { name }), `${name} is not on the card`).toHaveAttribute(
        'aria-checked',
        'true',
      )
    }
    expect(screen.getByTestId('entry-screen-preview-sheet')).toHaveAttribute('data-sheet', 'glass')
  })

  it('shows what is stored, and saves the whole section back', async () => {
    const user = userEvent.setup()
    renderWithProviders(
      <BrandingTab
        settings={settingsWithEntry({
          showLogo: false,
          showProviders: false,
          showSupport: false,
          showCreateAccount: false,
          title: 'Вход в кабинет',
          subtitle: 'Только для клиентов',
          sheet: 'none',
          width: 'wide',
          density: 'compact',
        })}
      />,
    )

    expect(screen.getByRole('switch', { name: 'Logo above the form' })).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByRole('switch', { name: 'Sign-in providers' })).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByDisplayValue('Вход в кабинет')).toBeInTheDocument()
    expect(screen.getByTestId('entry-screen-preview-sheet')).toHaveAttribute('data-sheet', 'none')

    // Turn the providers back on and save: the payload carries the WHOLE
    // section, including the keys this test never touched.
    await user.click(screen.getByRole('switch', { name: 'Sign-in providers' }))
    await user.click(screen.getByRole('button', { name: 'Save Branding' }))

    expect(api.patch).toHaveBeenCalledTimes(1)
    const body = vi.mocked(api.patch).mock.calls[0]?.[1] as {
      platformBranding: {
        entry: Record<string, unknown>
        pricingDisplay: Record<string, unknown>
      }
    }
    // The price display travels with the same save, and defaults to the
    // shipped pair: the period total, no monthly rate.
    expect(body.platformBranding.pricingDisplay).toEqual({ emr: false, showPeriodTotal: true })
    expect(body.platformBranding.entry).toEqual({
      showLogo: false,
      showSubtitle: true,
      title: 'Вход в кабинет',
      subtitle: 'Только для клиентов',
      showCreateAccount: false,
      showProviders: true,
      showSupport: false,
      sheet: 'none',
      width: 'wide',
      density: 'compact',
      // The desktop pair and its visual: classic unless the operator says so.
      format: 'classic',
      side: 'left',
      visual: 'none',
      mediaUrl: null,
      mediaScrim: 35,
      showMarkers: true,
      showRoutes: false,
      // Unset colours travel as null: «как у маркеров», not a white of their own.
      labelColor: null,
      routeColor: null,
      // Empty — the shipped set of places; normal — the shipped speed.
      markerCountries: [],
      routeSpeed: 'normal',
    })
  })

  it('sends `null` for an emptied text, never an empty heading', async () => {
    const user = userEvent.setup()
    renderWithProviders(<BrandingTab settings={settingsWithEntry({ title: 'Своё', subtitle: 'Своё' })} />)

    await user.clear(screen.getAllByDisplayValue('Своё')[0]!)
    await user.click(screen.getByRole('button', { name: 'Save Branding' }))

    const body = vi.mocked(api.patch).mock.calls[0]?.[1] as {
      platformBranding: { entry: Record<string, unknown> }
    }
    expect(body.platformBranding.entry['title']).toBeNull()
  })

  it('lets nobody without settings:edit touch the section', () => {
    grant(['settings:view'])
    renderWithProviders(<BrandingTab settings={settingsWithEntry(undefined)} />)

    for (const name of ['Logo above the form', 'Sign-in providers', 'Support capsule']) {
      expect(screen.getByRole('switch', { name })).toBeDisabled()
    }
    expect(screen.getByRole('button', { name: 'Save Branding' })).toBeDisabled()
  })
})
