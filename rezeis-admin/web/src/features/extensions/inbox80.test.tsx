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
  const privateQueries = () => client.getQueryCache().findAll({ queryKey: key })
  expect(privateQueries()).toHaveLength(1)
  expect(privateQueries()[0].state.data).toEqual(reply.data)
  fireEvent.click(screen.getByText('Hide requests'))
  await waitFor(() => expect(privateQueries()).toHaveLength(0))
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

it('clears every filtered inbox page and sends only the selected field for clarification', async () => {
  const client = new QueryClient()
  const post = vi.spyOn(api, 'post').mockResolvedValue(reply)
  renderWithProviders(
    <QueryClientProvider client={client}>
      <Inbox80 base={base} generation={5} forms={[form]} locked={false} workflow />
    </QueryClientProvider>,
  )
  fireEvent.click(screen.getByText('View requests'))
  await screen.findByText('temporary note')
  fireEvent.change(screen.getByLabelText('Reviewer'), { target: { value: 'mine' } })
  await waitFor(() => expect(post).toHaveBeenLastCalledWith(base + '/forms',
    { generation: 5, page: 0, owner: 'mine' }, expect.anything()))
  await screen.findByText('temporary note')
  const ask = screen.getByRole('button', { name: 'Request clarification' })
  expect(ask).toBeDisabled()
  fireEvent.change(screen.getByLabelText('Field to clarify'), { target: { value: 'note' } })
  fireEvent.click(ask)
  await waitFor(() => expect(post).toHaveBeenCalledWith(base + '/forms',
    { generation: 5, requestId: reply.data.items[0].id, confirm: true, state: 'clarify', field: 'note' },
    expect.anything()))
  fireEvent.click(screen.getByText('Hide requests'))
  await waitFor(() => expect(client.getQueryCache().findAll({queryKey:key})).toHaveLength(0))
  client.clear()
})

it('requires a new assignment before acting on an orphaned request', async () => {
  const orphan = { ...reply.data.items[0], assignment: 'vacant', requiresClaim: true }
  const post = vi.spyOn(api, 'post')
    .mockResolvedValueOnce({ data: { more: false, items: [orphan] } })
    .mockResolvedValueOnce({ data: { ok: true } })
    .mockResolvedValue(reply)
  renderWithProviders(<Inbox80 base={base} generation={5} forms={[form]} locked={false} workflow />)
  fireEvent.click(screen.getByText('View requests'))
  await screen.findByText('Assign this request to yourself to continue.')
  expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Decline' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Request clarification' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Assign to me' }))
  expect(await screen.findByRole('button', { name: 'Accept' })).toBeEnabled()
  expect(post).toHaveBeenNthCalledWith(2, base + '/forms',
    { generation: 5, requestId: orphan.id, confirm: true, state: 'claim' }, expect.anything())
})
