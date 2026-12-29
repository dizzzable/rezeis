import { describe, expect, it } from 'vitest'
import { screen, within } from '@testing-library/react'
import { renderWithProviders } from '@/test/test-utils'
import { QuestOverview, QuestResults } from './quest-engagement'
import type { Quest } from './quests-api'

const sample = {
  id: 'one',
  maxCompletionsGlobal: null,
  issuedCount: 0,
  engagement: { completed: 276, claimed: 40, issued: 39 },
} as Quest

describe('Quest results', () => {
  it('separates each completed cycle, claim and successful credit', () => {
    renderWithProviders(<QuestOverview rows={[sample]} />)
    for (const [label, value] of [
      ['Completed', '276'], ['Unclaimed', '236'], ['Claimed', '40'],
      ['Awaiting credit', '1'], ['Credited', '39'], ['Credited / completed', '14.1%'],
    ]) {
      const row = screen.getByText(label).parentElement!
      expect(within(row).getByText(value)).toBeInTheDocument()
    }
  })

  it('uses the capacity counter only for remaining reservations', () => {
    renderWithProviders(<QuestResults quest={{ ...sample, maxCompletionsGlobal: 50, issuedCount: 40 }} />)
    expect(screen.getByText('39 of 276 credited')).toBeInTheDocument()
    expect(screen.getByText('Remaining 10 of 50')).toBeInTheDocument()
  })

  it('does not present unlimited capacity as zero credits on a legacy response', () => {
    const legacy = { ...sample, engagement: undefined }
    renderWithProviders(<><QuestOverview rows={[legacy]} /><QuestResults quest={legacy} /></>)
    expect(screen.queryByText('Completed')).toBeNull()
    expect(screen.getByText('—')).toBeInTheDocument()
  })
})
