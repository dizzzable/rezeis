/**
 * What the bot shows on a screen with media, as the panel tells it.
 *
 * The bot sends a screen's photo, video and GIF (reiwa `screen-banner.ts`); it
 * used to send only the photo. The panel now says which one a screen carries —
 * on the «Схема» canvas block, in «Карта бота»'s list and in its inspector, where
 * a video screen used to look like a screen with no media — and the map's
 * banner field saves a library GIF as ANIMATION so the bot sends it moving.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'

import { api } from '@/lib/api'
import { loadFeatureBundle } from '@/i18n/i18n'
import { emojiStudioPayload, packsPayload } from '@/features/custom-emoji/emoji-catalog.fixtures'
import { renderWithProviders } from '@/test/test-utils'
import type { BotMapPayload, GraphScreenMapNode } from '@/features/bot-map/types'
import { InspectorRouter } from '@/features/bot-map/components/inspector/InspectorRouter'
import { ListView } from '@/features/bot-map/components/ListView'

import { BotScreenNode } from './components/BotScreenNode'
import { bannerMediaType, screenMediaKind } from './media-kind'
import type { BotScreenNodeData } from './types'

vi.mock('@xyflow/react', async () => {
  const React = await import('react')
  return {
    Handle: () => React.createElement('span', { 'data-testid': 'flow-handle' }),
    Position: { Bottom: 'bottom', Left: 'left', Right: 'right', Top: 'top' },
  }
})

vi.mock('@/features/bot-flow/bot-flow-page', async () => {
  const React = await import('react')
  return { default: () => React.createElement('p', null, 'canvas') }
})

beforeAll(async () => {
  await loadFeatureBundle('botMap')
})

afterEach(() => {
  vi.restoreAllMocks()
})

function mockApi(): void {
  vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
    if (path === '/admin/custom-emoji/packs') return packsPayload([])
    if (path === '/admin/bot-config/emoji-studio') return emojiStudioPayload()
    return { data: [] }
  })
}

function graphScreen(overrides: Partial<GraphScreenMapNode> = {}): GraphScreenMapNode {
  return {
    id: 'screen-promo',
    kind: 'graph-screen',
    title: 'promo',
    group: 'graph',
    status: 'PUBLISHED',
    shortId: 'sc_promo',
    isRoot: false,
    textRu: '',
    textEn: '',
    buttonCount: 0,
    bannerUrl: null,
    ...overrides,
  }
}

function payloadOf(nodes: GraphScreenMapNode[]): BotMapPayload {
  return { nodes, edges: [], meta: { flowStatus: 'PUBLISHED', composedAt: '2026-12-06T00:00:00.000Z' } }
}

describe('screenMediaKind / bannerMediaType — the bot’s own rule', () => {
  it('names each stored type as the bot sends it', () => {
    expect(screenMediaKind('PHOTO', '/uploads/bot-flow/a.jpg')).toBe('photo')
    expect(screenMediaKind('VIDEO', '/uploads/bot-flow/a.mp4')).toBe('video')
    expect(screenMediaKind('ANIMATION', '/uploads/bot-flow/a.gif')).toBe('animation')
    expect(screenMediaKind('DOCUMENT', '/uploads/bot-flow/a.pdf')).toBe('document')
    expect(screenMediaKind(null, null)).toBeNull()
  })

  it('a library GIF saved as PHOTO is a GIF to the bot', () => {
    expect(screenMediaKind('PHOTO', '/uploads/bot-banners/b.GIF')).toBe('animation')
  })

  it('a GIF chosen as the banner is saved as ANIMATION, any other picture as PHOTO', () => {
    expect(bannerMediaType('/uploads/bot-banners/b.gif')).toBe('ANIMATION')
    expect(bannerMediaType('https://cdn.example/b.gif?v=1')).toBe('ANIMATION')
    expect(bannerMediaType('/uploads/bot-banners/b.webp')).toBe('PHOTO')
  })
})

describe('the media kind in the panel', () => {
  it('the «Схема» block says GIF on a GIF screen and Video on a video one', () => {
    mockApi()
    const node = (mediaType: BotScreenNodeData['mediaType'], mediaUrl: string): BotScreenNodeData => ({
      shortId: 'sc_promo',
      name: 'promo',
      textRu: 'Акция',
      textEn: '',
      parseMode: 'HTML',
      mediaType,
      mediaUrl,
      isRoot: false,
      buttons: [],
      systemButtons: [],
    })
    const props = (data: BotScreenNodeData) =>
      ({ id: 'screen-1', data, selected: false }) as unknown as Parameters<typeof BotScreenNode>[0]

    const { unmount } = renderWithProviders(<BotScreenNode {...props(node('ANIMATION', '/uploads/bot-flow/g.gif'))} />)
    expect(screen.getByText('GIF')).toHaveAttribute('data-media-kind', 'animation')
    unmount()

    renderWithProviders(<BotScreenNode {...props(node('VIDEO', '/uploads/bot-flow/v.mp4'))} />)
    expect(screen.getByText('Video')).toHaveAttribute('data-media-kind', 'video')
  })

  it('«Список» marks a video screen as one', () => {
    mockApi()
    const promo = graphScreen({ mediaKind: 'video', mediaUrl: '/uploads/bot-flow/v.mp4' })
    renderWithProviders(
      <ListView payload={payloadOf([promo])} visibleNodes={[promo]} selectedId={null} onSelect={() => undefined} />,
    )
    expect(screen.getByText('Video')).toHaveAttribute('data-media-kind', 'video')
  })

  it('the inspector previews a screen’s video and says how to change it', () => {
    mockApi()
    renderWithProviders(
      <InspectorRouter node={graphScreen({ mediaKind: 'video', mediaUrl: '/uploads/bot-flow/v.mp4' })} />,
    )
    expect(screen.getByLabelText('Screen video')).toHaveAttribute('src', '/uploads/bot-flow/v.mp4')
    expect(screen.getByText(/the bot sends it as a clip/)).toBeInTheDocument()
    expect(screen.getByText('Video')).toBeInTheDocument()
  })

  it('a screen with no media carries no media badge', () => {
    mockApi()
    renderWithProviders(<InspectorRouter node={graphScreen()} />)
    expect(document.querySelector('[data-media-kind]')).toBeNull()
    expect(screen.queryByLabelText('Screen video')).toBeNull()
  })
})
