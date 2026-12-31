import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@/test/test-utils'
import { api } from '@/lib/api'
import { PlatformSettings } from './platform50-settings'
import { platform70 } from './platform-spec50'
import { uploadArchive70 } from './transfer70'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const id = '77777777-7777-4777-a777-777777777777'
const app = platform70.parse({
  ui: 'dom', fullstack: { trust: 'extended', integrations: [{ route: 'lookup', fields: ['topic'], result: ['label'] }] },
  storage: { version: 1, maxBytes: 2048, maxRows: 10, tables: [
    { name: 'store', columns: [{ name: 'value', type: 'text' }] },
  ] }, routes: [],
})

it('requires explicit endpoint and approval for an app without WASM or storage routes', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({ data: {
    generation: 1, quota: 12, disabled: [], calls: 0, elapsed: 0,
    storage: { version: 0, rows: 0, bytes: 0, maxRows: 0, maxBytes: 0 },
    destinations: [], recent: [], deliveries: {}, wasm: null,
  } })
  const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {} })
  renderWithProviders(<PlatformSettings id={id} sdk70 simple app={app} enabled={false} approved generation={1} locked={false} />)
  const connect = await screen.findByRole('checkbox', { name: /lookup/ })
  expect((connect as HTMLInputElement).checked).toBe(false)
  expect(screen.queryByText(/WASM/)).toBeNull()
  fireEvent.click(connect)
  fireEvent.click(screen.getByRole('checkbox', { name: /Разрешаю запрошенный|Approve this access/ }))
  fireEvent.click(screen.getByRole('checkbox', { name: /Подтверждаю изменения|Confirm changes/ }))
  const save = screen.getByRole('button', { name: /Сохранить доступ|Save access/ }) as HTMLButtonElement
  expect(save.disabled).toBe(true)
  fireEvent.change(screen.getByLabelText('HTTPS URL'), { target: { value: 'https://forms.example.org/submit' } })
  fireEvent.change(screen.getByLabelText(/Секрет подписи|Signing secret/), { target: { value: 's'.repeat(32) } })
  fireEvent.click(save)
  await waitFor(() => expect(post).toHaveBeenCalledOnce())
  expect(post.mock.calls[0][1]).toMatchObject({
    generation: 1, confirm: true, endpoints: [], fullstack: {
      routes: 1, integrations: [{ alias: 'lookup', url: 'https://forms.example.org/submit' }],
    },
  })
})

it('does not continue a chunk transfer after an incorrect offset or missing token', async () => {
  const size = 524289
  const file = { size, slice: () => ({ text: async () => 'RZX70DB1' }) } as unknown as File
  const post = vi.spyOn(api, 'post')
  vi.spyOn(FormData.prototype, 'append').mockImplementation(() => undefined)
  for (const data of [{ offset: 1, complete: false, token: id }, { offset: size - 1, complete: false }]) {
    post.mockResolvedValueOnce({ data })
    await expect(uploadArchive70('/platform', 1, file, vi.fn())).rejects.toThrow()
  }
  expect(post).toHaveBeenCalledTimes(2)
})

it('keeps recovery available without claiming a broken connection is active', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({ data: {
    accessUnavailable: true, generation: 1, quota: 12, disabled: [], calls: 0, elapsed: 0,
    storage: { version: 1, rows: 1, bytes: 100, maxRows: 10, maxBytes: 2048 },
    destinations: [], recent: [], deliveries: {}, wasm: null,
  } })
  renderWithProviders(<PlatformSettings id={id} sdk70 simple app={app} enabled={false} approved generation={1} locked={false} />)
  expect(await screen.findByRole('alert')).toHaveTextContent(/Saved connections|сохранённые подключения/)
  expect(screen.getByRole('checkbox', { name: /lookup/ })).not.toBeChecked()
  expect(screen.getByRole('button', { name: /rzx70/ })).toBeEnabled()
  expect(screen.getByRole('button', { name: /Сохранить доступ|Save access/ })).toBeDisabled()
})
