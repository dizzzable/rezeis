import type { BotFlowMediaType } from './types'

/**
 * What the bot shows on a screen with media: reiwa (`screen-banner.ts`) sends a
 * `photo` with sendPhoto, a `video` with sendVideo and an `animation` (GIF)
 * with sendAnimation. A `document` is in the enum, but nothing in the panel
 * stores one and the bot shows such a screen as text.
 */
export type ScreenMediaKind = 'photo' | 'video' | 'animation' | 'document'

/** A `.gif` URL — the banner library names each file by its sniffed type. */
export function isGifUrl(url: string | null | undefined): boolean {
  if (url === null || url === undefined) return false
  const path = url.trim().split(/[?#]/, 1)[0] ?? ''
  return /\.gif$/i.test(path)
}

/**
 * The kind the bot sends a screen's stored media as, the bot's own rule: a
 * PHOTO whose URL is a `.gif` goes out as an animation (the graph editor of
 * «Карта бота» used to save library GIFs as PHOTO).
 */
export function screenMediaKind(
  type: BotFlowMediaType | null,
  url: string | null | undefined,
): ScreenMediaKind | null {
  switch (type) {
    case 'PHOTO':
      return isGifUrl(url) ? 'animation' : 'photo'
    case 'VIDEO':
      return 'video'
    case 'ANIMATION':
      return 'animation'
    case 'DOCUMENT':
      return 'document'
    default:
      return null
  }
}

/** The stored type for a picture chosen as a screen's banner: a GIF is ANIMATION. */
export function bannerMediaType(url: string): Extract<BotFlowMediaType, 'PHOTO' | 'ANIMATION'> {
  return isGifUrl(url) ? 'ANIMATION' : 'PHOTO'
}
