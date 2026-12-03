/**
 * «Мониторинг системы» as the charts board draws it (owner, 22.11.2026): each
 * of the three shares is a scale of twelve ticks — as many lit as the
 * percentage — in the theme's main colour over a track of the text colour at a
 * whisper, and the verdict under them is a word with a dot. The scales are
 * decorative: the figure beside each is exact and is text already, so the
 * board's one colour costs a screen reader nothing.
 *
 * The thresholds are the ones the old bars carried: 75 % is worth watching,
 * 90 % needs the operator. The verdict is a word, never colour alone.
 */
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { DashboardSystemHealth } from './dashboard-system-health'
import type { SystemHealthResponse } from './dashboard-api'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, vars?: Record<string, unknown>) => (vars ? `${key}:${JSON.stringify(vars)}` : key),
  }),
}))

const VPS = {
  cpuUsagePercent: 12,
  cpuCoreCount: 4,
  cpuModel: 'Test CPU',
  ramUsedBytes: 3_000_000_000,
  ramTotalBytes: 24_000_000_000,
  ramUsagePercent: 12.5,
  diskUsedBytes: 50_000_000_000,
  diskTotalBytes: 500_000_000_000,
  diskUsagePercent: 10,
  loadAverage: [0.1, 0.2, 0.3],
  uptimeSeconds: 3600,
  network: [{ rxBytes: 10, txBytes: 20 }],
}

function renderVps(overrides: Partial<typeof VPS> = {}): HTMLElement {
  const { container } = render(
    <DashboardSystemHealth
      health={{ vps: { ...VPS, ...overrides } } as unknown as SystemHealthResponse}
      loading={false}
      reiwaHealth={null}
      reiwaLoading={false}
    />,
  )
  return container
}

/** The lit ticks of the gauge with this `data-gauge` count. */
function litTicks(container: HTMLElement): number[] {
  return [...container.querySelectorAll<HTMLElement>('[data-gauge]')].map(
    (gauge) => gauge.querySelectorAll('[data-gauge-tick="on"]').length,
  )
}

describe('the monitoring scales', () => {
  it('draws each share as twelve ticks, as many lit as the percentage', () => {
    const container = renderVps()

    const gauges = [...container.querySelectorAll<HTMLElement>('[data-gauge]')]
    expect(gauges).toHaveLength(3)
    for (const gauge of gauges) expect(gauge.querySelectorAll('[data-gauge-tick]')).toHaveLength(12)
    // 12 % and 10 % of twelve ticks are one each; 12,5 % rounds to two.
    expect(litTicks(container)).toEqual([1, 2, 1])
  })

  it('lights a tick for a load too small for one, and none at all for zero', () => {
    expect(litTicks(renderVps({ cpuUsagePercent: 1.6 }))).toEqual([1, 2, 1])
    expect(litTicks(renderVps({ cpuUsagePercent: 0 }))).toEqual([0, 2, 1])
  })

  it('keeps the ticks in the theme’s main colour on the text colour’s track', () => {
    const container = renderVps()
    const first = container.querySelector<HTMLElement>('[data-gauge]')
    const lit = first?.querySelector<HTMLElement>('[data-gauge-tick="on"]')
    const off = first?.querySelector<HTMLElement>('[data-gauge-tick="off"]')
    expect(lit?.className).toContain('bg-primary')
    expect(off?.className).toContain('bg-foreground/10')
  })

  it('hides the scales from a screen reader, whose figures are text beside them', () => {
    const container = renderVps()
    for (const gauge of container.querySelectorAll('[data-gauge]')) expect(gauge).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getByText('12%')).toBeTruthy()
  })

  it('says «в норме» under scales that are all low, and names the colours it stands for', () => {
    const container = renderVps()
    const status = container.querySelector<HTMLElement>('[data-health-status]')
    expect(status).toHaveAttribute('data-health-status', 'normal')
    expect(status?.textContent).toBe('dashboardPage.systemHealth.status.normal')
    expect(status?.querySelector('span[aria-hidden="true"]')?.className).toContain('bg-emerald-500')
  })

  it('asks for attention between 75 and 90 percent, on the worst of the three', () => {
    const container = renderVps({ diskUsagePercent: 82 })
    const status = container.querySelector<HTMLElement>('[data-health-status]')
    expect(status).toHaveAttribute('data-health-status', 'warning')
    expect(status?.textContent).toBe('dashboardPage.systemHealth.status.warning')
    expect(status?.querySelector('span[aria-hidden="true"]')?.className).toContain('bg-amber-500')
  })

  it('calls it critical above 90 percent, in the theme’s destructive colour', () => {
    const container = renderVps({ ramUsagePercent: 95 })
    const status = container.querySelector<HTMLElement>('[data-health-status]')
    expect(status).toHaveAttribute('data-health-status', 'critical')
    expect(status?.textContent).toBe('dashboardPage.systemHealth.status.critical')
    expect(status?.querySelector('span[aria-hidden="true"]')?.className).toContain('bg-destructive')
  })
})
