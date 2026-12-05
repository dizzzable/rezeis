import { beforeAll, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { api } from '@/lib/api'
import { renderWithProviders } from '@/test/test-utils'
import AdminsPage from './admins-page'

/**
 * B4 — the email column reaches the panel.
 *
 * It existed in `AdminUser` from the start and was read by OAuth auto-linking
 * and the audit search, but no DTO, projection, form or list row carried it:
 * every admin created from the panel was invisible to both.
 */
vi.mock('@/lib/api', () => ({
  api: { delete: vi.fn(), get: vi.fn(), patch: vi.fn(), post: vi.fn() },
}))

const STAMP = '2026-12-05T10:00:00.000Z'

beforeAll(() => {
  vi.mocked(api.get).mockImplementation(async (url: string) => {
    if (url === '/admin/admins') {
      return {
        data: [
          {
            id: 'admin-1',
            username: 'alice',
            email: 'alice@example.com',
            name: null,
            role: 'ADMIN',
            isActive: true,
            rbacRoleId: null,
            rbacRoleName: null,
            mustChangePassword: false,
            twoFactorEnabled: false,
            lastLoginAt: null,
            createdAt: STAMP,
            updatedAt: STAMP,
          },
        ],
      }
    }
    if (url === '/admin/rbac/roles') return { data: [] }
    throw new Error(`unexpected GET ${url}`)
  })
})

describe('admin email in the panel', () => {
  it('shows the address in the administrator list', async () => {
    renderWithProviders(<AdminsPage />)
    expect(await screen.findByText('alice@example.com')).toBeInTheDocument()
  })

  it('offers the email field when creating an administrator', async () => {
    const user = userEvent.setup()
    renderWithProviders(<AdminsPage />)

    await user.click(await screen.findByRole('button', { name: 'Add administrator' }))

    expect(await screen.findByLabelText('Email')).toBeInTheDocument()
  })
})
