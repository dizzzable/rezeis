import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { i18nReady, loadFeatureBundle } from '@/i18n/i18n'
import { api } from '@/lib/api'
import { renderWithProviders } from '@/test/test-utils'
import { SubscriptionReissueLink } from './subscription-reissue-link'

beforeAll(async () => {
  await i18nReady
  await loadFeatureBundle('userDetail')
})

/**
 * «Перевыпустить ссылку»: irreversible, so it asks first, says that the old
 * link stops working, and only the confirmation sends anything — to the
 * subscription's own rotation, not to the one-profile Remnawave revoke.
 */
describe('SubscriptionReissueLink', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('asks first, explains the old link dies, and sends nothing on cancel', async () => {
    const user = userEvent.setup()
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { reissued: true } })
    renderWithProviders(<SubscriptionReissueLink subscriptionId="sub-1" twoParts={false} />)

    await user.click(screen.getByRole('button', { name: 'Reissue link' }))
    expect(await screen.findByText(/The old link stops working at once/)).toBeInTheDocument()
    expect(screen.queryByTestId('reissue-link-two-parts')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(post).not.toHaveBeenCalled()
  })

  it('reissues through the subscription route on confirm', async () => {
    const user = userEvent.setup()
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { reissued: true } })
    renderWithProviders(<SubscriptionReissueLink subscriptionId="sub-1" twoParts={false} />)

    await user.click(screen.getByRole('button', { name: 'Reissue link' }))
    await user.click(await screen.findByRole('button', { name: 'Reissue' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/admin/users/subscriptions/sub-1/reissue-link'))
    expect(post).not.toHaveBeenCalledWith(expect.stringContaining('/admin/remnawave/users/'))
  })

  it('says that both parts change on a subscription of two parts', async () => {
    const user = userEvent.setup()
    renderWithProviders(<SubscriptionReissueLink subscriptionId="sub-1" twoParts />)
    await user.click(screen.getByRole('button', { name: 'Reissue link' }))
    expect(await screen.findByTestId('reissue-link-two-parts')).toHaveTextContent(
      'The subscription has two parts: the links of both profiles and the shared link the subscriber sees are reissued.',
    )
  })
})
