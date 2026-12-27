import { afterEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@/test/test-utils'
import { partnersAdminApi } from './partners-api'
import PartnersPage from './partners-page'

vi.mock('./sparkline', () => ({
  Sparkline: ({ values }: { values: number[] }) => <span data-testid="trend">{values.join(',')}</span>,
}))

describe('partner earnings trends', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('uses the seven most recent daily earnings for the week, never the number of payouts', async () => {
    vi.spyOn(partnersAdminApi, 'listPartners').mockResolvedValue([])
    vi.spyOn(partnersAdminApi, 'getStats').mockResolvedValue({
      totalPartners: 1, activePartners: 1, pendingWithdrawals: 0, completedWithdrawals: 0,
      rejectedWithdrawals: 0, totalBalance: 0, totalEarned: 0, totalWithdrawn: 0,
      earningsLast30d: 12345, earningsLast7d: 9567, completedLast30d: 0, generatedAt: '2026-12-08',
    })
    vi.spyOn(partnersAdminApi, 'getTimeseries').mockResolvedValue({
      granularity: 'day', from: '2026-12-01', to: '2026-12-08',
      points: Array.from({ length: 8 }, (_, i) => ({
        bucket: '2026-12-0' + (i + 1), earnings: i + 1, withdrawalsApproved: 90, withdrawalsRequested: 91, newPartners: 0,
      })),
    })
    renderWithProviders(<PartnersPage />, { route: '/partners' })
    expect(await screen.findByText('95.67 ₽')).toBeInTheDocument()
    expect(screen.getByText('123.45 ₽')).toBeInTheDocument()
    await waitFor(() => {
      expect(screen.getAllByTestId('trend').map(node => node.textContent)).toEqual([
        '1,2,3,4,5,6,7,8', '2,3,4,5,6,7,8',
      ])
    })
  })
})
