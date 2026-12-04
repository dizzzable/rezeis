import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { api } from '@/lib/api'
import { renderWithProviders } from '@/test/test-utils'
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
})
