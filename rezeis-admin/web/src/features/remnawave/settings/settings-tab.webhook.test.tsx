/**
 * Settings tab — the webhook card.
 *
 * D2: the receiver address, the fact that a signing secret is set and whether
 * anything was ever delivered lived in `.env.example`, the README and the log,
 * so an empty Activity Feed could not be told apart from a wrong secret. The
 * card prints all of it, and the production fail-closed state loudly.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup, screen } from '@testing-library/react'

import { i18n, i18nReady, loadFeatureBundle } from '@/i18n/i18n'
import { api } from '@/lib/api'
import { renderWithProviders } from '@/test/test-utils'
import { SettingsTab } from './settings-tab'

const CLEANUP = { deleteEnabled: true, graceDays: 3, autopayGrace: true, autopayGraceMinutes: 120 }

function serve(health: Record<string, unknown>) {
  vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
    if (path === '/admin/remnawave/webhook/health') return { data: health }
    if (path === '/admin/settings/remnawave-cleanup') return { data: CLEANUP }
    if (path === '/admin/remnawave/subscription-settings') return { data: null }
    if (path === '/admin/remnawave/node-plugins') return { data: [] }
    if (path === '/admin/settings') return { data: {} }
    throw new Error(`unexpected GET ${path}`)
  })
}

const HEALTHY = {
  receiverPath: '/api/webhook/remnawave',
  secretConfigured: true,
  failClosed: false,
  lastEventAt: '2026-12-05T10:00:00.000Z',
  lastEventType: 'user.updated',
  eventsLastDay: 12,
  rejectedSinceStart: 0,
  lastRejectedAt: null,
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

describe('SettingsTab — webhook health', () => {
  it('shows the receiver address the panel must call and the delivery state', async () => {
    serve(HEALTHY)
    renderWithProviders(<SettingsTab />)

    expect(await screen.findByText(`${window.location.origin}/api/webhook/remnawave`)).toBeInTheDocument()
    expect(screen.getByText(text('remnaWavePage.settings.webhook.secretSet'))).toBeInTheDocument()
    expect(screen.getByText(/user\.updated/)).toBeInTheDocument()
    expect(screen.getByText('12')).toBeInTheDocument()
    expect(screen.queryByText(text('remnaWavePage.settings.webhook.failClosed'))).toBeNull()
  })

  it('warns loudly when production refuses every payload for a missing secret', async () => {
    serve({ ...HEALTHY, secretConfigured: false, failClosed: true, lastEventAt: null, lastEventType: null, eventsLastDay: 0 })
    renderWithProviders(<SettingsTab />)

    expect(await screen.findByText(text('remnaWavePage.settings.webhook.failClosed'))).toBeInTheDocument()
    expect(screen.getByText(text('remnaWavePage.settings.webhook.secretMissing'))).toBeInTheDocument()
    expect(screen.getByText(text('remnaWavePage.settings.webhook.never'))).toBeInTheDocument()
  })

  it('says payloads were refused, and how many, when the signature never matched', async () => {
    serve({
      ...HEALTHY,
      rejectedSinceStart: 3,
      lastRejectedAt: '2026-12-05T11:00:00.000Z',
    })
    renderWithProviders(<SettingsTab />)

    expect(await screen.findByText(text('remnaWavePage.settings.webhook.rejectedHint'))).toBeInTheDocument()
    expect(screen.queryByText(text('remnaWavePage.settings.webhook.rejectedNone'))).toBeNull()
  })
})
