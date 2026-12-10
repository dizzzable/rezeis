/**
 * What the bot adds to its main menu by itself, in the menu's inspector on
 * «Карта бота».
 *
 * reiwa builds the greeting's keyboard from the operator's buttons AND puts a
 * trial button on top for a customer with no active subscription while a trial
 * is on offer (`start.ts` → `resolveTrialButton` → `buildMainKeyboard`): «Попробовать
 * бесплатно», or «Попробовать за {{price}}» for a paid trial. Neither caption
 * was anywhere on the map, and neither were the texts the bot writes around the
 * greeting: its fallback when the greeting is empty and the subscription lines
 * under it.
 *
 * Nor were the emoji slots those lines are drawn with. A subscription from a
 * plan of two parts has two traffic lines (reiwa `buildPartTrafficLine`), the
 * second under an icon of its own — SUB_TRAFFIC_2 — and the map is where an
 * operator looks for what a line of the greeting is made of.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'

import { api } from '@/lib/api'
import { i18n, loadFeatureBundle } from '@/i18n/i18n'
import { emojiStudioPayload, packsPayload } from '@/features/custom-emoji/emoji-catalog.fixtures'
import { renderWithProviders } from '@/test/test-utils'

import { MainMenuSystemPanel } from './MainMenuSystemPanel'

/** A row of `GET /admin/bot-config/emojis` — a slot as the operator has it. */
interface SlotRow {
  readonly key: string
  readonly unicode: string
  readonly tgEmojiId: string | null
}

function mockTextsApi(texts: Readonly<Record<string, string>> = {}, slots: readonly SlotRow[] = []): void {
  vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
    if (path === '/admin/bot-config/emojis') {
      return { data: slots.map((slot, index) => ({ id: `emoji-${index}`, ...slot })) }
    }
    if (path === '/admin/bot-config/texts') {
      return {
        data: Object.entries(texts).map(([key, value], index) => ({
          id: `text-${index}`,
          key,
          value,
          visible: true,
          valueEn: null,
          createdAt: '2026-09-23T00:00:00.000Z',
          updatedAt: '2026-09-23T00:00:00.000Z',
        })),
      }
    }
    if (path === '/admin/custom-emoji/packs') return packsPayload([])
    if (path === '/admin/bot-config/emoji-studio') return emojiStudioPayload()
    return { data: [] }
  })
}

// What the route loads with the page: part of these words live in it.
beforeAll(async () => {
  await loadFeatureBundle('botMap')
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('the main menu’s own buttons', () => {
  it('lists the trial button in both its forms, each editing the caption the bot reads, and when it shows', async () => {
    mockTextsApi({ 'menu.btn_trial_free': 'Free caption', 'menu.btn_trial_paid': 'Paid caption {{price}}' })
    renderWithProviders(<MainMenuSystemPanel />)

    const region = screen.getByRole('region', { name: i18n.t('botFlow.mainMenu.title') })
    const free = within(region).getByRole('group', { name: i18n.t('botFlow.systemButtons.mainMenu.trial') })
    const paid = within(region).getByRole('group', { name: i18n.t('botFlow.systemButtons.mainMenu.trialPaid') })
    expect(await within(free).findByDisplayValue('Free caption')).toBeInTheDocument()
    expect(await within(paid).findByDisplayValue('Paid caption {{price}}')).toBeInTheDocument()
    expect(within(free).getByText(i18n.t('botFlow.systemButtons.conditions.trial'))).toBeInTheDocument()
    expect(within(paid).getByText(i18n.t('botFlow.systemButtons.conditions.trialPaid'))).toBeInTheDocument()
    // Its icon is the emoji registry's, not a system-button slot.
    expect(within(free).queryByRole('button', { name: 'Custom Emoji ID' })).toBeNull()
  })
})

describe('the texts the bot writes around the greeting', () => {
  it.each([
    'bot.welcome_message',
    'menu.choose_action',
    'profile.subscription',
    'profile.devices',
    'profile.devices_unlimited',
    'profile.traffic',
    'profile.unlimited',
    'profile.until',
    'common.not_available',
    // «Меню обновилось» over the menu, for an old button (24.09.2026).
    'menu.updated',
  ])('lists %s', async (key) => {
    mockTextsApi()
    renderWithProviders(<MainMenuSystemPanel />)

    expect(await screen.findByText(key)).toBeInTheDocument()
  })

  it('says when the greeting’s fallback and the subscription lines are shown', async () => {
    mockTextsApi()
    renderWithProviders(<MainMenuSystemPanel />)

    expect(await screen.findByText(i18n.t('botFlow.screenTexts.captions.welcomeMessage'))).toBeInTheDocument()
    expect(screen.getByText(i18n.t('botFlow.screenTexts.captions.chooseAction'))).toBeInTheDocument()
    // One caption for the whole block of subscription lines, above each of them
    // but the traffic line's: a plan of two parts captions its two itself.
    expect(screen.getAllByText(i18n.t('botFlow.screenTexts.captions.subscriptionLine'))).toHaveLength(6)
    const trafficCaption = i18n.t('botFlow.screenTexts.captions.trafficLine')
    expect(trafficCaption).not.toBe('botFlow.screenTexts.captions.trafficLine')
    expect(screen.getByText(trafficCaption)).toBeInTheDocument()
    // The pop-up an old button gets says when it is shown: its key says nothing.
    const staleCaption = i18n.t('botFlow.screenTexts.captions.menuUpdated')
    expect(staleCaption).not.toBe('botFlow.screenTexts.captions.menuUpdated')
    expect(screen.getByText(staleCaption)).toBeInTheDocument()
  })
})

describe('the switch of a system button', () => {
  /**
   * «Продлить» shipped with no way to take it away: reiwa added it for every
   * customer with a subscription and the map could only rename it (owner's
   * rule, 10.12.2026 — every button is editable from the map). Its switch
   * writes `bot.feature.renew_button`, which reiwa reads as
   * `features.renewButtonEnabled`.
   */
  const renewCard = (): HTMLElement => {
    const label = i18n.t('botFlow.systemButtons.mainMenu.renew')
    expect(label).not.toBe('botFlow.systemButtons.mainMenu.renew')
    return screen.getByRole('group', { name: label })
  }

  it('is off by default, and says what turning it on adds', async () => {
    // No `bot.feature.renew_button` row exists on an install that never opened
    // the map — and that install is from BEFORE the button existed, so absent
    // means OFF: an upgrade must not put a new button on anybody's screen.
    mockTextsApi({ 'menu.btn_renew': 'Продлить подписку' })
    renderWithProviders(<MainMenuSystemPanel />)

    const card = renewCard()
    const toggle = within(card).getByRole('switch', {
      name: i18n.t('botFlow.systemButtons.showButton'),
    })
    await vi.waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'))
    const hint = i18n.t('botFlow.systemButtons.disableHints.renew')
    expect(hint).not.toBe('botFlow.systemButtons.disableHints.renew')
    expect(within(card).getByText(hint)).toBeInTheDocument()
  })

  it('reads the row the panel writes, so switching it on survives a reload', async () => {
    mockTextsApi({ 'menu.btn_renew': 'Продлить подписку', 'bot.feature.renew_button': 'true' })
    renderWithProviders(<MainMenuSystemPanel />)

    const toggle = within(renewCard()).getByRole('switch', {
      name: i18n.t('botFlow.systemButtons.showButton'),
    })
    // Awaited, not read once: until the texts arrive the switch is held — a
    // value drawn from a still-loading cache would show the opposite of the
    // saved state, and a press there would write it over the operator's own.
    await vi.waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'))
  })

  it('reads an explicit «off» too, from the row an operator switched off', async () => {
    mockTextsApi({ 'menu.btn_renew': 'Продлить подписку', 'bot.feature.renew_button': 'false' })
    renderWithProviders(<MainMenuSystemPanel />)

    const toggle = within(renewCard()).getByRole('switch', {
      name: i18n.t('botFlow.systemButtons.showButton'),
    })
    // The default is already «off», so this pins that a SAVED off is not
    // mistaken for the absence of a row — both read off, but only one of them
    // is a decision the operator made.
    await vi.waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'))
  })

  it('is offered on «Продлить» alone — the trial button’s own rules decide it, and a switch would be a second «no trial»', async () => {
    mockTextsApi({ 'menu.btn_trial_free': 'Free', 'menu.btn_trial_paid': 'Paid {{price}}' })
    renderWithProviders(<MainMenuSystemPanel />)

    for (const labelKey of [
      'botFlow.systemButtons.mainMenu.trial',
      'botFlow.systemButtons.mainMenu.trialPaid',
    ]) {
      const card = screen.getByRole('group', { name: i18n.t(labelKey) })
      expect(
        within(card).queryByRole('switch'),
        `${labelKey} grew a switch reiwa reads no flag for`,
      ).toBeNull()
    }
  })

  /**
   * The colour. Every button an operator creates has one; the code-generated
   * «Продлить» was the first that could not be changed at all, so its colour
   * was whatever reiwa wrote into it.
   */
  it('lets the operator pick «Продлить»’s colour, and reads the saved one', async () => {
    mockTextsApi({ 'menu.btn_renew': 'Продлить подписку', 'bot.sysbtn_style.renew': 'SUCCESS' })
    renderWithProviders(<MainMenuSystemPanel />)

    const card = renewCard()
    const picker = within(card).getByRole('combobox', {
      name: i18n.t('botFlow.systemButtons.colour'),
    })
    await vi.waitFor(() =>
      expect(picker).toHaveTextContent(i18n.t('botConfigPage.buttons.styles.SUCCESS')),
    )
    // And the sentence says what the bot draws when nothing is picked.
    const defaultHint = i18n.t('botFlow.systemButtons.styleDefaults.renew')
    expect(defaultHint).not.toBe('botFlow.systemButtons.styleDefaults.renew')
    expect(within(card).getByText(defaultHint)).toBeInTheDocument()
  })
})

describe('the emoji slots of the subscription lines', () => {
  function slotList(): HTMLElement {
    const title = i18n.t('botFlow.mainMenu.emojiSlotsTitle')
    expect(title).not.toBe('botFlow.mainMenu.emojiSlotsTitle')
    return screen.getByRole('list', { name: title })
  }

  it('names every slot the lines are drawn with, the second traffic line’s after the first', () => {
    mockTextsApi()
    renderWithProviders(<MainMenuSystemPanel />)

    const rows = within(slotList()).getAllByRole('listitem')
    expect(rows.map((row) => row.querySelector('code')?.textContent)).toEqual([
      'SUB_PROFILE',
      'SUB_DEVICES',
      'SUB_TRAFFIC',
      'SUB_TRAFFIC_2',
      'SUB_EXPIRY',
      'TRAFFIC_OK',
      'TRAFFIC_WARN',
      'TRAFFIC_FULL',
    ])
    // What each one draws, in words: the keys of the two traffic lines differ by a digit.
    expect(within(rows[2]).getByText(i18n.t('emojiPacksPage.studio.slotNames.SUB_TRAFFIC'))).toBeInTheDocument()
    expect(within(rows[3]).getByText('Traffic of the plan’s second part')).toBeInTheDocument()
    for (const row of rows) {
      expect(row.querySelector('p')?.textContent, row.textContent ?? '').not.toMatch(/^emojiPacksPage|^$/)
    }
  })

  it('shows beside a slot the glyph the operator has in it', async () => {
    mockTextsApi({}, [
      { key: 'SUB_TRAFFIC', unicode: '📈', tgEmojiId: '5278778882848220741' },
      { key: 'SUB_TRAFFIC_2', unicode: '🚀', tgEmojiId: null },
    ])
    renderWithProviders(<MainMenuSystemPanel />)

    const list = slotList()
    expect(await within(list).findByText('🚀')).toBeInTheDocument()
    const rows = within(list).getAllByRole('listitem')
    expect(within(rows[2]).getByText('📈')).toBeInTheDocument()
    expect(within(rows[3]).getByText('🚀')).toBeInTheDocument()
    // A slot with no row yet is still listed, by its key and name alone.
    expect(rows[4].querySelector('code')?.textContent).toBe('SUB_EXPIRY')
    expect(rows[4].querySelector('[aria-hidden]')).toBeNull()
  })

  it('says where a slot is changed', () => {
    mockTextsApi()
    renderWithProviders(<MainMenuSystemPanel />)

    const hint = i18n.t('botFlow.mainMenu.emojiSlotsHint')
    expect(hint).not.toBe('botFlow.mainMenu.emojiSlotsHint')
    expect(screen.getByText(hint)).toBeInTheDocument()
  })
})
