import { beforeAll, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { renderWithProviders } from '@/test/test-utils'
import AdminIpAllowlistPage from './admin-ip-allowlist-page'
import {
  createAdminIpAllowlistEntry,
  deleteAdminIpAllowlistEntry,
  listAdminIpAllowlist,
  updateAdminIpAllowlistEntry,
} from './two-factor-api'

/**
 * A3 — the banner has to name the operator's own address, and the first entry
 * (which turns the allowlist on for everyone) has to be confirmed.
 */
vi.mock('./two-factor-api', () => ({
  listAdminIpAllowlist: vi.fn(),
  createAdminIpAllowlistEntry: vi.fn(),
  updateAdminIpAllowlistEntry: vi.fn(),
  deleteAdminIpAllowlistEntry: vi.fn(),
}))

beforeAll(() => {
  vi.mocked(listAdminIpAllowlist).mockResolvedValue({
    items: [],
    total: 0,
    clientIp: '198.51.100.25',
  })
  vi.mocked(createAdminIpAllowlistEntry).mockResolvedValue({
    id: 'entry-1',
    address: '198.51.100.25',
    label: '',
    isActive: true,
    createdById: null,
    createdAt: '2026-12-05T10:00:00.000Z',
    updatedAt: '2026-12-05T10:00:00.000Z',
  })
  vi.mocked(updateAdminIpAllowlistEntry).mockResolvedValue({
    id: 'entry-1',
    address: '198.51.100.25',
    label: '',
    isActive: true,
    createdById: null,
    createdAt: '2026-12-05T10:00:00.000Z',
    updatedAt: '2026-12-05T10:00:00.000Z',
  })
  vi.mocked(deleteAdminIpAllowlistEntry).mockResolvedValue()
})

describe('operator IP in the allowlist banner', () => {
  it('shows the address the request came from', async () => {
    renderWithProviders(<AdminIpAllowlistPage />)

    expect(await screen.findByText('198.51.100.25')).toBeInTheDocument()
    expect(screen.getByText('Your IP:')).toBeInTheDocument()
  })
})

describe('first allowlist entry confirmation', () => {
  it('asks before enabling the allowlist for everyone', async () => {
    const user = userEvent.setup()
    renderWithProviders(<AdminIpAllowlistPage />)

    await user.type(await screen.findByLabelText('Address / CIDR'), '198.51.100.25')
    await user.click(screen.getByRole('button', { name: 'Add' }))

    expect(
      await screen.findByText('This turns the allowlist on for everyone'),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Enable the allowlist' }))

    await waitFor(() =>
      expect(vi.mocked(createAdminIpAllowlistEntry)).toHaveBeenCalledWith(
        {
          address: '198.51.100.25',
          label: '',
        },
        expect.anything(),
      ),
    )
  })
})
