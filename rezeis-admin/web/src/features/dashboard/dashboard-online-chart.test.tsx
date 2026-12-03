/**
 * «Онлайн пользователей» as the charts board draws it (owner, 22.11.2026): the
 * line and its fill in the theme's main colour, the newest point green only
 * while Remnawave's own figure is current, «сейчас» under the newest point
 * while it is the present, the peak as a ring with its value, a popover that
 * names the point's time and count, and a line under the title that says what
 * a point is.
 */
import { cloneElement, isValidElement, type ComponentProps, type ReactElement, type ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const recorded = vi.hoisted(() => ({ tooltips: [] as Array<(props: Record<string, unknown>) => ReactNode> }))

vi.mock('recharts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('recharts')>()
  return {
    ...actual,
    Tooltip: (props: ComponentProps<typeof actual.Tooltip>) => {
      if (typeof props.content === 'function') recorded.tooltips.push(props.content as (props: Record<string, unknown>) => ReactNode)
      return <actual.Tooltip {...props} />
    },
    // jsdom has no layout engine; draw at the size a stretched card would give.
    ResponsiveContainer: ({ children }: { children: ReactNode }) =>
      isValidElement(children)
        ? cloneElement(children as ReactElement<{ width?: number; height?: number }>, { width: 640, height: 240 })
        : children,
  }
})

import { usePermissionStore } from '@/features/rbac/use-permission-store'
import { i18n, i18nReady, loadFeatureBundle } from '@/i18n/i18n'
import { useAppearanceStore } from '@/lib/theme/appearance-store'

import { dashboardApi, type OnlineOverview } from './dashboard-api'
import { ONLINE_LIVE_COLOR } from './dashboard-online-model'
import { DashboardOnlineTrend } from './dashboard-online-trend'

/** 18.09.2026, 12:34:56 in this machine's own zone. */
const NOW = new Date(2026, 8, 18, 12, 34, 56).getTime()
const HOUR = 3_600_000
const ago = (ms: number): string => new Date(NOW - ms).toISOString()

function overview(partial: Partial<OnlineOverview> = {}): OnlineOverview {
  return {
    range: '24h',
    generatedAt: new Date(NOW).toISOString(),
    bucketMinutes: 5,
    points: [
      { time: ago(6 * HOUR), onlineNow: 700 },
      { time: ago(3 * HOUR), onlineNow: 900 },
      { time: ago(HOUR), onlineNow: 1234 },
      { time: ago(HOUR / 2), onlineNow: 1000 },
      { time: ago(5 * 60_000), onlineNow: 1100 },
    ],
    sampleCount: 5,
    peak: { value: 1234, at: ago(HOUR) },
    latestSample: { onlineNow: 1100, at: ago(5 * 60_000) },
    live: { onlineNow: 1111, uniqueUsers: 4812, checkedAt: ago(60_000) },
    ...partial,
  }
}

const getOverview = vi.spyOn(dashboardApi, 'getOnlineOverview')
const realMatchMedia = window.matchMedia

function renderCard(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } })
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <DashboardOnlineTrend />
      </QueryClientProvider>
    </I18nextProvider>,
  )
}

/** The chart, once drawn with its dots (a still chart draws them at once). */
async function drawn(): Promise<HTMLElement> {
  return waitFor(() => {
    const chart = document.querySelector<HTMLElement>('[data-online-chart]')
    if (chart === null || chart.querySelector('[data-online-end]') === null) throw new Error('the chart is not drawn yet')
    return chart
  })
}

beforeAll(async () => {
  await i18nReady
  await i18n.changeLanguage('en')
  await loadFeatureBundle('dashboard')
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  recorded.tooltips.length = 0
  window.localStorage.clear()
  getOverview.mockReset()
  usePermissionStore.setState({ loaded: true, role: 'ADMIN', granted: new Set(['remnawave:view']) })
  useAppearanceStore.setState({ animationsEnabled: true })
  // Still: the chart drawn whole, its dots with it, from the first frame.
  window.matchMedia = ((query: string) => ({
    matches: query.includes('prefers-reduced-motion: reduce'),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia
})

afterEach(async () => {
  vi.useRealTimers()
  window.matchMedia = realMatchMedia
  usePermissionStore.getState().reset()
  if (i18n.language !== 'en') {
    await i18n.changeLanguage('en')
    await loadFeatureBundle('dashboard')
  }
})

afterAll(async () => {
  await i18n.changeLanguage('en')
})

describe('the online chart', () => {
  it('draws the line, its fill and the peak ring in the theme’s main colour', async () => {
    getOverview.mockResolvedValue(overview())
    renderCard()
    const chart = await drawn()
    expect(chart.querySelector('.recharts-area-curve')).toHaveAttribute('stroke', 'var(--primary)')
    // The fill points at its gradient by id: Recharts 3 names a camelCase SVG
    // element for the browser, and jsdom's descendant type selectors do not
    // find `linearGradient stop`, so the id is the way to the stops.
    const fill = chart.querySelector('.recharts-area-area')?.getAttribute('fill') ?? ''
    const gradient = chart.querySelector(`linearGradient#${fill.replace(/^url\(#|\)$/g, '')}`)
    expect(gradient, 'the area does not point at its gradient').not.toBeNull()
    expect([...(gradient?.querySelectorAll('stop') ?? [])].map((stop) => stop.getAttribute('stop-color'))).toEqual(['var(--primary)', 'var(--primary)'])
    const ring = chart.querySelector('.recharts-reference-dot circle, .recharts-reference-dot .recharts-dot')
    expect(ring).toHaveAttribute('stroke', 'var(--primary)')
    expect(ring).toHaveAttribute('fill', 'var(--card)')
  })

  it('ends the line green while Remnawave’s own figure is current, and in the main colour when it is a stored reading', async () => {
    getOverview.mockResolvedValueOnce(overview())
    renderCard()
    const live = (await drawn()).querySelector('[data-online-end]')
    expect(live).toHaveAttribute('data-online-end', 'live')
    expect(live).toHaveAttribute('fill', ONLINE_LIVE_COLOR)
    document.body.innerHTML = ''

    getOverview.mockResolvedValueOnce(overview({ live: null }))
    renderCard()
    const sample = (await drawn()).querySelector('[data-online-end]')
    expect(sample).toHaveAttribute('data-online-end', 'sample')
    expect(sample).toHaveAttribute('fill', 'var(--primary)')
  })

  it('reads «now» under the newest point while it is the present, and not under an old one', async () => {
    getOverview.mockResolvedValueOnce(overview())
    renderCard()
    const ticks = (chart: HTMLElement): string[] =>
      // Recharts 3 draws the axis' tick labels in a layer beside the axis, not
      // inside `.recharts-xAxis`; the label group's own class names the axis.
      [...chart.querySelectorAll('.recharts-xAxis-tick-labels .recharts-cartesian-axis-tick-value')].map((tick) => tick.textContent ?? '')
    expect(ticks(await drawn()).at(-1)).toBe('now')
    document.body.innerHTML = ''

    // The newest point is three hours older than the answer: the window ended then, not now.
    getOverview.mockResolvedValueOnce(overview({ generatedAt: new Date(NOW + 3 * HOUR).toISOString() }))
    renderCard()
    expect(ticks(await drawn())).not.toContain('now')
  })

  it('writes the peak’s value beside its ring, in the panel’s language', async () => {
    await i18n.changeLanguage('ru')
    await loadFeatureBundle('dashboard')
    getOverview.mockResolvedValue(overview())
    renderCard()
    const chart = await drawn()
    // The label is Recharts' own: its `label` prop draws a `.recharts-label`
    // beside the ring (in Recharts 3 in the same layer as every label).
    expect(chart.querySelector('.recharts-label')?.textContent?.replace(/\s/g, ' ')).toBe('пик 1 234')
  })

  it('names the point’s time and count in the popover, keyed by the series colour', async () => {
    getOverview.mockResolvedValue(overview())
    renderCard()
    await drawn()
    const content = recorded.tooltips.at(-1)
    if (content === undefined) throw new Error('the chart drew no tooltip')
    const at = Date.parse(ago(HOUR))
    const { container } = render(<>{content({ active: true, payload: [{ payload: { at, online: 1234 } }] })}</>)
    const card = container.querySelector('[data-analytics-tooltip]')
    expect(card?.className).toContain('bg-popover')
    expect(card?.textContent).toContain('Online')
    expect(card?.textContent).toContain('1,234')
    const key = card?.querySelector<HTMLElement>('li span[aria-hidden="true"]')
    expect(key?.style.backgroundColor).toBe('var(--primary)')
    // A bucket nothing was measured in has nothing to say.
    expect(content({ active: true, payload: [{ payload: { at, online: null } }] })).toBeNull()
  })

  it('says under the title what a point is, for the window of the answer on screen', async () => {
    getOverview.mockResolvedValueOnce(overview())
    renderCard()
    await drawn()
    expect(document.querySelector('[data-online-subtitle]')?.textContent).toBe('A reading every 5 min, the last 24 hours')
    document.body.innerHTML = ''

    window.localStorage.setItem('rezeis.dashboard.onlineCard', JSON.stringify({ range: '7d', view: 'chart' }))
    getOverview.mockResolvedValueOnce(overview({ range: '7d', bucketMinutes: 60 }))
    renderCard()
    await drawn()
    expect(screen.getByText('The highest reading of each hour, the last 7 days')).toHaveAttribute('data-online-subtitle')
  })
})
