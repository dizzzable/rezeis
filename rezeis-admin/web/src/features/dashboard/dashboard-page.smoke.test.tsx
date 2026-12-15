import { cloneElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi, beforeAll, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'

vi.mock('@/features/dashboard/dashboard-online-trend', () => ({
  DashboardOnlineTrend: () => <div>Users online</div>,
}))

vi.mock('@/features/dashboard/dashboard-subscription-chart', () => ({
  DashboardSubscriptionChart: () => <div>Subscription distribution</div>,
}))

import DashboardPage from '@/features/dashboard/dashboard-page'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { activeLocale } from '@/lib/utils'
import { dashboardApi, type DashboardSummaryInterface } from '@/features/dashboard/dashboard-api'
import { installIntersectionObserver, renderWithProviders } from '@/test/test-utils'
import { loadFeatureBundle } from '@/i18n/i18n'
import { usePermissionStore } from '@/features/rbac/use-permission-store'

// Preserve the real chart components and only replace Recharts' browser-size
// adapter. jsdom has no layout engine, so give each chart the deterministic
// dimensions it would receive from its explicitly sized production wrapper.
vi.mock('recharts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('recharts')>()
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: ReactNode }) =>
      isValidElement(children)
        ? cloneElement(
            children as ReactElement<{ width?: number; height?: number }>,
            { width: 640, height: 240 },
          )
        : children,
  }
})

describe('DashboardPage', () => {
  let viewport: ReturnType<typeof installIntersectionObserver>
  beforeAll(async () => {
    // The dashboard i18n bundle is lazy-loaded by the router via
    // `withFeatureBundle('dashboard', ...)`. Tests bypass the router so
    // we need to load it manually.
    await loadFeatureBundle('dashboard')
  })

  beforeEach(() => {
    viewport = installIntersectionObserver()
    // The page renders the online card only for an operator who may view Remnawave.
    usePermissionStore.setState({ loaded: true, role: 'ADMIN', granted: new Set(['dashboard:view', 'remnawave:view']) })
  })

  afterEach(() => {
    viewport.restore()
    vi.restoreAllMocks()
    act(() => usePermissionStore.getState().reset())
  })

  it('uses generic bounded copy for dashboard summary load errors', async () => {
    const rawError = 'raw dashboard backend error with provider identifiers and payment ids'
    vi.spyOn(dashboardApi, 'getSummary').mockRejectedValue(new Error(rawError))

    renderWithProviders(<DashboardPage />)

    expect(await screen.findByText('Unable to load dashboard summary.')).toBeInTheDocument()
    expect(screen.queryByText(rawError)).not.toBeInTheDocument()
  })

  const summary: DashboardSummaryInterface = {
    checkedAt: '2026-04-24T12:00:00.000Z',
    users: { total: 42, blocked: 3, recentRegistered7d: 5 },
    subscriptions: { active: 11, limited: 2, expired: 7, expiring7d: 8 },
    transactions: { completed: 9, pending: 4, failed: 1, grossVolume: '125.50' },
    revenue: {
      figure: { value: 2400, byCurrency: [{ currency: 'RUB', amount: 2400 }] },
      money: { currency: 'RUB', converted: false, rates: [], unconverted: [] },
      payments: 7,
    },
    operations: { broadcastDrafts: 6, importDryRunAvailable: true },
    financeOps: { refundRequests: 2, executedRefunds: 1, correctionNotes: 3, correctionRequests: 4, disputeRecords: 5, reconciliationExceptions: 6 },
    metrics: [
      { code: 'TOTAL_USERS', label: 'Total users', value: 42, description: 'All users registered in the admin database.' },
    ],
    operationsTimeline: [
      {
        id: 'broadcast-1',
        source: 'BROADCAST',
        title: 'Maintenance',
        description: 'Draft for ALL audience with 10 selected users.',
        createdAt: '2026-04-24T12:03:00.000Z',
        status: 'INFO',
      },
    ],
    financeOpsTimeline: [
      {
        id: 'raw-transaction-id-sensitive-001',
        source: 'AUDIT',
        title: 'Correction request ADJUST_AMOUNT',
        description: 'Correction request EXECUTED. Transaction identifier hidden.',
        createdAt: '2026-04-24T12:04:00.000Z',
        status: 'SUCCESS',
      },
    ],
    attentionItems: [
      {
        safeKey: 'subscription-expiring-1',
        kind: 'SUBSCRIPTION_EXPIRING',
        severity: 'WARNING',
        title: 'Subscription expiry attention',
        description: 'Paid subscription expires soon. Subscription identifier hidden.',
        count: 3,
        occurredAt: '2026-04-25T12:00:00.000Z',
        status: 'ACTIVE',
      },
      {
        safeKey: 'payment-pending-1',
        kind: 'PAYMENT_PENDING',
        severity: 'INFO',
        title: 'Pending payment attention',
        description: 'NEW via WEB. Amount 12.50 USD. Payment identifier hidden.',
        count: 1,
        occurredAt: '2026-04-24T10:00:00.000Z',
        status: 'PENDING',
      },
    ],
  }

  function renderCachedDashboard() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(adminQueryKeys.dashboard.summary, summary)
    renderWithProviders(
      <QueryClientProvider client={client}><DashboardPage /></QueryClientProvider>,
    )
    return client
  }

  it('keeps the existing dashboard on a temporary failure and retries in place', async () => {
    const read = vi.spyOn(dashboardApi, 'getSummary')
      .mockRejectedValueOnce({ response: { status: 503 } })
      .mockResolvedValue({ ...summary, users: { ...summary.users, total: 99 } })
    renderCachedDashboard()
    const retry = await screen.findByText('Retry refresh')
    const warning = screen.getByText(/Could not refresh the summary/)
    expect(screen.queryByText(/Snapshot taken at/)).toBeNull()
    expect(warning).toHaveTextContent(new Date(summary.checkedAt).toLocaleString(activeLocale()))
    expect(screen.getAllByText('42').length).toBeGreaterThan(0)
    const trend = await screen.findByText('Users online')
    fireEvent.click(retry)
    expect((await screen.findAllByText('99')).length).toBeGreaterThan(0)
    expect(screen.getByText('Users online')).toBe(trend)
    expect(warning).not.toBeInTheDocument()
    expect(screen.getByText(/Snapshot taken at/)).toBeInTheDocument()
    expect(read).toHaveBeenCalledTimes(2)
  })

  it.each([401, 403])('discards the snapshot after HTTP %i even if the next read fails too', async (status) => {
    vi.spyOn(dashboardApi, 'getSummary')
      .mockRejectedValueOnce({ response: { status } })
      .mockRejectedValue(new Error('Network Error'))
    const client = renderCachedDashboard()
    expect(await screen.findByText('Unable to load dashboard summary.')).toBeVisible()
    expect(screen.queryByText('42')).toBeNull()
    await act(async () => { await client.invalidateQueries({ queryKey: adminQueryKeys.dashboard.summary }) })
    await waitFor(() => expect(client.getQueryState(adminQueryKeys.dashboard.summary)?.status).toBe('error'))
    expect(screen.queryByText('42')).toBeNull()
    expect(screen.queryByText(/Could not refresh the summary/)).toBeNull()
  })

  it('hides stale figures immediately on loss of the dashboard permission', async () => {
    vi.spyOn(dashboardApi, 'getSummary').mockRejectedValue(new Error('Network Error'))
    renderCachedDashboard()
    expect(await screen.findByText(/Could not refresh the summary/)).toBeVisible()
    act(() => usePermissionStore.setState({ granted: new Set<string>() }))
    expect(screen.queryByText('42')).toBeNull()
    expect(screen.queryByText(/Could not refresh the summary/)).toBeNull()
  })

  it('renders backend-owned dashboard KPI summary', async () => {
    vi.spyOn(dashboardApi, 'getSummary').mockResolvedValue(summary)
    renderWithProviders(<DashboardPage />)

    expect((await screen.findAllByText('42')).length).toBeGreaterThan(0)
    expect(await screen.findByText('Active subscriptions')).toBeInTheDocument()
    expect(await screen.findByText('Users online')).toBeInTheDocument()
    expect(await screen.findByText('Subscription distribution')).toBeInTheDocument()
    expect(await screen.findByText('5 registered in 7d')).toBeInTheDocument()
    expect((await screen.findAllByText('11')).length).toBeGreaterThan(0)
    expect(await screen.findByText('2 limited subscriptions')).toBeInTheDocument()
    // «Выручка за всё время», in its currency — and never the withdrawn gross volume.
    expect(await screen.findByText('Revenue, all time')).toBeInTheDocument()
    expect(await screen.findByText('₽2.4K')).toBeInTheDocument()
    expect(await screen.findByText('7 payments')).toBeInTheDocument()
    expect(screen.queryByText('125.50')).not.toBeInTheDocument()
    expect((await screen.findAllByText('6')).length).toBeGreaterThan(0)
    expect(await screen.findByText('Broadcast drafts waiting for delivery phases')).toBeInTheDocument()
    expect(await screen.findByText('Needs attention')).toBeInTheDocument()
    expect(await screen.findByText('Subscriptions expiring in 7 days')).toBeInTheDocument()
    expect((await screen.findAllByText('8')).length).toBeGreaterThan(0)
    expect(await screen.findByText('Pending payments')).toBeInTheDocument()
    expect((await screen.findAllByText('4')).length).toBeGreaterThan(0)
    expect(await screen.findByText('Failed payments')).toBeInTheDocument()
    expect(await screen.findByText('Attention drill-down')).toBeInTheDocument()
    expect(await screen.findByText('3 subscription(s) expiring soon')).toBeInTheDocument()
    expect(await screen.findByText('Active subscriptions will expire within the next 7 days.')).toBeInTheDocument()
    expect(await screen.findByText('1 payments pending')).toBeInTheDocument()
    expect(await screen.findByText('An unusual number of payments are stuck in the pending state.')).toBeInTheDocument()
    expect(screen.queryByText('raw-subscription-id-sensitive-001')).not.toBeInTheDocument()
    expect(screen.queryByText('raw-user-id-sensitive-001')).not.toBeInTheDocument()
    expect(screen.queryByText('raw-provider-uuid-sensitive-001')).not.toBeInTheDocument()
    expect(screen.queryByText('raw-payment-id-sensitive-001')).not.toBeInTheDocument()
    expect(await screen.findByText('Operations activity timeline')).toBeInTheDocument()
    expect(await screen.findByText('Finance operations timeline')).toBeInTheDocument()
    expect(await screen.findByText('Correction request ADJUST_AMOUNT')).toBeInTheDocument()
    expect(await screen.findByText('Correction request EXECUTED. Transaction identifier hidden.')).toBeInTheDocument()
    expect(screen.queryByText('raw-transaction-id-sensitive-001')).not.toBeInTheDocument()
    expect(await screen.findByText('Maintenance')).toBeInTheDocument()
    expect(await screen.findByText('Draft for ALL audience with 10 selected users.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Actions' }))
    expect(await screen.findByText('No recent operations activity for this filter.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Broadcasts' }))
    expect(await screen.findByText('Maintenance')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Warning' }))
    expect(await screen.findByText('No recent finance operations for this filter.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Success' }))
    expect(await screen.findByText('Correction request ADJUST_AMOUNT')).toBeInTheDocument()
  })
})
