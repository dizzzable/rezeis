import { afterEach, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import { downloadArchive80, uploadArchive80, type Download80 } from './transfer80'

const token = '77777777-7777-4777-a777-777777777777'
const size = 2 * 524288 + 9
const file = {
  size,
  slice: (start: number, end: number) => ({
    text: async () => 'RZX70DB1',
    arrayBuffer: async () => new ArrayBuffer(Math.min(size, end) - start),
  }),
} as unknown as File

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('rehashes the skipped prefix after reconnect and applies only after confirmation', async () => {
  const digest = vi.fn(async () => new ArrayBuffer(32))
  vi.stubGlobal('crypto', { subtle: { digest } })
  vi.spyOn(FormData.prototype, 'append').mockImplementation(() => undefined)
  const post = vi
    .spyOn(api, 'post')
    .mockResolvedValueOnce({ data: { offset: 1048576, ready: false, token } })
    .mockResolvedValueOnce({ data: { offset: size, ready: true, token } })
    .mockResolvedValueOnce({ data: { applied: true, generation: 4 } })
  const progress = vi.fn()
  expect(await uploadArchive80('/platform', 3, file, progress, () => true)).toBe(true)
  expect(digest).toHaveBeenCalledTimes(4)
  expect(post).toHaveBeenCalledTimes(3)
  expect(post.mock.calls[2].slice(0, 2)).toEqual([
    '/platform/archive/apply',
    { generation: 3, token, digest: '0'.repeat(64), confirm: true },
  ])
  expect(progress.mock.calls.flat()).toEqual([99, 100, 101])
})

it('keeps a complete upload staged when the operator cancels and refuses inconsistent resume points', async () => {
  vi.stubGlobal('crypto', { subtle: { digest: async () => new ArrayBuffer(32) } })
  vi.spyOn(FormData.prototype, 'append').mockImplementation(() => undefined)
  const post = vi
    .spyOn(api, 'post')
    .mockResolvedValueOnce({ data: { offset: size, ready: true, token } })
    .mockResolvedValueOnce({ data: { offset: 99, ready: false, token } })
  expect(await uploadArchive80('/platform', 3, file, vi.fn(), () => false)).toBe(false)
  await expect(uploadArchive80('/platform', 3, file, vi.fn(), () => true)).rejects.toThrow()
  expect(post.mock.calls.map((args) => args[0])).toEqual(['/platform/archive/stage', '/platform/archive/stage'])
})

it('resumes authenticated download at the first missing chunk in the same tab', async () => {
  vi.stubGlobal('crypto', { subtle: { digest: async () => new ArrayBuffer(32) } })
  const resume: { current?: Download80 | undefined } = {}
  const start = { data: { token, digest: '0'.repeat(64), total: 524300 } }
  const part = (n: number) => ({
    data: {
      size: n,
      slice: () => ({ text: async () => 'RZX70DB1' }),
      arrayBuffer: async () => new ArrayBuffer(n),
    },
  })
  const post = vi
    .spyOn(api, 'post')
    .mockResolvedValueOnce(start)
    .mockResolvedValueOnce(part(524288))
    .mockRejectedValueOnce(Error('interrupted'))
    .mockResolvedValueOnce(start)
    .mockResolvedValueOnce(part(12))
  await expect(downloadArchive80('/platform', 2, resume, vi.fn())).rejects.toThrow('interrupted')
  expect(resume.current?.parts.length).toBe(1)
  await downloadArchive80('/platform', 2, resume, vi.fn())
  expect(post.mock.calls.map(([, body]) => (body as { offset?: number }).offset)).toEqual([
    undefined,
    0,
    524288,
    undefined,
    524288,
  ])
  expect(resume.current).toBeUndefined()
})
