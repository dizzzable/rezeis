import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { loadFeatureBundle } from '@/i18n/i18n'
import { REZEIS_THEME_PRESET, getPresetRecommendedRadiusRem } from '@/lib/theme/presets'
import { useThemeStore } from '@/lib/theme/theme-store'
import { renderWithProviders } from '@/test/test-utils'
import AppearancePage from './appearance-page'

describe('AppearancePage presets', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
    useThemeStore.getState().reset()
  })

  it('preserves persisted operator CSS when another preset is selected', async () => {
    const user = userEvent.setup()
    const customCss = ':root { --primary: oklch(0.72 0.18 145); }'
    await loadFeatureBundle('appearance')
    useThemeStore.getState().setCustomCss(customCss)

    renderWithProviders(<AppearancePage />)
    await user.click(screen.getByRole('button', { name: 'Blue' }))

    expect(useThemeStore.getState()).toMatchObject({
      presetId: 'blue',
      customCss,
    })
    expect(
      JSON.parse(localStorage.getItem('rezeis-admin-theme') ?? '{}'),
    ).toMatchObject({
      state: {
        presetId: 'blue',
        customCss,
      },
      version: 2,
    })
  })

  it('opens a new installation on Rezeis, marked as the standard theme', async () => {
    await loadFeatureBundle('appearance')
    expect(useThemeStore.getState()).toMatchObject({
      presetId: REZEIS_THEME_PRESET.id,
      mode: 'dark',
      radius: getPresetRecommendedRadiusRem(REZEIS_THEME_PRESET),
    })

    renderWithProviders(<AppearancePage />)

    const rezeis = screen.getByRole('button', { name: 'Rezeis' })
    expect(rezeis).toHaveAttribute('aria-pressed', 'true')
    expect(rezeis).toHaveTextContent('Standard')
    expect(rezeis).toHaveTextContent('Monochrome — white on near-black, ink on paper')
    expect(screen.getByRole('button', { name: 'Blue' })).not.toHaveTextContent('Standard')
  })

  it('brings the standard radius back when Rezeis is picked after a concept', async () => {
    const user = userEvent.setup()
    await loadFeatureBundle('appearance')
    renderWithProviders(<AppearancePage />)

    await user.click(screen.getByRole('button', { name: 'A Vital Link' }))
    expect(useThemeStore.getState()).toMatchObject({ presetId: 'concept-a', radius: 1.5 })

    await user.click(screen.getByRole('button', { name: 'Rezeis' }))
    expect(useThemeStore.getState()).toMatchObject({ presetId: 'rezeis', radius: 0.625 })
  })
})
