import { api } from '@/lib/api'

export type LogLevel = 'fatal' | 'error' | 'warn' | 'log' | 'debug' | 'verbose'

export interface SystemLogEntry {
  id: number
  timestamp: string
  level: LogLevel
  context: string | null
  message: string
  stack?: string | null
}

export interface SystemLogsListResponse {
  entries: readonly SystemLogEntry[]
  latestId: number
}

export interface SystemLogsQuery {
  limit?: number
  afterId?: number
  level?: LogLevel
  context?: string
  search?: string
}

export async function listSystemLogs(
  query: SystemLogsQuery = {},
  signal?: AbortSignal,
): Promise<SystemLogsListResponse> {
  const params = new URLSearchParams()
  if (query.limit) params.set('limit', String(query.limit))
  if (query.afterId !== undefined) params.set('afterId', String(query.afterId))
  if (query.level) params.set('level', query.level)
  if (query.context) params.set('context', query.context)
  if (query.search) params.set('search', query.search)
  const qs = params.toString()
  const response = await api.get<SystemLogsListResponse>(
    `/admin/system-logs${qs ? `?${qs}` : ''}`,
    { signal },
  )
  return response.data
}

export async function getSystemLogLevel(signal?: AbortSignal): Promise<{ level: LogLevel }> {
  const response = await api.get<{ level: LogLevel }>('/admin/system-logs/level', { signal })
  return response.data
}

export async function setSystemLogLevel(level: LogLevel): Promise<{ level: LogLevel }> {
  const response = await api.patch<{ level: LogLevel }>('/admin/system-logs/level', { level })
  return response.data
}

export async function clearSystemLogs(): Promise<void> {
  await api.delete('/admin/system-logs')
}

/**
 * Download the lines currently on screen as a `.log` file.
 *
 * The audit page has had "download" since it was built; the log page had only
 * "Clear", so the operator diagnosing something could not take the lines away
 * with them. The same filters travel, so the file is what the page shows.
 */
export async function downloadSystemLogs(query: SystemLogsQuery = {}): Promise<Blob> {
  const params = new URLSearchParams()
  if (query.afterId !== undefined) params.set('afterId', String(query.afterId))
  if (query.level) params.set('level', query.level)
  if (query.context) params.set('context', query.context)
  if (query.search) params.set('search', query.search)
  const qs = params.toString()
  const response = await api.get(`/admin/system-logs/export${qs ? `?${qs}` : ''}`, {
    responseType: 'blob',
  })
  return response.data as Blob
}

/**
 * The shared on-disk log, which also carries the WORKER's lines.
 *
 * The ring buffer above only holds this container's lines; the worker is a
 * separate process with its own buffer, unreachable from here. Both append to
 * this file on the `rezeis-data` volume.
 */
export interface SystemLogFileTail {
  readonly path: string | null
  readonly available: boolean
  readonly lines: readonly string[]
  readonly enabled: boolean
}

export async function getSystemLogFileTail(
  lines = 200,
  signal?: AbortSignal,
): Promise<SystemLogFileTail> {
  const response = await api.get<SystemLogFileTail>('/admin/system-logs/file', {
    params: { lines },
    signal,
  })
  return response.data
}
