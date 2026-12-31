import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@/test/test-utils'
import { api } from '@/lib/api'
import { Inbox80 } from './inbox80'
import type { Form80 } from './platform-spec50'

const title = { ru: 'Контакт', en: 'Contact' }
const form = {
  id: 'contact',
  title,
  fields: [{ name: 'note', type: 'text', required: true, label: title }],
} as Form80
const reply = {
  data: {
    more: false,
    items: [
      {
        id: 'c8f24378-b517-4a46-801d-000000000023',
        form: form.id,
        state: 'pending',
        created: new Date(0).toISOString(),
        delivery: 'local',
        values: { note: 'temporary note' },
      },
    ],
  },
}
const base = '/admin/extensions/installations/synthetic/platform'
const key = ['extensionForms80', base, 5, 0]
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('drops private answers from the query cache on hide and rechecks on reopening', async () => {
  const client = new QueryClient()
  const post = vi.spyOn(api, 'post').mockResolvedValueOnce(reply).mockRejectedValueOnce(new Error('revoked'))
  renderWithProviders(
    <QueryClientProvider client={client}>
      <Inbox80 base={base} generation={5} forms={[form]} locked={false} />
    </QueryClientProvider>,
  )
  fireEvent.click(screen.getByText('View requests'))
  expect(await screen.findByText('temporary note')).toBeVisible()
  expect(client.getQueryData(key)).toBeTruthy()
  fireEvent.click(screen.getByText('Hide requests'))
  await waitFor(() => expect(client.getQueryData(key)).toBeUndefined())
  fireEvent.click(screen.getByText('View requests'))
  await screen.findByRole('alert')
  expect(screen.queryByText('temporary note')).toBeNull()
  expect(post).toHaveBeenCalledTimes(2)
  client.clear()
})

it('does not request private submissions while locked', () => {
  const post = vi.spyOn(api, 'post').mockResolvedValue(reply)
  renderWithProviders(<Inbox80 base={base} generation={5} forms={[form]} locked />)
  fireEvent.click(screen.getByText('View requests'))
  expect(post).not.toHaveBeenCalled()
})
