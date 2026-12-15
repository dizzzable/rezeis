import { InfiniteQueryObserver, QueryClient, type InfiniteData } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'

import { createUserPageReader, UserListShift } from './user-page-reader'

type Row = { id: string }
type Page = { items: Row[]; total: number }

function rows(from: number, count: number) {
  return Array.from({ length: count }, (_, index) => ({ id: String(from + index) }))
}

describe('refreshing a scrolled user list', () => {
  it('refetches ten UI pages in five reads, keeps insertions in order and continues from the exact offset', async () => {
    const client = new QueryClient()
    const key = ['admin', 'users', 'list', '', {}]
    const read = createUserPageReader<Row>()
    const previous = Array.from({ length: 10 }, (_, i) => ({
      items: rows(i * 100, 100),
      total: 1099,
    }))
    client.setQueryData(key, { pages: previous, pageParams: previous.map((_, i) => i * 100) })
    const requests: number[][] = []
    const observer = new InfiniteQueryObserver(client, {
      queryKey: key,
      initialPageParam: 0,
      queryFn: ({ pageParam, signal }) =>
        read(pageParam, signal, client.getQueryData<InfiniteData<Page>>(key)?.pages ?? [], async limit => {
          requests.push([pageParam, limit])
          return { items: rows(pageParam - 1, limit), total: 1100 }
        }),
      getNextPageParam: (last, pages) => {
        const offset = pages.reduce((n, page) => n + page.items.length, 0)
        return offset < last.total ? offset : undefined
      },
    })
    try {
      const result = await observer.refetch()
      expect(result.data?.pages.flatMap(page => page.items)).toEqual(rows(-1, 1000))
      expect(requests).toEqual([0, 200, 400, 600, 800].map(offset => [offset, 200]))
      const more = await observer.fetchNextPage()
      expect(requests.at(-1)).toEqual([1000, 100])
      expect(more.data?.pages.flatMap(page => page.items)).toEqual(rows(-1, 1100))
      expect(more.hasNextPage).toBe(false)
    } finally {
      observer.destroy()
      client.clear()
    }
  })

  it('rejects a changed total or repeated boundary instead of appending overlapping rows', async () => {
    const previous = [{ items: rows(0, 100), total: 250 }]
    const read = createUserPageReader<Row>()
    for (const [from, total] of [[99, 250], [101, 249]] as const) {
      await expect(read(100, new AbortController().signal, previous,
        async () => ({ items: rows(from, 100), total }))).rejects.toBeInstanceOf(UserListShift)
    }
  })

  it('does not consume buffered rows from a cancelled refresh or a different filter', async () => {
    const read = createUserPageReader<Row>()
    const cancelled = new AbortController()
    const other = new AbortController()
    const previous = [{ items: rows(0, 100), total: 200 }, { items: rows(100, 100), total: 200 }]
    const request = vi.fn(async () => ({ items: rows(0, 200), total: 200 }))
    await read(0, cancelled.signal, previous, request)
    cancelled.abort()
    await expect(read(100, cancelled.signal, previous, request)).rejects.toBe(cancelled.signal.reason)
    const page = await read(100, other.signal, previous.slice(0, 1),
      async () => ({ items: rows(300, 100), total: 200 }))
    expect(page.items).toEqual(rows(300, 100))
    expect(request).toHaveBeenCalledOnce()
  })
})
