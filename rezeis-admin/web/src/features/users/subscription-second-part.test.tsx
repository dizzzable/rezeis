/**
 * «ВТОРАЯ ЧАСТЬ» ON THE SUBSCRIPTION CARD.
 *
 * A subscription of a plan of two parts has a second Remnawave profile with a
 * traffic limit of its own. The card shows it under the traffic controls, lets
 * the operator type its limit by the first part's rule and reset its traffic
 * alone — and says nothing new for a subscription of one part.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { i18n, loadFeatureBundle } from '@/i18n/i18n'
import { api } from '@/lib/api'
import { renderWithProviders } from '@/test/test-utils'
import { usePermissionStore } from '@/features/rbac'

import { secondPartLimitPatch } from './second-part-limit-patch'

vi.mock('@/features/plans/plans-api', () => ({ usePlans: () => ({ data: [] }) }))
vi.mock('sonner', () => ({ toast: { info: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn() } }))

import UserDetailPanel from './user-detail-panel'

const SUBSCRIPTION = {
  id: 'sub-1',
  status: 'ACTIVE',
  isTrial: false,
  trafficLimit: 100,
  deviceLimit: 3,
  expireAt: '2026-12-01T10:00:00.000Z',
  remnawaveId: null,
  configUrl: null,
  plan: { id: 'plan-1', name: 'Base', type: 'BOTH' },
}

const SECOND_PART = {
  primaryLabel: 'Обычные',
  serverLabel: 'Обход',
  internalSquads: ['squad-bypass'],
  issuedTrafficLimit: 50,
  trafficLimit: 70,
  remnawaveId: '77',
  trafficAddOns: { totalGb: 20, items: [{ gb: 20, endsAt: '2026-12-01T10:00:00.000Z', resetAt: null }] },
}

function buildUser(subscription: Record<string, unknown>) {
  return {
    id: 'user-1',
    telegramId: '12345',
    username: 'alice',
    name: 'Alice',
    email: 'alice@example.com',
    language: 'en',
    role: 'USER',
    isBlocked: false,
    isPartner: false,
    points: 0,
    personalDiscount: 0,
    purchaseDiscount: 0,
    maxSubscriptions: 1,
    createdAt: '2026-06-04T10:00:00.000Z',
    updatedAt: '2026-06-04T10:00:00.000Z',
    subscriptions: [subscription],
    displayTimeZone: null,
    transactions: [],
    referralsGiven: [],
    partner: null,
    webAccount: null,
  }
}

async function openQuickEdits(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('tab', { name: /^(Subscriptions|Подписки)/ }))
  await user.click(await screen.findByRole('button', { name: 'Быстрые действия' }))
}

describe('what the block sends for the second part\'s limit', () => {
  it('a whole number of gigabytes from 1, and nothing for a value that did not move', () => {
    expect(secondPartLimitPatch({ stored: 50, typed: '80', unlimited: false })).toEqual({ kind: 'SAVE', limit: 80 })
    expect(secondPartLimitPatch({ stored: 50, typed: '50', unlimited: false })).toEqual({ kind: 'UNCHANGED' })
  })

  it('`null` for «без лимита», once', () => {
    expect(secondPartLimitPatch({ stored: 50, typed: '50', unlimited: true })).toEqual({ kind: 'SAVE', limit: null })
    expect(secondPartLimitPatch({ stored: null, typed: '', unlimited: true })).toEqual({ kind: 'UNCHANGED' })
  })

  it('asks for a value instead of sending what the server refuses: empty, zero, a fraction, a word', () => {
    for (const typed of ['', '0', '-3', '1.5', 'abc']) {
      expect(secondPartLimitPatch({ stored: 50, typed, unlimited: false })).toEqual({ kind: 'NEEDS_VALUE' })
    }
    // Unlimited before, the switch turned off and no number typed.
    expect(secondPartLimitPatch({ stored: null, typed: '', unlimited: false })).toEqual({ kind: 'NEEDS_VALUE' })
  })
})

describe('the subscription card of a subscription of two parts', () => {
  beforeAll(async () => {
    await loadFeatureBundle('userDetail')
    const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>
    proto['hasPointerCapture'] ??= () => false
    proto['setPointerCapture'] ??= () => {}
    proto['releasePointerCapture'] ??= () => {}
    proto['scrollIntoView'] ??= () => {}
  })

  beforeEach(async () => {
    vi.restoreAllMocks()
    usePermissionStore.setState({ loaded: true, role: 'DEV' })
    await i18n.changeLanguage('ru')
    await loadFeatureBundle('userDetail')
    await waitFor(() => expect(i18n.hasResourceBundle('ru', 'translation')).toBe(true))
  })

  afterEach(async () => {
    cleanup()
    if (i18n.language !== 'en') await i18n.changeLanguage('en')
  })

  it('shows the second part under the traffic controls: its limit, what the plan gives, its add-ons', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'get').mockResolvedValue({ data: buildUser({ ...SUBSCRIPTION, secondPartInfo: SECOND_PART }) })

    renderWithProviders(<UserDetailPanel telegramId="12345" />)
    await openQuickEdits(user)

    const block = await screen.findByTestId('second-part')
    expect(block).toHaveTextContent('Вторая часть · Обход')
    expect(block).toHaveTextContent('профиль Remnawave #77')
    expect(block).toHaveTextContent('По тарифу: 50 GB')
    expect(within(block).getByRole('spinbutton', { name: 'Лимит трафика второй части (GB)' })).toHaveValue(70)
    // The add-on bought for the second part is said beside ITS limit…
    expect(within(block).getByTestId('second-part-add-ons')).toHaveTextContent('из них докупки: +20 ГБ')
    // …and not beside the first part's, which holds none.
    expect(screen.queryByTestId('traffic-add-ons')).toBeNull()
    // The read-only row above the editor names it too.
    expect(screen.getByText('Трафик второй части (Обход)')).toBeInTheDocument()
  })

  it('saves the second part\'s limit alone, as `secondTrafficLimit`', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'get').mockResolvedValue({ data: buildUser({ ...SUBSCRIPTION, secondPartInfo: SECOND_PART }) })
    const patch = vi.spyOn(api, 'patch').mockResolvedValue({ data: {} })

    renderWithProviders(<UserDetailPanel telegramId="12345" />)
    await openQuickEdits(user)

    const block = await screen.findByTestId('second-part')
    const input = within(block).getByRole('spinbutton', { name: 'Лимит трафика второй части (GB)' })
    await user.clear(input)
    await user.type(input, '90')
    await user.click(within(block).getByRole('button', { name: 'Сохранить лимит второй части' }))

    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1))
    expect(patch).toHaveBeenCalledWith('/admin/users/subscriptions/sub-1', { secondTrafficLimit: 90 })
  })

  it('«Сбросить трафик второй части» asks for the second part only; «Сбросить трафик» stays the subscription\'s', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'get').mockResolvedValue({ data: buildUser({ ...SUBSCRIPTION, secondPartInfo: SECOND_PART }) })
    // The subscriptions tab now also mounts the quote panel, whose
    // `/admin/subscriptions/action-policy` lookup is itself a POST. The card
    // therefore issues two POSTs while it opens, so counting calls would pin
    // the neighbours' behaviour instead of the reset. Collect them and filter
    // by route, the way `plan-access-toggle.test.tsx` does.
    const posts: Array<{ url: string; body: unknown }> = []
    vi.spyOn(api, 'post').mockImplementation((async (url: string, body?: unknown) => {
      posts.push({ url, body })
      return { data: { reset: true } }
    }) as unknown as typeof api.post)

    renderWithProviders(<UserDetailPanel telegramId="12345" />)
    await openQuickEdits(user)

    const block = await screen.findByTestId('second-part')
    await user.click(within(block).getByRole('button', { name: 'Сбросить трафик второй части' }))

    const resets = () => posts.filter(({ url }) => url === '/admin/users/subscriptions/sub-1/reset-traffic')
    await waitFor(() => expect(resets()).toHaveLength(1))
    expect(resets()).toEqual([
      { url: '/admin/users/subscriptions/sub-1/reset-traffic', body: { part: 'secondary' } },
    ])
  })

  it('shows no second part for a subscription of one part', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'get').mockResolvedValue({ data: buildUser(SUBSCRIPTION) })

    renderWithProviders(<UserDetailPanel telegramId="12345" />)
    await openQuickEdits(user)

    await screen.findByText('Лимит трафика (GB)')
    expect(screen.queryByTestId('second-part')).toBeNull()
    expect(screen.queryByText(/Трафик второй части/)).toBeNull()
  })
})
