import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { extensionsChanged } from './extension-sync'
import { operations, packageKinds, wasmBounds, wasmKeys, type PackageStats, type Policy, type WasmKey, type WasmSample } from './operations-data'
import { errorLabel, useLabels, type Label } from './use-extensions'

const key = [...adminQueryKeys.extensions.all, 'limits'] as const
const kinds = { app: 'appPackage', fix: 'hotfix', page: 'pagePackage', game: 'gamePackage', theme: 'themePackage', module: 'modulePackage' } as const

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
      {stats.memoryPages !== undefined &&
        <span className="mt-1 block text-xs text-muted-foreground">{text('wasmDeclared')} · {size(stats.memoryPages * 65536, locale)}</span>}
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

type Field = PackageStats['kind'] | WasmKey
type Edit = { revision: number; hasWasm: boolean; values: Partial<Record<Field, string>> }

const wasmLabels = {
  maxModuleBytes: 'wasmBytes', maxModules: 'wasmCount', memoryMiB: 'wasmMemory',
  timeoutMs: 'wasmTime', concurrency: 'wasmConcurrency', violationLimit: 'wasmViolations',
} as const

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
  const { revision } = data
  const hasWasm = !!data.wasm
  const stale = edit && (edit.revision !== revision || edit.hasWasm !== hasWasm)
  const draft: Policy['limits'] = { ...data.limits }
  const wasm = data.wasm ? { ...data.wasm } : undefined
  const invalid = new Set<string>()
  function change(field: Field, value: string) {
    save.reset()
    setEdit(old => ({ revision, hasWasm, values: { ...old?.values, [field]: value } }))
  }
  for (const kind of packageKinds) {
    const raw = edit?.values[kind]
    if (raw !== undefined) draft[kind] = Number(raw) * 1024
    if (!Number.isSafeInteger(draft[kind]) || draft[kind] < 1024 || draft[kind] > data.maximum[kind]) invalid.add(kind)
  }
  const invalidPackages = invalid.size > 0
  if (wasm) {
    for (const field of wasmKeys) {
      const raw = edit?.values[field]
      if (raw !== undefined) wasm[field] = Number(raw) * (field === 'maxModuleBytes' ? 1024 : 1)
      const [min, max] = wasmBounds[field]
      if (!Number.isSafeInteger(wasm[field]) || wasm[field] < min || wasm[field] > max) invalid.add(field)
    }
  }
  const changed = packageKinds.some(k => draft[k] !== data.limits[k]) ||
    (!!wasm && wasmKeys.some(k => wasm[k] !== data.wasm?.[k]))
  const ready = changed && !stale && !invalid.size && !read.isFetching && !save.isPending && !read.isPaused
  return <form className="space-y-4 rounded-xl border bg-card p-4 sm:p-5" onSubmit={event => {
    event.preventDefault()
    if (ready) save.mutate({ revision: data.revision, limits: draft, ...(wasm && { wasm }) })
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
          onChange={event => change(kind, event.target.value)} />
        <span className="text-xs text-muted-foreground">{text('sizeCeiling')} {size(data.maximum[kind], locale)}</span>
      </label>)}
    </div>
    {invalidPackages && <p role="alert">{text('limitsInvalid')}</p>}
    {wasm && <fieldset className="min-w-0 space-y-3 border-t pt-3" disabled={save.isPending || !!stale}>
      <legend className="pr-3 text-base font-semibold">{text('wasmLimits')}</legend>
      <p className="text-muted-foreground">{text('wasmLimitsHint')}</p>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {wasmKeys.map(field => {
          const factor = field === 'maxModuleBytes' ? 1024 : 1
          const [min, max] = wasmBounds[field]
          return <label key={field} className="grid min-w-0 content-end gap-1">
            <span>{text(wasmLabels[field])}</span>
            <Input type="number" min={min / factor} max={max / factor} step={1 / factor}
              value={edit?.values[field] ?? wasm[field] / factor} aria-invalid={invalid.has(field)}
              onChange={event => change(field, event.target.value)} />
            <span className="text-xs text-muted-foreground">{min / factor} – {max / factor}</span>
          </label>
        })}
      </div>
      <p className="text-xs text-muted-foreground">{text('wasmStopHint')}</p>
      {wasmKeys.some(k => invalid.has(k)) && <p role="alert">{text('wasmInvalid')}</p>}
    </fieldset>}
    {stale ? <p role="alert">{text('limitsStale')}</p> : save.isError && <p role="alert">{text(errorLabel(save.error))}</p>}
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

const reasons = new Map<string, Label>([
  ['busy', 'wasmBusy'], ['timeout', 'wasmTimeout'], ['abi', 'wasmAbiError'], ['trap', 'wasmTrap'],
  ['memory', 'wasmOutOfMemory'], ['unavailable', 'wasmUnavailable'], ['policy', 'wasmPolicyError'], ['output', 'wasmOutput'],
])

function WasmUsage({ sample }: { sample: WasmSample }) {
  const { text, locale } = useLabels()
  const measured = sample.calls > sample.errors
  const metrics = [
    ['wasmCalls', sample.calls.toLocaleString(locale)],
    ['wasmErrors', sample.errors.toLocaleString(locale)],
    ['wasmCpu', measured ? sample.cpuMs.toLocaleString(locale) : '—'],
    ['wasmPeak', measured ? size(sample.peakPages * 65536, locale) : '—'],
    ['wasmRecent', sample.violations.toLocaleString(locale)],
  ] as const
  return <section className="space-y-2">
    {sample.autoDisabled && <p role="status" className="rounded-lg border p-3">
      <strong>{text('wasmStopped')}</strong> · {text('wasmResume')}
    </p>}
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
      {metrics.map(([label, value]) => <div key={label} className="rounded-lg bg-muted/50 p-3">
        <dt className="text-xs text-muted-foreground">{text(label)}</dt>
        <dd className="font-semibold tabular-nums [overflow-wrap:anywhere]">{value}</dd>
      </div>)}
    </dl>
    <p className="text-xs text-muted-foreground">{text('wasmUsageHint')}</p>
    {sample.lastAt && <p>{text('wasmLast')} · <time dateTime={sample.lastAt}>{new Date(sample.lastAt).toLocaleString(locale)}</time></p>}
    {sample.lastReason && <p>{text('wasmFailure')} · {text(reasons.get(sample.lastReason) ?? 'computeFailed')}</p>}
  </section>
}

export function Resources({ open }: { open?: (id: string) => void }) {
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
          {item.wasm && <WasmUsage sample={item.wasm} />}
          {item.packageStats && <PackageFiles stats={item.packageStats} />}
          {item.wasm && open && !item.removed && !item.broken &&
            <Button type="button" variant="outline" onClick={() => open(item.id)}>{text('wasmManage')}</Button>}
        </article>)}
      </>}
    </section>
  </div>
}
