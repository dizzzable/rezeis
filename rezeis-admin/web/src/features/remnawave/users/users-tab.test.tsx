/**
 * Users tab — the two facts the resolved profile card used to omit, and the
 * operator-side link rotation.
 *
 * B3: the card rendered nine rows and neither the subscription link nor the
 * short UUID was among them, although the server sends both in
 * `RemnawaveUserSummary`. B6/C1: the rotation route (`POST
 * /users/:panelId/revoke`) is destructive and irreversible, so the button
 * asks once and says what dies before it calls.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'

import { i18n, i18nReady, loadFeatureBundle } from '@/i18n/i18n'
import { api } from '@/lib/api'
import { renderWithProviders } from '@/test/test-utils'
import { UsersTab } from './users-tab'

const USER = {
  uuid: '77',
  panelId: 77,
  shortUuid: 'abc12345',
  username: 'alice',
  status: 'ACTIVE',
  trafficLimitBytes: 10 * 1024 ** 3,
  trafficUsedBytes: 1024 ** 3,
  hwidDeviceLimit: 3,
  expireAt: null,
  telegramId: '5550001',
  email: null,
  tag: null,
  createdAt: null,
  updatedAt: null,
  subscriptionUrl: 'https://sub.example/abc12345',
}

const CAPABILITIES = {
  version: '3.4.4',
  major: 3,
  minor: 4,
  patch: 4,
  supported: true,
  tooOld: false,
  reachable: true,
  liveIpControl: false,
  bandwidthNodesUsers: true,
  userAddressing: 'id',
  connectionsApi: 'connections',
  userLookups: { byTelegramId: false, byEmail: false },
}

function serve(overrides: { resolve?: unknown } = {}) {
  vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
    if (path.startsWith('/admin/remnawave/users/resolve')) {
      return { data: overrides.resolve === undefined ? USER : overrides.resolve }
    }
    if (path === '/admin/remnawave/version') return { data: CAPABILITIES }
    if (path === '/admin/remnawave/hwid/stats') return { data: null }
    if (path === '/admin/remnawave/hwid/top-users') return { data: [] }
    if (path.startsWith('/admin/remnawave/subscription-request-history')) return { data: [] }
    throw new Error(`unexpected GET ${path}`)
  })
}

async function resolveAlice() {
  renderWithProviders(<UsersTab />)
  fireEvent.change(screen.getByLabelText(text('remnaWavePage.users.search.username')), {
    target: { value: 'alice' },
  })
  fireEvent.click(screen.getByRole('button', { name: text('remnaWavePage.users.search.submit') }))
  await screen.findByText('alice')
}

function text(key: string, vars?: Record<string, unknown>): string {
  const value = i18n.t(key, vars)
  expect(value).not.toBe(key)
  return value
}

beforeAll(async () => {
  await i18nReady
  await loadFeatureBundle('remnawave')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('Users tab — the resolved profile card', () => {
  it('shows the subscription link and the short UUID, both copyable', async () => {
    serve()
    await resolveAlice()

    expect(screen.getByText(USER.subscriptionUrl)).toBeInTheDocument()
    expect(screen.getByText(USER.shortUuid)).toBeInTheDocument()
    expect(
      screen.getByLabelText(text('copyableId.copy', { label: text('remnaWavePage.users.summary.subscriptionUrl') })),
    ).toBeInTheDocument()
  })

  it('offers no rotation when the profile has no link to rotate', async () => {
    serve({ resolve: { ...USER, subscriptionUrl: null, shortUuid: null } })
    await resolveAlice()

    expect(screen.getByRole('button', { name: text('remnaWavePage.users.revoke.button') })).toBeDisabled()
  })
})

describe('Users tab — link rotation', () => {
  it('asks once, naming the consequence, and calls the panel by numeric id', async () => {
    serve()
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { subscriptionUrl: 'https://sub.example/new' } })
    await resolveAlice()

    fireEvent.click(screen.getByRole('button', { name: text('remnaWavePage.users.revoke.button') }))

    // The warning is on screen BEFORE anything is called: the old short uuid
    // cannot be restored, so asking is the whole point of the first click.
    expect(screen.getByText(text('remnaWavePage.users.revoke.warning'))).toBeInTheDocument()
    expect(post).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: text('remnaWavePage.users.revoke.confirm') }))

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/admin/remnawave/users/77/revoke'),
    )
  })
})
