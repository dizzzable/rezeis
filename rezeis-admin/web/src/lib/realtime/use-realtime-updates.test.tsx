import { InfiniteQueryObserver, QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { resetInboxRefreshThrottle } from '@/features/notification-centre/notification-inbox-live'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { useRealtimeEvent, useRealtimeUpdates } from './use-realtime-updates'

const { io, logout } = vi.hoisted(() => ({ io: vi.fn(), logout: vi.fn() }))
vi.mock('socket.io-client', () => ({ io }))
vi.mock('@/lib/auth-storage', () => ({ authStorage: { getToken: () => 'local' } }))
vi.mock('@/lib/admin-session', () => ({ forceEndAdminSession: logout }))

function fakeSocket() {
  const handlers = new Map<string, (value?: unknown) => void>()
  const socket = {
    connected: false,
    on: (type: string, handler: (value?: unknown) => void) => handlers.set(type, handler),
    emit: vi.fn(),
    connect: vi.fn(() => {
      socket.connected = true
      handlers.get('connect')?.()
    }),
    disconnect: vi.fn(() => { socket.connected = false }),
    removeAllListeners: () => handlers.clear(),
    push(type: string, category = 'USER') {
      handlers.get('event')?.({ type, category, severity: 'INFO' })
    },
    refuse: () => handlers.get('error')?.({ code: 4001 }),
  }
  return socket
}

function Partner({ onEvent }: { onEvent: () => void }) {
  useRealtimeEvent('PARTNER', onEvent)
  return null
}

function Shell({ onEvent }: { onEvent?: () => void }) {
  useRealtimeUpdates()
  return onEvent ? <Partner onEvent={onEvent} /> : null
}

let socket: ReturnType<typeof fakeSocket>
let client: QueryClient
const users = ['admin', 'users', 'list', '', {}]
const inbox = adminQueryKeys.notifications.inbox.unread
const cleanupQueries: Array<() => void> = []

function watch(queryKey: readonly unknown[], read: () => Promise<number> = async () => 1) {
  const queryFn = vi.fn(read)
  const observer = new QueryObserver(client, { queryKey, queryFn, initialData: 0 })
  cleanupQueries.push(observer.subscribe(() => {}))
  return queryFn
}

function visibility(hidden: boolean) {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(hidden)
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  resetInboxRefreshThrottle()
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnWindowFocus: false } } })
  socket = fakeSocket()
  io.mockReturnValue(socket)
})

afterEach(() => {
  cleanup()
  cleanupQueries.splice(0).forEach(stop => stop())
  client.clear()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('one realtime session per shell', () => {
  const app = (onEvent?: () => void) => (
    <QueryClientProvider client={client}><Shell onEvent={onEvent} /></QueryClientProvider>
  )

  it('updates and removes the local callback without reconnecting or dropping the inbox refresh', async () => {
    const read = watch(inbox)
    const first = vi.fn()
    const second = vi.fn()
    const { rerender } = render(app(first))
    socket.push('partner.earning', 'PARTNER')
    rerender(app(second))
    socket.push('partner.earning', 'PARTNER')
    socket.push('user.registered')
    rerender(app())
    socket.push('partner.earning', 'PARTNER')
    await vi.advanceTimersByTimeAsync(5100)
    expect(first).toHaveBeenCalledOnce()
    expect(second).toHaveBeenCalledOnce()
    expect(io).toHaveBeenCalledOnce()
    expect(socket.connect).toHaveBeenCalledOnce()
    expect(socket.disconnect).not.toHaveBeenCalled()
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('reconciles once after a transport gap, never during the initial handshake', async () => {
    const list = watch(users)
    const badge = watch(inbox)
    const form = watch(['unrelated', 'form'])
    render(app())
    expect(list).not.toHaveBeenCalled()
    expect(badge).not.toHaveBeenCalled()
    socket.disconnect()
    socket.connect()
    await vi.advanceTimersByTimeAsync(5100)
    expect(list).toHaveBeenCalledOnce()
    expect(badge).toHaveBeenCalledOnce()
    expect(form).not.toHaveBeenCalled()
    expect(socket.emit).toHaveBeenCalledTimes(2)
  })

  it('bounds permanent event traffic and still delivers the trailing update', async () => {
    const list = watch(users)
    render(app())
    for (let i = 0; i < 20; i++) {
      socket.push('user.registered')
      await vi.advanceTimersByTimeAsync(150)
    }
    expect(list).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(500)
    expect(list).toHaveBeenCalledTimes(2)
  })

  it('keeps quiet during a short hide, disconnects after 60s and reconciles once on return', async () => {
    const list = watch(users)
    const badge = watch(inbox)
    render(app())
    socket.push('user.registered')
    socket.push('user.registered')
    visibility(true)
    await vi.advanceTimersByTimeAsync(59_000)
    socket.push('user.registered')
    expect(socket.disconnect).not.toHaveBeenCalled()
    expect(list).not.toHaveBeenCalled()
    expect(badge).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(6000)
    expect(socket.disconnect).toHaveBeenCalledOnce()
    visibility(false)
    await vi.advanceTimersByTimeAsync(5000)
    expect(socket.connect).toHaveBeenCalledTimes(2)
    expect(list).toHaveBeenCalledOnce()
    expect(badge).toHaveBeenCalledTimes(2)
  })

  it('catches up on a short hide without dropping the connection', async () => {
    const list = watch(users)
    render(app())
    visibility(true)
    socket.push('user.registered')
    await vi.advanceTimersByTimeAsync(1200)
    expect(list).not.toHaveBeenCalled()
    visibility(false)
    await vi.advanceTimersByTimeAsync(65_000)
    expect(list).toHaveBeenCalledOnce()
    expect(socket.disconnect).not.toHaveBeenCalled()
  })

  it('never cancels an ongoing read or loses an event received during it', async () => {
    let finish!: (value: number) => void
    const list = watch(users)
    list.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    render(app())
    const request = client.refetchQueries({ queryKey: users })
    socket.push('user.registered')
    await vi.advanceTimersByTimeAsync(500)
    expect(list).toHaveBeenCalledOnce()
    finish(42)
    await request
    expect(client.getQueryData(users)).toBe(42)
    await vi.advanceTimersByTimeAsync(1000)
    expect(list).toHaveBeenCalledTimes(2)
  })

  it('waits for the next page, then refreshes both offsets instead of cancelling or appending twice', async () => {
    let finish!: (value: string) => void
    let inFlight!: AbortSignal
    const reads: number[] = []
    const observer = new InfiniteQueryObserver(client, {
      queryKey: users,
      initialPageParam: 0,
      initialData: { pages: ['first'], pageParams: [0] },
      getNextPageParam: (_last, pages) => pages.length < 2 ? 100 : undefined,
      queryFn: async ({ pageParam, signal }) => {
        reads.push(pageParam)
        if (reads.length === 1) {
          inFlight = signal
          return new Promise<string>(resolve => { finish = resolve })
        }
        return 'refreshed ' + pageParam
      },
    })
    cleanupQueries.push(observer.subscribe(() => {}))
    render(app())
    const request = observer.fetchNextPage()
    socket.push('user.registered')
    await vi.advanceTimersByTimeAsync(500)
    expect(inFlight.aborted).toBe(false)
    expect(reads).toEqual([100])
    finish('second')
    expect((await request).data?.pages).toEqual(['first', 'second'])
    await vi.advanceTimersByTimeAsync(500)
    expect(reads).toEqual([100, 0, 100])
    expect(observer.getCurrentResult().data?.pages).toEqual(['refreshed 0', 'refreshed 100'])
  })

  it('stops timers and callbacks when the session is refused while hidden', async () => {
    const list = watch(users)
    const { unmount } = render(app())
    socket.push('user.registered')
    visibility(true)
    act(() => socket.refuse())
    unmount()
    visibility(false)
    await vi.advanceTimersByTimeAsync(70_000)
    expect(logout).toHaveBeenCalledWith(client)
    expect(socket.disconnect).toHaveBeenCalledOnce()
    expect(socket.connect).toHaveBeenCalledOnce()
    expect(list).not.toHaveBeenCalled()
  })
})
