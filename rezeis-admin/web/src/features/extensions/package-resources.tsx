import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { extensionsChanged } from './extension-sync'
import { operations, packageKinds, type PackageStats, type Policy } from './operations-data'
import { errorLabel, useLabels } from './use-extensions'

const key = [...adminQueryKeys.extensions.all, 'limits'] as const
const kinds = { fix: 'hotfix', page: 'pagePackage', game: 'gamePackage', theme: 'themePackage', module: 'modulePackage' } as const

function size(value: number, locale: string) {
  const scale = value >= 1024 * 1024 ? 2 : value >= 1024 ? 1 : 0
  const unit = (locale === 'ru' ? ['Б', 'КиБ', 'МиБ'] : ['B', 'KiB', 'MiB'])[scale]
  return (value / 1024 ** scale).toLocaleString(locale, { maximumFractionDigits: 2 }) + ' ' + unit
}

const limitIssue = z.object({
  code: z.literal('EXTENSION_PACKAGE_LIMIT'), kind: z.enum(packageKinds), limit: z.int().positive(),
})
const fileIssue = z.object({
  code: z.literal('EXTENSION_INVALID'),
  issues: z.array(z.object({ path: z.string().regex(/^[A-Za-z0-9_./-]{1,180}$/), message: z.string() })),
})

export function PackageIssue({ error }: { error: unknown }) {
  const { text, locale } = useLabels()
  const data = isAxiosError(error) ? error.response?.data : undefined
  const limit = limitIssue.safeParse(data).data
  const issue = fileIssue.safeParse(data).data?.issues[0]
  return <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">
    {text(errorLabel(error))}
    {limit && <> {text(kinds[limit.kind])} · {text('sizeCeiling')} {size(limit.limit, locale)}</>}
    {issue && <><br /><code>{issue.path}</code></>}
  </p>
}

export function PackageFiles({ stats }: { stats: PackageStats }) {
  const { text, locale } = useLabels()
  return <details className="min-w-0 rounded-lg border p-3 text-sm">
    <summary className="cursor-pointer font-medium">
      {text(kinds[stats.kind])} · {text('fileCount')} {stats.files} · {size(stats.bytes, locale)}
    </summary>
    <p className="my-2 text-xs text-muted-foreground">
      {text('unpacked')} {size(stats.unpackedBytes, locale)} · {text('assetCount')} {stats.assets}
      {stats.metadataBytes !== undefined && <> · {text('metadataSize')} {size(stats.metadataBytes, locale)}</>}
    </p>
    <ul className="max-h-60 divide-y overflow-auto text-xs">
      {stats.entries?.map(entry => <li key={entry.path} className="flex items-start justify-between gap-2 py-2">
        <code className="[overflow-wrap:anywhere]"><bdi>{entry.path}</bdi></code>
        <span className="shrink-0 tabular-nums">{size(entry.bytes, locale)}</span>
      </li>)}
    </ul>
  </details>
}

type Edit = { revision: number; values: Partial<Record<PackageStats['kind'], string>> }

function Limits() {
  const { text, locale } = useLabels()
  const client = useQueryClient()
  const [edit, setEdit] = useState<Edit>()
  const read = useQuery({ queryKey: key, queryFn: ({ signal }) => operations.limits(signal), retry: false, gcTime: 0 })
  const save = useMutation({
    mutationFn: operations.setLimits, retry: false, gcTime: 0,
    onSuccess: async data => {
      setEdit(undefined)
      client.setQueryData(key, data)
      await extensionsChanged(client)
    },
    onError: error => {
      if (isAxiosError(error) && (!error.response || error.response.status === 409)) void read.refetch()
    },
  })
  const data = read.data
  const denied = isAxiosError(save.error) && [401, 403, 404].includes(save.error.response?.status ?? 0)
  if (read.isError || denied) return <p role="alert">
    {text('limitsUnavailable')} <Button variant="outline" onClick={() => { save.reset(); void read.refetch() }}>{text('retry')}</Button>
  </p>
  if (!data) return <p role="status">{text('checking')}</p>
  const stale = edit && edit.revision !== data.revision
  const draft: Policy['limits'] = { ...data.limits }
  const invalid = new Set<string>()
  for (const kind of packageKinds) {
    const raw = edit?.values[kind]
    if (raw !== undefined) draft[kind] = Number(raw) * 1024
    if (!Number.isSafeInteger(draft[kind]) || draft[kind] < 1024 || draft[kind] > data.maximum[kind]) invalid.add(kind)
  }
  const changed = packageKinds.some(k => draft[k] !== data.limits[k])
  const ready = changed && !stale && !invalid.size && !read.isFetching && !save.isPending && !read.isPaused
  return <form className="space-y-4 rounded-xl border bg-card p-4 sm:p-5" onSubmit={event => {
    event.preventDefault()
    if (ready) save.mutate({ revision: data.revision, limits: draft })
  }}>
    <div>
      <h2 className="text-base font-semibold">{text('packageLimits')}</h2>
      <p className="mt-1 text-muted-foreground">{text('packageLimitsHint')}</p>
    </div>
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
      {packageKinds.map(kind => <label key={kind} className="grid gap-1">
        <span>{text(kinds[kind])} · {text('kib')}</span>
        <Input type="number" min={1} max={data.maximum[kind] / 1024} step="any"
          value={edit?.values[kind] ?? data.limits[kind] / 1024} disabled={save.isPending || !!stale}
          aria-invalid={invalid.has(kind)}
          onChange={event => {
            const value = event.target.value
            save.reset()
            setEdit(old => ({ revision: old?.revision ?? data.revision, values: { ...old?.values, [kind]: value } }))
          }} />
        <span className="text-xs text-muted-foreground">{text('sizeCeiling')} {size(data.maximum[kind], locale)}</span>
      </label>)}
    </div>
    {stale ? <p role="alert">{text('limitsStale')}</p> : save.isError && <p role="alert">{text(errorLabel(save.error))}</p>}
    {!!invalid.size && <p role="alert">{text('limitsInvalid')}</p>}
    {save.isSuccess && <p role="status">{text('saved')}</p>}
    <div className="flex flex-wrap gap-2">
      <Button type="submit" disabled={!ready}>{text('saveLimits')}</Button>
      <Button type="button" disabled={save.isPending || !edit} variant="outline" onClick={() => {
        setEdit(undefined)
        save.reset()
      }}>{text('discardLimits')}</Button>
    </div>
  </form>
}

export function Resources() {
  const { text, locale } = useLabels()
  const report = useQuery({
    queryKey: adminQueryKeys.extensions.diagnostics(''),
    queryFn: ({ signal }) => operations.check('', signal), gcTime: 0, retry: false,
  })
  const data = report.data
  const stored = data?.items.every(row => row.bytes !== undefined)
    ? data.items.reduce((sum, row) => sum + (row.bytes ?? 0), 0) : undefined
  return <div className="space-y-4 text-sm">
    <Limits />
    <section className="space-y-4 rounded-xl border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{text('processUsage')}</h2>
        <Button type="button" variant="outline" disabled={report.isFetching}
          onClick={() => void report.refetch()}>{text('refreshStats')}</Button>
      </div>
      {report.isError ? <p role="alert">{text('loadError')}</p> : !data ? <p role="status">{text('checking')}</p> : <>
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div className="rounded-lg bg-muted/50 p-3">
            <dt>{text('diskUsage')}</dt>
            <dd className="text-lg font-semibold tabular-nums">{stored === undefined ? '—' : size(stored, locale)}</dd>
          </div>
          {data.memory && (['rss', 'heapUsed', 'arrayBuffers', 'peakUploadBytes', 'peakValidationRss', 'peakValidationArrayBuffers'] as const)
            .map(metric => <div key={metric} className="rounded-lg bg-muted/50 p-3">
              <dt>{text(metric)}</dt>
              <dd className="text-lg font-semibold tabular-nums">{size(data.memory![metric], locale)}</dd>
            </div>)}
        </dl>
        <p className="text-muted-foreground">{text('usageHint')}</p>
        {!data.memory && <p>{text('ramUnavailable')}</p>}
        {data.items.map(item => <article key={item.id} className="space-y-2 border-t pt-3">
          <div className="flex flex-wrap justify-between gap-2">
            <span className="font-medium [overflow-wrap:anywhere]">{item.extensionId} · {item.currentVersion}</span>
            <span>{text('diskUsage')} · {item.bytes === undefined ? '—' : size(item.bytes, locale)}</span>
          </div>
          {item.packageStats && <PackageFiles stats={item.packageStats} />}
        </article>)}
      </>}
    </section>
  </div>
}
