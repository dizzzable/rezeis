import { beforeAll, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { api } from '@/lib/api'
import { loadFeatureBundle } from '@/i18n/i18n'
import { renderWithProviders } from '@/test/test-utils'

import { BotMapShell } from './components/BotMapShell'
import type { BotMapPayload } from './types'

const PAYLOAD: BotMapPayload = {
  nodes: [
    {
      id: 'screen-help',
      kind: 'graph-screen',
      title: 'help',
      group: 'graph',
      status: 'PUBLISHED',
      shortId: 'sc_help',
      isRoot: false,
      textRu: 'Поддержка',
      textEn: 'Support',
      buttonCount: 0,
      bannerUrl: null,
    },
    {
      id: '__reply_keyboard__',
      kind: 'reply-keyboard',
      title: 'Reply',
      group: 'reply',
      buttons: [],
    },
    {
      id: 'mini-app:/renew',
      kind: 'mini-app-terminal',
      title: 'Продление',
      group: 'terminal',
      route: '/renew',
      descriptionRu: 'Страница продления',
      descriptionEn: 'Renewal page',
    },
  ],
  edges: [],
  meta: { flowStatus: 'PUBLISHED', composedAt: new Date().toISOString() },
}

describe('BotMapShell', () => {
  beforeAll(async () => {
    await loadFeatureBundle('botMap')
  })

  it('renders the page title and the visible nodes from the payload', () => {
    renderWithProviders(
      <BotMapShell
        payload={PAYLOAD}
        isFetching={false}
        onRefresh={() => undefined}
      />,
    )

    // Title is keyed by the bundle that was just loaded — exact text varies
    // by active locale (EN by default in tests, but production traffic is
    // RU-first), so accept either rendering.
    expect(
      screen.getByRole('heading', { name: /Карта бота|Bot map/i }),
    ).toBeInTheDocument()
    // List view shows every node card title (also rendered in the rail,
    // so multiple matches are expected — assert presence rather than uniqueness).
    expect(screen.getAllByText('help').length).toBeGreaterThan(0)
    // The menu node under the name the canvas gives it — the bot's main menu,
    // sent as the inline keyboard under the greeting — not the payload's title.
    expect(screen.getAllByText('Main menu').length).toBeGreaterThan(0)
    expect(screen.queryByText('Reply')).toBeNull()
    expect(screen.getAllByText('Продление').length).toBeGreaterThan(0)
  })

  it('says that the map shows the draft while the bot serves the published version', () => {
    renderWithProviders(
      <BotMapShell
        payload={{
          ...PAYLOAD,
          meta: {
            flowStatus: 'DRAFT',
            deliveredFlowStatus: 'PUBLISHED',
            draftVersion: 4,
            deliveredVersion: 3,
            composedAt: new Date().toISOString(),
          },
        }}
        isFetching={false}
        onRefresh={() => undefined}
      />,
    )

    expect(screen.getByText(/Showing draft v4/)).toBeInTheDocument()
    expect(screen.getByText(/the bot serves published v3/)).toBeInTheDocument()
  })

  it('shows what each cabinet process holds, not only the two-minute failure card', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'get').mockResolvedValue({
      data: {
        checkedAt: new Date().toISOString(),
        groups: [
          {
            key: 'botConfig',
            current: 'v2',
            consumers: [
              { consumer: 'api', held: 'v2', reportedAt: Date.now() - 5_000, fresh: true, delivered: true },
              { consumer: 'bot', held: 'v1', reportedAt: Date.now() - 5_000, fresh: true, delivered: false },
            ],
          },
        ],
      },
    })
    renderWithProviders(
      <BotMapShell payload={PAYLOAD} isFetching={false} onRefresh={() => undefined} />,
    )

    await user.click(screen.getByRole('button', { name: /Config delivery/i }))

    expect(await screen.findByText('bot settings')).toBeInTheDocument()
    expect(screen.getByText('cabinet site')).toBeInTheDocument()
    expect(screen.getByText('current version')).toBeInTheDocument()
    expect(screen.getByText('holds an older version')).toBeInTheDocument()
    expect(api.get).toHaveBeenCalledWith('/admin/bot-config/delivery')
  })
})
