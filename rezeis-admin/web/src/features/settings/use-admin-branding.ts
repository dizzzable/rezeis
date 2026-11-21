import { useQuery } from '@tanstack/react-query'

import { api } from '@/lib/api'

export interface AdminBranding {
  /** The panel's name: its sidebar, the mobile menu and the browser tab. */
  readonly brandName: string
  readonly logoUrl: string | null
  readonly adminPwaIconUrl: string | null
}

interface AdminSettingsPayload {
  readonly branding?: {
    readonly adminPanelName?: string | null
    readonly logoUrl?: string | null
    readonly adminPwaIconUrl?: string | null
  } | null
}

/**
 * What the panel is called until an operator names it.
 *
 * The name comes from `branding.adminPanelName` — the panel's own field — and
 * never from `branding.brandName`, which is the cabinet's. Reading the brand
 * name here is what used to head a panel nobody had renamed "Reiwa", and what
 * made renaming either half rename the other.
 */
const DEFAULT_PANEL_NAME = 'Rezeis'

export function useAdminBranding(): AdminBranding {
  const query = useQuery<AdminSettingsPayload>({
    queryKey: ['admin', 'settings'],
    queryFn: async () => (await api.get<AdminSettingsPayload>('/admin/settings')).data,
  })
  const branding = query.data?.branding
  return {
    brandName: branding?.adminPanelName?.trim() || DEFAULT_PANEL_NAME,
    logoUrl: branding?.logoUrl?.trim() || null,
    adminPwaIconUrl: branding?.adminPwaIconUrl?.trim() || null,
  }
}
