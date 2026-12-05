import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { api } from '@/lib/api'
import { loadFeatureBundle } from '@/i18n/i18n'
import { renderWithProviders } from '@/test/test-utils'
import { ScreenEditorPanel } from './ScreenEditorPanel'
import type { BotFlowScreen } from '../types'

// What the route loads with the page: part of the panel's words live in it.
beforeAll(async () => {
  await loadFeatureBundle('botMap')
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ScreenEditorPanel accessibility', () => {
  it('makes the banner upload control keyboard-operable and named', () => {
    renderWithProviders(<ScreenEditorPanel screen={screenFixture()} flowName="default" />)

    expect(screen.getByRole('button', { name: 'Choose screen banner' })).toBeInTheDocument()
    expect(screen.getByLabelText('Choose screen banner', { selector: 'input' })).toBeInTheDocument()
  })

  it('names the icon-only banner remove action', () => {
    renderWithProviders(
      <ScreenEditorPanel
        screen={screenFixture({ mediaType: 'PHOTO', mediaUrl: 'https://cdn.example.com/screen.png' })}
        flowName="default"
      />,
    )

    expect(screen.getByRole('button', { name: 'Remove screen banner' })).toBeInTheDocument()
  })

  it('names compact button editor controls', () => {
    renderWithProviders(
      <ScreenEditorPanel
        screen={screenFixture({ buttons: [buttonFixture()] })}
        flowName="default"
      />,
    )

    expect(screen.getByRole('spinbutton', { name: 'Row' })).toBeInTheDocument()
    expect(screen.getByRole('spinbutton', { name: 'Pos' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Action' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Style' })).toBeInTheDocument()
  })

  it('asks before deleting and says which buttons still point at the screen', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'get').mockResolvedValue({
      data: {
        screenId: 'screen-1',
        shortId: 'A1',
        name: 'start',
        flowButtons: 1,
        menuButtons: 1,
        notificationButtons: 1,
        total: 3,
      },
    })
    const del = vi.spyOn(api, 'delete')
    renderWithProviders(<ScreenEditorPanel screen={screenFixture()} flowName="default" />)

    await user.click(screen.getByRole('button', { name: 'Delete screen' }))

    // The reference count is fetched, not guessed from the list on screen.
    expect(await screen.findByText(/3 button/)).toBeInTheDocument()
    expect(api.get).toHaveBeenCalledWith('/admin/bot-flows/screens/screen-1/references')
    // Nothing is deleted until the operator confirms in the dialog.
    expect(del).not.toHaveBeenCalled()
  })
})

function buttonFixture(): BotFlowScreen['buttons'][number] {
  return {
    id: 'button-1',
    screenId: 'screen-1',
    labelRu: 'Кнопка',
    labelEn: 'Button',
    row: 0,
    col: 0,
    actionType: 'NAVIGATE',
    targetScreenId: null,
    url: null,
    webAppUrl: null,
    callbackAction: null,
    style: 'DEFAULT',
    iconCustomEmojiId: null,
  }
}

function screenFixture(overrides: Partial<BotFlowScreen> = {}): BotFlowScreen {
  return {
    id: 'screen-1',
    shortId: 'A1',
    flowId: 'flow-1',
    name: 'start',
    textRu: 'Privet',
    textEn: 'Hello',
    parseMode: 'HTML',
    mediaType: null,
    mediaFileId: null,
    mediaUrl: null,
    positionX: 0,
    positionY: 0,
    isRoot: true,
    buttons: [],
    ...overrides,
  }
}
