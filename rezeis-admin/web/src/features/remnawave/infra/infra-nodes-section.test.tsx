/**
 * Nodes table — what the panel says about a node and the table used to drop.
 *
 * B4: `isConnecting`, `lastStatusMessage`/`lastStatusChange`,
 * `consumptionMultiplier`, `notifyPercent` and `isTrafficTrackingActive` were
 * mapped and typed, and rendered nowhere. A node the panel was still bringing
 * up read as plain offline, the REASON it fell over was never shown, and a
 * node with a traffic multiplier looked like any other.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup, screen } from '@testing-library/react'

import { i18n, i18nReady, loadFeatureBundle } from '@/i18n/i18n'
import { api } from '@/lib/api'
import { renderWithProviders } from '@/test/test-utils'
import { InfraNodesSection } from './infra-nodes-section'

const NODE = {
  uuid: '11111111-1111-4111-8111-111111111111',
  name: 'DE Germany 01',
  address: 'node.example',
  port: 443,
  isConnected: false,
  isDisabled: false,
  isConnecting: true,
  isTrafficTrackingActive: false,
  trafficLimitBytes: 100 * 1024 ** 3,
  trafficUsedBytes: 20 * 1024 ** 3,
  notifyPercent: 80,
  viewPosition: 1,
  countryCode: 'DE',
  consumptionMultiplier: 2,
  tags: ['PREMIUM'],
  lastStatusChange: '2026-12-05T10:00:00.000Z',
  lastStatusMessage: 'TLS handshake failed',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  xrayUptime: 0,
  usersOnline: 0,
  activeConfigProfileUuid: null,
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

describe('InfraNodesSection', () => {
  it('says "connecting" rather than "offline" for a node the panel is still bringing up', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: [NODE] })
    renderWithProviders(<InfraNodesSection />)

    expect(await screen.findByText(text('remnaWavePage.nodes.statusConnecting'))).toBeInTheDocument()
    expect(screen.queryByText(text('remnaWavePage.nodes.statusOffline'))).toBeNull()
  })

  it('shows the panel’s own status message, the traffic multiplier and the notify threshold', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: [NODE] })
    renderWithProviders(<InfraNodesSection />)

    expect(await screen.findByText('TLS handshake failed')).toBeInTheDocument()
    expect(screen.getByText('×2')).toBeInTheDocument()
    expect(screen.getByText(text('remnaWavePage.nodes.notifyAt', { percent: 80 }))).toBeInTheDocument()
    expect(screen.getByText(text('remnaWavePage.nodes.trafficNotTracked'))).toBeInTheDocument()
  })
})
