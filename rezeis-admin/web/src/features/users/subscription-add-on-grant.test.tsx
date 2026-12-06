import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { i18nReady, loadFeatureBundle } from '@/i18n/i18n'
import { api } from '@/lib/api'
import { renderWithProviders } from '@/test/test-utils'
import { SubscriptionAddOnGrant, type AddOnGrantOffer } from './subscription-add-on-grant'

beforeAll(async () => {
  await i18nReady
  await loadFeatureBundle('userDetail')
})

/**
 * ── «ВЫДАТЬ ДОП. УСЛУГУ» ─────────────────────────────────────────────────
 *
 * The operator grants an add-on from the user card. The list is the cabinet's
 * offer for the subscription; on two parts an add-on either part can take asks
 * which one, as the cabinet does; the key is one per dialog, kept on a retry.
 */

const ONE_PART: AddOnGrantOffer = {
  availability: 'AVAILABLE',
  addOns: [
    { id: 'a-traffic', name: '+50 GB', type: 'EXTRA_TRAFFIC', value: 50, lifetime: 'UNTIL_SUBSCRIPTION_END' },
  ],
}

const TWO_PARTS: AddOnGrantOffer = {
  availability: 'AVAILABLE',
  parts: { primary: { label: 'Обычные' }, secondary: { label: 'Обход' } },
  addOns: [
    {
      id: 'a-traffic',
      name: '+50 GB',
      type: 'EXTRA_TRAFFIC',
      value: 50,
      lifetime: 'UNTIL_SUBSCRIPTION_END',
      targetParts: ['primary', 'secondary'],
    },
  ],
}

function serve(offer: AddOnGrantOffer) {
  vi.spyOn(api, 'get').mockResolvedValue({ data: offer })
}

async function open(user: ReturnType<typeof userEvent.setup>) {
  renderWithProviders(<SubscriptionAddOnGrant subscriptionId="sub-1" />)
  await user.click(screen.getByRole('button', { name: 'Grant an add-on' }))
  await user.click(await screen.findByRole('combobox', { name: 'Add-on' }))
  await user.click(await screen.findByRole('option', { name: '+50 GB' }))
}

describe('SubscriptionAddOnGrant', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('grants the chosen add-on with a key, and reads the offer of this subscription', async () => {
    const user = userEvent.setup()
    serve(ONE_PART)
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { replayed: false } })

    await open(user)
    expect(api.get).toHaveBeenCalledWith('/admin/users/subscriptions/sub-1/add-on-grants/offer')
    // One part: nothing to choose.
    expect(screen.queryByRole('combobox', { name: 'Which part of the subscription' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Grant' }))

    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    const [path, body] = post.mock.calls[0] as [string, Record<string, unknown>]
    expect(path).toBe('/admin/users/subscriptions/sub-1/add-on-grants')
    expect(body.addOnId).toBe('a-traffic')
    expect(typeof body.idempotencyKey).toBe('string')
    expect(String(body.idempotencyKey).length).toBeGreaterThanOrEqual(8)
    expect(body).not.toHaveProperty('targetPart')
  })

  it('asks which part when both can take it, and will not grant until one is chosen', async () => {
    const user = userEvent.setup()
    serve(TWO_PARTS)
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { replayed: false } })

    await open(user)
    expect(screen.getByRole('button', { name: 'Grant' })).toBeDisabled()
    await user.click(screen.getByRole('combobox', { name: 'Which part of the subscription' }))
    await user.click(await screen.findByRole('option', { name: 'Обход' }))
    await user.click(screen.getByRole('button', { name: 'Grant' }))

    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect((post.mock.calls[0]?.[1] as Record<string, unknown>).targetPart).toBe('secondary')
  })

  it('keeps the key on a retry after a lost answer, so the second press is the same grant', async () => {
    const user = userEvent.setup()
    serve(ONE_PART)
    const post = vi
      .spyOn(api, 'post')
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockResolvedValueOnce({ data: { replayed: true } })

    await open(user)
    await user.click(screen.getByRole('button', { name: 'Grant' }))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Grant' })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: 'Grant' }))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2))

    const first = post.mock.calls[0]?.[1] as Record<string, unknown>
    const second = post.mock.calls[1]?.[1] as Record<string, unknown>
    expect(second.idempotencyKey).toBe(first.idempotencyKey)
  })

  it('takes a fresh key after a grant known not to have happened', async () => {
    const user = userEvent.setup()
    serve(ONE_PART)
    const post = vi
      .spyOn(api, 'post')
      .mockRejectedValueOnce({ response: { status: 409, data: { code: 'OPERATOR_GRANT_FAILED' } } })
      .mockResolvedValueOnce({ data: { replayed: false } })

    await open(user)
    await user.click(screen.getByRole('button', { name: 'Grant' }))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Grant' })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: 'Grant' }))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2))

    const first = post.mock.calls[0]?.[1] as Record<string, unknown>
    const second = post.mock.calls[1]?.[1] as Record<string, unknown>
    expect(second.idempotencyKey).not.toBe(first.idempotencyKey)
  })

  it('says so when the subscription can take nothing', async () => {
    const user = userEvent.setup()
    serve({ availability: 'EMPTY', addOns: [] })
    renderWithProviders(<SubscriptionAddOnGrant subscriptionId="sub-1" />)
    await user.click(screen.getByRole('button', { name: 'Grant an add-on' }))
    expect(await screen.findByTestId('add-on-grant-empty')).toHaveTextContent(
      'No add-on can be granted to this subscription right now.',
    )
    expect(screen.getByRole('button', { name: 'Grant' })).toBeDisabled()
  })
})
