import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { i18nReady, loadFeatureBundle } from '@/i18n/i18n'
import { api } from '@/lib/api'
import { renderWithProviders } from '@/test/test-utils'
import { TrialClaimsSection } from './trial-claims-section'

beforeAll(async () => {
  await i18nReady
  await loadFeatureBundle('userDetail')
})

/**
 * ── «ВЫДАТЬ ТРИАЛ» МОГ ОТКАЗАТЬ БЕЗ ВЫХОДА ────────────────────────────────
 *
 * The quota is decided by `TrialClaim` rows: a consumed trial and an unresolved
 * reservation (an abandoned paid checkout whose draft is alive) both count
 * against the plan's `maxClaims`. The panel showed none of them, so a full
 * counter answered "limit reached" and the operator could neither see why nor
 * clear a reservation that would never be paid.
 */
describe('TrialClaimsSection', () => {
  const reservedClaim = {
    id: 'claim-1',
    planId: 'plan-1',
    status: 'RESERVED' as const,
    source: 'PAID',
    units: 1,
    reservedAt: '2026-12-01T10:00:00.000Z',
    consumedAt: null,
    releasedAt: null,
    releaseReason: null,
    subscriptionId: null,
    transactionId: 'tx-1',
  }
  const consumedClaim = {
    id: 'claim-2',
    planId: 'plan-1',
    status: 'CONSUMED' as const,
    source: 'PAID',
    units: 1,
    reservedAt: null,
    consumedAt: '2026-11-01T10:00:00.000Z',
    releasedAt: null,
    releaseReason: null,
    subscriptionId: 'sub-1',
    transactionId: 'tx-2',
  }

  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('shows what filled the quota, with a release only where the server allows one', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({
      data: { committedUnits: 2, claims: [reservedClaim, consumedClaim] },
    })

    renderWithProviders(<TrialClaimsSection telegramId="555000111" queryKey={['user']} />)

    expect(await screen.findByText('Attempts used: 2')).toBeInTheDocument()
    expect(screen.getByText('Reserved')).toBeInTheDocument()
    expect(screen.getByText('Consumed')).toBeInTheDocument()
    expect(api.get).toHaveBeenCalledWith('/admin/users/555000111/trial-claims')
    // ONE button, not two: a consumed trial is history and the server refuses
    // to rewrite it.
    expect(screen.getAllByRole('button', { name: 'Release' })).toHaveLength(1)
  })

  it('releases a reservation through the route that keeps the trail', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'get').mockResolvedValue({
      data: { committedUnits: 1, claims: [reservedClaim] },
    })
    const post = vi.spyOn(api, 'post').mockResolvedValue({
      data: { id: 'claim-1', status: 'RELEASED', committedUnits: 0 },
    })

    renderWithProviders(<TrialClaimsSection telegramId="555000111" queryKey={['user']} />)

    await user.click(await screen.findByRole('button', { name: 'Release' }))

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/admin/users/555000111/trial-claims/claim-1/release'),
    )
  })

  it('says a refused read is a failure, not "no trials"', async () => {
    vi.spyOn(api, 'get').mockRejectedValue({ response: { status: 500 } })

    renderWithProviders(<TrialClaimsSection telegramId="555000111" queryKey={['user']} />)

    expect(await screen.findByText('Could not load the trial attempts')).toBeInTheDocument()
    expect(screen.queryByText('No trial attempts')).toBeNull()
  })
})
