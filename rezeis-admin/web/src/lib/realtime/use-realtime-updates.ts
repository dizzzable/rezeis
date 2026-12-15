import { useEffect, useEffectEvent } from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { io } from 'socket.io-client'
import { authStorage } from '@/lib/auth-storage'
import { i18n } from '@/i18n/i18n'
import { bindRealtime } from './bind-realtime'
import type { RealtimeCategory, RealtimeEvent } from './realtime-types'

/**
 * Compose a localized toast title + description from a realtime event.
 *
 * The wire `event.type` is a dotted system-event code (`remnawave.user.expired`)
 * and `event.message` is a server-composed English string — neither is shown
 * raw. We localize the event via `realtime.events.<flatType>` and the lane via
 * `realtime.categories.<category>`; unknown events degrade to a humanized
 * "<Category>: action" label, never the raw dotted key.
 */
function composeRealtimeToast(event: RealtimeEvent): { title: string; description?: string } {
  const flatType = event.type.replace(/\./g, '_')
  const eventKey = `realtime.events.${flatType}`
  const translatedEvent = i18n.t(eventKey)
  const categoryLabel = String(
    i18n.t(`realtime.categories.${event.category}`, { defaultValue: event.category }),
  )
  if (translatedEvent !== eventKey) {
    return { title: String(translatedEvent), description: categoryLabel }
  }
  // Unknown event → humanized action, never the raw dotted code.
  const action = event.type.split('.').slice(1).join(' ').replace(/_/g, ' ').trim()
  return { title: action ? `${categoryLabel}: ${action}` : categoryLabel }
}

function showToastFor(event: RealtimeEvent): void {
  if (event.severity === 'INFO') return
  const { title, description } = composeRealtimeToast(event)
  const opts = { description, duration: event.severity === 'ERROR' ? 6000 : 4500 }
  if (event.severity === 'ERROR') {
    toast.error(title, opts)
  } else if (event.severity === 'WARNING') {
    toast.warning(title, opts)
  }
}

// The page subscribes to the shell's event stream, without owning any
// connection or refresh timers. Keep different QueryClient sessions isolated.
type Listener = (event: RealtimeEvent) => void
const listeners = new WeakMap<QueryClient, Set<Listener>>()

export function useRealtimeEvent(category: RealtimeCategory, onEvent: Listener): void {
  const client = useQueryClient()
  const notify = useEffectEvent(onEvent)
  useEffect(() => {
    const current = listeners.get(client) ?? new Set<Listener>()
    listeners.set(client, current)
    const listener = (event: RealtimeEvent) => {
      if (event.category === category) notify(event)
    }
    current.add(listener)
    return () => { current.delete(listener) }
  }, [client, category])
}

export function useRealtimeUpdates(): void {
  const client = useQueryClient()
  useEffect(() => {
    const token = authStorage.getToken()
    if (!token) return
    const socket = io(`${window.location.origin}/realtime`, {
      path: '/api/socket.io',
      transports: ['websocket', 'polling'],
      auth: { token },
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 15_000,
      timeout: 10_000,
      autoConnect: false,
    })
    return bindRealtime(client, socket, event => {
      showToastFor(event)
      listeners.get(client)?.forEach(listener => listener(event))
    })
  }, [client])
}
