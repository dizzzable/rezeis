import { api } from '@/lib/api'

/**
 * The identity blocklist — the pre-emptive half of banning.
 *
 * `POST /admin/users/:id/block` can only refuse somebody who already exists.
 * This one refuses an identity whether or not an account was ever created,
 * which is the case an operator actually has: a list handed over from another
 * install, a raid, a name they never want to see sign up.
 */

/** Who a row belongs to. */
export type BlockedIdentitySource = 'manual' | 'cascade' | 'automation' | 'remote'

export type BlockedIdentityKind =
  | 'TELEGRAM_ID'
  | 'EMAIL'
  | 'WEB_LOGIN'
  | 'DEVICE_HWID'
  | 'DEVICE_FP'

export interface BlockedIdentity {
  id: string
  kind: BlockedIdentityKind
  value: string
  reason: string | null
  /** `manual` typed by a person, `cascade` captured when a user was blocked. */
  source: string
  createdById: string | null
  originUserId: string | null
  expiresAt: string | null
  createdAt: string
  updatedAt: string
}

/**
 * One page of the blocklist.
 *
 * Paginated because the remote list alone puts fifteen thousand rows on this
 * table: a screen that answered with the first five hundred looked short,
 * and the entry an operator was looking for was simply not on it.
 */
export interface BlockedIdentitiesPage {
  items: BlockedIdentity[]
  total: number
  page: number
  pageSize: number
}

/**
 * The per-row outcome of a paste.
 *
 * Deliberately not a success/failure pair: a list of two hundred with three
 * typos in it must not fail as a unit, and the operator has to be able to see
 * WHICH three. Refusing the whole paste teaches people to paste smaller lists,
 * not to fix the typos.
 */
export interface AddBlockedIdentitiesResult {
  added: number
  duplicates: string[]
  rejected: Array<{ value: string; reason: string }>
}

const BASE = '/admin/blocked-identities'

export async function listBlockedIdentities(
  params: {
    kind?: BlockedIdentityKind
    search?: string
    source?: BlockedIdentitySource
    page?: number
    pageSize?: number
  } = {},
): Promise<BlockedIdentitiesPage> {
  const res = await api.get<Partial<BlockedIdentitiesPage>>(BASE, { params })
  const items = Array.isArray(res.data?.items) ? res.data.items : []
  return {
    items,
    total: typeof res.data?.total === 'number' ? res.data.total : items.length,
    page: typeof res.data?.page === 'number' ? res.data.page : 1,
    pageSize:
      typeof res.data?.pageSize === 'number' ? res.data.pageSize : items.length,
  }
}

export async function addBlockedIdentities(payload: {
  kind: BlockedIdentityKind
  values: string[]
  reason?: string
  expiresAt?: string
}): Promise<AddBlockedIdentitiesResult> {
  const res = await api.post<AddBlockedIdentitiesResult>(BASE, payload)
  return res.data
}

export async function deleteBlockedIdentity(id: string): Promise<void> {
  await api.delete(`${BASE}/${id}`)
}

/** What one remote sync did. */
export interface BlocklistSyncResult {
  /** `applied` wrote, `preview` computed the difference and wrote none. */
  status: 'applied' | 'preview' | 'refused'
  url: string
  finishedAt: string
  durationMs: number
  total: number
  added: number
  removed: number
  unchanged: number
  skipped: number
  rejected: number
  reason?: string
}

/** The sync's own settings, and what the last run did. */
export interface BlocklistSyncStatus {
  settings: {
    /** Whether the SCHEDULED run happens. */
    enabled: boolean
    url: string
  }
  lastResult: BlocklistSyncResult | null
  /** How many entries the panel holds from this source. */
  heldEntries: number
}

export async function getBlocklistSyncStatus(): Promise<BlocklistSyncStatus> {
  const res = await api.get<Partial<BlocklistSyncStatus>>(`${BASE}/sync/status`)
  const settings = res.data?.settings
  return {
    settings: {
      enabled: settings?.enabled === true,
      url: typeof settings?.url === 'string' ? settings.url : '',
    },
    lastResult: res.data?.lastResult ?? null,
    heldEntries:
      typeof res.data?.heldEntries === 'number' ? res.data.heldEntries : 0,
  }
}

/**
 * Fetches the remote list and reconciles it against the table.
 *
 * `dryRun` computes the same difference and writes none of it — the way an
 * operator sees what fifteen thousand entries would do BEFORE it does it.
 */
export async function syncRemoteBlocklist(
  dryRun: boolean,
): Promise<BlocklistSyncResult> {
  const res = await api.post<BlocklistSyncResult>(`${BASE}/sync`, { dryRun })
  return res.data
}

export async function updateBlocklistSyncSettings(payload: {
  enabled?: boolean
  url?: string
}): Promise<{ enabled: boolean; url: string }> {
  const res = await api.patch<{ enabled: boolean; url: string }>(
    `${BASE}/sync/settings`,
    payload,
  )
  return res.data
}

/**
 * Splits a pasted block into values.
 *
 * Newlines, commas, semicolons and spaces all separate, because an operator
 * pastes whatever their source gave them — a column from a spreadsheet, a
 * comma-joined line from a chat message, a space-separated list from a log.
 * Deciding which one of those is "the" format guarantees the other three
 * arrive as one enormous single entry.
 *
 * Blank entries are dropped here rather than sent: a trailing newline is not a
 * typo worth reporting back to the person who made it.
 */
export function splitPastedValues(raw: string): string[] {
  return raw
    .split(/[\s,;]+/)
    .map((value) => value.trim())
    .filter((value) => value.length > 0)
}
