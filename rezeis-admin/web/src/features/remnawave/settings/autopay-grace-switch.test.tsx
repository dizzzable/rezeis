/**
 * «Отсрочка отключения при автоплатеже» — the switch beside the Remnawave
 * expired-profile cleanup (`autopay-grace.util.ts`). It is ON unless an
 * operator turns it off, and it saves together with the rest of the policy, so
 * a panel that is switched off never pushes a grace date into a profile.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { api } from '@/lib/api'
import { i18nReady, loadFeatureBundle } from '@/i18n/i18n'
import { renderWithProviders } from '@/test/test-utils'
import { SettingsTab } from './settings-tab'

vi.mock('sonner', () => ({
  toast: { info: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}))

const LABEL = 'Grace before switching off on autopay'
const POLICY = { deleteEnabled: true, graceDays: 3, autopayGrace: true, autopayGraceMinutes: 120 }

let patchBody: Record<string, unknown> | null = null

function servePolicy(policy: typeof POLICY = POLICY) {
  patchBody = null
  vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
    if (path === '/admin/settings') return { data: { userNotifications: {} } }
    if (path === '/admin/settings/remnawave-cleanup') return { data: policy }
    throw new Error(`not served here: ${path}`)
  })
  vi.spyOn(api, 'patch').mockImplementation(async (_path: string, body: unknown) => {
    patchBody = body as Record<string, unknown>
    return { data: { ...policy, ...(body as Record<string, unknown>) } }
  })
}

beforeAll(async () => {
  await i18nReady
  await loadFeatureBundle('remnawave')
})

afterEach(() => {
  vi.restoreAllMocks()
  patchBody = null
})

describe('«Отсрочка отключения при автоплатеже»', () => {
  it('is on until an operator turns it off, and saves the policy with it', async () => {
    const user = userEvent.setup()
    servePolicy()
    renderWithProviders(<SettingsTab />)

    const toggle = await screen.findByRole('switch', { name: LABEL })
    expect(toggle).toBeChecked()
    expect(screen.getByText(/120 min after the paid end/)).toBeInTheDocument()

    await user.click(toggle)
    expect(toggle).not.toBeChecked()

    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(patchBody).not.toBeNull())
    expect(patchBody).toEqual({ deleteEnabled: true, graceDays: 3, autopayGrace: false })
  })

  it('shows the switch off when the operator has switched it off', async () => {
    servePolicy({ ...POLICY, autopayGrace: false })
    renderWithProviders(<SettingsTab />)

    expect(await screen.findByRole('switch', { name: LABEL })).not.toBeChecked()
  })
})
