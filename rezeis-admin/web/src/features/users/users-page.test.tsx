import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { useQueryClient } from '@tanstack/react-query'
import * as presence from './user-presence-dot'
import { usePermissionStore } from '@/features/rbac/use-permission-store'
import { api } from '@/lib/api'
import { installIntersectionObserver, renderWithProviders } from '@/test/test-utils'
import UsersPage from './users-page'

function userRow(index: number) {
  return {
    id: `user-${index}`,
    telegramId: String(1000 + index),
    username: `user${index}`,
    email: null,
    name: `User ${index}`,
    login: null,
    role: 'USER',
    isBlocked: false,
    openReviewFlags: 0,
    lastSeenAt: null,
  }
}

describe('UsersPage accessibility', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('names the user search field and icon-only submit action', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: { items: [], total: 0 } })

    renderWithProviders(<UsersPage />)

    expect(
      await screen.findByRole('textbox', {
        name: 'Reiwa ID, Telegram ID, email, login, or subscription ID (incl. deleted)',
      }),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Users: Search/ })).toBeInTheDocument()
  })
})

function RefreshUsers() {
  const client = useQueryClient()
  return <button onClick={() => void client.invalidateQueries({ queryKey: ['admin', 'users', 'list'] })}>Refresh rows</button>
}

describe('UsersPage paging', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('loads the next page of users, not just the first hundred', async () => {
    // 250 customers — more than the one page the list used to stop at. The
    // second request has to name the offset, and the row the first page cut
    // off has to appear.
    vi.spyOn(api, 'get').mockImplementation((async (
      _url: string,
      config?: { params?: Record<string, unknown> },
    ) => {
      const offset = Number(config?.params?.offset ?? 0)
      const items = Array.from({ length: offset === 0 ? 100 : 100 }, (_, index) =>
        userRow(offset + index),
      )
      return { data: { items, total: 250 } }
    }) as unknown as typeof api.get)

    renderWithProviders(<UsersPage />)

    expect(await screen.findByText('User 0')).toBeInTheDocument()
    expect(screen.queryByText('User 150')).not.toBeInTheDocument()

    await userEvent.click(await screen.findByRole('button', { name: 'Show more' }))

    expect(await screen.findByText('User 150')).toBeInTheDocument()
    await waitFor(() => {
      expect(api.get).toHaveBeenCalledWith(
        '/admin/users',
        expect.objectContaining({
          params: expect.objectContaining({ limit: 100, offset: 100 }),
        }),
      )
    })
  })

  it('fetches the plan list only when the filter panel opens', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValueOnce({ data: { items: [userRow(0)], total: 1 } })
      .mockResolvedValueOnce({ data: [] })
    renderWithProviders(<UsersPage />)
    await screen.findByText('User 0')
    expect(get).toHaveBeenCalledTimes(1)
    await userEvent.click(screen.getByRole('button', { name: 'Filters' }))
    await waitFor(() => expect(get).toHaveBeenCalledWith('/admin/plans', expect.anything()))
  })

  it.each(['unavailable', 'empty'])('keeps the first page after an %s response, then retries once at the same offset', async (failure) => {
    const observer = installIntersectionObserver({ initiallyIntersecting: false })
    try {
      const first = Array.from({ length: 100 }, (_, index) => userRow(index))
      const second = Array.from({ length: 100 }, (_, index) => userRow(index + 100))
      const dots = vi.spyOn(presence, 'presenceDotClass')
      const get = vi.spyOn(api, 'get').mockResolvedValueOnce({ data: { items: first, total: 200 } })
      if (failure === 'unavailable') get.mockRejectedValueOnce({ response: { status: 503 } })
      else get.mockResolvedValueOnce({ data: { items: [], total: 200 } })
      get.mockResolvedValueOnce({ data: { items: second, total: 200 } })

      renderWithProviders(<UsersPage />)
      const row = await screen.findByText('User 0')
      dots.mockClear()
      act(() => observer.report(() => true))
      expect(await screen.findByRole('alert')).toHaveTextContent('next page')
      act(() => observer.report(() => true))
      expect(get).toHaveBeenCalledTimes(2)
      expect(row).toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
      await screen.findByText('User 199')
      expect(row).toBeInTheDocument()
      expect(dots).toHaveBeenCalledTimes(100)
      expect(screen.getAllByText(/^User \d+$/)).toHaveLength(200)
      expect(get.mock.calls.map(([, config]) => config?.params)).toEqual([0, 100, 100].map((offset) => ({ limit: 100, offset })))
    } finally {
      observer.restore()
    }
  })

  it.each([401, 403])('removes loaded users after losing access (%s)', async (status) => {
    const get = vi.spyOn(api, 'get').mockResolvedValueOnce({ data: { items: [userRow(0)], total: 2 } })
      .mockRejectedValue({ response: { status } })
    renderWithProviders(<UsersPage />)
    await screen.findByText('User 0')
    await userEvent.click(screen.getByRole('button', { name: 'Show more' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load the user list')
    expect(screen.queryByText('User 0')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
    await userEvent.type(screen.getByRole('textbox'), 'another{enter}')
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('drops the list when view access is revoked during an outstanding next page', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValueOnce({ data: { items: [userRow(0)], total: 2 } })
      .mockImplementation(() => new Promise<never>(() => {}))
    usePermissionStore.setState({ loaded: true, role: 'ADMIN', granted: new Set(['users:view']) })
    try {
      renderWithProviders(<UsersPage />)
      await screen.findByText('User 0')
      await userEvent.click(screen.getByRole('button', { name: 'Show more' }))
      const signal = get.mock.calls[1]?.[1]?.signal
      expect(signal?.aborted).toBe(false)
      act(() => usePermissionStore.setState({ granted: new Set<string>() }))
      expect(screen.queryByText('User 0')).toBeNull()
      expect(signal?.aborted).toBe(true)
      expect(get).toHaveBeenCalledTimes(2)
    } finally {
      act(() => usePermissionStore.getState().reset())
    }
  })

  it('keeps the existing page on a temporary refresh error and retries the refresh', async () => {
    const get = vi.spyOn(api, 'get')
      .mockResolvedValueOnce({ data: { items: [userRow(0)], total: 2 } })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ data: { items: [userRow(1)], total: 2 } })
    renderWithProviders(<><RefreshUsers /><UsersPage /></>)
    const row = await screen.findByText('User 0')
    await userEvent.click(screen.getByRole('button', { name: 'Refresh rows' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Showing previous results')
    expect(row).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await screen.findByText('User 1')
    expect(row).not.toBeInTheDocument()
    expect(get.mock.calls.map(([, config]) => config?.params)).toEqual([0, 0, 0].map((offset) => ({ limit: 100, offset })))
  })

  it('never presents the previous rows as results of a pending search', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValueOnce({ data: { items: [userRow(0)], total: 2 } })
      .mockImplementation(() => new Promise<never>(() => {}))
    renderWithProviders(<UsersPage />)
    await screen.findByText('User 0')
    await userEvent.type(screen.getByRole('textbox'), 'another{enter}')
    await waitFor(() => expect(get).toHaveBeenCalledWith('/admin/users', expect.objectContaining({
      params: expect.objectContaining({ search: 'another', offset: 0 }),
    })))
    expect(screen.queryByText('User 0')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument()
  })
})
