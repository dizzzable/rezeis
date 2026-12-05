import { beforeAll, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { api } from '@/lib/api'
import { renderWithProviders } from '@/test/test-utils'
import AuditPage from './audit-page'

/**
 * B2 — the actor column and filter.
 * B3 — the period filter and a filtered export.
 * A6 — the «Sign-ins» tab.
 */
vi.mock('@/lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))

const EVENT = {
  id: 'event-1',
  kind: 'admin.login.failed',
  actorId: 'admin-1',
  actorLogin: 'root',
  actorIp: '198.51.100.25',
  targetType: null,
  targetId: null,
  payload: null,
  createdAt: '2026-12-05T10:00:00.000Z',
}

const ATTEMPT = {
  id: 'attempt-1',
  login: 'root',
  ipAddress: '203.0.113.9',
  success: false,
  reason: 'invalid_password',
  userAgent: 'spec-agent',
  createdAt: '2026-12-05T09:00:00.000Z',
}

beforeAll(() => {
  vi.mocked(api.get).mockImplementation(async (url: string) => {
    if (url === '/admin/audit/facets') {
      return {
        data: {
          kinds: ['admin.login.failed'],
          actors: [{ id: 'admin-1', login: 'root' }],
          targetTypes: [],
        },
      }
    }
    if (url === '/admin/audit') {
      return { data: { items: [EVENT], nextCursor: null } }
    }
    if (url === '/admin/login-attempts') {
      return { data: { items: [ATTEMPT], nextCursor: null } }
    }
    if (url === '/admin/audit/export') {
      return { data: new Blob(['x']) }
    }
    throw new Error(`unexpected GET ${url}`)
  })
})

describe('audit list actor column', () => {
  it('prints the actor login instead of the cuid', async () => {
    renderWithProviders(<AuditPage />)

    expect(await screen.findByText('root')).toBeInTheDocument()
    expect(screen.queryByText('admin-1')).not.toBeInTheDocument()
  })
})

describe('audit period filter', () => {
  it('sends from/to to the list route', async () => {
    renderWithProviders(<AuditPage />)
    await waitFor(() => expect(vi.mocked(api.get)).toHaveBeenCalledWith('/admin/audit', expect.anything()))

    const fromInput = document.querySelector('input[type="date"]') as HTMLInputElement
    expect(fromInput).not.toBeNull()

    fireEvent.change(fromInput, { target: { value: '2026-12-01' } })

    await waitFor(() => {
      const calls = vi.mocked(api.get).mock.calls.filter(([url]) => url === '/admin/audit')
      const last = calls[calls.length - 1]
      expect(last).toBeDefined()
      expect((last?.[1] as { params: Record<string, string> }).params.from).toBe(
        '2026-12-01T00:00:00.000Z',
      )
    })
  })
})

describe('sign-in attempts tab', () => {
  it('renders the attempt rows from /admin/login-attempts', async () => {
    const user = userEvent.setup()
    renderWithProviders(<AuditPage />)

    await user.click(await screen.findByRole('tab', { name: 'Sign-ins' }))

    expect(await screen.findByText('203.0.113.9')).toBeInTheDocument()
    expect(screen.getByText('invalid_password')).toBeInTheDocument()
  })
})
