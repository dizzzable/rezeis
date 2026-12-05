/**
 * The declined-refund card on a payment's page.
 *
 * Platega books a full refund as money back the moment it takes it into work —
 * the purchase is undone and the autopay stops — and sends no callback when it
 * declines one. The watch asks the provider twice an hour and books a refund
 * still unconfirmed a day later as declined; the operator's card here says what
 * happened, what the provider answered last, and offers «Re-ask the provider».
 *
 * The card is the operator's eyes on a refund the ledger no longer counts: the
 * purchase is already undone, so nothing here restores it by itself.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { i18n, i18nReady, loadFeatureBundle } from '@/i18n/i18n'
import { api } from '@/lib/api'
import { renderWithProviders } from '@/test/test-utils'
import { usePermissionStore, type RbacAction } from '@/features/rbac'
import { PaymentDetailsSheet } from './payment-details-sheet'
import type { TransactionRow } from './payment-records'

const toastMock = vi.hoisted(() => ({
  info: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
}))
vi.mock('sonner', () => ({ toast: toastMock }))

function row(overrides: Partial<TransactionRow> = {}): TransactionRow {
  return {
    id: 'cmfk2x9pq0050abcd1234efgh',
    paymentId: 'cmfk2x9pq0051abcd1234efgh',
    userId: 'cmfk2x9pq0000abcd1234efgh',
    status: 'CANCELED',
    purchaseType: 'NEW',
    gatewayType: 'PLATEGA',
    gatewayId: 'platega-30',
    currency: 'RUB',
    amount: '299',
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-05T09:00:06.000Z',
    fulfilledAt: '2026-12-01T10:00:05.000Z',
    ...overrides,
  }
}

/** The row the watch leaves behind: a refund booked as money back, then declined by Platega. */
const DECLINED = row({
  refund: {
    refundedAt: '2026-12-04T09:00:00.000Z',
    refundedTotal: '0.00',
    refunds: [],
    declinedAt: '2026-12-05T09:00:00.000Z',
    declinedRefundId: 'refund-op-9',
    providerStatus: 'CONFIRMED',
    checkedAt: '2026-12-05T09:00:00.000Z',
  },
})

const VIEW = { resource: 'payments', action: 'view' as RbacAction }
const EDIT = { resource: 'payments', action: 'edit' as RbacAction }
const CHECK_PATH = `/admin/payments/transactions/${DECLINED.id}/refund-recheck`

function grant(permissions: ReadonlyArray<{ resource: string; action: RbacAction }>): void {
  usePermissionStore.setState({
    loaded: true,
    loading: false,
    granted: new Set(permissions.map((permission) => `${permission.resource}:${permission.action}`)),
    mustChangePassword: false,
    role: 'ADMIN',
    rbacRoleId: 'role-1',
    error: null,
  })
}

function render(transaction: TransactionRow): void {
  renderWithProviders(
    <PaymentDetailsSheet
      reference={transaction.paymentId}
      seed={transaction}
      onClose={() => undefined}
      onShowMatches={() => undefined}
    />,
  )
}

describe('a refund the provider declined', () => {
  beforeAll(async () => {
    await i18nReady
    await loadFeatureBundle('payments')
  })

  beforeEach(() => {
    usePermissionStore.getState().reset()
    vi.restoreAllMocks()
    toastMock.success.mockClear()
    toastMock.error.mockClear()
  })

  afterEach(async () => {
    await i18n.changeLanguage('en')
  })

  it('says the provider did not confirm it, with its last answer and the refund id', () => {
    grant([VIEW, EDIT])

    render(DECLINED)

    const card = document.querySelector('[data-refund-declined]')
    expect(card).not.toBeNull()
    expect(screen.getByText('The provider did not confirm the refund')).toBeInTheDocument()
    expect(screen.getByText('refund-op-9')).toBeInTheDocument()
    // Platega's own word about the payment, not our reading of it.
    expect(screen.getByText('CONFIRMED')).toBeInTheDocument()
    expect(screen.getByText(/Return the money in the provider’s dashboard/)).toBeInTheDocument()
  })

  it('keeps the «Refunded» badge off a declined refund and marks it as unconfirmed instead', () => {
    grant([VIEW, EDIT])

    render(DECLINED)

    expect(screen.queryByText('Refunded')).not.toBeInTheDocument()
    expect(screen.getByText('Refund not confirmed')).toBeInTheDocument()
  })

  it('shows no card for a refund the provider confirmed', () => {
    grant([VIEW, EDIT])

    render(
      row({
        refund: {
          refundedAt: '2026-12-04T09:00:00.000Z',
          refundedTotal: '299.00',
          refunds: [{ refundId: 'refund-op-7', amount: '299.00', at: '2026-12-04T09:00:00.000Z' }],
          providerStatus: 'CHARGEBACKED',
          checkedAt: '2026-12-04T09:10:00.000Z',
        },
      }),
    )

    expect(document.querySelector('[data-refund-declined]')).toBeNull()
    expect(screen.getByText('Refunded')).toBeInTheDocument()
  })

  it('asks the provider again on «Re-ask the provider» and says what it answered', async () => {
    const postSpy = vi.spyOn(api, 'post').mockResolvedValue({
      data: {
        outcome: 'CONFIRMED',
        refundId: 'refund-op-9',
        providerStatus: 'CHARGEBACKED',
        checkedAt: '2026-12-05T10:00:00.000Z',
        declinedAt: '2026-12-05T09:00:00.000Z',
      },
    })
    grant([VIEW, EDIT])
    const user = userEvent.setup()

    render(DECLINED)

    await user.click(await screen.findByRole('button', { name: /Re-ask the provider/ }))

    expect(postSpy).toHaveBeenCalledWith(CHECK_PATH)
    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith(
        'The provider confirmed the refund: the customer has the money and the purchase is undone',
      ),
    )
  })

  it('offers no re-ask without payments:edit, and says who may', async () => {
    grant([VIEW])

    render(DECLINED)

    expect(screen.queryByRole('button', { name: /Re-ask the provider/ })).not.toBeInTheDocument()
    expect(screen.getByText(/payments:edit/)).toBeInTheDocument()
  })
})
