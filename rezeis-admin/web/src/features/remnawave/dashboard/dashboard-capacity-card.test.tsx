/**
 * «Ёмкость и трафик» — the reader of the samples the collector already writes.
 *
 * B2: `trafficUsedBytes` per node and the panel's `memoryUsed/memoryTotal`
 * went into `RemnawaveMetricSample` every five minutes and nothing read them
 * back. The number per node is what the WINDOW spent (last minus first), and
 * when the counter fell inside the window the node was reset — a negative
 * spend is not a thing the card may print.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup, screen } from '@testing-library/react'

import { i18n, i18nReady, loadFeatureBundle } from '@/i18n/i18n'
import { api } from '@/lib/api'
import { renderWithProviders } from '@/test/test-utils'
import { DashboardCapacityCard } from './dashboard-capacity-card'

const TREND = {
  range: '24h',
  generatedAt: '2026-12-05T12:00:00.000Z',
  bucketMinutes: 5,
  sampleCount: 2,
  points: [
    { time: '2026-12-05T11:00:00.000Z', memoryUsedBytes: 1024 ** 3, memoryTotalBytes: 4 * 1024 ** 3 },
    { time: '2026-12-05T12:00:00.000Z', memoryUsedBytes: 2 * 1024 ** 3, memoryTotalBytes: 4 * 1024 ** 3 },
  ],
  nodes: [
    {
      uuid: 'n1',
      name: 'DE Germany 01',
      countryCode: 'DE',
      values: [1024 ** 3, 3 * 1024 ** 3],
      usedBytes: 3 * 1024 ** 3,
      deltaBytes: 2 * 1024 ** 3,
      resetInWindow: false,
    },
    {
      uuid: 'n2',
      name: 'PL Poland 01',
      countryCode: 'PL',
      values: [5 * 1024 ** 3, 1024 ** 3],
      usedBytes: 1024 ** 3,
      deltaBytes: null,
      resetInWindow: true,
    },
  ],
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

describe('DashboardCapacityCard', () => {
  it('shows what each node spent over the window', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: TREND })
    renderWithProviders(<DashboardCapacityCard />)

    // The flag carries the country; the redundant prefix is stripped.
    expect(await screen.findByText('Germany 01')).toBeInTheDocument()
    expect(screen.getByText(text('remnaWavePage.dashboard.usage.spent', { value: '2 GB' }))).toBeInTheDocument()
  })

  it('calls a node whose counter fell "reset", never a negative spend', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ data: TREND })
    renderWithProviders(<DashboardCapacityCard />)

    expect(await screen.findByText('Poland 01')).toBeInTheDocument()
    expect(screen.getByText(text('remnaWavePage.dashboard.usage.reset'))).toBeInTheDocument()
  })

  it('says no samples exist rather than drawing an empty chart', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({
      data: { ...TREND, sampleCount: 0, points: [], nodes: [] },
    })
    renderWithProviders(<DashboardCapacityCard />)

    expect(await screen.findByText(text('remnaWavePage.dashboard.usage.empty'))).toBeInTheDocument()
  })
})
