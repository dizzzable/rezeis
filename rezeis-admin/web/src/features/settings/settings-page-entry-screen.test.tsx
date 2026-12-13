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
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn() },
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
  vi.mocked(api.post).mockReset()
  grant(['settings:view', 'settings:edit'])
})

afterEach(() => {
  grant([])
})

async function openTab(name: 'Entry screen' | 'Planet and routes' | 'Project and access') {
  await userEvent.click(screen.getByRole('tab', { name }))
}

describe('Settings → Branding: the entry screen', () => {
  it('keeps a single draft across all tabs and saves it in one request', async () => {
    const user = userEvent.setup()
    renderWithProviders(<BrandingTab settings={settingsWithEntry({ format: 'split', visual: 'globe' })} />)
    await user.type(screen.getByRole('textbox', { name: 'Project Name' }), ' VPN')
    await openTab('Entry screen')
    await user.click(screen.getByRole('switch', { name: 'Logo above the form' }))
    await openTab('Planet and routes')
    await user.click(screen.getByRole('switch', { name: 'Country cards under the planet' }))
    await openTab('Project and access')
    expect(screen.getByRole('textbox', { name: 'Project Name' })).toHaveValue('Rezeis VPN')
    expect(api.patch).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Save Branding' }))
    expect(api.patch).toHaveBeenCalledTimes(1)
    expect(api.patch).toHaveBeenCalledWith('/admin/settings/platform', {
      platformBranding: expect.objectContaining({
        projectName: 'Rezeis VPN',
        entry: expect.objectContaining({ showLogo: false, placeStrip: false }),
      }),
    })
  })

  it('draws the shipped composition when the stored section is absent', async () => {
    renderWithProviders(<BrandingTab settings={settingsWithEntry(undefined)} />)
    await openTab('Entry screen')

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

    await openTab('Entry screen')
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
      // Never stored here: off, the shipped value.
      showTariffs: false,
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
      planetSize: 100,
      placeStrip: true,
      showRoutes: false,
      // Unset colours travel as null: «как у маркеров», not a white of their own.
      labelColor: null,
      routeColor: null,
      // Empty — the shipped set of places; normal — the shipped speed.
      places: [],
      routeSpeed: 'normal',
    })
  })

  it('sends `null` for an emptied text, never an empty heading', async () => {
    const user = userEvent.setup()
    renderWithProviders(<BrandingTab settings={settingsWithEntry({ title: 'Своё', subtitle: 'Своё' })} />)
    await openTab('Entry screen')

    await user.clear(screen.getAllByDisplayValue('Своё')[0]!)
    await user.click(screen.getByRole('button', { name: 'Save Branding' }))

    const body = vi.mocked(api.patch).mock.calls[0]?.[1] as {
      platformBranding: { entry: Record<string, unknown> }
    }
    expect(body.platformBranding.entry['title']).toBeNull()
  })

  it('lets nobody without settings:edit touch the section', async () => {
    grant(['settings:view'])
    renderWithProviders(<BrandingTab settings={settingsWithEntry(undefined)} />)
    expect(screen.getByRole('textbox', { name: 'Project Name' })).toBeDisabled()
    await openTab('Entry screen')

    for (const name of ['Logo above the form', 'Sign-in providers', 'Support capsule']) {
      expect(screen.getByRole('switch', { name })).toBeDisabled()
    }
    expect(screen.getByRole('button', { name: 'Save Branding' })).toBeDisabled()
  })

  it('uploads a clip into the media field and saves the path the panel returned', async () => {
    // A phone-recorded loop is 70–100 MB, so the field cannot be URL-only: the
    // operator picks the file here and the panel stores it (`/uploads/branding`
    // — the cabinet relays those paths from its own origin, video included).
    vi.mocked(api.post).mockResolvedValue({ data: { url: '/uploads/branding/a1b2c3.mp4' } })
    const user = userEvent.setup()
    renderWithProviders(
      <BrandingTab settings={settingsWithEntry({ format: 'split', visual: 'media' })} />,
    )

    await openTab('Entry screen')
    const input = document.querySelector<HTMLInputElement>('[data-entry-media-input]')
    expect(input).not.toBeNull()
    await user.upload(input!, new File(['clip'], 'loop.mp4', { type: 'video/mp4' }))

    expect(api.post).toHaveBeenCalledTimes(1)
    expect(vi.mocked(api.post).mock.calls[0]?.[0]).toBe(
      '/admin/settings/branding/auth-background-upload',
    )
    expect(screen.getByDisplayValue('/uploads/branding/a1b2c3.mp4')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Save Branding' }))
    const body = vi.mocked(api.patch).mock.calls[0]?.[1] as {
      platformBranding: { entry: Record<string, unknown> }
    }
    expect(body.platformBranding.entry['mediaUrl']).toBe('/uploads/branding/a1b2c3.mp4')
  })

  it('refuses a file the server would not take, without spending the round trip', async () => {
    const user = userEvent.setup()
    renderWithProviders(
      <BrandingTab settings={settingsWithEntry({ format: 'split', visual: 'media' })} />,
    )

    await openTab('Entry screen')
    const input = document.querySelector<HTMLInputElement>('[data-entry-media-input]')!
    await user.upload(input, new File(['x'], 'notes.txt', { type: 'text/plain' }))

    expect(api.post).not.toHaveBeenCalled()
  })
})

describe('Settings → Branding: «Показывать тарифы гостям»', () => {
  it('is off on an install that never set it, and saves false', async () => {
    const user = userEvent.setup()
    renderWithProviders(<BrandingTab settings={settingsWithEntry(undefined)} />)

    await openTab('Entry screen')
    expect(screen.getByRole('switch', { name: 'Show plans to guests' })).toHaveAttribute('aria-checked', 'false')
    await user.click(screen.getByRole('button', { name: 'Save Branding' }))
    const body = vi.mocked(api.patch).mock.calls[0]?.[1] as { platformBranding: { entry: Record<string, unknown> } }
    expect(body.platformBranding.entry['showTariffs']).toBe(false)
  })

  it('shows what is stored and sends the operator’s choice with the section', async () => {
    const user = userEvent.setup()
    renderWithProviders(<BrandingTab settings={settingsWithEntry({ showTariffs: false })} />)

    await openTab('Entry screen')
    await user.click(screen.getByRole('switch', { name: 'Show plans to guests' }))
    expect(screen.getByRole('switch', { name: 'Show plans to guests' })).toHaveAttribute('aria-checked', 'true')
    await user.click(screen.getByRole('button', { name: 'Save Branding' }))
    const body = vi.mocked(api.patch).mock.calls[0]?.[1] as { platformBranding: { entry: Record<string, unknown> } }
    expect(body.platformBranding.entry['showTariffs']).toBe(true)
  })

  it('cannot be switched without the right to edit settings', async () => {
    grant(['settings:view'])
    renderWithProviders(<BrandingTab settings={settingsWithEntry({ showTariffs: true })} />)

    await openTab('Entry screen')
    const toggle = screen.getByRole('switch', { name: 'Show plans to guests' })
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    expect(toggle).toBeDisabled()
  })
})

describe('Settings → Branding: the planet’s size and the strip of countries', () => {
  type Body = { platformBranding: { entry: Record<string, unknown> } }
  const savedEntry = (): Record<string, unknown> =>
    (vi.mocked(api.patch).mock.calls[0]?.[1] as Body).platformBranding.entry

  it('shows the shipped look on an install that never set them, and saves it unchanged', async () => {
    const user = userEvent.setup()
    renderWithProviders(<BrandingTab settings={settingsWithEntry({ format: 'split' })} />)

    await openTab('Planet and routes')
    expect(screen.getByRole('slider', { name: 'Planet size' })).toHaveAttribute('aria-valuenow', '100')
    expect(screen.getByRole('switch', { name: 'Country cards under the planet' })).toHaveAttribute('aria-checked', 'true')
    await user.click(screen.getByRole('button', { name: 'Save Branding' }))
    expect(savedEntry()['planetSize']).toBe(100)
    expect(savedEntry()['placeStrip']).toBe(true)
  })

  it('sends what the operator chose', async () => {
    const user = userEvent.setup()
    renderWithProviders(
      <BrandingTab settings={settingsWithEntry({ format: 'split', planetSize: 120, placeStrip: true })} />,
    )

    await openTab('Planet and routes')
    const slider = screen.getByRole('slider', { name: 'Planet size' })
    expect(slider).toHaveAttribute('aria-valuenow', '120')
    slider.focus()
    await user.keyboard('{ArrowRight}')
    expect(slider).toHaveAttribute('aria-valuenow', '121')
    await user.click(screen.getByRole('switch', { name: 'Country cards under the planet' }))
    await user.click(screen.getByRole('button', { name: 'Save Branding' }))
    expect(savedEntry()['planetSize']).toBe(121)
    expect(savedEntry()['placeStrip']).toBe(false)
  })

  it('bounds the slider to 60–140 and locks both controls without the right to edit', async () => {
    grant(['settings:view'])
    renderWithProviders(<BrandingTab settings={settingsWithEntry({ format: 'split' })} />)

    await openTab('Planet and routes')
    const slider = screen.getByRole('slider', { name: 'Planet size' })
    expect(slider).toHaveAttribute('aria-valuemin', '60')
    expect(slider).toHaveAttribute('aria-valuemax', '140')
    expect(slider).toHaveAttribute('data-disabled')
    expect(screen.getByRole('switch', { name: 'Country cards under the planet' })).toBeDisabled()
  })
})
