import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'

import userEvent from '@testing-library/user-event'
import { api } from '@/lib/api'
import { loadFeatureBundle } from '@/i18n/i18n'
import { renderWithProviders } from '@/test/test-utils'
import { usePermissionStore } from '@/features/rbac'
import NotificationsPage from '@/features/notifications/notifications-page'

/**
 * B4 + B35: the template list says which types nothing ever sends («не
 * отправляется») and which also go to the inbox («и на почту») — both from
 * the server (`neverSent`, `mailable`), never a list kept in the panel.
 */

const TEMPLATES = [
  { id: 't1', type: 'user_hwid', title: 'HWID', body: 'b', isActive: true, neverSent: true, mailable: false },
  { id: 't2', type: 'expires_in_3_days', title: 'Expiry', body: 'b', isActive: true, neverSent: false, mailable: true },
  { id: 't3', type: 'referral_reward', title: 'Reward', body: 'b', isActive: true, neverSent: false, mailable: false },
  // An older panel: neither flag, so no badge at all.
  { id: 't4', type: 'legacy', title: 'Legacy', body: 'b', isActive: true },
]

beforeEach(async () => {
  await loadFeatureBundle('notifications')
  usePermissionStore.setState({
    loaded: true,
    loading: false,
    granted: new Set(['notifications:view', 'settings:view']),
  })
  vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
    if (path === '/admin/notifications/templates') return { data: TEMPLATES }
    if (path === '/admin/settings') return { data: { userNotifications: {}, systemNotifications: {} } }
    return { data: [] }
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

function rowOf(type: string): HTMLElement {
  // The toggle list above names some of the same keys in a <p>; the template
  // row names it in its type badge.
  const badge = screen.getAllByText(type).find((element) => element.tagName !== 'P')
  const row = badge?.closest('div.rounded-md')
  expect(row).not.toBeNull()
  return row as HTMLElement
}

describe('template list badges', () => {
  it('previews the matching saved template from a switch search without sending it', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({
      data: { title: 'Preview title', locale: 'ru', body: 'Sample message', buttons: [] },
    })
    const user = userEvent.setup()
    renderWithProviders(<NotificationsPage />)
    await user.type(await screen.findByRole('searchbox'), 'expires_in_3_days')
    await user.click(await screen.findByRole('button', { name: /Preview “Subscription expires in 3 days”/ }))
    expect(await screen.findByText('Sample message')).toBeInTheDocument()
    expect(post).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledWith('/admin/notifications/templates/t2/preview', { locale: 'ru' })
  })

  it('marks «never sent» and «also by email» from the server flags', async () => {
    renderWithProviders(<NotificationsPage />)
    await screen.findByText('user_hwid')

    expect(within(rowOf('user_hwid')).getByTestId('template-never-sent')).toHaveTextContent('never sent')
    expect(within(rowOf('user_hwid')).queryByTestId('template-mailable')).toBeNull()

    expect(within(rowOf('expires_in_3_days')).getByTestId('template-mailable')).toHaveTextContent('also by email')
    expect(within(rowOf('expires_in_3_days')).queryByTestId('template-never-sent')).toBeNull()

    expect(within(rowOf('referral_reward')).queryByTestId('template-mailable')).toBeNull()
    expect(within(rowOf('legacy')).queryByTestId('template-never-sent')).toBeNull()
    expect(within(rowOf('legacy')).queryByTestId('template-mailable')).toBeNull()
  })
})
