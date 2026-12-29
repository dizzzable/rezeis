/**
 * Shared TanStack Query keys for admin surfaces.
 *
 * Realtime invalidation and feature queries should import these factories
 * instead of hand-writing arrays so prefix invalidation keeps working when a
 * page adds filters or splits a tab into multiple requests.
 */
export const adminQueryKeys = {
  extensions: {
    all: ['admin', 'extensions'] as const,
    list: ['admin', 'extensions', 'list'] as const,
    detail: (id: string) => ['admin', 'extensions', 'detail', id] as const,
    dashboard: ['admin', 'extensions', 'dashboard'] as const,
    placement: (slot: string) => ['admin', 'extensions', 'placements', slot] as const,
    report: (id: string, generation: number) => ['admin', 'extensions', 'report', id, generation] as const,
    diagnostics: (target: string) => ['admin', 'extensions', 'diagnostics', target] as const,
    hot: ['admin', 'extensions', 'hot'] as const,
  },
  audit: {
    all: ['audit'] as const,
    facets: ['audit-facets'] as const,
  },
  backups: {
    all: ['admin', 'backups'] as const,
  },
  broadcast: {
    all: ['admin', 'broadcast'] as const,
    audienceCount: (audience: string) => ['admin', 'broadcast', 'audience-count', audience] as const,
    detail: (id: string) => ['admin', 'broadcast', 'detail', id] as const,
    recipients: (id: string, status: string, page: number) =>
      ['admin', 'broadcast', 'recipients', id, status, page] as const,
  },
  dashboard: {
    all: ['admin', 'dashboard'] as const,
    summary: ['admin', 'dashboard', 'summary'] as const,
    systemHealth: ['admin', 'dashboard', 'system-health'] as const,
    reiwaSystemHealth: ['admin', 'dashboard', 'system-health', 'reiwa'] as const,
  },
  email: {
    settings: ['admin', 'email', 'settings'] as const,
  },
  imports: {
    all: ['admin', 'imports'] as const,
    planPreview: (importRecordId: string) => ['admin', 'imports', importRecordId, 'plan-preview'] as const,
  },
  notifications: {
    all: ['admin', 'notifications'] as const,
    templates: ['admin', 'notifications', 'templates'] as const,
    /**
     * The notification centre — this operator's own alerts. `all` is the
     * prefix both the badge and the list sit under, so one invalidation after
     * a realtime event refreshes whichever of them is on screen.
     */
    inbox: {
      all: ['admin', 'notifications', 'inbox'] as const,
      unread: ['admin', 'notifications', 'inbox', 'unread'] as const,
      list: (filter: string) => ['admin', 'notifications', 'inbox', 'list', filter] as const,
    },
  },
  payments: {
    all: ['admin', 'payments'] as const,
    transactions: {
      all: ['admin', 'payments', 'transactions'] as const,
      list: (searchParams: string) => ['admin', 'payments', 'transactions', searchParams] as const,
    },
    webhooks: {
      all: ['admin', 'payments', 'webhooks'] as const,
    },
    /**
     * «Автоплатежи» — the operator's registry of live automatic charges
     * (`GET admin/payments/autopay/subscriptions`).
     */
    autopay: {
      all: ['admin', 'payments', 'autopay'] as const,
    },
    /**
     * «Чеки» — the «Мой налог» receipt queue (`GET admin/payments/moy-nalog/
     * queue`). Kept apart from `gateways` on purpose: the queue is about filed
     * receipts, not about a gateway's settings.
     */
    receipts: {
      all: ['admin', 'payments', 'receipts'] as const,
    },
    gateways: {
      all: ['admin', 'payments', 'gateways'] as const,
      supportedCurrencies: ['admin', 'payments', 'gateways', 'supported-currencies'] as const,
      providerSubscriptionSummary: ['admin', 'payments', 'gateways', 'provider-subscriptions-summary'] as const,
    },
    analytics: {
      all: ['admin', 'payments', 'analytics'] as const,
      providers: (days: number) => ['admin', 'payments', 'analytics', 'providers', days] as const,
      webhooks: (days: number) => ['admin', 'payments', 'analytics', 'webhooks', days] as const,
    },
  },
  settings: {
    all: ['admin', 'settings'] as const,
  },
  subscriptions: {
    all: ['admin', 'subscriptions'] as const,
    list: (filters: { readonly statusFilter: string; readonly trialOnly: boolean; readonly cursor?: string }) =>
      ['admin', 'subscriptions', 'list', filters] as const,
    stats: ['admin', 'subscriptions', 'stats'] as const,
  },
  users: {
    all: ['admin', 'users'] as const,
  },
} as const
