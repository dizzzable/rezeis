import { useEffect, useState } from 'react'
import { useQueryClient, type QueryKey } from '@tanstack/react-query'

// A transient failure leaves the last successful response intact. A definitive
// refusal must also stop polling and prevent an older cached page resurfacing.
export function useReadAccess(family: QueryKey, { denyMissing = false } = {}) {
  const client = useQueryClient()
  const [denied, setDenied] = useState(false)
  useEffect(() => {
    if (denied) client.removeQueries({ queryKey: family })
  }, [client, denied, family])

  function onError(error: unknown) {
    const failure = error as { response?: { status?: number }; status?: number } | null
    const status = failure?.response?.status ?? failure?.status
    if (status === 401 || status === 403 || (denyMissing && status === 404)) setDenied(true)
  }

  async function read<T>(request: Promise<T>, signal: AbortSignal): Promise<T> {
    try {
      return await request
    } catch (error) {
      if (!signal.aborted) onError(error)
      throw error
    }
  }

  return { denied, read, onError }
}
