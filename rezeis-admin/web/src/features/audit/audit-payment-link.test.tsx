import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'

import { api } from '@/lib/api'
import { usePermissionStore } from '@/features/rbac'
import { renderWithProviders } from '@/test/test-utils'
import AuditPage from './audit-page'
import { paymentReferenceOf } from './audit-payment-reference'

/**
 * B5 — an event about a payment links to the payment's card, for whoever may
 * open the Payments page.
 */
vi.mock('@/lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))

const REFUND = {
  id: 'event-1',
  kind: 'payments.transaction.refund',
  actorId: 'admin-1',
  actorLogin: 'root',
  actorIp: '198.51.100.25',
  targetType: null,
  targetId: null,
  payload: { transactionId: 'tx-9', paymentId: 'pay-42', amount: '100' },
  createdAt: '2026-12-05T10:00:00.000Z',
}

const LOGIN = { ...REFUND, id: 'event-2', kind: 'admin.login.failed', payload: { reason: 'bad' } }

function grant(tokens: readonly string[]): void {
  usePermissionStore.setState({
    loaded: true,
    loading: false,
    granted: new Set(tokens),
    mustChangePassword: false,
    role: 'ADMIN',
    rbacRoleId: null,
    error: null,
  })
}

beforeAll(() => {
  vi.mocked(api.get).mockImplementation(async (url: string) => {
    if (url === '/admin/audit/facets') return { data: { kinds: [], actors: [], targetTypes: [] } }
    if (url === '/admin/audit') return { data: { items: [REFUND, LOGIN], nextCursor: null } }
    throw new Error(`unexpected GET ${url}`)
  })
})

describe('paymentReferenceOf', () => {
  it('prefers the paymentId, falls back to the record id, and ignores what is not a reference', () => {
    expect(paymentReferenceOf({ paymentId: 'pay-1', transactionId: 'tx-1' })).toBe('pay-1')
    expect(paymentReferenceOf({ transactionId: 'tx-1' })).toBe('tx-1')
    expect(paymentReferenceOf({ paymentId: '  ', transactionId: 7 })).toBeNull()
    expect(paymentReferenceOf({ reason: 'bad' })).toBeNull()
    expect(paymentReferenceOf(null)).toBeNull()
  })
})

describe('the audit list links payment events to the payment', () => {
  beforeEach(() => {
    grant([])
  })

  it('opens the payment card from a refund event, and only from it', async () => {
    grant(['payments:view'])
    renderWithProviders(<AuditPage />)
    const links = await screen.findAllByTestId('audit-payment-link')
    expect(links).toHaveLength(1)
    expect(links[0]).toHaveAttribute('href', '/payments?payment=pay-42')
    expect(links[0]).toHaveTextContent('Open payment')
  })

  it('shows no link to an operator who cannot open payments', async () => {
    renderWithProviders(<AuditPage />)
    expect(await screen.findAllByText('root')).not.toHaveLength(0)
    expect(screen.queryByTestId('audit-payment-link')).toBeNull()
  })
})
