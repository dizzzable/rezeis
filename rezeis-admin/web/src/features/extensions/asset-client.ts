import { api } from '@/lib/api'

export async function fetchAsset(scope: { id: string; revision: number; slot: string }, path: string, signal: AbortSignal) {
  const { id, revision, slot } = scope
  const result = await api.get<Blob>('/admin/extensions/installations/' + encodeURIComponent(id) + '/assets', {
    params: { revision, slot, path }, signal, responseType: 'blob', timeout: 12_000,
  })
  return result.data
}
