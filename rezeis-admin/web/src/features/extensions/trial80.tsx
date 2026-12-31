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
  const trial = useMutation({
    mutationFn: async () => {
      const form = new FormData()
      if (file) form.append('file', file)
      form.append('version', version)
      form.append('sha256', sha256)
      form.append('generation', String(generation))
      return (
        await api.post<Report>('/admin/extensions/installations/' + id + '/trial', form, { timeout: 100000 })
      ).data
    },
    gcTime: 0,
    retry: false,
  })
  const r = trial.data
  return (
    <section className="space-y-2 text-sm [overflow-wrap:anywhere]">
      <Button
        size="sm"
        type="button"
        variant="outline"
        disabled={disabled || trial.isPending}
        onClick={() => trial.mutate()}
      >
        {trial.isPending ? t('Проверяем…', 'Checking…') : t('Репетиция на копии', 'Test on a copy')}
      </Button>
      {trial.isError && (
        <p role="alert">
          {t('Отключите расширение и проверьте версию.', 'Disable the extension and check its version.')}
        </p>
      )}
      {r && (
        <div role="status" className="space-y-2 rounded-lg border p-3">
          <strong>
            {r.from} → {r.to} ·{' '}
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
