import { expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithProviders } from '@/test/test-utils'
import ReferralsAnalyticsTab from './referrals-analytics-tab'

const get = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', () => ({ api: { get } }))
vi.mock('recharts', async importOriginal => ({
  ...await importOriginal<typeof import('recharts')>(),
  ResponsiveContainer: () => null,
}))

it('uses a same-period signup cohort and refreshes reward and source counts with the range', async () => {
  const user = userEvent.setup()
  const snapshots: Record<string, unknown> = {
    funnel: {
      cohort: { referred: 4, qualified: 3, conversion: 0.75 },
      invitesCreated: 0, invitesConsumed: 0, referralsQualified: 6, rewardsIssued: 10,
    },
    timeseries: { points: [] },
    'top-referrers': { items: [] },
    'reward-distribution': { byType: {}, totals: { issued: 12, pending: 2, revoked: 1 } },
    'source-breakdown': { bySource: {} },
  }
  get.mockImplementation(async (path: string) => ({ data: snapshots[path.split('/').at(-1)!] }))
  renderWithProviders(<ReferralsAnalyticsTab />)
  expect(await screen.findByText('3 of 4 new referrals qualified')).toBeInTheDocument()
  expect(screen.getByText('75%')).toBeInTheDocument()
  expect(screen.getByText('12')).toBeInTheDocument()
  function assertRange(days: number) {
    for (const id of Object.keys(snapshots)) {
      const match = get.mock.calls.filter(([url]) => url.endsWith('/' + id)).at(-1)
      const { from, to } = match![1].params
      expect(Date.parse(to) - Date.parse(from)).toBe(days * 86400000)
    }
  }
  assertRange(30)
  await user.click(screen.getByRole('tab', { name: '7 days' }))
  await waitFor(() => assertRange(7))
})
