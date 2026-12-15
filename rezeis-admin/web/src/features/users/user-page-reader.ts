/**
 * The API accepts 200 rows. Keep 100-row UI pages and fetch two at once
 * only when rebuilding an already open list. A TanStack infinite refetch
 * walks its pages in order with one AbortSignal. Never join two reads,
 * share a buffered half between filters or reuse it after cancellation.
 */
const PAGE_SIZE = 100

interface Row { id: string }
interface Page<T extends Row> { items: readonly T[]; total: number }

export class UserListShift extends Error {}

export function createUserPageReader<T extends Row>() {
  interface Walk {
    seen: Set<string>
    refreshing: boolean
    total?: number
    buffered?: { offset: number; page: Page<T> }
  }
  const walks = new WeakMap<AbortSignal, Walk>()

  return async function readPage(
    offset: number,
    signal: AbortSignal,
    previous: readonly Page<T>[],
    request: (limit: number) => Promise<Page<T>>,
  ): Promise<Page<T>> {
    if (signal.aborted) throw signal.reason
    let walk = walks.get(signal)
    if (!walk || offset === 0) {
      // A load-more starts with the existing prefix. A refresh starts
      // at zero and replaces the whole prefix in a single cache update.
      walk = { seen: new Set<string>(), refreshing: offset === 0 }
      if (offset > 0) {
        for (const page of previous) {
          walk.total = page.total
          for (const row of page.items) walk.seen.add(row.id)
        }
      }
      walks.set(signal, walk)
    }
    if (walk.buffered?.offset === offset) {
      const { page } = walk.buffered
      delete walk.buffered
      return page
    }

    const pair = walk.refreshing && offset + PAGE_SIZE < previous.length * PAGE_SIZE
    const page = await request(pair ? PAGE_SIZE * 2 : PAGE_SIZE)
    if (signal.aborted) throw signal.reason
    if (!page.items.length && offset < page.total) {
      throw new Error('Empty user page before the reported end')
    }
    // Offset pagination cannot stitch rows from different list versions.
    // Keep the last complete result and let a retry restart from the top.
    if (walk.total !== undefined && walk.total !== page.total) throw new UserListShift()
    walk.total = page.total
    for (const row of page.items) {
      if (walk.seen.has(row.id)) throw new UserListShift()
      walk.seen.add(row.id)
    }

    if (pair && page.items.length > PAGE_SIZE) {
      walk.buffered = {
        offset: offset + PAGE_SIZE,
        page: { items: page.items.slice(PAGE_SIZE), total: page.total },
      }
      return { items: page.items.slice(0, PAGE_SIZE), total: page.total }
    }
    return page
  }
}
