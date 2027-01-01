import { useMutation } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { useLabels } from './use-extensions'

const labels = {
  permissions: ['Разрешения', 'Permissions'],
  placements: ['Размещение', 'Placements'],
  tables: ['Таблицы', 'Tables'],
  columns: ['Столбцы', 'Columns'],
  indexes: ['Индексы', 'Indexes'],
  external: ['Внешние вызовы', 'External calls'],
  forms: ['Формы', 'Forms'],
}
type Report = {
  status: 'none' | 'blocked' | 'passed'
  from: string
  to: string
  rows: number
  sample?: boolean
  volumes?: { table:string; rows:number; bytes:number; copied:number }[]
  before: number[]
  after: number[]
  changes: { kind: keyof typeof labels; added: string[]; removed: string[] }[]
  hosts: string[]
}

export function Trial80({
  id,
  generation,
  version,
  sha256,
  file,
  disabled,
}: {
  id: string
  generation: number
  version: string
  sha256: string
  file?: File
  disabled?: boolean
}) {
  const { locale } = useLabels()
  const i = locale === 'ru' ? 0 : 1
  const t = (ru: string, en: string) => (i ? en : ru)
  const identity = [id,generation,version,sha256].join('/')
  const trial = useMutation({
    mutationFn: async (sample:boolean) => {
      const form = new FormData()
      if (sample) form.append('sample','true')
      if (file) form.append('file', file)
      form.append('version', version)
      form.append('sha256', sha256)
      form.append('generation', String(generation))
      const response = await api.post<Report>('/admin/extensions/installations/' + id + '/trial', form, { timeout: 100000 })
      return { identity, report: response.data }
    },
    gcTime: 0,
    retry: false,
  })
  const r = !trial.isPending && !disabled && trial.data?.identity === identity ? trial.data.report : undefined
  return (
    <section className="space-y-2 text-sm [overflow-wrap:anywhere]">
      <div className="flex flex-wrap gap-2">
      <Button size="sm" type="button" variant="outline" disabled={disabled || trial.isPending}
        onClick={() => trial.mutate(true)}>
        {t('Проверить выборку','Test a sample')}
      </Button>
      <Button
        size="sm"
        type="button"
        variant="outline"
        disabled={disabled || trial.isPending}
        onClick={() => trial.mutate(false)}
      >
        {trial.isPending ? t('Проверяем…', 'Checking…') : t('Репетиция на копии', 'Test on a copy')}
      </Button>
      </div>
      {trial.isError && (
        <p role="alert">
          {t('Отключите расширение и проверьте версию.', 'Disable the extension and check its version.')}
        </p>
      )}
      {r && (
        <div role="status" className="space-y-2 rounded-lg border p-3">
          <strong>
            {r.sample ? t('Выборка','Sample') : t('Полная копия','Full copy')} · {r.from} → {r.to} ·{' '}
            {r.status === 'passed'
              ? t('Перенос и возврат проверены', 'Migration and return verified')
              : r.status === 'none'
                ? t('Без таблиц', 'No storage')
                : t('Перенос или возврат невозможен', 'Migration or return blocked')}
          </strong>
          <p>
            {t('Строк в копии', 'Copied rows')} · {r.rows} · {t('Лимит строк и байтов', 'Row and byte limits')} ·{' '}
            {r.before.join(' / ')} → {r.after.join(' / ')}
          </p>
          {r.sample && <p className="text-muted-foreground">{t(
            'По 32 записи на таблицу и связанные строки. Перед обновлением проверьте полную копию.',
            'Up to 32 rows per table plus linked records. Run a full trial before upgrading.')}</p>}
          {!!r.volumes?.length && <details>
            <summary>{t('Объём данных по таблицам','Storage by table')}</summary>
            <dl className="mt-2 grid gap-2">
              {r.volumes.map(item=><div key={item.table} className="rounded-lg bg-muted p-2">
                <dt><code>{item.table}</code></dt>
                <dd className="text-xs tabular-nums text-muted-foreground">
                  {t('Строк','Rows')} · {item.rows.toLocaleString(locale)} · {item.bytes.toLocaleString(locale)} B ·{' '}
                  {t('Проверено','Copied')} · {item.copied.toLocaleString(locale)}
                </dd>
              </div>)}
            </dl>
          </details>}
          {r.changes.map((c) => (
            <details key={c.kind}>
              <summary>
                {labels[c.kind][i]} · +{c.added.length} −{c.removed.length}
              </summary>
              {!!c.added.length && <p>+ {c.added.join(', ')}</p>}
              {!!c.removed.length && <p>− {c.removed.join(', ')}</p>}
            </details>
          ))}
          {!!r.hosts.length && (
            <p>
              {t('Прежние домены', 'Previous domains')} · {r.hosts.join(', ')}
            </p>
          )}
          <p className="text-muted-foreground">
            {t(
              'Проверяется схема данных. Код не запускается. Для подключения адресов и выдачи прав нужно отдельное подтверждение.',
              'Only the data schema is tested. No code runs. Destinations and permissions need separate approval.',
            )}
          </p>
        </div>
      )}
    </section>
  )
}
