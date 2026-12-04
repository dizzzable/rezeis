/**
 * «ДВА ПРОФИЛЯ REMNAWAVE В ОДНОЙ ПОДПИСКЕ» ON THE SUBSCRIPTION CARD.
 *
 * A subscription of a plan of two parts is two Remnawave profiles. The card used
 * to name only the first; the second appeared as a bare number inside the quick
 * edits, and an operator checking the customer in Remnawave always landed on the
 * first profile while the bot served both (the owner, 04.12.2026).
 *
 * These tests assert the RENDERED TEXT and the CONTROLS, not props: the defect
 * was entirely one of reading — which profile is which — and a prop-level
 * assertion would have passed on the broken version.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { i18n, loadFeatureBundle } from '@/i18n/i18n'
import { api } from '@/lib/api'
import { renderWithProviders } from '@/test/test-utils'
import { usePermissionStore } from '@/features/rbac'

vi.mock('@/features/plans/plans-api', () => ({ usePlans: () => ({ data: [] }) }))
vi.mock('sonner', () => ({ toast: { info: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn() } }))

import UserDetailPanel from './user-detail-panel'

const FIRST_CONFIG_URL = 'https://sub.example/first-link'
const SECOND_CONFIG_URL = 'https://sub.example/second-link'

/** The first/profile fields the card already read, unchanged. */
const ONE_PART = {
  id: 'sub-1',
  status: 'ACTIVE',
  isTrial: false,
  trafficLimit: 100,
  deviceLimit: 3,
  expireAt: '2099-01-01T00:00:00.000Z',
  remnawaveId: '42',
  remnawaveProfileName: 'rz_alice_sub',
  remnawaveProfileDescription: 'reiwa_id: user-1',
  remnawaveSyncState: 'SYNCED',
  remnawaveSyncJob: null,
  configUrl: FIRST_CONFIG_URL,
  plan: { id: 'plan-1', name: 'Base', type: 'BOTH' },
}

const SECOND_PART_INFO = {
  primaryLabel: 'Обычные',
  serverLabel: 'Обход',
  internalSquads: ['squad-bypass'],
  issuedTrafficLimit: 50,
  trafficLimit: 70,
  remnawaveId: '77',
  trafficAddOns: null,
  profileName: 'rz_alice_sub-part2',
  profileDescription: 'вторая часть: Обход',
  configUrl: SECOND_CONFIG_URL,
}

function buildUser(subscription: Record<string, unknown>) {
  return {
    id: 'user-1',
    telegramId: '12345',
    username: 'alice',
    name: 'Alice',
    email: 'alice@example.com',
    language: 'ru',
    role: 'USER',
    isBlocked: false,
    isPartner: false,
    points: 0,
    personalDiscount: 0,
    purchaseDiscount: 0,
    maxSubscriptions: 1,
    createdAt: '2026-06-04T10:00:00.000Z',
    updatedAt: '2026-06-04T10:00:00.000Z',
    subscriptions: [subscription],
    displayTimeZone: null,
    transactions: [],
    referralsGiven: [],
    partner: null,
    webAccount: null,
  }
}

async function openSubscriptions(subscription: Record<string, unknown>) {
  const user = userEvent.setup()
  vi.spyOn(api, 'get').mockResolvedValue({ data: buildUser(subscription) })
  renderWithProviders(<UserDetailPanel telegramId="12345" />)
  await user.click(await screen.findByRole('tab', { name: /^(Подписки|Subscriptions)/ }))
  return user
}

/** The clipboard as the browser answers it — defined AFTER `userEvent.setup()`. */
function mockClipboard(answer: 'accepts' | 'refuses') {
  const writeText = vi.fn(async () => {
    if (answer === 'refuses') throw new Error('clipboard is not allowed here')
  })
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  return writeText
}

describe('the subscription card of two Remnawave profiles', () => {
  beforeAll(async () => {
    await loadFeatureBundle('userDetail')
    const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>
    proto['hasPointerCapture'] ??= () => false
    proto['setPointerCapture'] ??= () => {}
    proto['releasePointerCapture'] ??= () => {}
    proto['scrollIntoView'] ??= () => {}
  })

  beforeEach(async () => {
    vi.restoreAllMocks()
    usePermissionStore.setState({ loaded: true, role: 'DEV' })
    await i18n.changeLanguage('ru')
    await loadFeatureBundle('userDetail')
    await waitFor(() => expect(i18n.hasResourceBundle('ru', 'translation')).toBe(true))
  })

  afterEach(async () => {
    cleanup()
    if (i18n.language !== 'en') await i18n.changeLanguage('en')
  })

  it('marks both profiles: which part it is, its live name and its presence', async () => {
    await openSubscriptions({ ...ONE_PART, secondPartInfo: SECOND_PART_INFO })

    const block = await screen.findByTestId('two-profiles')
    // One block that says this is two profiles in one subscription…
    expect(within(block).getByText('Два профиля Remnawave в одной подписке')).toBeInTheDocument()
    // …and two rows that say WHICH one is which.
    expect(within(block).getByText('Профиль 1 · Обычные')).toBeInTheDocument()
    expect(within(block).getByText('Профиль 2 · Обход')).toBeInTheDocument()
    expect(within(block).getByText('rz_alice_sub')).toBeInTheDocument()
    expect(within(block).getByText('rz_alice_sub-part2')).toBeInTheDocument()
    // Both answered by the panel, so both say «Привязан».
    expect(within(block).getAllByText('Привязан')).toHaveLength(2)
    // The single «Профиль Remnawave» row of a one-part subscription is gone:
    // the bare label would have named neither of the two.
    expect(screen.queryByText('Профиль Remnawave')).toBeNull()
  })

  it('copies each link from its own profile: the second button writes `secondConfigUrl`', async () => {
    const user = await openSubscriptions({ ...ONE_PART, secondPartInfo: SECOND_PART_INFO })
    const writeText = mockClipboard('accepts')

    const firstLink = await screen.findByRole('button', { name: 'Скопировать ссылку первого профиля' })
    const secondLink = screen.getByRole('button', { name: 'Скопировать ссылку второго профиля' })

    await user.click(secondLink)
    expect(writeText).toHaveBeenCalledWith(SECOND_CONFIG_URL)

    writeText.mockClear()
    await user.click(firstLink)
    expect(writeText).toHaveBeenCalledWith(FIRST_CONFIG_URL)

    // …and the identities are copyable too, each from its own row.
    writeText.mockClear()
    await user.click(
      screen.getByRole('button', { name: 'Скопировать идентификатор второго профиля Remnawave' }),
    )
    expect(writeText).toHaveBeenCalledWith('77')
  })

  it('says the second link belongs to a profile the sync has not created yet, without inventing one', async () => {
    await openSubscriptions({
      ...ONE_PART,
      secondPartInfo: {
        ...SECOND_PART_INFO,
        remnawaveId: null,
        profileName: null,
        profileDescription: null,
        configUrl: null,
      },
    })

    const block = await screen.findByTestId('two-profiles')
    const secondRow = within(block).getByTestId('second-profile-row')
    // No id, no link, nothing invented: the row says the profile is not there.
    expect(within(secondRow).getByText('Не привязан')).toBeInTheDocument()
    expect(within(secondRow).queryByRole('button')).toBeNull()
    // The FIRST profile is untouched and still has its link.
    expect(
      within(block).getByRole('button', { name: 'Скопировать ссылку первого профиля' }),
    ).toBeInTheDocument()
  })

  it('leaves a subscription of one part exactly as it was', async () => {
    const user = await openSubscriptions(ONE_PART)

    await screen.findByText('Профиль Remnawave')
    expect(screen.queryByTestId('two-profiles')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Скопировать ссылку первого профиля' })).toBeNull()

    // The card's single link button still lives in the quick edits, as before.
    await user.click(screen.getByRole('button', { name: 'Быстрые действия' }))
    expect(await screen.findByRole('button', { name: 'Скопировать ссылку' })).toBeInTheDocument()
  })
})
