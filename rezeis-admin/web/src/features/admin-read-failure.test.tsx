import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { coreDictionaryReady, i18n, loadFeatureBundle } from '@/i18n/i18n'
import { api } from '@/lib/api'
import { renderWithProviders } from '@/test/test-utils'
import PlansPage from './plans/plans-page'
import BroadcastPage from './broadcast/broadcast-page'
import SubscriptionsPage from './subscriptions/subscriptions-page'

beforeAll(async () => {
  await coreDictionaryReady
  await loadFeatureBundle('broadcast')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const pages = [
  {
    Page: PlansPage, url: '/admin/plans', emptyLabel: 'plansPage.empty', empty: [], marker: 'Plan X',
    full: [{
      id: 'p', name: 'Plan X', description: null, tag: null, icon: null, type: 'TRAFFIC', availability: 'ALL',
      trafficLimit: 50, deviceLimit: 1, trafficLimitStrategy: 'MONTH', isActive: true, isArchived: false,
      orderIndex: 1, internalSquads: [], externalSquad: null, durations: [], replacementPlanIds: [], upgradeToPlanIds: [],
    }],
  },
  {
    Page: BroadcastPage, url: '/admin/broadcast/drafts', emptyLabel: 'broadcastPage.empty', empty: [], marker: 'draft-id',
    full: [{
      id: 'draft-id', audience: 'ALL', status: 'DRAFT', createdAt: '2026-01-01T00:00:00Z',
      successCount: 0, failedCount: 0, totalCount: 0,
    }],
  },
  {
    Page: SubscriptionsPage, url: '/admin/subscriptions?', emptyLabel: 'subscriptionsPage.empty',
    empty: { items: [], total: 0 }, marker: 'Premium-X',
    full: { items: [{
      id: 's', user: { id: 'cluseralice0000000000001', name: 'Alice' }, userTelegramId: '12345',
      status: 'ACTIVE', isTrial: false, plan: { name: 'Premium-X' }, trafficLimit: null, deviceLimit: null, expireAt: null,
    }], total: 1 },
  },
]

it.each(pages)('$url separates unavailable, empty, stale and forbidden responses', async ({
  Page, url, empty, emptyLabel, marker, full,
}) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  let status = 503
  let populated = false
  vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
    if (path === '/admin/subscriptions/stats') {
      return { data: { total: 1, byStatus: { ACTIVE: 1 }, trialCount: 0, expiringIn7d: 0 } }
    }
    if (path !== url && !(url.endsWith('?') && path.startsWith(url))) return { data: [] }
    if (status !== 200) throw { response: { status } }
    return { data: populated ? full : empty }
  })
  const refresh = () => act(async () => { await client.invalidateQueries() })
  renderWithProviders(<QueryClientProvider client={client}><Page /></QueryClientProvider>)
  await screen.findByText(i18n.t('common.readFailed'))
  expect(screen.queryByText(i18n.t(emptyLabel))).toBeNull()

  status = 200
  fireEvent.click(screen.getByRole('button', { name: i18n.t('common.retry') }))
  await screen.findByText(i18n.t(emptyLabel))
  expect(screen.queryByRole('alert')).toBeNull()
  populated = true
  await refresh()
  await screen.findByText(marker)
  status = 503
  await refresh()
  await screen.findByText(i18n.t('common.readStale'))
  expect(screen.getByText(marker)).toBeInTheDocument()

  status = 403
  fireEvent.click(screen.getByRole('button', { name: i18n.t('common.retry') }))
  await screen.findByText(i18n.t('common.readDenied'))
  expect(screen.queryByText(marker)).toBeNull()
  await waitFor(() => expect(JSON.stringify(client.getQueriesData({}))).not.toContain(marker))
})

it('shows 50 subscriptions per page and resets the boundary when the trial filter changes', async () => {
  const calls: URLSearchParams[] = []
  vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
    if (path === '/admin/subscriptions/stats') {
      return { data: { total: 51, byStatus: { ACTIVE: 51 }, trialCount: 0, expiringIn7d: 0 } }
    }
    if (!path.startsWith('/admin/subscriptions?')) return { data: [] }
    const params = new URLSearchParams(path.split('?')[1])
    calls.push(params)
    const start = params.has('cursor') ? 50 : 0
    const items = Array.from({ length: 51 - start }, (_, i) => ({
      id: 'sub-' + (start + i), status: 'ACTIVE', isTrial: false, plan: { name: 'Premium' },
      trafficLimit: null, deviceLimit: null, expireAt: null, createdAt: '2026-01-01T00:00:00.000Z',
    }))
    return { data: { items, total: 51 } }
  })
  renderWithProviders(<SubscriptionsPage />)
  await screen.findByText('sub-49')
  expect(screen.queryByText('sub-50')).toBeNull()
  expect(calls[0].get('limit')).toBe('51')
  const go = async () => {
    const button = screen.getByRole('button', { name: i18n.t('subscriptionsPage.next') })
    await waitFor(() => expect(button).toBeEnabled())
    fireEvent.click(button)
  }
  await go()
  await screen.findByText('sub-50')
  expect(calls.at(-1)?.get('cursor')).toBe('next|2026-01-01T00:00:00.000Z|sub-49')
  expect(screen.getByRole('button', { name: i18n.t('subscriptionsPage.next') })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: i18n.t('subscriptionsPage.prev') }))
  await screen.findByText('sub-49')
  await go()
  await screen.findByText('sub-50')
  fireEvent.click(screen.getByRole('switch', { name: i18n.t('subscriptionsPage.filters.trialOnly') }))
  await screen.findByText('sub-0')
  expect(calls.at(-1)?.get('isTrial')).toBe('true')
  expect(calls.at(-1)?.has('cursor')).toBe(false)
})
