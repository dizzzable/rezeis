/**
 * WHAT A REFUSED PLAN WRITE SAYS TO THE OPERATOR.
 *
 * Every mutation on this page used to report failures through
 * `getErrorMessage`, which prints the server's own sentence. For a plan write
 * that sentence is an English diagnostic naming a raw cuid — an operator
 * running the panel in Russian was shown, verbatim:
 *
 *     Replacement and upgrade plans must be active non-trial public plans:
 *     cmsxo98e8006r01jgn33gtpbe
 *
 * The backend now sends a stable `code` beside it. The rule these pin has
 * three outcomes and the middle one is the one a rewrite loses:
 *
 *   • a code this build knows       → the translated sentence;
 *   • a code this build does NOT    → the server's own `message`, in English;
 *   • neither (a dead host)         → the per-mutation fallback.
 *
 * The middle case is not a nicety. A rolling deploy WILL put a newer backend
 * behind this panel, and folding an unknown code into the generic fallback
 * throws away the only line that says which of seventeen refusals happened.
 */
import { cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'
import { renderWithProviders } from '@/test/test-utils'
import PlansPage from './plans-page'
import { PLAN_SAVE_TIMEOUT_MS, type Plan } from './plans-api'

vi.mock('@/lib/api', () => ({
  api: {
    get: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}))

vi.mock('sonner', () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}))

describe('PlansPage plan-write refusals', () => {
  beforeEach(() => {
    vi.mocked(api.get).mockImplementation((async (path: string) => {
      if (path === '/admin/plans') return { data: [listedPlan()] }
      return { data: [] }
    }) as never)
  })

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('renders a recognised refusal in the operator language, not the server sentence', async () => {
    const user = userEvent.setup()
    vi.mocked(api.post).mockRejectedValue({
      response: {
        data: {
          code: 'PLAN_NAME_TAKEN',
          message: 'Plan name already in use: cmsxo98e8006r01jgn33gtpbe',
        },
      },
    })

    renderWithProviders(<PlansPage />)

    await user.click(await screen.findByRole('button', { name: 'Create plan' }))
    const dialog = await screen.findByRole('dialog', { name: 'Create plan' })
    await user.type(within(dialog).getByPlaceholderText('Premium 50GB'), 'Premium')
    await user.click(within(dialog).getByRole('button', { name: 'Create plan' }))

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        'A plan with this name already exists. Give this one a different name and save again.',
      )
    })
    // The server's own English, carrying a cuid, is exactly what this replaces.
    expect(toast.error).not.toHaveBeenCalledWith(
      'Plan name already in use: cmsxo98e8006r01jgn33gtpbe',
    )
  })

  it('falls back to the server sentence for a code this build does not know', async () => {
    const user = userEvent.setup()
    // A refusal added to the backend after this panel was built — the rolling
    // deploy case. English prose the operator has to puzzle over still beats a
    // generic sentence that names nothing.
    vi.mocked(api.post).mockRejectedValue({
      response: {
        data: {
          code: 'PLAN_ARCHIVE_WINDOW_CLOSED',
          message: 'Plans cannot be archived during a billing run',
        },
      },
    })

    renderWithProviders(<PlansPage />)

    await user.click(await screen.findByRole('button', { name: 'Archive plan' }))

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('Plans cannot be archived during a billing run')
    })
    // Which mutation's `onError` this went through, stated rather than assumed.
    expect(api.post).toHaveBeenCalledWith('/admin/plans/plan-1/archive', undefined, { timeout: PLAN_SAVE_TIMEOUT_MS })
    expect(toast.error).not.toHaveBeenCalledWith('Failed to archive plan')
  })

  it('falls back to the per-mutation copy when there is no response at all', async () => {
    const user = userEvent.setup()
    // Axios shape for a refused connection: a `message`, no `response`. That
    // `message` is axios' own untranslated string, which is why it must not be
    // what reaches the operator.
    vi.mocked(api.post).mockRejectedValue(Object.assign(new Error('Network Error'), {}))

    renderWithProviders(<PlansPage />)

    await user.click(await screen.findByRole('button', { name: 'Archive plan' }))

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('Failed to archive plan')
    })
    expect(api.post).toHaveBeenCalledWith('/admin/plans/plan-1/archive', undefined, { timeout: PLAN_SAVE_TIMEOUT_MS })
    expect(toast.error).not.toHaveBeenCalledWith('Network Error')
  })
})

// The four requests that run the plan save wait the server's 120 s, not the
// client-wide 30 (review R5-03): at 30 s the page said the save had failed
// while it went on and committed. Pinned where each is sent — the editor, the
// card's switch, its archive and unarchive buttons.
describe('PlansPage: the plan save waits as long as the server does', () => {
  const WAIT = { timeout: PLAN_SAVE_TIMEOUT_MS }

  function listing(plan: Plan): void {
    vi.mocked(api.get).mockImplementation((async (path: string) => {
      if (path === '/admin/plans') return { data: [plan] }
      return { data: [] }
    }) as never)
  }

  beforeEach(() => {
    vi.mocked(api.patch).mockResolvedValue({ data: { ...savablePlan(), squadPropagation: null } } as never)
    vi.mocked(api.post).mockResolvedValue({ data: {} } as never)
  })

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('«Обновить тариф» in the editor', async () => {
    const user = userEvent.setup()
    listing(savablePlan())
    renderWithProviders(<PlansPage />)

    await user.click(await screen.findByRole('button', { name: 'Edit plan' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Update plan' }))

    await waitFor(() => {
      expect(api.patch).toHaveBeenCalledWith('/admin/plans/plan-1', expect.objectContaining({ name: 'Premium' }), WAIT)
    })
  })

  it('the card’s active switch', async () => {
    const user = userEvent.setup()
    listing(listedPlan())
    renderWithProviders(<PlansPage />)

    await user.click(await screen.findByRole('switch', { name: 'Toggle plan active state' }))

    await waitFor(() => {
      expect(api.patch).toHaveBeenCalledWith('/admin/plans/plan-1', { isActive: false }, WAIT)
    })
  })

  it('archive, and unarchive', async () => {
    const user = userEvent.setup()
    listing(listedPlan())
    renderWithProviders(<PlansPage />)
    await user.click(await screen.findByRole('button', { name: 'Archive plan' }))
    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith('/admin/plans/plan-1/archive', undefined, WAIT)
    })
    cleanup()

    listing({ ...listedPlan(), isActive: false, isArchived: true })
    renderWithProviders(<PlansPage />)
    await user.click(await screen.findByRole('button', { name: 'Unarchive plan' }))
    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith('/admin/plans/plan-1/unarchive', undefined, WAIT)
    })
  })
})

// A plan save moves its subscribers' SECOND PART too (owner, 29.11). A save
// that moved only the part is not called a squad change, and the subscriptions
// that kept a part of their own are named — they get the plan's at renewal.
describe('PlansPage: a save that moved the second part says so', () => {
  beforeEach(() => {
    vi.mocked(api.get).mockImplementation((async (path: string) => {
      if (path === '/admin/plans') return { data: [savablePlan()] }
      if (path.endsWith('/squad-propagation')) {
        return {
          data: {
            planId: 'plan-1',
            propagationId: 'prop-1',
            queuedAt: null,
            total: 0,
            pending: 0,
            running: 0,
            failed: 0,
            completed: 0,
            isComplete: true,
          },
        }
      }
      return { data: [] }
    }) as never)
  })

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('names the second part\'s pushes as its own and warns about the subscriptions that kept theirs', async () => {
    vi.mocked(api.patch).mockResolvedValue({
      data: {
        ...savablePlan(),
        squadPropagation: {
          propagationId: 'prop-1',
          subscriptionsUpdated: 0,
          subscriptionsSkippedDiverged: 0,
          secondPartUpdated: 3,
          secondPartSkippedDiverged: 2,
          syncJobsCreated: 3,
        },
      },
    } as never)
    const user = userEvent.setup()
    renderWithProviders(<PlansPage />)

    await user.click(await screen.findByRole('button', { name: 'Edit plan' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Update plan' }))

    await waitFor(() => {
      expect(toast.info).toHaveBeenCalledWith('Second part change queued for 3 existing subscriptions')
    })
    expect(toast.warning).toHaveBeenCalledWith(
      expect.stringContaining('2 subscriptions kept their own second part'),
      { duration: 12_000 },
    )
  })
})

/** A plan the editor can save as it is: one duration with a price. */
function savablePlan(): Plan {
  return {
    ...listedPlan(),
    durations: [{ id: 'duration-1', days: 30, isActive: true, prices: [{ id: 'price-1', currency: 'RUB', price: '299' }] }],
  }
}

function listedPlan(): Plan {
  return {
    id: 'plan-1',
    name: 'Premium',
    description: null,
    tag: null,
    icon: null,
    type: 'TRAFFIC',
    availability: 'ALL',
    trafficLimit: 50,
    deviceLimit: 1,
    trafficLimitStrategy: 'MONTH',
    isActive: true,
    isArchived: false,
    orderIndex: 1,
    internalSquads: [],
    externalSquad: null,
    durations: [],
    replacementPlanIds: [],
    upgradeToPlanIds: [],
    cashbackMode: 'INHERIT',
    cashbackPercent: null,
  }
}

// The card says when a plan departs from the global cashback rule — and ONLY
// then. INHERIT is the default every plan carried before the columns existed,
// and a badge on every card would make the one that matters invisible. The
// percent is printed because "own percent" without the number sends the
// operator into the editor to find out what it is.
describe('PlansPage cashback badge', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('marks the plans with their own rule and leaves the inherited one alone', async () => {
    vi.mocked(api.get).mockImplementation((async (path: string) => {
      if (path === '/admin/plans') {
        return {
          data: [
            {
              ...listedPlan(),
              id: 'plan-percent',
              name: 'Own rule',
              cashbackMode: 'PERCENT',
              cashbackPercent: 15,
            },
            { ...listedPlan(), id: 'plan-none', name: 'Excluded', cashbackMode: 'NONE' },
            { ...listedPlan(), id: 'plan-fixed', name: 'Per duration', cashbackMode: 'FIXED' },
            listedPlan(),
          ],
        }
      }
      return { data: [] }
    }) as never)

    renderWithProviders(<PlansPage />)

    expect(await screen.findByText('cashback 15%')).toBeInTheDocument()
    expect(screen.getByText('no cashback')).toBeInTheDocument()
    expect(screen.getByText('fixed cashback')).toBeInTheDocument()
    // Four cards, three badges: the inherited plan gets none.
    expect(screen.getAllByText(/cashback/)).toHaveLength(3)
  })
})
