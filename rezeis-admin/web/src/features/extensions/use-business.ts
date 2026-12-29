import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { businessApi, emptyPolicy, validPolicy, type Policy35 } from './business-data'
import { extensionsChanged } from './extension-sync'
import type { Detail } from './extensions-api'
import { useLabels } from './use-extensions'

export function useBusiness(row: Detail, onError: (error: unknown) => void) {
  const { text } = useLabels()
  const { id, generation, current, removed } = row
  const game = current.ui.business
  const client = useQueryClient()
  const [draft, setDraft] = useState<{ generation: number; policy: Policy35 }>()
  const read = useQuery({
    queryKey: [...adminQueryKeys.extensions.all, 'business', id, generation],
    enabled: !!game && !removed, gcTime: 0, retry: false, staleTime: 0,
    refetchInterval: game && !removed ? 30_000 : false,
    queryFn: async ({ signal }) => {
      try {
        return await businessApi.read(id, signal)
      } catch (error) {
        if (!signal.aborted) onError(error)
        throw error
      }
    },
  })
  const write = useMutation({
    gcTime: 0, retry: false,
    mutationFn: (command: { policy: Policy35 } | { id: string }) => businessApi.write(id, generation, command),
    onSuccess: async () => {
      setDraft(undefined)
      await extensionsChanged(client)
      toast.success(text('saved'))
    },
    onError: async error => {
      onError(error)
      // A receipt may have been lost. Fetch the authoritative revision before another action.
      await extensionsChanged(client)
    },
  })
  const data = read.isError || read.data?.generation !== generation ? undefined : read.data
  const stale = (!!draft && draft.generation !== generation) || (!!read.data && read.data.generation !== generation)
  const policy = game ? draft?.policy ?? data?.policy ?? data?.draft ?? emptyPolicy(game) : undefined
  const valid = !!game && !!policy && !!data && !stale && validPolicy(game, policy, data.plans)
  const approved = !!data?.policy && !data.paused && valid && !draft && !read.isFetching && !write.isPending
  const change = (next?: Policy35) => {
    if (write.isPending) return
    write.reset()
    setDraft(next ? { generation, policy: next } : undefined)
  }
  return { read, write, data, stale, policy, valid, approved, change, edited: !!draft }
}
export type Economy = ReturnType<typeof useBusiness>
