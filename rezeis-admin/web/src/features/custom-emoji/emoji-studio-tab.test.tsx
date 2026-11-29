/**
 * «Слоты эмодзи» says what a slot the bot reads by itself draws.
 *
 * A row showed a key and where the bot uses it. For the greeting's
 * mini-profile that is one answer on every row (`welcome.mini-profile`), and a
 * subscription from a plan of two parts has two traffic lines: the first under
 * SUB_TRAFFIC, the second under SUB_TRAFFIC_2 (reiwa `buildPartTrafficLine`).
 * Two rows a digit apart, with nothing to say which line each one is.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'

import { api } from '@/lib/api'
import { i18n } from '@/i18n/i18n'
import { renderWithProviders } from '@/test/test-utils'

import { EmojiStudioTab } from './emoji-studio-tab'

function slot(key: string, unicode: string, usedIn: readonly string[]): Record<string, unknown> {
  return { id: `id-${key}`, key, unicode, tgEmojiId: null, premiumPreview: null, usedIn }
}

function mockStudio(): void {
  vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
    if (path === '/admin/bot-config/emoji-studio') {
      return {
        data: {
          ownerHasPremium: true,
          slots: [
            slot('SUB_TRAFFIC', '📈', ['welcome.mini-profile']),
            slot('SUB_TRAFFIC_2', '🛡', ['welcome.mini-profile']),
            // A slot the operator made for their own copy: nothing is known of it.
            slot('CARD', '💳', ['text:welcome']),
          ],
        },
      }
    }
    return { data: [] }
  })
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('the emoji slots table', () => {
  it('names the slot of each traffic line under its key', async () => {
    mockStudio()
    renderWithProviders(<EmojiStudioTab />)

    const second = (await screen.findByText('SUB_TRAFFIC_2')).closest('tr')
    expect(second).not.toBeNull()
    expect(within(second as HTMLElement).getByText('Traffic of the plan’s second part')).toBeInTheDocument()

    const first = screen.getByText('SUB_TRAFFIC').closest('tr')
    const firstName = i18n.t('emojiPacksPage.studio.slotNames.SUB_TRAFFIC')
    expect(firstName).not.toBe('emojiPacksPage.studio.slotNames.SUB_TRAFFIC')
    expect(within(first as HTMLElement).getByText(firstName)).toBeInTheDocument()
  })

  it('leaves a slot it knows nothing of with its key alone', async () => {
    mockStudio()
    renderWithProviders(<EmojiStudioTab />)

    const cell = (await screen.findByText('CARD')).closest('td')
    expect(cell?.textContent).toBe('CARD')
  })
})
