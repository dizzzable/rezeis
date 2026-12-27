import { describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { api } from '@/lib/api'
import { renderWithProviders } from '@/test/test-utils'

import { BotSettingsSection, SUBSCRIPTION_INFO_FORMAT_KEY } from './bot-settings-section'
import { normaliseSubscriptionInfoFormat } from './subscription-info-format'

/**
 * Two controls that had no way in before: the greeting's subscription layout
 * (`bot.subscription_info_format` — the server read three words, nothing in the
 * panel wrote them) and the manual cache-bust (`POST refresh-bot`, whose route
 * and copy existed with no caller).
 */
describe('BotSettingsSection', () => {
  it('reads the stored format the way the server does', () => {
    expect(normaliseSubscriptionInfoFormat('compact')).toBe('compact')
    expect(normaliseSubscriptionInfoFormat(' MINIMAL ')).toBe('minimal')
    // Anything else — an empty row, a typo typed into «Тексты» — is the
    // server's own default, and the select shows the value the bot uses.
    expect(normaliseSubscriptionInfoFormat('')).toBe('full')
    expect(normaliseSubscriptionInfoFormat(null)).toBe('full')
    expect(normaliseSubscriptionInfoFormat('super')).toBe('full')
  })

  it('saves the chosen layout under bot.subscription_info_format', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn()
    renderWithProviders(
      <BotSettingsSection
        rows={[{ id: 'row-format', key: SUBSCRIPTION_INFO_FORMAT_KEY, value: 'full', visible: false }]}
        onSave={onSave}
        disabled={false}
      />,
    )

    await user.click(screen.getByRole('combobox', { name: 'Subscription format under the greeting' }))
    await user.click(await screen.findByRole('option', { name: 'Compact' }))

    expect(onSave).toHaveBeenCalledWith({
      key: SUBSCRIPTION_INFO_FORMAT_KEY,
      value: 'compact',
      row: expect.objectContaining({ id: 'row-format' }),
    })
    expect(SUBSCRIPTION_INFO_FORMAT_KEY).toBe('bot.subscription_info_format')
  })

  it('pushes a manual cache-bust to the cabinet', async () => {
    const user = userEvent.setup()
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { ok: true } })
    renderWithProviders(<BotSettingsSection rows={[]} onSave={() => undefined} disabled={false} />)

    await user.click(screen.getByRole('button', { name: 'Force-refresh the bot cache' }))

    expect(post).toHaveBeenCalledWith('/admin/bot-config/refresh-bot')
  })
})
