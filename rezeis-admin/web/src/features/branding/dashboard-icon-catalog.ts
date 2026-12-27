import { Bell, CircleDot, Crown, Flame, Gem, Gift, Heart, Rocket, ShoppingCart, Sparkles, Star, Target, TicketPercent, Trophy, Zap } from 'lucide-react'
import type { ComponentType, SVGProps } from 'react'

type Glyph = ComponentType<SVGProps<SVGSVGElement>>

/**
 * The header row, in the order the cabinet renders it. `Icon` is what the
 * cabinet ships for that position — the swatch a `default` glyph shows.
 */
export const DASHBOARD_ICONS: ReadonlyArray<{ key: string; Icon: Glyph; accent: string }> = [
  { key: 'quests', Icon: Sparkles, accent: '#f59e0b' },
  { key: 'wheel', Icon: CircleDot, accent: '#a78bfa' },
  // Its own icon since 30.10.2026: a different mechanic from the wheel.
  { key: 'contests', Icon: Trophy, accent: '#f97316' },
  { key: 'bell', Icon: Bell, accent: '#60a5fa' },
  { key: 'buy', Icon: ShoppingCart, accent: '#22c55e' },
  { key: 'promo', Icon: TicketPercent, accent: '#fb7185' },
]

/** Kept in step with `ICON_GLYPHS` in the panel API's branding interface. */
export const GLYPHS: ReadonlyArray<{ key: string; Icon: Glyph | null }> = [
  { key: 'default', Icon: null },
  { key: 'sparkles', Icon: Sparkles },
  { key: 'gift', Icon: Gift },
  { key: 'star', Icon: Star },
  { key: 'trophy', Icon: Trophy },
  { key: 'crown', Icon: Crown },
  { key: 'flame', Icon: Flame },
  { key: 'zap', Icon: Zap },
  { key: 'rocket', Icon: Rocket },
  { key: 'heart', Icon: Heart },
  { key: 'gem', Icon: Gem },
  { key: 'target', Icon: Target },
  { key: 'bell', Icon: Bell },
  { key: 'cart', Icon: ShoppingCart },
  { key: 'ticket', Icon: TicketPercent },
]
/**
 * Effect name to the class the mirrored CSS defines.
 *
 * The cabinet has the same map in `lib/icon-decor.ts`. Two copies, and the
 * parity test over the CSS covers the rules but not this — so the safety here
 * is that a name with no entry simply previews as no effect, which is visible
 * on screen the moment an operator clicks it.
 */
export const EFFECT_CLASS: Readonly<Record<string, string>> = {
  pulse: 'icon-effect-pulse',
  shake: 'icon-effect-shake',
  glow: 'icon-effect-glow',
  glint: 'icon-effect-glint',
  iridescent: 'icon-effect-iridescent',
}
