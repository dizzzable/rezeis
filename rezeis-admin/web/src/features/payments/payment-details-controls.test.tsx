import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { i18nReady, loadFeatureBundle } from '@/i18n/i18n'
import { api } from '@/lib/api'
import { usePermissionStore, type RbacAction } from '@/features/rbac'
import { renderWithProviders } from '@/test/test-utils'
import { PaymentDetailsSheet } from './payment-details-sheet'
import type { TransactionRow } from './payment-records'

/**
 * The payment's own page, after the completeness audit:
 *
 *  - «Перепросить статус» for a PENDING payment (a provider poll now, not on
 *    the five-minute sweep's clock);
 *  - a refund that took the money back is marked, with its journal — CANCELED
 *    alone was the same badge as an abandoned checkout;
 *  - a payment waiting for an operator says why.
 */

function row(overrides: Partial<TransactionRow> = {}): TransactionRow {
  return {
    id: 'cmfk2x9pq0040abcd1234efgh',
    paymentId: 'cmfk2x9pq0041abcd1234efgh',
    userId: 'cmfk2x9pq0000abcd1234efgh',
    status: 'PENDING',
    purchaseType: 'NEW',
    gatewayType: 'PLATEGA',
    gatewayId: 'platega-1',
    currency: 'RUB',
    amount: '299',
    createdAt: '2026-12-05T10:00:00.000Z',
    updatedAt: '2026-12-05T10:00:06.000Z',
    ...overrides,
  }
}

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

describe('PaymentDetailsSheet controls', () => {
  beforeAll(async () => {
    await i18nReady
    await loadFeatureBundle('payments')
  })

  beforeEach(() => {
    usePermissionStore.getState().reset()
    vi.restoreAllMocks()
  })

  it('asks the payment system now when the operator presses «Re-ask the status»', async () => {
    const postSpy = vi.spyOn(api, 'post').mockResolvedValue({
      data: { outcome: 'STILL_PENDING', status: 'PENDING', providerStatus: 'PENDING' },
    })
    grant([
      { resource: 'payments', action: 'view' },
      { resource: 'payments', action: 'edit' },
    ])
    const user = userEvent.setup()

    render(row())

    await user.click(await screen.findByRole('button', { name: /Re-ask the status/ }))

    expect(postSpy).toHaveBeenCalledWith(
      `/admin/payments/transactions/${row().id}/recheck`,
    )
  })

  const held: TransactionRow = row({
    gatewayType: 'YOOKASSA',
    gatewayId: 'yk-1',
    invoice: {
      recheckAt: '2026-12-05T10:30:00Z', checkedAt: '2026-12-05T10:34:00Z', authorizationHeld: true,
      latePaidAt: null, unverified: false,
    },
  })

  it('does not let payment editors release funds or create a duplicate link for a hold', async () => {
    grant([{ resource: 'payments', action: 'edit' }, { resource: 'payments', action: 'create' }])
    render(held)
    expect(await screen.findByText(/bank has reserved/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Release hold|Issue an invoice/ })).toBeNull()
  })

  it('asks before releasing a verified hold and submits only the transaction id', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { canceled: true, status: 'CANCELED' } })
    grant([{ resource: 'payments', action: 'view' }, { resource: 'payments', action: 'refund' }])
    const user = userEvent.setup()
    render(held)
    await user.click(await screen.findByRole('button', { name: 'Release hold at YooKassa' }))
    expect(post).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Release hold at YooKassa' }))
    expect(post).toHaveBeenCalledWith('/admin/payments/transactions/' + held.id + '/release-authorization')
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('warns about a late success and loads operator history on demand', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({ data: [
      { operation: 'recheck', result: 'CANCELED', at: held.createdAt },
    ] })
    grant([{ resource: 'payments', action: 'view' }])
    const user = userEvent.setup()
    render({ ...held, status: 'COMPLETED', invoice: { ...held.invoice!, latePaidAt: held.createdAt } })
    expect(await screen.findByText(/Paid after closure/)).toBeInTheDocument()
    await user.click(screen.getByText('Recent invoice actions'))
    expect(await screen.findByText(/Status check · Cancelled/)).toBeInTheDocument()
    expect(get).toHaveBeenCalledWith('/admin/payments/transactions/' + held.id + '/invoice-history', expect.anything())
  })

  it('offers no provider poll on a payment that already has an end', async () => {
    grant([
      { resource: 'payments', action: 'view' },
      { resource: 'payments', action: 'edit' },
    ])

    render(row({ status: 'COMPLETED' }))

    expect(screen.queryByRole('button', { name: /Re-ask the status/ })).not.toBeInTheDocument()
  })

  it('marks a refund and shows its journal instead of leaving CANCELED to mean an abandoned cart', async () => {
    grant([{ resource: 'payments', action: 'view' }])

    render(
      row({
        status: 'CANCELED',
        refund: {
          refundedAt: '2026-12-06T09:00:00.000Z',
          refundedTotal: '299.00',
          refunds: [{ refundId: 'refund-op-1', amount: '299.00', at: '2026-12-06T08:59:00.000Z' }],
        },
      }),
    )

    expect(await screen.findByText('Refunded')).toBeInTheDocument()
    expect(screen.getByText('Refunds of this payment')).toBeInTheDocument()
    expect(screen.getByText('refund-op-1')).toBeInTheDocument()
  })

  it('says why a payment waits for an operator, and what the provider reported', async () => {
    grant([{ resource: 'payments', action: 'view' }])

    render(
      row({
        manualReview: {
          reason: 'AMOUNT_MISMATCH',
          amountMismatchAt: '2026-12-06T09:00:00.000Z',
          notifiedAmount: '99.00',
          providerStatus: 'wrong_amount',
          providerVerificationReason: null,
        },
      }),
    )

    expect(await screen.findByText('Needs review')).toBeInTheDocument()
    expect(
      screen.getByText('The wrong sum was paid — the money arrived, the delivery is held'),
    ).toBeInTheDocument()
    expect(screen.getByText('99.00')).toBeInTheDocument()
    // …and the row that shows it will not be expired by the sweep, so the
    // operator is told that leaving it alone is not an option.
    expect(screen.getByText(/will not be expired on a timeout/)).toBeInTheDocument()
  })
})
