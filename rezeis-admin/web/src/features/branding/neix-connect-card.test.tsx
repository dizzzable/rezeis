import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import api from '@/lib/api'
import { i18n, i18nReady } from '@/i18n/i18n'
import { renderWithProviders } from '@/test/test-utils'
import { NeixConnectCard } from './neix-connect-card'

const rights = vi.hoisted(() => ({ edit: true }))
vi.mock('@/features/rbac', () => ({ useHasPermission: () => rights.edit }))
const settings = { revision: 1, enabled: false, reminders: false, renewals: false,
  leadHours: 72, retentionDays: 30, intervalSeconds: 60, supportUrl: null }
const status = { configured: true, settings, project: 'demo', bound: 0, queued: 0, revoking: 0 }
beforeAll(async () => { await i18nReady; await i18n.changeLanguage('en') })
afterEach(() => { cleanup(); vi.restoreAllMocks(); rights.edit = true })

async function show() {
  vi.spyOn(api, 'get').mockResolvedValue({ data: status })
  renderWithProviders(<NeixConnectCard />)
  fireEvent.click(await screen.findByText('NEIX Connect'))
}

describe('NEIX controls', () => {
  it('disables editing without settings:edit', async () => {
    rights.edit = false
    await show()
    expect(screen.getAllByRole('switch')[0]).toBeDisabled()
    expect(screen.queryByText('Save NEIX settings')).toBeNull()
  })
  it('saves versioned controls, never credentials, validates ranges and HTTPS support links', async () => {
    const patch = vi.spyOn(api, 'patch').mockResolvedValue({ data: status })
    await show()
    const save = screen.getByText('Save NEIX settings')
    expect(save).toBeDisabled()
    fireEvent.click(screen.getAllByRole('switch')[0]!)
    const url = screen.getByRole('textbox')
    fireEvent.change(url, { target: { value: 'http://example.test' } })
    expect(save).toBeDisabled()
    fireEvent.change(url, { target: { value: 'https://support.example.test' } })
    const lead = screen.getAllByRole('spinbutton')[0]!
    fireEvent.change(lead, { target: { value: '169' } })
    expect(save).toBeDisabled()
    fireEvent.change(lead, { target: { value: '24' } })
    fireEvent.click(save)
    await waitFor(() => expect(patch).toHaveBeenCalledWith('/admin/neix-connect', {
      ...settings, enabled: true, leadHours: 24, supportUrl: 'https://support.example.test/',
    }))
  })
})
