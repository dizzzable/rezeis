import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { i18nReady, loadFeatureBundle } from '@/i18n/i18n'
import { api } from '@/lib/api'
import { renderWithProviders } from '@/test/test-utils'
import { SubscriptionQuotePanel } from './subscription-quote-panel'

beforeAll(async () => {
  // The panel's words live in the lazy `userDetail` bundle the users route
  // loads; a bare render does not.
  await i18nReady
  await loadFeatureBundle('userDetail')
})

/**
 * ── «СКОЛЬКО БУДЕТ СТОИТЬ» ───────────────────────────────────────────────
 *
 * `POST /admin/subscriptions/quote` and `…/action-policy` exist and the cabinet
 * has always used them; the panel called neither, so an operator changing a
 * customer's plan or term did it blind — while the customer was shown a price
 * and the reasons an action is unavailable.
 */
describe('SubscriptionQuotePanel', () => {
  const policy = {
    userId: 'user-1',
    channel: 'WEB',
    actions: { NEW: true, ADDITIONAL: true, RENEW: true, UPGRADE: false, TRIAL: false },
    activeSubscriptionCount: 1,
    maxSubscriptions: 2,
    currentSubscriptionId: 'sub-1',
    availablePlans: [
      {
        id: 'plan-1',
        name: 'Premium',
        tag: null,
        type: 'TRAFFIC',
        trafficLimit: 100,
        deviceLimit: 3,
        trafficLimitStrategy: 'MONTH',
        durations: [
          { id: 'dur-1', days: 30 },
          { id: 'dur-2', days: 90 },
        ],
      },
    ],
    warnings: [],
  }

  const quote = {
    userId: 'user-1',
    purchaseType: 'RENEW',
    channel: 'WEB',
    isEligible: true,
    selectedSubscriptionId: 'sub-1',
    selectedPlan: policy.availablePlans[0],
    selectedDuration: { id: 'dur-1', days: 30 },
    availablePlans: policy.availablePlans,
    price: {
      gatewayType: 'YOOKASSA',
      currency: 'RUB',
      originalPrice: '300',
      price: '270',
      discountPercent: 10,
      discountSource: 'PERSONAL',
    },
    warnings: [],
  }

  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('counts the subscriptions against the cap and names the actions allowed', async () => {
    vi.spyOn(api, 'post').mockImplementation(async (path: string) => {
      if (path === '/admin/subscriptions/action-policy') return { data: policy }
      return { data: {} }
    })

    renderWithProviders(<SubscriptionQuotePanel userId="user-1" subscriptionId="sub-1" />)

    expect(await screen.findByText('Price and available actions')).toBeInTheDocument()
    expect(await screen.findByText('Subscriptions: 1 of 2')).toBeInTheDocument()
    // Twice on purpose: the allowed-action badge, and the control that already
    // sits on RENEW. UPGRADE/TRIAL are false, so they get no badge.
    expect(await screen.findAllByText('Renewal')).toHaveLength(2)
    expect(screen.queryByText('Plan change')).toBeNull()
    expect(api.post).toHaveBeenCalledWith('/admin/subscriptions/action-policy', {
      userId: 'user-1',
      subscriptionId: 'sub-1',
    })
  })

  it('prices the chosen plan and term, with the discount the customer would get', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'post').mockImplementation(async (path: string) => {
      if (path === '/admin/subscriptions/action-policy') return { data: policy }
      if (path === '/admin/subscriptions/quote') return { data: quote }
      return { data: {} }
    })

    renderWithProviders(<SubscriptionQuotePanel userId="user-1" subscriptionId="sub-1" />)

    await user.click(await screen.findByRole('combobox', { name: 'Plan' }))
    await user.click(await screen.findByRole('option', { name: 'Premium' }))
    await user.click(await screen.findByRole('combobox', { name: 'Term' }))
    await user.click(await screen.findByRole('option', { name: '30 days' }))

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith('/admin/subscriptions/quote', {
        userId: 'user-1',
        purchaseType: 'RENEW',
        subscriptionId: 'sub-1',
        planId: 'plan-1',
        durationDays: 30,
      }),
    )
    expect(await screen.findByText(/270 RUB/)).toBeInTheDocument()
    // The struck-through original and the discount sentence come from the
    // server's own answer, not from arithmetic here.
    expect(screen.getByText(/300 RUB/)).toBeInTheDocument()
    expect(screen.getByText(/10% discount/)).toBeInTheDocument()
  })

  it('shows the server’s own refusals instead of inventing a sentence per rule', async () => {
    vi.spyOn(api, 'post').mockImplementation(async (path: string) => {
      if (path === '/admin/subscriptions/action-policy') return { data: policy }
      if (path === '/admin/subscriptions/quote') {
        return {
          data: {
            ...quote,
            isEligible: false,
            price: null,
            warnings: [
              { code: 'DURATION_NOT_AVAILABLE', message: 'The selected duration is not available for this plan.' },
            ],
          },
        }
      }
      return { data: {} }
    })
    const user = userEvent.setup()

    renderWithProviders(<SubscriptionQuotePanel userId="user-1" subscriptionId="sub-1" />)

    await user.click(await screen.findByRole('combobox', { name: 'Plan' }))
    await user.click(await screen.findByRole('option', { name: 'Premium' }))

    expect(await screen.findByText(/DURATION_NOT_AVAILABLE/)).toBeInTheDocument()
    expect(
      screen.getByText('A purchase under these terms is not available — reasons above'),
    ).toBeInTheDocument()
  })
})
