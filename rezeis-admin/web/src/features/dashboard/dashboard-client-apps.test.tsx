/**
 * The client-apps ring on the dashboard.
 *
 * What is asserted is what an operator reads: which apps get a slice of their
 * own, what the folded tail adds up to, how a nameless app is labelled, and —
 * as important as any of it — that an operator without `remnawave:view` does
 * not trigger a request at all. The admin client has no global 403 handler, so
 * an unguarded query would fail on their dashboard for a card they were never
 * meant to see.
 */
import { cloneElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, vars?: Record<string, unknown>) =>
      vars ? `${key}:${JSON.stringify(vars)}` : key,
  }),
}))

// jsdom has no layout engine; give the ring the size its fixed wrapper would.
vi.mock('recharts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('recharts')>()
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: ReactNode }) =>
      isValidElement(children)
        ? cloneElement(children as ReactElement<{ width?: number; height?: number }>, {
            width: 192,
            height: 192,
          })
        : children,
  }
})

vi.mock('@/features/remnawave/remnawave-api', () => ({
  remnawaveApi: { getHwidStats: vi.fn() },
}))

import { remnawaveApi } from '@/features/remnawave/remnawave-api'
import { usePermissionStore } from '@/features/rbac/use-permission-store'
import { useAppearanceStore } from '@/lib/theme/appearance-store'
import { activeLocale } from '@/lib/utils'

import {
  CLIENT_APPS_SHOWN,
  CLIENT_APPS_TOOLTIP_STYLE,
  CLIENT_APPS_VIEW_KEY,
  DashboardClientApps,
} from './dashboard-client-apps'

const getHwidStats = vi.mocked(remnawaveApi.getHwidStats)

const STATS = { totalUniqueDevices: 0, totalHwidDevices: 0, averageHwidDevicesPerUser: 0 }

function grant(...permissions: string[]) {
  usePermissionStore.setState({ loaded: true, role: 'ADMIN', granted: new Set(permissions) })
}

function renderApps() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <DashboardClientApps />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  getHwidStats.mockReset()
  localStorage.removeItem(CLIENT_APPS_VIEW_KEY)
  useAppearanceStore.setState({ animationsEnabled: false })
})

afterEach(() => {
  usePermissionStore.getState().reset()
})

describe('DashboardClientApps', () => {
  it('gives the largest apps a slice each and folds the rest into one', async () => {
    grant('remnawave:view')
    getHwidStats.mockResolvedValue({
      byPlatform: [],
      stats: STATS,
      apps: [
        { app: 'Happ', count: 40 },
        { app: 'v2rayNG', count: 30 },
        { app: 'Streisand', count: 20 },
        { app: 'Hiddify', count: 10 },
        { app: 'Incy', count: 8 },
        { app: 'FoXray', count: 3 },
        { app: 'Karing', count: 2 },
      ],
    })

    renderApps()

    for (const app of ['Happ', 'v2rayNG', 'Streisand', 'Hiddify', 'Incy']) {
      expect(await screen.findByText(app)).toBeInTheDocument()
    }
    // Exactly the first CLIENT_APPS_SHOWN are named; the sixth and seventh are
    // folded, and their counts add up in the shared slice.
    expect(CLIENT_APPS_SHOWN).toBe(5)
    expect(screen.queryByText('FoXray')).not.toBeInTheDocument()
    expect(screen.queryByText('Karing')).not.toBeInTheDocument()
    const other = screen.getByText('dashboardPage.clientAppsChart.other').closest('li')
    expect(other).toHaveTextContent('5')
  })

  it('counts the folded apps into the total as well', async () => {
    grant('remnawave:view')
    getHwidStats.mockResolvedValue({
      byPlatform: [],
      stats: STATS,
      apps: [
        { app: 'A', count: 1 },
        { app: 'B', count: 1 },
        { app: 'C', count: 1 },
        { app: 'D', count: 1 },
        { app: 'E', count: 1 },
        { app: 'F', count: 1 },
      ],
    })

    renderApps()

    expect(
      await screen.findByText('dashboardPage.clientAppsChart.description:{"total":6}'),
    ).toBeInTheDocument()
  })

  it('labels a device whose app Remnawave could not name, instead of drawing a blank', async () => {
    grant('remnawave:view')
    getHwidStats.mockResolvedValue({ byPlatform: [], stats: STATS, apps: [{ app: '', count: 3 }] })

    renderApps()

    expect(await screen.findByText('dashboardPage.clientAppsChart.unknown')).toBeInTheDocument()
  })

  it('prints a long app name whole in the legend, wrapping it instead of cutting it short', async () => {
    // This ring shares its legend with the subscription ring beside it, which
    // stopped truncating its labels. An app name is whatever Remnawave
    // reports, and a package id is one unbroken word far wider than the
    // column: it has to wrap, even mid-word, and stay inside the card.
    grant('remnawave:view')
    const longName = 'com.github.metacubex.clash.meta.android'
    getHwidStats.mockResolvedValue({
      byPlatform: [],
      stats: STATS,
      apps: [
        { app: longName, count: 1234 },
        { app: 'Happ', count: 12 },
      ],
    })

    renderApps()

    const label = await screen.findByText(longName)
    expect(label.textContent).toBe(longName)
    const clipping = /(^|\s)(truncate|text-ellipsis|text-clip|whitespace-nowrap|overflow-hidden|overflow-x-hidden|line-clamp-\d+)(\s|$)/
    for (let box: HTMLElement | null = label; box !== null && box.tagName !== 'SECTION'; box = box.parentElement) {
      expect(box.className, `the name is clipped by <${box.tagName.toLowerCase()} class="${box.className}">`).not.toMatch(clipping)
    }
    expect(label).toHaveClass('min-w-0', 'break-words')
    expect(label.closest('li')).toHaveTextContent('1234')
  })

  it('does not ask the panel at all without remnawave:view', async () => {
    grant('dashboard:view')

    const { container } = renderApps()

    expect(container).toBeEmptyDOMElement()
    // Give a would-be query a chance to fire before asserting it did not.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(getHwidStats).not.toHaveBeenCalled()
  })

  it('says the statistics are unavailable rather than drawing an empty ring', async () => {
    grant('remnawave:view')
    getHwidStats.mockResolvedValue(null)

    renderApps()

    expect(await screen.findByText('dashboardPage.clientAppsChart.unavailable')).toBeInTheDocument()
  })

  it('says so when no device has reported an HWID yet', async () => {
    grant('remnawave:view')
    getHwidStats.mockResolvedValue({ byPlatform: [], stats: STATS, apps: [] })

    renderApps()

    expect(await screen.findByText('dashboardPage.clientAppsChart.empty')).toBeInTheDocument()
  })
  it('gives the tooltip a background the browser can actually paint', () => {
    // `hsl(var(--background))` is what the charts beside this one pass, and
    // it is invalid at computed-value time here: every theme variable in this
    // project holds a whole `oklch(...)` value, by the rule stated in
    // `index.css`. Measured in a browser, the box comes out `rgba(0, 0, 0, 0)`
    // — the counts land on the ring with nothing behind them.
    for (const value of Object.values(CLIENT_APPS_TOOLTIP_STYLE)) {
      expect(value).not.toMatch(/hsl\(\s*var\(--/)
    }
    expect(CLIENT_APPS_TOOLTIP_STYLE.backgroundColor).toBe('var(--background)')
  })

  const TOGGLE = 'dashboardPage.clientAppsChart.toggle.label'
  const RANKED = [
    { app: 'Happ', count: 41 },
    { app: 'Hiddify', count: 24 },
    { app: 'v2rayTun', count: 12 },
    { app: 'Streisand', count: 6 },
    { app: 'Incy', count: 2 },
    { app: 'FoXray', count: 1 },
  ]
  const rows = () => [...document.querySelectorAll('[data-client-app-row]')]

  it('opens as the ring, with the table one press away', async () => {
    grant('remnawave:view')
    getHwidStats.mockResolvedValue({ byPlatform: [], stats: STATS, apps: RANKED })

    renderApps()

    expect(await screen.findByRole('button', { name: TOGGLE })).toHaveAttribute('aria-pressed', 'false')
    expect(document.querySelector('[data-client-apps-view="ring"]')).not.toBeNull()
    expect(rows()).toHaveLength(0)
  })

  it('turns the ring into the ranking of the new charts, and back', async () => {
    const user = userEvent.setup()
    grant('remnawave:view')
    getHwidStats.mockResolvedValue({ byPlatform: [], stats: STATS, apps: RANKED })

    renderApps()
    await user.click(await screen.findByRole('button', { name: TOGGLE }))

    expect(screen.getByRole('button', { name: TOGGLE })).toHaveAttribute('aria-pressed', 'true')
    expect(document.querySelector('[data-client-apps-view="table"]')).not.toBeNull()
    expect(rows().map((row) => row.getAttribute('data-client-app-row'))).toEqual([
      'Happ', 'Hiddify', 'v2rayTun', 'Streisand', 'Incy', '__other__',
    ])
    const share = (value: number) => new Intl.NumberFormat(activeLocale(), { style: 'percent', maximumFractionDigits: 0 }).format(value)
    expect(rows()[0]).toHaveTextContent('Happ')
    expect(rows()[0]).toHaveTextContent('41')
    expect(rows()[0]).toHaveTextContent(share(41 / 86))
    expect(rows()[5]).toHaveTextContent('dashboardPage.clientAppsChart.other')
    const bars = rows().map((row) => (row.querySelector('[style]') as HTMLElement).style.width)
    expect(bars[0]).toBe('100%')
    expect(Number.parseFloat(bars[1] ?? '')).toBeCloseTo((24 / 41) * 100, 5)

    await user.click(screen.getByRole('button', { name: TOGGLE }))

    expect(screen.getByRole('button', { name: TOGGLE })).toHaveAttribute('aria-pressed', 'false')
    expect(document.querySelector('[data-client-apps-view="ring"]')).not.toBeNull()
    expect(rows()).toHaveLength(0)
  })

  it('remembers the table for the next visit in this browser', async () => {
    const user = userEvent.setup()
    grant('remnawave:view')
    getHwidStats.mockResolvedValue({ byPlatform: [], stats: STATS, apps: RANKED })

    const first = renderApps()
    await user.click(await screen.findByRole('button', { name: TOGGLE }))
    expect(localStorage.getItem(CLIENT_APPS_VIEW_KEY)).toBe('table')
    first.unmount()

    renderApps()

    expect(await screen.findByRole('button', { name: TOGGLE })).toHaveAttribute('aria-pressed', 'true')
    expect(rows()).toHaveLength(6)
  })

  it('offers no switch while there is nothing to switch between', async () => {
    grant('remnawave:view')
    getHwidStats.mockResolvedValue({ byPlatform: [], stats: STATS, apps: [] })

    renderApps()

    expect(await screen.findByText('dashboardPage.clientAppsChart.empty')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: TOGGLE })).not.toBeInTheDocument()
  })

  it('never prints 0 % beside an app that has devices', async () => {
    const user = userEvent.setup()
    grant('remnawave:view')
    getHwidStats.mockResolvedValue({
      byPlatform: [],
      stats: STATS,
      apps: [{ app: 'Happ', count: 999 }, { app: 'Karing', count: 1 }],
    })

    renderApps()
    await user.click(await screen.findByRole('button', { name: TOGGLE }))

    const percent = new Intl.NumberFormat(activeLocale(), { style: 'percent', maximumFractionDigits: 0 })
    expect(rows()[1]).toHaveTextContent(`<${percent.format(0.01)}`)
    expect(rows()[1]).not.toHaveTextContent(percent.format(0))
  })
})
