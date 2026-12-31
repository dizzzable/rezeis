import { z } from 'zod'
import { api } from '@/lib/api'
import { maxArchive70 } from './transfer70'

const partSize = 512 * 1024
const status = z.strictObject({ token: z.uuid(), offset: z.int().positive(), ready: z.boolean() })

export async function uploadArchive80(
  base: string,
  generation: number,
  file: File,
  progress: (n: number) => void,
  approve: () => boolean,
  reset = false,
) {
  if (file.size < 44 || file.size > maxArchive70 || (await file.slice(0, 8).text()) !== 'RZX70DB1') throw Error()
  const hashes = new Uint8Array(Math.ceil(file.size / partSize) * 32)
  let hashed = 0
  let offset = 0,
    token: string | undefined
  do {
    const form = new FormData()
    form.append('file', file.slice(offset, offset + partSize), 'part.bin')
    form.append('generation', String(generation))
    form.append('offset', String(offset))
    form.append('total', String(file.size))
    if (token) form.append('token', token)
    else if (reset) form.append('reset', 'true')
    const result = status.parse((await api.post(base + '/archive/stage', form)).data)
    if (
      (token && token !== result.token) ||
      result.offset > file.size ||
      result.ready !== (result.offset === file.size) ||
      (!result.ready && result.offset % partSize) ||
      (offset > 0 && result.offset !== Math.min(file.size, offset + partSize))
    )
      throw Error()
    offset = result.offset
    token = result.token
    while (hashed < offset) {
      const bytes = await file.slice(hashed, hashed + partSize).arrayBuffer()
      hashes.set(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), 32 * (hashed / partSize))
      hashed += partSize
    }
    progress(Math.floor((100 * offset) / file.size))
  } while (offset < file.size)
  if (!approve()) return false
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', hashes)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
  progress(101)
  z.strictObject({ applied: z.literal(true), generation: z.literal(generation + 1) }).parse(
    (await api.post(base + '/archive/apply', { token, generation, digest, confirm: true }, { timeout: 250000 }))
      .data,
  )
  return true
}

export type Download80 = { token: string; parts: Blob[]; hashes: Uint8Array<ArrayBuffer> }

export async function downloadArchive80(
  base: string,
  generation: number,
  resume: { current?: Download80 | undefined },
  progress: (n: number) => void,
) {
  const path = base + '/archive/download'
  const start = z
    .strictObject({ token: z.uuid(), total: z.int().min(44).max(maxArchive70), digest: z.hash('sha256') })
    .parse((await api.post(path, { generation }, { timeout: 250000 })).data)
  const { token, total } = start
  if (resume.current?.token !== token) {
    resume.current = { token, parts: [], hashes: new Uint8Array(Math.ceil(total / partSize) * 32) }
  }
  const { parts, hashes } = resume.current
  for (let offset = parts.length * partSize; offset < total; offset += partSize) {
    const part = (
      await api.post<Blob>(path, { generation, token, offset }, { responseType: 'blob', timeout: 30000 })
    ).data
    if (
      part.size !== Math.min(total - offset, partSize) ||
      (!offset && (await part.slice(0, 8).text()) !== 'RZX70DB1')
    )
      throw Error()
    hashes.set(new Uint8Array(await crypto.subtle.digest('SHA-256', await part.arrayBuffer())), parts.length * 32)
    parts.push(part)
    progress(Math.floor((100 * Math.min(offset + partSize, total)) / total))
  }
  resume.current = undefined
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', hashes)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
  if (hash !== start.digest) throw Error()
  return new Blob(parts, { type: 'application/octet-stream' })
}
