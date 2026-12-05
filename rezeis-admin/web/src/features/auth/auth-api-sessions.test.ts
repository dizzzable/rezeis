import { beforeEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'
import { logoutApi, revokeOtherSessionsApi } from './auth-api'

/**
 * C1 — the SPA can now ask the server to end the session, and to end every
 * OTHER session while this tab keeps working.
 */
vi.mock('@/lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))

const ADMIN = {
  id: 'admin-1',
  login: 'root',
  email: null,
  name: null,
  role: 'DEV',
  isActive: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  lastLoginAt: null,
  lastLoginIp: null,
}

beforeEach(() => {
  vi.mocked(api.post).mockReset()
})

describe('admin session revocation endpoints', () => {
  it('calls the server-side sign-out route', async () => {
    vi.mocked(api.post).mockResolvedValue({ data: undefined })
    await logoutApi()
    expect(vi.mocked(api.post)).toHaveBeenCalledWith('/admin/auth/logout')
  })

  it('adopts the fresh token returned by "sign out everywhere else"', async () => {
    vi.mocked(api.post).mockResolvedValue({
      data: {
        accessToken: 'fresh-token',
        tokenType: 'Bearer',
        expiresIn: '24h',
        admin: ADMIN,
      },
    })

    const response = await revokeOtherSessionsApi()

    expect(vi.mocked(api.post)).toHaveBeenCalledWith('/admin/auth/sessions/revoke-others')
    expect(response.accessToken).toBe('fresh-token')
    expect(response.admin.login).toBe('root')
  })
})
