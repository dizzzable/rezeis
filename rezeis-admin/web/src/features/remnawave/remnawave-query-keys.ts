/**
 * Centralised query-key factory for the Remnawave admin page.
 *
 * All TanStack Query keys live here so cross-tab invalidations
 * (`queryClient.invalidateQueries({ queryKey: KEYS.nodes })` from a host
 * reorder, for example) hit the right cache without typo-driven misses.
 */
import { CLEANUP_SETTINGS_QUERY_KEY } from '@/lib/winback-cleanup'

export const KEYS = {
  status: ['remnawave', 'status'] as const,
  version: ['remnawave', 'version'] as const,
  health: ['remnawave', 'health'] as const,
  stats: ['remnawave', 'stats'] as const,
  recap: ['remnawave', 'recap'] as const,
  bandwidth: ['remnawave', 'bandwidth'] as const,
  nodes: ['remnawave', 'nodes'] as const,
  hosts: ['remnawave', 'hosts'] as const,
  internalSquads: ['remnawave', 'internal-squads'] as const,
  externalSquads: ['remnawave', 'external-squads'] as const,
  configProfiles: ['remnawave', 'config-profiles'] as const,
  hwidStats: ['remnawave', 'hwid-stats'] as const,
  hwidTopUsers: ['remnawave', 'hwid-top-users'] as const,
  subRequestHistory: ['remnawave', 'sub-request-history'] as const,
  subscriptionSettings: ['remnawave', 'subscription-settings'] as const,
  subscriptionTemplates: ['remnawave', 'subscription-templates'] as const,
  subscriptionPageConfigs: ['remnawave', 'subscription-page-configs'] as const,
  snippets: ['remnawave', 'snippets'] as const,
  infraProviders: ['remnawave', 'infra-providers'] as const,
  infraBillingNodes: ['remnawave', 'infra-billing-nodes'] as const,
  infraBillingHistory: ['remnawave', 'infra-billing-history'] as const,
  nodePlugins: ['remnawave', 'node-plugins'] as const,
  geo: ['remnawave', 'geo-distribution'] as const,
  webhookHealth: ['remnawave', 'webhook-health'] as const,
  /** Stored node traffic + panel memory for one window (`24h` / `7d`). */
  nodeUsage: (range: string) => ['remnawave', 'node-usage', range] as const,
  /** Usernames behind the numeric ids of one Live session list. */
  liveUserNames: (ids: string) => ['remnawave', 'live-user-names', ids] as const,
  /** The cabinet's server list for one panel profile («что видит подписчик», C2). */
  subscriberServers: (panelId: string) => ['remnawave', 'subscriber-servers', panelId] as const,
  // Shared with the «Возврат покупателя» warning on the notifications page.
  cleanupSettings: CLEANUP_SETTINGS_QUERY_KEY,
  liveNode: (uuid: string) => ['remnawave', 'live-node', uuid] as const,
} as const
