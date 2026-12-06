import { describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'

import { renderWithProviders } from '@/test/test-utils'
import { api } from '@/lib/api'

import { useAdminBranding } from './use-admin-branding'

vi.mock('@/lib/api', () => ({
  api: { get: vi.fn() },
}))

function Probe() {
  const branding = useAdminBranding()
  return <output>{JSON.stringify(branding)}</output>
}

/**
 * The logo is how each case knows the answer has arrived. Until it does the
 * hook reports its built-in name, which would satisfy a "shows Rezeis"
 * assertion without the server having said anything.
 */
const LOGO = '/uploads/branding/logo.webp'

describe('useAdminBranding', () => {
  it('reads the panel name, logo and install icon from the admin settings overview', async () => {
    vi.mocked(api.get).mockResolvedValue({
      data: {
        branding: {
          brandName: 'Winger VPN',
          adminPanelName: 'Node Access',
          adminLogoUrl: LOGO,
          adminPwaIconUrl: '/uploads/branding/icon.webp',
        },
      },
    })

    renderWithProviders(<Probe />, { withRouter: false })

    const output = await screen.findByText(/logo\.webp/)
    expect(output).toHaveTextContent('"brandName":"Node Access"')
    expect(output).toHaveTextContent('/uploads/branding/icon.webp')
  })

  /**
   * `branding.brandName` is the cabinet's display name. The panel used to show
   * it, so a panel nobody had renamed was headed "Reiwa" — the stock name of
   * the other half of the product — and an operator who named their cabinet
   * found the panel renamed with it.
   */
  it('is Rezeis until the panel is given a name of its own, whatever the cabinet is called', async () => {
    for (const cabinetBrand of ['Reiwa', 'Winger VPN']) {
      vi.mocked(api.get).mockResolvedValue({
        data: { branding: { brandName: cabinetBrand, adminPanelName: null, adminLogoUrl: LOGO } },
      })

      const view = renderWithProviders(<Probe />, { withRouter: false })

      const output = await screen.findByText(/logo\.webp/)
      expect(output).toHaveTextContent('"brandName":"Rezeis"')
      expect(output).not.toHaveTextContent(cabinetBrand)
      view.unmount()
    }
  })

  /**
   * `branding.logoUrl` is the cabinet's logo. The panel used to show it — and
   * its «Кастомизация» tab wrote it — so the two brands shared one picture.
   */
  it('shows the Rezeis mark, not the cabinet logo, until the panel has a logo of its own', async () => {
    vi.mocked(api.get).mockResolvedValue({
      data: {
        branding: {
          adminPanelName: 'Node Access',
          logoUrl: '/uploads/branding/cabinet.webp',
          adminLogoUrl: null,
        },
      },
    })

    renderWithProviders(<Probe />, { withRouter: false })

    const output = await screen.findByText(/Node Access/)
    expect(output).toHaveTextContent('"logoUrl":null')
    expect(output).not.toHaveTextContent('cabinet.webp')
  })

  it('treats a blank panel name as no name', async () => {
    vi.mocked(api.get).mockResolvedValue({
      data: { branding: { brandName: 'Winger VPN', adminPanelName: '   ', adminLogoUrl: LOGO } },
    })

    renderWithProviders(<Probe />, { withRouter: false })

    expect(await screen.findByText(/logo\.webp/)).toHaveTextContent('"brandName":"Rezeis"')
  })
})
