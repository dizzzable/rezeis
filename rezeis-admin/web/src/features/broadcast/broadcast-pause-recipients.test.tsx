import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { usePermissionStore } from '@/features/rbac'
import { api } from '@/lib/api'
import { loadFeatureBundle } from '@/i18n/i18n'
import { renderWithProviders } from '@/test/test-utils'
import BroadcastPage from './broadcast-page'

/**
 * D4: a running broadcast can be paused and resumed, and every broadcast that
 * went out has a «Получатели» view with the status and the recorded reason
 * per recipient.
 */

function row(overrides: Record<string, unknown>) {
  return {
    id: 'broadcast-1',
    audience: 'ALL',
    status: 'PROCESSING',
    successCount: 0,
    totalCount: 9,
    failedCount: 0,
    createdAt: '2026-12-07T10:00:00.000Z',
    ...overrides,
  }
}

function grant(permissions: readonly string[]): void {
  usePermissionStore.setState({ loaded: true, loading: false, granted: new Set(permissions) })
}

describe('pause / resume of a running broadcast', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    grant(['broadcasts:view', 'broadcasts:edit', 'broadcasts:run'])
  })

  it('offers «Пауза» on a running broadcast and posts to /pause', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'get').mockImplementation(async (path: string) =>
      path === '/admin/broadcast/drafts' ? { data: [row({ pausedAt: null })] } : { data: {} },
    )
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {} })
    await loadFeatureBundle('broadcast')
    renderWithProviders(<BroadcastPage />)

    await user.click(await screen.findByRole('button', { name: 'Pause' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/admin/broadcast/broadcast-1/pause'))
    expect(screen.queryByRole('button', { name: 'Resume sending' })).not.toBeInTheDocument()
  })

  it('a paused broadcast shows «На паузе», offers resume, and can still be cancelled', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'get').mockImplementation(async (path: string) =>
      path === '/admin/broadcast/drafts'
        ? { data: [row({ pausedAt: '2026-12-07T10:05:00.000Z' })] }
        : { data: {} },
    )
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {} })
    await loadFeatureBundle('broadcast')
    renderWithProviders(<BroadcastPage />)

    expect(await screen.findByTestId('broadcast-paused-badge')).toHaveTextContent('Paused')
    expect(screen.queryByRole('button', { name: 'Pause' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancel broadcast' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Resume sending' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/admin/broadcast/broadcast-1/resume'))
  })

  it('hides pause without broadcasts:edit and resume without broadcasts:run', async () => {
    grant(['broadcasts:view'])
    vi.spyOn(api, 'get').mockImplementation(async (path: string) =>
      path === '/admin/broadcast/drafts'
        ? { data: [row({ id: 'b-running', pausedAt: null }), row({ id: 'b-paused', pausedAt: '2026-12-07T10:05:00.000Z' })] }
        : { data: {} },
    )
    await loadFeatureBundle('broadcast')
    renderWithProviders(<BroadcastPage />)

    expect(await screen.findByTestId('broadcast-paused-badge')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Pause' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Resume sending' })).not.toBeInTheDocument()
  })
})

describe('«Получатели» of a broadcast', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    grant(['broadcasts:view'])
  })

  it('lists recipients with their status and the reason in words, and filters by status', async () => {
    const user = userEvent.setup()
    const get = vi.spyOn(api, 'get').mockImplementation(async (path: string, config?: unknown) => {
      if (path === '/admin/broadcast/drafts') return { data: [row({ status: 'COMPLETED', failedCount: 1 })] }
      if (path === '/admin/broadcast/broadcast-1/recipients') {
        const params = (config as { params?: { status?: string } } | undefined)?.params ?? {}
        const items = [
          {
            id: 'm1', userId: 'u1', name: 'Анна', username: 'anna', telegramId: '1',
            status: 'SENT', errorMessage: null, sentAt: '2026-12-07T10:01:00.000Z', inTelegram: true,
          },
          {
            id: 'm2', userId: 'u2', name: null, username: null, telegramId: null,
            status: 'FAILED', errorMessage: 'skipped_no_telegram', sentAt: null, inTelegram: false,
          },
        ].filter((item) => params.status === undefined || item.status === params.status)
        return { data: { items, total: items.length, page: 1, limit: 25 } }
      }
      return { data: {} }
    })
    await loadFeatureBundle('broadcast')
    renderWithProviders(<BroadcastPage />)

    await user.click(await screen.findByRole('button', { name: 'Recipients' }))
    const dialog = await screen.findByRole('dialog')
    await waitFor(() => expect(within(dialog).getAllByTestId('broadcast-recipient-row')).toHaveLength(2))
    expect(within(dialog).getByText('Анна (@anna)')).toBeInTheDocument()
    expect(within(dialog).getByText('No Telegram — the media exists only there, skipped')).toBeInTheDocument()

    await user.click(within(dialog).getByRole('combobox', { name: 'Status' }))
    await user.click(await screen.findByRole('option', { name: 'Not delivered' }))
    await waitFor(() =>
      expect(get).toHaveBeenCalledWith(
        '/admin/broadcast/broadcast-1/recipients',
        expect.objectContaining({ params: expect.objectContaining({ status: 'FAILED', page: 1 }) }),
      ),
    )
    await waitFor(() => expect(within(dialog).getAllByTestId('broadcast-recipient-row')).toHaveLength(1))
  })
})
