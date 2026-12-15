import { partialMatchKey, type Query, type QueryClient, type QueryKey } from '@tanstack/react-query'
import type { Socket } from 'socket.io-client'
import { forceEndAdminSession } from '@/lib/admin-session'
import {
  cancelInboxRefresh,
  refreshInboxNow,
  scheduleInboxRefresh,
} from '@/features/notification-centre/notification-inbox-live'
import { getRealtimeInvalidationKeys, realtimeRecoveryKeys } from './realtime-invalidation'
import { REALTIME_CLOSE, REALTIME_TOPICS, type RealtimeEvent } from './realtime-types'

const QUIET_MS = 400
const MAX_WAIT_MS = 2_000
const HIDDEN_GRACE_MS = 60_000

/** One session owns the connection, timers and refreshes, independent of route mounts. */
export function bindRealtime(
  client: QueryClient,
  socket: Socket,
  publish: (event: RealtimeEvent) => void,
): () => void {
  let stopped = false
  let connectedBefore = false
  let paused = document.hidden
  let missed = false
  let quiet: ReturnType<typeof setTimeout> | undefined
  let deadline: ReturnType<typeof setTimeout> | undefined
  let hideTimer: ReturnType<typeof setTimeout> | undefined
  const pending = new Map<string, QueryKey>()
  const busy = new Set<Query>()

  function clearBatch() {
    clearTimeout(quiet)
    clearTimeout(deadline)
    deadline = undefined
    pending.clear()
  }

  function refresh(keys: readonly QueryKey[]) {
    const predicate = (query: Query) => keys.some(key => partialMatchKey(query.queryKey, key))
    // Invalidating a list mid-pagination normally aborts the next page. Let
    // it settle, then run one trailing refresh against the new page count.
    for (const query of client.getQueryCache().findAll({ predicate, type: 'active', fetchStatus: 'fetching' })) {
      busy.add(query)
    }
    void client.invalidateQueries({ predicate }, { cancelRefetch: false })
  }

  function flush() {
    const keys = [...pending.values()]
    clearBatch()
    if (stopped || !keys.length) return
    if (document.hidden) {
      missed = true
      return
    }
    refresh(keys)
  }

  function enqueue(keys: readonly QueryKey[]) {
    for (const key of keys) pending.set(JSON.stringify(key), key)
    clearTimeout(quiet)
    quiet = setTimeout(flush, QUIET_MS)
    deadline ??= setTimeout(flush, MAX_WAIT_MS)
  }

  const unsubscribe = client.getQueryCache().subscribe(({ type, query }) => {
    if (!busy.has(query)) return
    if (type === 'removed') {
      busy.delete(query)
    } else if (type === 'updated' && query.state.fetchStatus === 'idle') {
      busy.delete(query)
      if (query.isActive()) enqueue([query.queryKey])
      else void client.invalidateQueries({ queryKey: query.queryKey, exact: true, refetchType: 'none' })
    }
  })

  function recover() {
    clearBatch()
    missed = false
    refresh(realtimeRecoveryKeys)
    refreshInboxNow(client)
  }

  socket.on('connect', () => {
    if (stopped) return
    socket.emit('subscribe', REALTIME_TOPICS)
    if (connectedBefore) missed = true
    connectedBefore = true
    if (!document.hidden && missed) recover()
  })

  socket.on('event', (event: RealtimeEvent) => {
    if (stopped) return
    if (document.hidden) {
      missed = true
      return
    }
    enqueue(getRealtimeInvalidationKeys(event))
    scheduleInboxRefresh(client)
    publish(event)
  })

  function visibilityChanged() {
    clearTimeout(hideTimer)
    if (document.hidden) {
      if (cancelInboxRefresh() || pending.size || busy.size) missed = true
      clearBatch()
      busy.clear()
      hideTimer = setTimeout(() => {
        if (stopped || !document.hidden) return
        paused = true
        missed = true
        socket.disconnect()
      }, HIDDEN_GRACE_MS)
    } else if (paused) {
      paused = false
      socket.connect()
    } else if (missed && socket.connected) {
      recover()
    }
  }

  function dispose() {
    if (stopped) return
    stopped = true
    document.removeEventListener('visibilitychange', visibilityChanged)
    unsubscribe()
    clearTimeout(hideTimer)
    clearBatch()
    busy.clear()
    cancelInboxRefresh()
    socket.removeAllListeners()
    socket.disconnect()
  }

  socket.on('error', (err: { code?: number }) => {
    const code = err?.code
    if (
      code === REALTIME_CLOSE.AUTH_FAILURE ||
      code === REALTIME_CLOSE.ADMIN_INACTIVE ||
      code === REALTIME_CLOSE.TOKEN_VERSION_MISMATCH
    ) {
      dispose()
      forceEndAdminSession(client)
    }
  })

  document.addEventListener('visibilitychange', visibilityChanged)
  if (!paused) socket.connect()
  return dispose
}
