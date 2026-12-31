import { Trial80 } from './trial80'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChevronDown, ChevronLeft, ChevronRight, History, ShieldAlert, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { operations, panelPattern, type Archive, type Preflight, type Sample } from './operations-data'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { extensionsApi, type Detail } from './extensions-api'
import { errorLabel, useLabels, useWrite, useOperationsWords } from './use-extensions'

export function Conflicts({ items }: { items?: Preflight['conflicts'] }) {
  const w = useOperationsWords()
  if (!items?.length) return null
  return (
    <section role="alert" className="space-y-2 rounded-lg border p-3 text-sm [overflow-wrap:anywhere]">
      <strong className="flex items-center gap-2">
        <TriangleAlert aria-hidden className="size-4 shrink-0" />
        {w('occupied', 'Освободите место перед включением', 'Free a slot before enabling')}
      </strong>
      {items.map((item) => (
        <div key={item.slot}>
          <code>{item.slot}</code> · {item.used}/{item.limit}
          {!!item.occupants.length && <div>{item.occupants.join(', ')}</div>}
          {item.used > item.occupants.length && (
            <span>{w('private', 'Включая изолированные карточки', 'Includes sandbox cards')}</span>
          )}
        </div>
      ))}
    </section>
  )
}

export function PreflightNotes({ data }: { data?: Preflight }) {
  const w = useOperationsWords()
  if (!data) return null
  return (
    <>
      {data.invalidUpdate && (
        <p role="alert" className="text-sm text-destructive">
          {w(
            'invalid',
            'Проверьте издателя, тип и версию пакета. Для восстановления нужен исходный файл.',
            'Check the publisher, package type and version. Recovery requires the original file.',
          )}
        </p>
      )}
      {data.disableFirst && (
        <p role="alert" className="text-sm">
          {w(
            'disable',
            'Отключите текущую версию перед заменой. Настройки сохранятся.',
            'Disable the current version before replacing it. The settings will be kept.',
          )}
        </p>
      )}
      <Conflicts items={data.conflicts} />
    </>
  )
}

function Usage({ sample }: { sample: Sample }) {
  const w = useOperationsWords()
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs tabular-nums text-muted-foreground">
      <span>
        {w('calls', 'Вызовы', 'Calls')} {sample.calls}
      </span>
      <span>
        {w('errors', 'Ошибки', 'Errors')} {sample.errors}
      </span>
      <span>
        {w('average', 'В среднем', 'Average')} {Math.round(sample.totalMs / Math.max(1, sample.calls))}{' '}
        {w('ms', 'мс', 'ms')}
      </span>
      <span>
        {w('peak', 'Пик', 'Peak')} {sample.maxMs} {w('ms', 'мс', 'ms')}
      </span>
      <span>
        {w('last', 'Последний вызов', 'Last call')} {new Date(sample.lastAt).toLocaleString()}
      </span>
    </div>
  )
}

export function VersionHistory({
  id,
  current,
  generation,
  locked,
  hot = false,
  onPick,
}: {
  id: string
  current: string
  generation: number
  locked: boolean
  hot?: boolean
  onPick: (archive: Archive) => void
}) {
  const [offset, setOffset] = useState(0)
  const [open, setOpen] = useState(false)
  const w = useOperationsWords()
  const { text } = useLabels()
  const query = useQuery({
    queryKey: [...adminQueryKeys.extensions.all, 'history', id, generation, hot, offset],
    queryFn: ({ signal }) => operations.history(id, hot, offset, signal),
    enabled: open,
    gcTime: 0,
    retry: false,
  })
  const data = query.data
  return (
    <section className="space-y-3 text-sm">
      <Button size="sm" type="button" variant="outline" aria-expanded={open} onClick={() => setOpen(!open)}>
        <History aria-hidden />
        {w('history', 'История пакетов', 'Package history')}
      </Button>
      {open &&
        (query.isError || (data && data.generation !== generation) ? (
          <p role="alert">
            {text('loadError')}{' '}
            <Button type="button" variant="outline" onClick={() => void query.refetch()}>
              {text('retry')}
            </Button>
          </p>
        ) : !data ? (
          <p role="status">…</p>
        ) : (
          <>
            {data.totals && (
              <p>
                {data.totals.versions} {w('archives', 'версий', 'versions')} · {data.totals.bytes}{' '}
                {w('bytes', 'байт', 'bytes')}
              </p>
            )}
            {data.usage && (
              <>
                <Usage sample={data.usage} />
                <p className="text-xs text-muted-foreground">
                  {w(
                    'worker',
                    'Вызовы текущей ревизии в этом процессе API, включая ожидание ответа.',
                    'Calls for this revision on this API process, including wait time.',
                  )}
                </p>
              </>
            )}
            <p className="text-xs text-muted-foreground">
              {w(
                'archiveHint',
                'Откат меняет пакет и оставляет его выключенным. Настройки сохраняются, если подходят выбранной версии. Включение требует подтверждения прав.',
                'A rollback switches the package and leaves it disabled. Current settings must be compatible. Enabling requires permission approval.',
              )}
            </p>
            <ol className="divide-y rounded-lg border">
              {data.versions.map((v) => (
                <li key={v.version} className="flex flex-wrap items-center justify-between gap-2 p-3">
                  <div className="min-w-0 flex-1 basis-52">
                    <strong>{v.version}</strong> · {new Date(v.createdAt).toLocaleString()} · {v.bytes}{' '}
                    {w('bytes', 'байт', 'bytes')}
                    <code className="block break-all text-xs text-muted-foreground">SHA-256 {v.sha256}</code>
                  </div>
                  {!hot && current!==v.version && <Trial80 key={generation} id={id} generation={generation}
                    version={v.version} sha256={v.sha256} disabled={locked||query.isFetching} />}
                  {current === v.version ? (
                    <span>{w('current', 'Текущая', 'Current')}</span>
                  ) : (
                    <Button
                      size="sm"
                      type="button"
                      variant="outline"
                      disabled={locked || query.isFetching}
                      onClick={() => onPick({ version: v.version, sha256: v.sha256 })}
                    >
                      {w('restore', 'Восстановить', 'Restore')} · {v.version}
                    </Button>
                  )}
                </li>
              ))}
            </ol>
            {locked && !hot && (
              <p>
                {w(
                  'disabled',
                  'Перед выбором версии сохраните настройки и отключите плагин.',
                  'Save your edits and disable the plugin before selecting a version.',
                )}
              </p>
            )}
            {(offset > 0 || data.next !== null) && (
              <div className="flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!offset}
                  onClick={() => setOffset(offset - 16)}
                >
                  <ChevronLeft aria-hidden />
                  {w('newer', 'Новее', 'Newer')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={data.next === null}
                  onClick={() => setOffset(data.next ?? offset)}
                >
                  {w('older', 'Старее', 'Older')}
                  <ChevronRight aria-hidden />
                </Button>
              </div>
            )}
          </>
        ))}
    </section>
  )
}

export function Diagnostics({ open }: { open: (id: string) => void }) {
  const [target, setTarget] = useState('')
  const [draft, setDraft] = useState('')
  const [selected, select] = useState<{ id: string; generation: number }>()
  const w = useOperationsWords()
  const { text } = useLabels()
  const query = useQuery({
    queryKey: adminQueryKeys.extensions.diagnostics(target),
    queryFn: ({ signal }) => operations.check(target, signal),
    retry: false,
    gcTime: 0,
  })
  const save = useWrite(
    () => select(undefined),
    () => select(undefined),
  )
  const valid = !draft.trim() || panelPattern.test(draft.trim())
  const report = query.data
  return (
    <div className="space-y-4 text-sm">
      <section className="space-y-3 rounded-xl border bg-card p-4">
        <h2 className="text-base font-semibold">
          {w('check', 'Совместимость перед обновлением', 'Compatibility before updating')}
        </h2>
        <p>
          {w(
            'scope',
            'Для временных исправлений сверяем точную версию панели. Для остальных пакетов проверяем текущий SDK, места и возможности подключённого Reiwa. Новую сборку нужно проверить отдельно.',
            'Checks the exact panel version for hotfixes. Other packages are checked against the current SDK, slots and connected Reiwa. Verify the new build separately.',
          )}
        </p>
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault()
            if (!valid || save.isPending) return
            select(undefined)
            if (target === draft.trim()) void query.refetch()
            else setTarget(draft.trim())
          }}
        >
          <label className="grid gap-1">
            {w('panel', 'Целевая версия Rezeis', 'Target Rezeis version')}
            <Input
              value={draft}
              aria-invalid={!valid}
              className="max-w-60"
              maxLength={27}
              placeholder={report?.current ?? '0.0.0.0'}
              onChange={(e) => setDraft(e.target.value)}
            />
          </label>
          <Button type="submit" disabled={!valid || save.isPending || query.isFetching}>
            {w('run', 'Проверить', 'Check')}
          </Button>
        </form>
        {!valid && (
          <p role="alert">
            {w('format', 'Введите четыре числа через точку.', 'Enter four numbers separated by dots.')}
          </p>
        )}
        <details className="rounded-lg border p-3">
          <summary className="cursor-pointer font-medium">
            {w('recovery', 'Безопасный запуск', 'Safe startup')}
          </summary>
          <p className="mt-2">
            {w(
              'help',
              'На всех экземплярах API и worker задайте REZEIS_EXTENSIONS_SAFE_MODE=1 и пересоздайте контейнеры. Обычные и изолированные плагины временно не работают. Отключите проблемный пакет, затем снимите флаг и снова пересоздайте контейнеры. Официальный каталог управляется отдельно.',
              'Set REZEIS_EXTENSIONS_SAFE_MODE=1 on every API and worker instance and recreate the containers. Standard and sandbox plugins are paused. Disable the affected package, remove the flag and recreate the containers again. The official catalog is managed separately.',
            )}
          </p>
        </details>
      </section>
      {query.isError ? (
        <p role="alert">{text('loadError')}</p>
      ) : !report ? (
        <p role="status">…</p>
      ) : (
        <>
          {report.recovery && (
            <p role="status" className="flex items-center gap-2 rounded-lg border p-3">
              <ShieldAlert aria-hidden />
              {text('recoveryActive')}
            </p>
          )}
          <div className="space-y-1">
            <h3 className="font-semibold">
              Rezeis {report.current} → {report.target}
            </h3>
            <p className="text-xs text-muted-foreground">
              {w(
                'metrics',
                'Размер всех сохранённых пакетов. Вызовы расчётов текущей ревизии с учётом ожидания, только в этом процессе API. Данные сбрасываются при перезапуске. SDK 3.1 показан в изолированных плагинах.',
                'Size of all retained packages. Calculation calls for this revision include wait time and cover this API process only. Counters reset on restart. See sandbox plugins for SDK 3.1.',
              )}
            </p>
          </div>
          {save.isError && <p role="alert">{text(errorLabel(save.error))}</p>}
          {!report.items.length && <p>{text('noResults')}</p>}
          {report.items.map((row) => {
            const confirming = selected?.id === row.id && selected.generation === row.generation
            return (
              <article
                key={row.id}
                className="space-y-3 rounded-xl border bg-card p-4 [overflow-wrap:anywhere]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong>
                    {row.extensionId} · {row.currentVersion}
                  </strong>
                  <span className="text-xs">
                    {text(row.removed ? 'removed' : row.enabled ? 'enabled' : row.wasm?.autoDisabled ? 'wasmStopped' : 'disabled')}
                  </span>
                </div>
                <p>
                  {row.sdk && 'SDK ' + row.sdk + ' · '}
                  {row.versions ?? 0} {w('archives', 'версий', 'versions')} · {row.bytes ?? 0}{' '}
                  {w('bytes', 'байт', 'bytes')}
                </p>
                {row.usage && <Usage sample={row.usage} />}
                {row.broken && <p role="alert">{text('broken')}</p>}
                {row.required && (
                  <p>
                    {text('requiredPanel')} {row.required}
                  </p>
                )}
                {row.incompatible && <p>{text('incompatible')}</p>}
                {row.waiting && <p>{text('unsupported')}</p>}
                <Conflicts items={row.conflicts} />
                {!row.broken && !row.waiting && !row.incompatible && !row.conflicts?.length && (
                  <p>{w('pass', 'Известных конфликтов нет', 'No known conflicts')}</p>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  {!row.broken && (
                    <Button variant="outline" onClick={() => open(row.id)}>
                      {text('settings')}
                    </Button>
                  )}
                  {row.enabled &&
                    !row.removed &&
                    (confirming ? (
                      <>
                        <p>
                          {w(
                            'revoke',
                            'Отключить и отозвать права этого пакета? Настройки сохранятся.',
                            'Disable and revoke permissions for this package? Settings will be kept.',
                          )}
                        </p>
                        <Button variant="outline" disabled={save.isPending} onClick={() => select(undefined)}>
                          {text('cancel')}
                        </Button>
                        <Button
                          variant="destructive"
                          disabled={save.isPending || query.isFetching}
                          onClick={() => save.mutate(extensionsApi.command(row, { action: 'disable' }))}
                        >
                          {text('disable')}
                        </Button>
                      </>
                    ) : (
                      <Button
                        disabled={save.isPending}
                        variant="outline"
                        onClick={() => {
                          save.reset()
                          select(row)
                        }}
                      >
                        {text('disable')}
                      </Button>
                    ))}
                </div>
              </article>
            )
          })}
        </>
      )}
    </div>
  )
}

function PreviewSelect(props: React.ComponentProps<'select'>) {
  return (
    <span className="relative min-w-0 flex-1">
      <select
        {...props}
        className="w-full min-w-0 appearance-none rounded-md border bg-background p-2 pr-7 text-sm text-foreground"
      />
      <ChevronDown
        aria-hidden
        className="pointer-events-none absolute right-2 top-1/2 size-4 -translate-y-1/2 text-foreground"
      />
    </span>
  )
}

export function PackagePreview({ children }: { children: React.ReactNode }) {
  const { text } = useLabels()
  const [width, setWidth] = useState('')
  const [theme, setTheme] = useState('')
  return (
    <section className="space-y-3">
      <strong className="text-sm">{text('preview')}</strong>
      <div className="flex flex-wrap gap-2">
        <PreviewSelect
          aria-label={text('previewSize')}
          value={width}
          onChange={(e) => setWidth(e.target.value)}
        >
          <option value="">{text('previewFit')}</option>
          {[320, 360, 390, 430, 768].map((n) => (
            <option key={n} value={n}>
              {n} px
            </option>
          ))}
        </PreviewSelect>
        <PreviewSelect
          aria-label={text('previewTheme')}
          value={theme}
          onChange={(e) => setTheme(e.target.value)}
        >
          <option value="">{text('previewAuto')}</option>
          <option value="preview-light">{text('previewLight')}</option>
          <option value="dark">{text('previewDark')}</option>
        </PreviewSelect>
      </div>
      <div className="max-h-[50vh] min-w-0 overflow-auto">
        <div
          data-extension-preview=""
          className={
            theme + ' mx-auto space-y-3 rounded-lg bg-background p-3 text-foreground [overflow-wrap:anywhere]'
          }
          style={{ width: width ? Number(width) : '100%' }}
        >
          {children}
        </div>
      </div>
    </section>
  )
}

export function ArchiveTools({
  row,
  locked,
  onError,
}: {
  row: Detail
  locked: boolean
  onError: (e: unknown) => void
}) {
  const { text } = useLabels()
  const w = useOperationsWords()
  const [target, select] = useState<Archive>()
  const save = useWrite(() => select(undefined), onError)
  if (row.current.manifest.permissions.some((p) => p.startsWith('host.'))) return null
  return (
    <>
      <VersionHistory
        id={row.id}
        current={row.currentVersion}
        generation={row.generation}
        locked={locked || row.enabled || save.isPending}
        onPick={(v) => {
          save.reset()
          select(v)
        }}
      />
      {target && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !save.isPending) select(undefined)
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                {w('restore', 'Восстановить', 'Restore')} · {row.currentVersion} → {target.version}
              </DialogTitle>
              <DialogDescription>
                {w(
                  'confirmVersion',
                  'Восстановить эту версию без включения и выдачи прав? Текущие настройки сохранятся.',
                  'Restore this version without enabling or granting permissions? Current settings will be kept.',
                )}
              </DialogDescription>
            </DialogHeader>
            <code className="break-all text-xs">SHA-256 {target.sha256}</code>
            {save.error && <p role="alert">{text(errorLabel(save.error))}</p>}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={save.isPending}
                onClick={() => select(undefined)}
              >
                {text('cancel')}
              </Button>
              <Button
                type="button"
                disabled={locked || row.enabled || save.isPending || save.isError}
                onClick={() => save.mutate(extensionsApi.command(row, { action: 'rollback', target }))}
              >
                {w('restore', 'Восстановить', 'Restore')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}
