/**
 * «Статистика» доп. услуг: покупки, разделённые по части тарифа из двух частей
 * (решение владельца, 29.11).
 *
 * Раздел появляется только тогда, когда хотя бы одна покупка назвала часть:
 * на установке без двухчастных тарифов это была бы строка нулей. Покупки без
 * части (одночастная подписка, устройства, продажи до появления частей) идут
 * отдельной строкой, а не приписываются первой.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'

import { api } from '@/lib/api'
import { renderWithProviders } from '@/test/test-utils'
import { AddOnsStatsTab } from './add-ons-stats-tab'

function stats(over: Record<string, unknown> = {}) {
  return {
    totals: { purchases: 4, uniqueBuyers: 3, revenueByCurrency: { RUB: '400.00' } },
    topBuyers: [],
    timeline: [],
    ...over,
  }
}

/** The row a part's token sits in: its label, the token, the count and the money. */
async function rowFor(token: string): Promise<HTMLElement> {
  const row = (await screen.findByText(token)).closest('div.flex')
  expect(row).not.toBeNull()
  return row as HTMLElement
}

beforeEach(() => {
  vi.spyOn(api, 'get').mockImplementation(async () => ({ data: stats() }))
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('«Статистика»: покупки по частям подписки', () => {
  it('splits the purchases by the part they were bought for, and counts the ones that name none apart', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({
      data: stats({
        partBreakdown: {
          PRIMARY: { purchases: 1, revenueByCurrency: { RUB: '100.00' } },
          SECONDARY: { purchases: 2, revenueByCurrency: { RUB: '200.00' } },
          UNPARTED: { purchases: 1, revenueByCurrency: { RUB: '100.00' } },
        },
      }),
    })
    renderWithProviders(<AddOnsStatsTab />)

    const second = await rowFor('SECONDARY')
    expect(within(second).getByText('2')).toBeInTheDocument()
    expect(second).toHaveTextContent('200.00 RUB')
    expect(await rowFor('PRIMARY')).toHaveTextContent('100.00 RUB')
    expect(await rowFor('UNPARTED')).toHaveTextContent('100.00 RUB')
    // The totals above are untouched: every purchase is still counted once.
    expect(screen.getByText('400.00 RUB')).toBeInTheDocument()
  })

  it('stays the ordinary tab when no purchase names a part', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({
      data: stats({ partBreakdown: { UNPARTED: { purchases: 4, revenueByCurrency: { RUB: '400.00' } } } }),
    })
    renderWithProviders(<AddOnsStatsTab />)

    expect(screen.queryByText('SECONDARY')).toBeNull()
    expect(screen.queryByText('UNPARTED')).toBeNull()
  })

  it('stays the ordinary tab against a panel that predates the split', async () => {
    renderWithProviders(<AddOnsStatsTab />)

    expect(await screen.findByText('400.00 RUB')).toBeInTheDocument()
    expect(screen.queryByText('SECONDARY')).toBeNull()
  })

  it('reads a partial breakdown without inventing a bucket', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({
      data: stats({ partBreakdown: { SECONDARY: { purchases: 1, revenueByCurrency: { RUB: '100.00' } } } }),
    })
    renderWithProviders(<AddOnsStatsTab />)

    expect(await rowFor('SECONDARY')).toHaveTextContent('100.00 RUB')
    expect(screen.queryByText('PRIMARY')).toBeNull()
  })
})
