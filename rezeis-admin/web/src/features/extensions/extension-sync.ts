import { useEffect } from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { usePermissionStore } from '@/features/rbac/use-permission-store'
import { adminQueryKeys } from '@/lib/admin-query-keys'

const channels = new WeakMap<QueryClient, BroadcastChannel>()
const family = { queryKey: adminQueryKeys.extensions.all }

async function refresh(client: QueryClient) {
  // An initial read still in flight has no cached data. Invalidation alone
  // could join that old request and put a revoked placement back on screen.
  await client.cancelQueries(family)
  await client.invalidateQueries(family)
}

export function extensionsChanged(client: QueryClient) {
  try {
    channels.get(client)?.postMessage('refresh')
  } catch {
    // Browser isolation must not turn a committed change into a failed command.
  }
  return refresh(client)
}

export function useExtensionSync() {
  const client = useQueryClient()
  const enabled = usePermissionStore(state => state.loaded && state.extensionsPreview)
  useEffect(() => {
    if (!enabled || !window.BroadcastChannel) return
    // Same-origin tabs only exchange a hint. Each reads its own authorized view.
    let channel: BroadcastChannel
    try {
      channel = new window.BroadcastChannel('rezeis.admin.extensions')
    } catch {
      return // Polling and focus refetch remain available in restricted browsers.
    }
    channels.set(client, channel)
    channel.onmessage = event => {
      if (event.data === 'refresh') void refresh(client)
    }
    return () => {
      channels.delete(client)
      channel.close()
    }
  }, [client, enabled])
}
