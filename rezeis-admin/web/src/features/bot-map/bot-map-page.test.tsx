import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import { renderWithProviders } from '@/test/test-utils'
import BotMapPage from './bot-map-page'

vi.mock('./components/BotMapShell', () => ({
  BotMapShell: ({ onRefresh }: { onRefresh: () => void }) => <button onClick={onRefresh}>Refresh</button>,
}))

afterEach(() => { vi.restoreAllMocks() })

it('requests the bot map only once per manual refresh', async () => {
  const get = vi.spyOn(api, 'get').mockResolvedValue({ data: { nodes: [], edges: [] } })
  renderWithProviders(<BotMapPage />)
  const refresh = await screen.findByRole('button', { name: 'Refresh' })
  expect(get).toHaveBeenCalledOnce()
  fireEvent.click(refresh)
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
  expect(get.mock.calls.map(([url]) => url)).toEqual(['/admin/bot-map', '/admin/bot-map'])
})
