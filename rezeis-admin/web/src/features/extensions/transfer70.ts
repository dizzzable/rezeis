import { z } from 'zod'
import { api } from '@/lib/api'

export const maxArchive70 = 300 * 1024 * 1024
const chunk = 512 * 1024
const status = z.object({ offset: z.int().positive(), complete: z.boolean(), token: z.uuid().optional() })

export async function uploadArchive70(base: string, generation: number, file: File, progress: (n: number) => void) {
  if (file.size < 44 || file.size > maxArchive70 || await file.slice(0, 8).text() !== 'RZX70DB1') throw Error()
  let token: string | undefined
  for (let offset = 0; offset < file.size; offset += chunk) {
    const form = new FormData()
    form.append('file', file.slice(offset, offset + chunk), 'part.bin')
    form.append('generation', String(generation))
    form.append('confirm', 'true')
    form.append('offset', String(offset))
    form.append('total', String(file.size))
    if (token) form.append('token', token)
    const result = status.parse((await api.post(base + '/archive/restore', form, { timeout: 250000 })).data)
    if (result.offset !== Math.min(file.size, offset + chunk) || result.complete !== (result.offset === file.size)
      || (!result.complete && !result.token)) throw Error()
    token = result.token
    progress(Math.floor(100 * result.offset / file.size))
  }
}
