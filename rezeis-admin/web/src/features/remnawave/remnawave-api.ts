import { z } from "zod";
import { api } from "@/lib/api";
import { expectArray } from '@/lib/api-utils';

// ── Types ───────────────────────────────────────────────────────────────────

export interface RemnawaveStatus {
  isConfigured: boolean;
  isReachable: boolean;
  isLoginAllowed: boolean | null;
  isRegisterAllowed: boolean | null;
  authentication: {
    passwordEnabled: boolean;
    passkeyEnabled: boolean;
    oauth2Providers: Record<string, boolean>;
  } | null;
  branding: { title: string | null; logoUrl: string | null } | null;
}

export interface RemnawaveNode {
  uuid: string;
  name: string;
  address: string;
  port: number | null;
  isConnected: boolean;
  isDisabled: boolean;
  isConnecting: boolean;
  isTrafficTrackingActive: boolean;
  trafficLimitBytes: number | null;
  trafficUsedBytes: number | null;
  notifyPercent: number | null;
  viewPosition: number;
  countryCode: string;
  consumptionMultiplier: number;
  tags: string[];
  lastStatusChange: string | null;
  lastStatusMessage: string | null;
  createdAt: string;
  updatedAt: string;
  xrayUptime: number;
  usersOnline: number;
  activeConfigProfileUuid: string | null;
}

export interface RemnawaveHost {
  uuid: string;
  viewPosition: number;
  remark: string;
  address: string;
  port: number;
  isDisabled: boolean;
  isHidden: boolean;
  securityLayer: string;
  tag: string | null;
  tags: string[];
  configProfileUuid: string | null;
  configProfileInboundUuid: string | null;
  nodes: string[];
}

export interface RemnawaveSystemStats {
  users: {
    totalUsers: number;
    statusCounts: Record<string, number>;
    onlineStats: {
      lastDay: number;
      lastWeek: number;
      neverOnline: number;
      onlineNow: number;
    };
  };
  nodes: { totalOnline: number; totalBytesLifetime: number };
  cpu: { cores: number };
  memory: { total: number; free: number; used: number };
  uptime: number;
  timestamp: number;
}

export interface RemnawaveSystemRecap {
  thisMonth: { users: number; traffic: number };
  total: {
    users: number;
    nodes: number;
    traffic: number;
    nodesRam: number;
    nodesCpuCores: number;
    distinctCountries: number;
  };
  version: string;
  initDate: string;
}

export interface RemnawaveBandwidthStats {
  bandwidthLastTwoDays: {
    current: number;
    previous: number;
    difference: number;
  };
  bandwidthLastSevenDays: {
    current: number;
    previous: number;
    difference: number;
  };
  bandwidthLast30Days: {
    current: number;
    previous: number;
    difference: number;
  };
  bandwidthCalendarMonth: {
    current: number;
    previous: number;
    difference: number;
  };
  bandwidthCurrentYear: {
    current: number;
    previous: number;
    difference: number;
  };
}

export interface RemnawaveInternalSquad {
  uuid: string;
  name: string;
  viewPosition: number;
  membersCount: number;
  inboundsCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface RemnawaveExternalSquad {
  uuid: string;
  name: string;
  viewPosition: number;
  membersCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface RemnawaveConfigProfile {
  uuid: string;
  name: string;
  viewPosition: number;
  inbounds: {
    uuid: string;
    tag: string;
    type: string;
    network: string | null;
    security: string | null;
    port: number | null;
  }[];
  nodes: { uuid: string; name: string; countryCode: string }[];
  createdAt: string;
  updatedAt: string;
}

export interface RemnawaveSubscriptionSettings {
  uuid: string;
  profileTitle: string;
  supportLink: string | null;
  profileUpdateInterval: number;
  isProfileWebpageUrlEnabled: boolean;
  serveJsonAtBaseSubscription: boolean;
  isShowCustomRemarks: boolean;
  randomizeHosts: boolean;
  // Booleans summarising whether the panel exposes the corresponding payload.
  // Raw config blobs are intentionally hidden — the admin SPA shouldn't see
  // private subscription-rule internals.
  hasHappAnnounce: boolean;
  hasHappRouting: boolean;
  hasResponseRules: boolean;
  hasCustomRemarks: boolean;
}

export interface RemnawaveSubscriptionTemplate {
  uuid: string;
  name: string;
  viewPosition: number;
  templateType: string;
  hasYaml: boolean;
}

export interface RemnawaveHwidStats {
  byPlatform: { platform: string; count: number }[];
  /**
   * Devices per client app, summed across platforms by the panel — which reads
   * both shapes Remnawave has used for this and never counts a device twice.
   * Optional, so a partial answer degrades to "no data" instead of a crash.
   */
  apps?: { app: string; count: number }[];
  stats: {
    totalUniqueDevices: number;
    totalHwidDevices: number;
    averageHwidDevicesPerUser: number;
  };
}

// ── API calls ────────────────────────────────────────────────────────────────

async function getStatus(): Promise<RemnawaveStatus> {
  const res = await api.get<RemnawaveStatus>("/admin/remnawave/status");
  return res.data;
}

async function getSystemStats(): Promise<RemnawaveSystemStats> {
  const res = await api.get<RemnawaveSystemStats>(
    "/admin/remnawave/system/stats",
  );
  return res.data;
}

async function getSystemRecap(): Promise<RemnawaveSystemRecap> {
  const res = await api.get<RemnawaveSystemRecap>(
    "/admin/remnawave/system/recap",
  );
  return res.data;
}

async function getBandwidthStats(): Promise<RemnawaveBandwidthStats> {
  const res = await api.get<RemnawaveBandwidthStats>(
    "/admin/remnawave/system/bandwidth",
  );
  return res.data;
}

async function getAllNodes(): Promise<RemnawaveNode[]> {
  const res = await api.get("/admin/remnawave/nodes");
  return expectArray<RemnawaveNode>(res.data);
}

async function enableNode(uuid: string): Promise<void> {
  await api.post(`/admin/remnawave/nodes/${encodeURIComponent(uuid)}/enable`);
}

async function disableNode(uuid: string): Promise<void> {
  await api.post(`/admin/remnawave/nodes/${encodeURIComponent(uuid)}/disable`);
}

async function restartNode(uuid: string): Promise<void> {
  await api.post(`/admin/remnawave/nodes/${encodeURIComponent(uuid)}/restart`);
}

async function resetNodeTraffic(uuid: string): Promise<void> {
  await api.post(
    `/admin/remnawave/nodes/${encodeURIComponent(uuid)}/reset-traffic`,
  );
}

async function getAllHosts(): Promise<RemnawaveHost[]> {
  const res = await api.get("/admin/remnawave/hosts");
  return expectArray<RemnawaveHost>(res.data);
}

async function getInternalSquads(): Promise<RemnawaveInternalSquad[]> {
  const res = await api.get("/admin/remnawave/internal-squads");
  return expectArray<RemnawaveInternalSquad>(res.data);
}

async function getExternalSquads(): Promise<RemnawaveExternalSquad[]> {
  const res = await api.get("/admin/remnawave/external-squads");
  return expectArray<RemnawaveExternalSquad>(res.data);
}

async function getConfigProfiles(): Promise<RemnawaveConfigProfile[]> {
  const res = await api.get("/admin/remnawave/config-profiles");
  return expectArray<RemnawaveConfigProfile>(res.data);
}

async function getSubscriptionSettings(): Promise<RemnawaveSubscriptionSettings | null> {
  const res = await api.get<RemnawaveSubscriptionSettings | null>(
    "/admin/remnawave/subscription-settings",
  );
  return res.data;
}

async function getSubscriptionTemplates(): Promise<RemnawaveSubscriptionTemplate[]> {
  const res = await api.get("/admin/remnawave/subscription-templates");
  return expectArray<RemnawaveSubscriptionTemplate>(res.data);
}

async function getHwidStats(): Promise<RemnawaveHwidStats | null> {
  const res = await api.get<RemnawaveHwidStats | null>("/admin/remnawave/hwid/stats");
  return res.data;
}

export interface RemnawaveHwidTopUser {
  userUuid: string
  username: string
  telegramId: string | null
  devicesCount: number
  lastSeenAt: string | null
}

async function getHwidTopUsers(): Promise<RemnawaveHwidTopUser[]> {
  const res = await api.get("/admin/remnawave/hwid/top-users");
  return expectArray<RemnawaveHwidTopUser>(res.data);
}

export interface RemnawaveHealth {
  status?: string
  message?: string | null
  uptime?: number
  db?: { status?: string }
  redis?: { status?: string }
  version?: string
}

async function getHealth(): Promise<RemnawaveHealth | null> {
  const res = await api.get<RemnawaveHealth | null>("/admin/remnawave/system/health");
  return res.data;
}

// `RemnawaveSubRequestStats` / `getSubscriptionRequestStats()` used to sit
// here. The declared shape (`totalRequests`, `uniqueUsers`, `perClient`,
// `perDay`) is sent by no supported panel — the panel answers
// `{ byParsedApp, hourlyRequestStats }` — and no screen ever called the
// function. Deleted here and on the backend rather than retyped.

/**
 * One row of the panel's subscription-request log.
 *
 * The owner is the panel-internal integer, `panelUserId` (Remnawave 3.x
 * `userId`). `username` used to be declared here and is sent by no supported
 * panel, so it was always absent.
 */
export interface RemnawaveSubRequestEntry {
  id: string
  /** Always null: no supported panel names the owner by a uuid. */
  userUuid: string | null
  /** The panel-internal numeric id, NOT a uuid. */
  panelUserId: number | null
  userAgent: string | null
  /** Derived server-side from `userAgent`; the panel sends no client field. */
  clientType: string | null
  ipAddress: string | null
  requestedAt: string
}

async function getSubscriptionRequestHistory(params?: { userUuid?: string; limit?: number }): Promise<RemnawaveSubRequestEntry[]> {
  const search = new URLSearchParams()
  if (params?.userUuid) search.set('userUuid', params.userUuid)
  if (params?.limit !== undefined) search.set('limit', String(params.limit))
  const qs = search.toString()
  const res = await api.get(`/admin/remnawave/subscription-request-history${qs.length > 0 ? `?${qs}` : ''}`)
  return expectArray<RemnawaveSubRequestEntry>(res.data)
}

/** One node a provider bills for. `nodeUuid` is null for a billing line whose node is gone. */
export interface RemnawaveInfraBillingNode {
  nodeUuid: string | null
  name: string
  countryCode: string | null
}

/**
 * An infra-billing provider.
 *
 * `type`, `currency`, `monthlyCost` and `nodesCount` used to be declared here
 * and are sent by no supported panel, so the Costs table rendered `—`, `0` and
 * a blank cost for every provider. What the panel does send is a lifetime bill
 * tally plus the nodes the provider bills for.
 *
 * `billedTotalAmount` HAS NO CURRENCY — no 3.x spec mentions one anywhere —
 * so it must never be rendered beside a currency symbol.
 */
export interface RemnawaveInfraProvider {
  uuid: string
  name: string
  faviconLink: string | null
  loginUrl: string | null
  billedTotalAmount: number
  billsCount: number
  billingNodes: RemnawaveInfraBillingNode[]
  createdAt: string
  updatedAt: string
}

async function getInfraProviders(): Promise<RemnawaveInfraProvider[]> {
  const res = await api.get("/admin/remnawave/infra/providers");
  return expectArray<RemnawaveInfraProvider>(res.data);
}

/**
 * A snippet record is `{ name, snippet }` upstream and nothing else. `uuid`,
 * `description`, `type` and the timestamps were declared and never sent —
 * `uuid` in particular was `''` for every row and was used as the React key,
 * so any two snippets collided. `name` is the record's only identity.
 */
export interface RemnawaveSnippet {
  name: string
  /** `snippet.length`; null when the panel sent a non-array. */
  entriesCount: number | null
  /** The entries themselves, for the editor — `null` when the panel sent a non-array. */
  entries: unknown[] | null
}

async function getSnippets(): Promise<RemnawaveSnippet[]> {
  const res = await api.get("/admin/remnawave/snippets");
  return expectArray<RemnawaveSnippet>(res.data);
}

/**
 * Rows are `{ uuid, viewPosition, name, config }`. The branding fields that
 * used to be declared (`title`, `description`, `logoUrl`, `faviconUrl`,
 * `customCss`) live inside the opaque `config` blob the panel does not
 * describe, so only its presence is reported.
 */
export interface RemnawaveSubpageConfig {
  uuid: string
  name: string
  viewPosition: number
  hasConfig: boolean
  /** The panel's opaque config blob, for the editor. */
  config: unknown
}

async function getSubscriptionPageConfigs(): Promise<RemnawaveSubpageConfig[]> {
  const res = await api.get("/admin/remnawave/subscription-page-configs");
  return expectArray<RemnawaveSubpageConfig>(res.data);
}

/**
 * Rows are `{ uuid, viewPosition, name, pluginConfig }`. `version`, `nodeUuid`
 * and the timestamps were never sent — and neither was `enabled`, which meant
 * the settings table showed EVERY plugin as disabled. There is no enablement
 * flag upstream, so the column is gone rather than defaulted.
 */
export interface RemnawaveNodePlugin {
  uuid: string
  name: string
  viewPosition: number
  hasConfig: boolean
}

async function getNodePlugins(): Promise<RemnawaveNodePlugin[]> {
  const res = await api.get("/admin/remnawave/node-plugins");
  return expectArray<RemnawaveNodePlugin>(res.data);
}

export interface RemnawaveUserSummary {
  uuid: string
  /** The panel's numeric id on 3.x — what a live session reports as `userId`. */
  panelId: number | null
  shortUuid: string | null
  username: string
  status: string | null
  trafficLimitBytes: number | null
  trafficUsedBytes: number | null
  hwidDeviceLimit: number | null
  expireAt: string | null
  telegramId: string | null
  email: string | null
  tag: string | null
  createdAt: string | null
  updatedAt: string | null
  subscriptionUrl: string | null
}

async function resolveUser(query: { telegramId?: string; username?: string; email?: string; subscriptionUuid?: string; panelId?: string }): Promise<RemnawaveUserSummary | null> {
  const search = new URLSearchParams()
  if (query.telegramId) search.set('telegramId', query.telegramId)
  if (query.username) search.set('username', query.username)
  if (query.email) search.set('email', query.email)
  if (query.subscriptionUuid) search.set('subscriptionUuid', query.subscriptionUuid)
  if (query.panelId) search.set('panelId', query.panelId)
  const res = await api.get<RemnawaveUserSummary | null>(`/admin/remnawave/users/resolve?${search.toString()}`)
  return res.data
}

/**
 * Names behind the numeric ids a live session carries.
 *
 * One call for the whole visible list: the panel has no by-ids route, so the
 * server walks the ids it is given (bounded, see `LIVE_SESSION_NAME_LIMIT`).
 * A profile it could not read is simply absent — the UI keeps showing its id.
 */
async function resolveUsersByPanelIds(ids: readonly string[]): Promise<RemnawaveUserSummary[]> {
  if (ids.length === 0) return []
  const search = new URLSearchParams({ ids: ids.join(',') })
  const res = await api.get(`/admin/remnawave/users/by-panel-ids?${search.toString()}`)
  return expectArray<RemnawaveUserSummary>(res.data)
}

/**
 * Rotates the profile's subscription link — the operator-side twin of the
 * subscriber's own "regenerate" action. DESTRUCTIVE and irreversible: every
 * link already handed out stops working the instant this returns.
 */
async function revokeUserSubscription(panelId: string): Promise<{ subscriptionUrl: string | null }> {
  const res = await api.post<{ subscriptionUrl: string | null }>(
    `/admin/remnawave/users/${encodeURIComponent(panelId)}/revoke`,
  )
  return res.data
}

/**
 * Adds or removes one host tag. The server reads the host's current tags first
 * because the panel's PATCH replaces the whole array.
 */
async function setHostTag(
  uuid: string,
  tag: string,
  enabled: boolean,
): Promise<{ tags: string[] } | null> {
  const res = await api.post<{ tags: string[] } | null>(
    `/admin/remnawave/hosts/${encodeURIComponent(uuid)}/tags`,
    { tag, enabled },
  )
  return res.data
}

async function reorderHosts(uuids: string[]): Promise<void> {
  await api.post("/admin/remnawave/hosts/reorder", { uuids });
}

// ── Catalog writes (A1) ──────────────────────────────────────────────────────
//
// The catalog tab used to state in its own comment that mutations were out of
// scope. These are the write half: profiles, snippets, public page configs and
// a template rename. The panel's own name/uuid checks live server-side, so a
// refusal arrives as a 400 with the field named.

async function createSnippet(name: string, snippet: unknown[]): Promise<void> {
  await api.post('/admin/remnawave/catalog/snippets', { name, snippet })
}

async function updateSnippet(name: string, snippet: unknown[]): Promise<void> {
  await api.patch('/admin/remnawave/catalog/snippets', { name, snippet })
}

async function deleteSnippet(name: string): Promise<void> {
  await api.post('/admin/remnawave/catalog/snippets/delete', { name })
}

/** Served from panel 3.2.3 on; the server refuses an older panel with a named 400. */
async function syncSnippets(): Promise<void> {
  await api.post('/admin/remnawave/catalog/snippets/sync')
}

async function createConfigProfile(name: string, config: Record<string, unknown>): Promise<void> {
  await api.post('/admin/remnawave/catalog/config-profiles', { name, config })
}

async function updateConfigProfile(
  uuid: string,
  patch: { name?: string; config?: Record<string, unknown> },
): Promise<void> {
  await api.patch('/admin/remnawave/catalog/config-profiles', { uuid, ...patch })
}

async function deleteConfigProfile(uuid: string): Promise<void> {
  await api.delete(`/admin/remnawave/catalog/config-profiles/${encodeURIComponent(uuid)}`)
}

async function createSubscriptionPageConfig(name: string): Promise<void> {
  await api.post('/admin/remnawave/catalog/subscription-page-configs', { name })
}

async function updateSubscriptionPageConfig(
  uuid: string,
  patch: { name?: string; config?: unknown },
): Promise<void> {
  await api.patch('/admin/remnawave/catalog/subscription-page-configs', { uuid, ...patch })
}

async function deleteSubscriptionPageConfig(uuid: string): Promise<void> {
  await api.delete(`/admin/remnawave/catalog/subscription-page-configs/${encodeURIComponent(uuid)}`)
}

async function renameSubscriptionTemplate(uuid: string, name: string): Promise<void> {
  await api.patch('/admin/remnawave/catalog/subscription-templates', { uuid, name })
}

// ── Infrastructure writes (D4) ───────────────────────────────────────────────

export interface RemnawaveNodeCreateInput {
  name: string
  address: string
  port?: number
  countryCode?: string
  configProfileUuid: string
  activeInbounds: string[]
  tags?: string[]
  note?: string
}

export interface RemnawaveNodeUpdateInput {
  uuid: string
  name?: string
  address?: string
  port?: number
  countryCode?: string
  tags?: string[]
  note?: string
  configProfileUuid?: string
  activeInbounds?: string[]
}

async function createNode(input: RemnawaveNodeCreateInput): Promise<void> {
  await api.post('/admin/remnawave/nodes', input)
}

async function updateNode(input: RemnawaveNodeUpdateInput): Promise<void> {
  await api.patch('/admin/remnawave/nodes', input)
}

async function deleteNode(uuid: string): Promise<void> {
  await api.delete(`/admin/remnawave/nodes/${encodeURIComponent(uuid)}`)
}

export interface RemnawaveHostCreateInput {
  remark: string
  address: string
  port: number
  configProfileUuid: string
  configProfileInboundUuid: string
  tags?: string[]
  nodes?: string[]
  isHidden?: boolean
}

export interface RemnawaveHostUpdateInput {
  uuid: string
  remark?: string
  address?: string
  port?: number
  tags?: string[]
  isDisabled?: boolean
  isHidden?: boolean
}

async function createHost(input: RemnawaveHostCreateInput): Promise<void> {
  await api.post('/admin/remnawave/hosts', input)
}

async function updateHost(input: RemnawaveHostUpdateInput): Promise<void> {
  await api.patch('/admin/remnawave/hosts', input)
}

async function deleteHost(uuid: string): Promise<void> {
  await api.delete(`/admin/remnawave/hosts/${encodeURIComponent(uuid)}`)
}

async function createInternalSquad(name: string, inbounds: string[]): Promise<void> {
  await api.post('/admin/remnawave/internal-squads', { name, inbounds })
}

async function updateInternalSquad(
  uuid: string,
  patch: { name?: string; inbounds?: string[] },
): Promise<void> {
  await api.patch('/admin/remnawave/internal-squads', { uuid, ...patch })
}

async function deleteInternalSquad(uuid: string): Promise<void> {
  await api.delete(`/admin/remnawave/internal-squads/${encodeURIComponent(uuid)}`)
}

async function createExternalSquad(name: string): Promise<void> {
  await api.post('/admin/remnawave/external-squads', { name })
}

async function renameExternalSquad(uuid: string, name: string): Promise<void> {
  await api.patch('/admin/remnawave/external-squads', { uuid, name })
}

async function deleteExternalSquad(uuid: string): Promise<void> {
  await api.delete(`/admin/remnawave/external-squads/${encodeURIComponent(uuid)}`)
}

// ── «Что видит подписчик» (C2) ───────────────────────────────────────────────
//
// The cabinet's own narrow shape: a place, a state, an uptime, a
// recommendation. Deliberately no address, port or node name.

export interface RemnawaveSubscriberServer {
  id: string
  kind: 'server' | 'separator'
  name: string
  description: string | null
  flag: string | null
  countryCode: string | null
  status: 'online' | 'connecting' | 'offline' | 'unknown'
  uptimeSeconds: number | null
  usersOnline: number | null
}

export interface RemnawaveSubscriberServers {
  servers: RemnawaveSubscriberServer[]
  recommendedServerId: string | null
}

async function getSubscriberServers(panelId: string): Promise<RemnawaveSubscriberServers> {
  const res = await api.get<RemnawaveSubscriberServers>(
    `/admin/remnawave/users/${encodeURIComponent(panelId)}/servers`,
  )
  return res.data
}

export interface RemnawaveGeoDistribution {
  country: string
  usersOnline: number
  nodesCount: number
  percentage: number
}

async function getGeoDistribution(): Promise<RemnawaveGeoDistribution[]> {
  const res = await api.get("/admin/remnawave/metrics/geo-distribution");
  return expectArray<RemnawaveGeoDistribution>(res.data);
}

// ── Node traffic + panel CPU/RAM history (stored samples) ────────────────────

/** The two windows the capacity card offers — mirrors `ONLINE_RANGES` server-side. */
export type RemnawaveRange = '24h' | '7d'

export interface RemnawaveNodeUsagePoint {
  time: string
  /** `null` when nothing was sampled in the bucket — the chart breaks there. */
  memoryUsedBytes: number | null
  memoryTotalBytes: number | null
}

export interface RemnawaveNodeUsageSeries {
  uuid: string
  name: string
  countryCode: string
  /** Cumulative `trafficUsedBytes` per bucket; `null` where the node was not read. */
  values: (number | null)[]
  usedBytes: number | null
  /** What the window spent on this node; `null` when the counter fell (a reset). */
  deltaBytes: number | null
  resetInWindow: boolean
}

export interface RemnawaveNodeUsageTrend {
  range: RemnawaveRange
  generatedAt: string
  bucketMinutes: number
  points: RemnawaveNodeUsagePoint[]
  nodes: RemnawaveNodeUsageSeries[]
  sampleCount: number
}

async function getNodeUsageTrend(range: RemnawaveRange): Promise<RemnawaveNodeUsageTrend> {
  const res = await api.get<RemnawaveNodeUsageTrend>(
    `/admin/remnawave/metrics/node-usage?range=${encodeURIComponent(range)}`,
  )
  return res.data
}

// ── Webhook health ───────────────────────────────────────────────────────────

/**
 * What the operator could previously read only in `.env` and the logs: the
 * address the panel must point at, whether a signing secret is set, whether any
 * delivery ever arrived, and how many payloads this process refused.
 */
export interface RemnawaveWebhookHealth {
  receiverPath: string
  secretConfigured: boolean
  /** Production without a secret refuses every payload — the feed cannot fill. */
  failClosed: boolean
  lastEventAt: string | null
  lastEventType: string | null
  eventsLastDay: number
  rejectedSinceStart: number
  lastRejectedAt: string | null
}

async function getWebhookHealth(): Promise<RemnawaveWebhookHealth> {
  const res = await api.get<RemnawaveWebhookHealth>('/admin/remnawave/webhook/health')
  return res.data
}

// ── Per-node billing ─────────────────────────────────────────────────────────

/** One node a provider bills for, and when its next charge is due. No amount — see the provider note. */
export interface RemnawaveInfraBillingNodeRecord {
  uuid: string
  nodeUuid: string | null
  name: string
  providerUuid: string
  providerName: string
  countryCode: string | null
  nextBillingAt: string | null
}

export interface RemnawaveInfraBillingNodes {
  nodes: RemnawaveInfraBillingNodeRecord[]
  nextBillingAt: string | null
  stats: {
    upcomingNodesCount: number
    currentMonthPayments: number
    totalSpent: number
  } | null
}

/** `null` = the panel did not answer (not "no nodes"). */
async function getInfraBillingNodes(): Promise<RemnawaveInfraBillingNodes | null> {
  const res = await api.get<RemnawaveInfraBillingNodes | null>(
    '/admin/remnawave/infra/billing-nodes',
  )
  return res.data
}

/** One bill record. The amount carries NO currency — the panel sends none. */
export interface RemnawaveInfraBillRecord {
  uuid: string
  providerUuid: string
  providerName: string
  amount: number
  billedAt: string | null
}

/** `null` = the panel did not answer; `[]` = it has no records. */
async function getInfraBillingHistory(limit = 50): Promise<RemnawaveInfraBillRecord[] | null> {
  const res = await api.get<RemnawaveInfraBillRecord[] | null>(
    `/admin/remnawave/infra/billing-history?limit=${limit}`,
  )
  // `null` is the panel staying silent; anything else must really be an array
  // before the UI maps over it — the array contract test enforces exactly this.
  return res.data === null ? null : expectArray<RemnawaveInfraBillRecord>(res.data)
}

// ── Expired-profile cleanup policy (panel-managed; stored in Settings) ────────

export interface RemnawaveCleanupSettings {
  /** When false, the panel never deletes Remnawave profiles on expiry. */
  deleteEnabled: boolean;
  /** Days after expiry before a profile is deleted (0–365). */
  graceDays: number;
  /**
   * «Отсрочка отключения при автоплатеже»: while a provider-managed autopay
   * charge is on its way, Remnawave is told the moment the payments sweep gives
   * up on it, instead of the paid end. ON unless the operator switched it off.
   */
  autopayGrace: boolean;
  /** The most that grace runs past a paid end, in minutes — read-only, the sweep's own window. */
  autopayGraceMinutes: number;
}

async function getCleanupSettings(): Promise<RemnawaveCleanupSettings> {
  const res = await api.get<RemnawaveCleanupSettings>("/admin/settings/remnawave-cleanup");
  return res.data;
}

async function updateCleanupSettings(
  patch: Partial<RemnawaveCleanupSettings>,
): Promise<RemnawaveCleanupSettings> {
  const res = await api.patch<RemnawaveCleanupSettings>(
    "/admin/settings/remnawave-cleanup",
    patch,
  );
  return res.data;
}

// ── Panel version & capabilities (auto-detected; drives version-gated UI) ─────
//
// Hand-mirrored from `src/modules/remnawave/services/remnawave-version.service.ts`.
// This build speaks Remnawave 3.x only, so each union has one real value and
// `'unknown'`: the backend sends `'unknown'` whenever the version could not be
// read OR is not 3.x. The 2.x values (`'uuid'`, `'ip-control'`) are gone on both
// sides — a payload still carrying one degrades to `'unknown'` below.

/** Mirrors `RemnawaveUserAddressing`. `'unknown'` = not a readable 3.x. */
export type RemnawaveUserAddressing = "id" | "unknown";
/** Mirrors `RemnawaveConnectionsApi`. `'unknown'` = not a readable 3.x. */
export type RemnawaveConnectionsApi = "connections" | "unknown";

export interface RemnawaveCapabilities {
  version: string | null;
  major: number | null;
  minor: number | null;
  patch: number | null;
  supported: boolean;
  /**
   * The panel is Remnawave 2.x. The server refuses every request to it, so the
   * page says "update the panel" rather than "untested version". False when the
   * version could not be read — an unreadable version is never refused.
   */
  tooOld: boolean;
  reachable: boolean;
  liveIpControl: boolean;
  bandwidthNodesUsers: boolean;
  userAddressing: RemnawaveUserAddressing;
  connectionsApi: RemnawaveConnectionsApi;
  userLookups: { byTelegramId: boolean; byEmail: boolean };
}

const USER_ADDRESSING_VALUES: readonly RemnawaveUserAddressing[] = ["id", "unknown"];
const CONNECTIONS_API_VALUES: readonly RemnawaveConnectionsApi[] = ["connections", "unknown"];

/** What an absent/malformed payload degrades to: nothing known, nothing enabled. */
const UNKNOWN_CAPABILITIES: RemnawaveCapabilities = {
  version: null,
  major: null,
  minor: null,
  patch: null,
  supported: false,
  tooOld: false,
  reachable: false,
  liveIpControl: false,
  bandwidthNodesUsers: false,
  userAddressing: "unknown",
  connectionsApi: "unknown",
  userLookups: { byTelegramId: false, byEmail: false },
};

function pickUnion<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

function pickNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Narrow runtime guard over `/admin/remnawave/version`.
 *
 * This mirror is hand-maintained, so a bare `res.data as RemnawaveCapabilities`
 * would let a backend/SPA drift (a renamed field, a union value the SPA has
 * never heard of) through as a lie the type system then vouches for. Anything
 * unrecognised degrades to the "unknown / disabled" value rather than being
 * trusted — the safe direction for every current consumer.
 */
export function normalizeCapabilities(raw: unknown): RemnawaveCapabilities {
  // A fresh copy, never the shared constant: callers hold on to this object.
  if (raw === null || typeof raw !== "object") {
    return { ...UNKNOWN_CAPABILITIES, userLookups: { ...UNKNOWN_CAPABILITIES.userLookups } };
  }
  const record = raw as Record<string, unknown>;
  const lookups =
    typeof record.userLookups === "object" && record.userLookups !== null
      ? (record.userLookups as Record<string, unknown>)
      : {};
  return {
    version: typeof record.version === "string" ? record.version : null,
    major: pickNumber(record.major),
    minor: pickNumber(record.minor),
    patch: pickNumber(record.patch),
    supported: record.supported === true,
    tooOld: record.tooOld === true,
    reachable: record.reachable === true,
    liveIpControl: record.liveIpControl === true,
    bandwidthNodesUsers: record.bandwidthNodesUsers === true,
    userAddressing: pickUnion(record.userAddressing, USER_ADDRESSING_VALUES, "unknown"),
    connectionsApi: pickUnion(record.connectionsApi, CONNECTIONS_API_VALUES, "unknown"),
    userLookups: {
      byTelegramId: lookups.byTelegramId === true,
      byEmail: lookups.byEmail === true,
    },
  };
}

async function getCapabilities(): Promise<RemnawaveCapabilities> {
  const res = await api.get<unknown>("/admin/remnawave/version");
  return normalizeCapabilities(res.data);
}

// ── Live (Remnawave `connections/*`: active sessions / source IPs) ────────────

export interface RemnawaveIpSample {
  ip: string;
  lastSeen: string;
}

/**
 * Live-session payloads are the one place on this surface where proving the
 * container is not enough: both views reduce over `session.ips.length`, so a
 * well-formed array of malformed elements throws just as hard as a `{}` body.
 * `lastSeen` / `countryCode` are declared by the contract but read by neither
 * view, so they are tolerated rather than enforced — a panel build that omits
 * one should not take the whole card down.
 */
const ipSampleSchema = z.object({
  ip: z.string(),
  lastSeen: z
    .string()
    .nullish()
    .transform((v) => v ?? ''),
});

const nodeUserIpsListSchema = z.array(
  z.object({ userId: z.string(), ips: z.array(ipSampleSchema) }),
);

const userNodeIpsListSchema = z.array(
  z.object({
    nodeUuid: z.string(),
    nodeName: z.string(),
    countryCode: z
      .string()
      .nullish()
      .transform((v) => v ?? null),
    ips: z.array(ipSampleSchema),
  }),
);

export interface RemnawaveNodeUserIps {
  userId: string;
  ips: RemnawaveIpSample[];
}

export interface RemnawaveUserNodeIps {
  nodeUuid: string;
  nodeName: string;
  countryCode: string | null;
  ips: RemnawaveIpSample[];
}

async function getNodeLiveSessions(nodeUuid: string): Promise<RemnawaveNodeUserIps[]> {
  const res = await api.get(
    `/admin/remnawave/live/node/${encodeURIComponent(nodeUuid)}`,
  );
  return nodeUserIpsListSchema.parse(res.data);
}

async function getUserLiveSessions(userUuid: string): Promise<RemnawaveUserNodeIps[]> {
  const res = await api.get(
    `/admin/remnawave/live/user/${encodeURIComponent(userUuid)}`,
  );
  return userNodeIpsListSchema.parse(res.data);
}

export const remnawaveApi = {
  getStatus,
  getCapabilities,
  getSystemStats,
  getSystemRecap,
  getBandwidthStats,
  getHealth,
  getAllNodes,
  enableNode,
  disableNode,
  restartNode,
  resetNodeTraffic,
  createNode,
  updateNode,
  deleteNode,
  getAllHosts,
  reorderHosts,
  createHost,
  updateHost,
  deleteHost,
  getInternalSquads,
  getExternalSquads,
  createInternalSquad,
  updateInternalSquad,
  deleteInternalSquad,
  createExternalSquad,
  renameExternalSquad,
  deleteExternalSquad,
  getConfigProfiles,
  getSubscriptionSettings,
  getSubscriptionTemplates,
  getSubscriptionPageConfigs,
  getSnippets,
  createSnippet,
  updateSnippet,
  deleteSnippet,
  syncSnippets,
  createConfigProfile,
  updateConfigProfile,
  deleteConfigProfile,
  createSubscriptionPageConfig,
  updateSubscriptionPageConfig,
  deleteSubscriptionPageConfig,
  renameSubscriptionTemplate,
  getSubscriberServers,
  getHwidStats,
  getHwidTopUsers,
  getSubscriptionRequestHistory,
  getInfraProviders,
  getInfraBillingNodes,
  getInfraBillingHistory,
  getNodePlugins,
  resolveUser,
  resolveUsersByPanelIds,
  revokeUserSubscription,
  setHostTag,
  getNodeUsageTrend,
  getWebhookHealth,
  getGeoDistribution,
  getCleanupSettings,
  updateCleanupSettings,
  getNodeLiveSessions,
  getUserLiveSessions,
};
