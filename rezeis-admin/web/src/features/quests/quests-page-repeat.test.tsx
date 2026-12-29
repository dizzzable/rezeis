import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { renderWithProviders } from '@/test/test-utils'
import { api } from '@/lib/api'

import QuestsPage from './quests-page'

/**
 * «Повторяемость» in the quest form. The engine reads `repeat` and
 * `cooldownHours` (a repeatable quest opens a new cycle after the pause), the
 * API and the form schema carry them — and the form itself had no control for
 * either, so an operator could not make a quest repeatable.
 */

vi.mock('@/lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))

beforeEach(() => {
  vi.mocked(api.get).mockReset()
  vi.mocked(api.get).mockResolvedValue({ data: [] })
  vi.mocked(api.post).mockReset()
  vi.mocked(api.post).mockResolvedValue({ data: {} })
})

async function openForm() {
  const user = userEvent.setup()
  renderWithProviders(<QuestsPage />)
  await user.click(await screen.findByRole('button', { name: /New quest/ }))
  await screen.findByRole('dialog')
  return user
}

describe('Quest form: repeat and cooldown', () => {
  it('is one-shot by default, with no pause field', async () => {
    await openForm()

    expect(screen.getByRole('combobox', { name: 'Repeatability' })).toHaveTextContent('Once')
    expect(screen.getByRole('button', { name: 'Install app' })).toBeVisible()
    expect(screen.queryByLabelText(/Cooldown between completions/)).toBeNull()
  })

  it('asks for the pause only for a repeatable quest, and sends both', async () => {
    const user = await openForm()

    await user.click(screen.getByRole('combobox', { name: 'Repeatability' }))
    await user.click(await screen.findByRole('option', { name: 'Repeatable' }))
    const pause = await screen.findByLabelText(/Cooldown between completions/)
    await user.type(pause, '24')

    await user.type(within(screen.getByRole('dialog')).getAllByRole('textbox')[0]!, 'Каждый день')
    await user.type(within(screen.getByRole('dialog')).getAllByRole('textbox')[1]!, 'Every day')
    await user.type(within(screen.getByRole('dialog')).getAllByRole('spinbutton')[0]!, '10')
    await user.click(screen.getByRole('button', { name: 'Create' }))

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    const [url, body] = vi.mocked(api.post).mock.calls[0] as [string, Record<string, unknown>]
    expect(url).toBe('/admin/quests')
    expect(body['repeat']).toBe('REPEATABLE')
    expect(body['cooldownHours']).toBe(24)
  })

  it('sends no pause for a one-shot quest even if one was typed and then switched off', async () => {
    const user = await openForm()

    await user.click(screen.getByRole('combobox', { name: 'Repeatability' }))
    await user.click(await screen.findByRole('option', { name: 'Repeatable' }))
    await user.type(await screen.findByLabelText(/Cooldown between completions/), '12')
    await user.click(screen.getByRole('combobox', { name: 'Repeatability' }))
    await user.click(await screen.findByRole('option', { name: 'Once' }))

    await user.type(within(screen.getByRole('dialog')).getAllByRole('textbox')[0]!, 'Один раз')
    await user.type(within(screen.getByRole('dialog')).getAllByRole('textbox')[1]!, 'Every day')
    await user.type(within(screen.getByRole('dialog')).getAllByRole('spinbutton')[0]!, '5')
    await user.click(screen.getByRole('button', { name: 'Create' }))

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    const body = vi.mocked(api.post).mock.calls[0]?.[1] as Record<string, unknown>
    expect(body['repeat']).toBe('ONCE')
    expect(body['cooldownHours']).toBeNull()
  })
})
