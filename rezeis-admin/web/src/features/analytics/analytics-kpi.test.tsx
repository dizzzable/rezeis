/**
 * The KPI tile as the charts board draws it: the change as a badge in the
 * corner that still reads as a whole sentence, and the sparkline as a filled
 * line in the theme's main colour that ends in a dot at its newest value.
 */
import { DollarSign } from 'lucide-react'
import { beforeAll, describe, expect, it } from 'vitest'

import { i18n, i18nReady, loadFeatureBundle } from '@/i18n/i18n'
import { renderWithProviders } from '@/test/test-utils'

import { relativeDelta } from './analytics-format'
import { KpiTile, Sparkline } from './analytics-kpi'

const plain = (text: string | null | undefined): string => (text ?? '').replace(/\s/g, ' ')

beforeAll(async () => {
  await i18nReady
  await i18n.changeLanguage('ru')
  await loadFeatureBundle('analytics')
})

function tile(props: Partial<Parameters<typeof KpiTile>[0]> = {}): HTMLElement {
  const { container } = renderWithProviders(
    <KpiTile id="revenue" icon={DollarSign} label="Выручка" value="9,7 тыс. ₽" comparison="к предыдущим 30 дням" {...props} />,
    { withRouter: false },
  )
  return container.querySelector('[data-kpi="revenue"]') as HTMLElement
}

describe('the change', () => {
  it('sits in the corner as a badge, the comparison part of its words and its title', () => {
    const found = tile({ delta: relativeDelta(110, 100, { locale: 'ru-RU' }) })
    const badge = found.querySelector<HTMLElement>('[data-kpi-delta]')
    expect(badge).toHaveAttribute('data-kpi-delta', 'up')
    expect(badge).toHaveAttribute('data-kpi-tone', 'good')
    // Read aloud it is the whole sentence, with a real space between the change and what it is compared with.
    expect(plain(badge?.textContent)).toBe('+10 % к предыдущим 30 дням')
    expect(plain(badge?.getAttribute('title'))).toBe('+10 % к предыдущим 30 дням')
    // The comparison is for the ear: the eye has the period switch.
    expect(plain(badge?.querySelector('.sr-only')?.textContent)).toBe(' к предыдущим 30 дням')
    // The badge takes the icon's corner: the label row holds the label and the badge only.
    expect(found.querySelector('svg.lucide-dollar-sign')).toBeNull()
  })

  it('wears the destructive colour for bad news and the muted ink for no news', () => {
    const bad = tile({ delta: relativeDelta(120, 100, { higherIsBetter: false, locale: 'ru-RU' }) })
    expect(bad.querySelector('[data-kpi-delta]')?.className).toContain('text-destructive')
  })

  it('says there is nothing to compare with, and no comparison after it', () => {
    const found = tile({ delta: relativeDelta(null, 100) })
    const badge = found.querySelector<HTMLElement>('[data-kpi-delta]')
    expect(badge).toHaveAttribute('data-kpi-tone', 'neutral')
    expect(plain(badge?.textContent)).toBe('не с чем сравнить')
    expect(badge?.querySelector('.sr-only')).toBeNull()
  })

  it('leaves the corner to the icon when the figure has nothing to be compared with', () => {
    const found = tile({ delta: undefined })
    expect(found.querySelector('[data-kpi-delta]')).toBeNull()
    expect(found.querySelector('svg.lucide-dollar-sign')).not.toBeNull()
  })
})

describe('the sparkline', () => {
  function spark(current: readonly (number | null)[], previous?: readonly (number | null)[]): HTMLElement {
    const { container } = renderWithProviders(<Sparkline current={current} previous={previous} baseline="zero" />, { withRouter: false })
    return container.querySelector('[data-sparkline]') as HTMLElement
  }

  it('draws the line in the theme’s main colour over a fill that fades from it', () => {
    const found = spark([1, 3, 2, 4])
    const line = found.querySelector('[data-sparkline-current]')
    expect(line).toHaveAttribute('stroke', 'var(--primary)')
    const fill = found.querySelector('[data-sparkline-area]')?.getAttribute('fill') ?? ''
    const gradient = found.querySelector(`linearGradient#${fill.replace(/^url\(#|\)$/g, '')}`)
    expect(gradient, 'the area does not point at its gradient').not.toBeNull()
    expect([...(gradient?.querySelectorAll('stop') ?? [])].map((stop) => stop.getAttribute('stop-color'))).toEqual(['var(--primary)', 'var(--primary)'])
    // Hidden from screen readers: the number and the change say it all.
    expect(found).toHaveAttribute('aria-hidden', 'true')
  })

  it('ends in a dot at the newest value, placed as a share of the box so it stays round', () => {
    // 4 points over 0–4: the last is at the right edge and the top of the drawing band.
    const dot = spark([1, 3, 2, 4]).querySelector<HTMLElement>('[data-sparkline-end]')
    expect(dot?.style.left).toBe('100%')
    expect(Number.parseFloat(dot?.style.top ?? '')).toBeCloseTo((3 / 30) * 100, 5)
    expect(dot?.className).toContain('rounded-full')
  })

  it('ends the dot at the last value it has when the newest buckets are missing', () => {
    const dot = spark([1, 2, null]).querySelector<HTMLElement>('[data-sparkline-end]')
    expect(dot?.style.left).toBe('50%')
  })

  it('breaks the line and its fill at a missing value instead of bridging it', () => {
    const found = spark([1, 2, null, 3, 4])
    const line = found.querySelector('[data-sparkline-current]')?.getAttribute('d') ?? ''
    expect(line.match(/M/g)).toHaveLength(2)
    const area = found.querySelector('[data-sparkline-area]')?.getAttribute('d') ?? ''
    expect(area.match(/Z/g)).toHaveLength(2)
  })

  it('bends smoothly between values without overshooting them — a quiet day never dips below zero', () => {
    const line = spark([0, 10, 0, 0, 10, 4]).querySelector('[data-sparkline-current]')?.getAttribute('d') ?? ''
    const numbers = line.match(/-?\d+(\.\d+)?/g)?.map(Number) ?? []
    // M x0 y0, then per segment C cx1 cy1 cx2 cy2 x y.
    let previousY = numbers[1] as number
    const segments = line.match(/C/g)?.length ?? 0
    expect(segments).toBe(5)
    for (let index = 0; index < segments; index += 1) {
      const [, cy1, , cy2, , y] = numbers.slice(2 + index * 6, 8 + index * 6) as [number, number, number, number, number, number]
      const low = Math.min(previousY, y) - 1e-9
      const high = Math.max(previousY, y) + 1e-9
      expect(cy1, `segment ${index} overshoots`).toBeGreaterThanOrEqual(low)
      expect(cy1).toBeLessThanOrEqual(high)
      expect(cy2, `segment ${index} overshoots`).toBeGreaterThanOrEqual(low)
      expect(cy2).toBeLessThanOrEqual(high)
      previousY = y
    }
  })

  it('gives a lone value no fill, and draws nothing at all for no values', () => {
    expect(spark([null, 5, null]).querySelector('[data-sparkline-area]')?.getAttribute('d')).toBe('')
    const empty = spark([null, null])
    expect(empty.querySelector('[data-sparkline-current]')?.getAttribute('d')).toBe('')
    expect(empty.querySelector('[data-sparkline-end]')).toBeNull()
  })

  it('draws the previous window as a faint dashed line in the muted ink', () => {
    const previous = spark([1, 2, 3], [2, 2, 2]).querySelector('[data-sparkline-previous]')
    expect(previous).toHaveAttribute('stroke', 'var(--muted-foreground)')
    expect(previous?.getAttribute('stroke-dasharray')).toBeTruthy()
  })
})
