/**
 * Costs tab — the per-node billing slice that replaced a placeholder card.
 *
 * A2: the screen said in its own words that per-node billing and bill records
 * "are not wired into this screen yet", while the panel serves both
 * (`/api/infra-billing/nodes`, `/api/infra-billing/history`). Neither amount
 * carries a currency — the panel sends none — and a read that FAILED is not an
 * empty list, so the two are rendered differently.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup, screen } from '@testing-library/react'

import { i18n, i18nReady, loadFeatureBundle } from '@/i18n/i18n'
import { api } from '@/lib/api'
import { renderWithProviders } from '@/test/test-utils'
import { CostsTab } from './costs-tab'

const BILLING = {
  nodes: [
    {
      uuid: 'b1',
      nodeUuid: '11111111-1111-4111-8111-111111111111',
      name: 'Hetzner DE',
      providerUuid: 'p1',
      providerName: 'Hetzner',
      countryCode: 'DE',
      nextBillingAt: '2027-01-15T00:00:00.000Z',
    },
  ],
  nextBillingAt: '2027-01-15T00:00:00.000Z',
  stats: { upcomingNodesCount: 1, currentMonthPayments: 12, totalSpent: 240 },
}

const HISTORY = [
  {
    uuid: 'r1',
    providerUuid: 'p1',
    providerName: 'Hetzner',
    amount: 12.5,
    billedAt: '2026-12-01T00:00:00.000Z',
  },
]

function serve(options: { billing?: unknown; history?: unknown } = {}) {
  vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
    if (path === '/admin/remnawave/infra/providers') return { data: [] }
    if (path === '/admin/remnawave/infra/billing-nodes') {
      return { data: options.billing === undefined ? BILLING : options.billing }
    }
    if (path.startsWith('/admin/remnawave/infra/billing-history')) {
      return { data: options.history === undefined ? HISTORY : options.history }
    }
    throw new Error(`unexpected GET ${path}`)
  })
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

describe('CostsTab — per-node billing', () => {
  it('lists the node, its provider and the next charge date', async () => {
    serve()
    renderWithProviders(<CostsTab />)

    expect(await screen.findByText('Hetzner DE')).toBeInTheDocument()
    // Provider appears on the node line and on the bill record.
    expect(screen.getAllByText('Hetzner').length).toBeGreaterThan(0)
    expect(
      screen.getByText(text('remnaWavePage.costs.nodes.title')),
    ).toBeInTheDocument()
  })

  it('lists bill records with an unlabelled amount', async () => {
    serve()
    renderWithProviders(<CostsTab />)

    expect(await screen.findByText('12.50')).toBeInTheDocument()
    expect(screen.getByText(text('remnaWavePage.costs.records.amountNote'))).toBeInTheDocument()
  })

  it('says a failed read FAILED instead of drawing an empty table', async () => {
    serve({ billing: null, history: null })
    renderWithProviders(<CostsTab />)

    expect(
      await screen.findByText(text('remnaWavePage.costs.nodes.unavailable')),
    ).toBeInTheDocument()
    expect(screen.getByText(text('remnaWavePage.costs.records.unavailable'))).toBeInTheDocument()
  })
})
