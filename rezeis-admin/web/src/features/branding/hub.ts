import { Gamepad2, Gift, Sparkles, Star, TicketPercent, Trophy } from 'lucide-react'
import type { ActivityHub, HeaderAction } from './branding-form-schema'

export const hubIcons = { gift: Gift, sparkles: Sparkles, game: Gamepad2, trophy: Trophy, star: Star, ticket: TicketPercent }
export type HubItem = HeaderAction | { id: string; game?: true }
export function orderedActions(actions: readonly HeaderAction[], hub: ActivityHub): HubItem[] {
  const result: HubItem[] = [...actions]
  for (const plugin of hub.plugins) result.splice(plugin.position, 0, plugin)
  return result
}

export function hubTitle(hub: ActivityHub, language: string, fallback: string) {
  return (language.startsWith('ru') ? hub.titleRu : hub.titleEn).trim() || fallback
}
