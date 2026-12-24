import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ChevronDown, Link2 } from 'lucide-react'
import { toast } from 'sonner'
import api from '@/lib/api'
import { activeLocale } from '@/lib/utils'
import { useHasPermission } from '@/features/rbac'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'

interface Options {
  enabled: boolean
  reminders: boolean
  renewals: boolean
  supportUrl: string | null
  leadHours: number
  retentionDays: number
  intervalSeconds: number
  revision: number
}
interface Status {
  configured: boolean
  project: string
  queued: number
  bound: number
  revoking: number
  lastRunAt: string | null
  lastFailed: boolean
  settings: Options
}
const key = ['neix-connect', 'settings'] as const
const url = '/admin/neix-connect'

export function NeixConnectCard() {
  const { t } = useTranslation()
  const ru = activeLocale() === 'ru-RU'
  const text = (id: string, russian: string, english: string) =>
    t('neixConnect.' + id, { defaultValue: ru ? russian : english })
  const canEdit = useHasPermission('settings', 'edit')
  const cache = useQueryClient()
  const [draft, setDraft] = useState<Options | null>(null)
  const [open, setOpen] = useState(false)
  const { data } = useQuery({
    queryKey: key, queryFn: async () => (await api.get<Status>(url)).data, retry: false,
    refetchInterval: open ? 30000 : false,
  })
  const save = useMutation({
    mutationFn: async (value: Options) => (await api.patch<Status>(url, value)).data,
    onSuccess: (value) => {
      cache.setQueryData(key, value)
      setDraft(null)
      toast.success(text('saved', 'Настройки NEIX сохранены', 'NEIX settings saved'))
    },
    onError: () => {
      void cache.invalidateQueries({ queryKey: key })
      toast.error(text('failed', 'Не удалось сохранить. Проверьте значения и обновите настройки.', 'Check your entries and refresh settings.'))
    },
  })
  if (!data?.configured || !data.settings) return null
  const settings = draft ?? data.settings
  const stale = settings.revision !== data.settings.revision
  const switches = [
    ['enabled', text('enable', 'Разрешить подключение NEIX', 'Enable NEIX Connect')],
    ['renewals', text('renew', 'Разовые платежи за продление', 'One-time renewal payments')],
    ['reminders', text('reminders', 'Напоминания об окончании подписки', 'Subscription expiry reminders')],
  ] as const
  const ranges = [
    ['leadHours', text('hours', 'За сколько часов напомнить', 'Reminder lead time in hours'), 1, 168],
    ['intervalSeconds', text('seconds', 'Интервал сверки в секундах', 'Sync interval in seconds'), 15, 3600],
    ['retentionDays', text('days', 'Хранить историю в днях', 'History retention in days'), 30, 365],
  ] as const
  const support = settings.supportUrl?.trim()
  let cleanSupport: string | null = null
  try {
    const target = support ? new URL(support) : null
    if (target?.protocol === 'https:' && !target.username && !target.password) cleanSupport = target.href
  } catch { /* Leave the draft editable until the URL is complete. */ }
  const valid = ranges.every(([field, , min, max]) =>
    Number.isInteger(settings[field]) && settings[field] >= min && settings[field] <= max)
    && (!support || (cleanSupport !== null && cleanSupport.length <= 512))
  return (
    <details className="group rounded-xl border bg-card" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="flex cursor-pointer flex-wrap items-center gap-2 p-4 text-sm">
        <Link2 className="size-4" aria-hidden />
        <span className="font-semibold">NEIX Connect</span>
        <span className="text-muted-foreground">{data.project} · {data.settings.enabled
          ? text('on', 'Включено', 'Enabled') : text('off', 'Выключено', 'Disabled')}</span>
        <ChevronDown aria-hidden className="ml-auto size-4 group-open:rotate-180" />
      </summary>
      <div className="space-y-4 border-t p-4 text-sm">
        <p className="text-muted-foreground">
          {text('bound', 'Привязок', 'Bindings')} {data.bound} · {text('waiting', 'В очереди', 'Queued')} {data.queued} ·
          {' '}{text('revoking', 'Ждут отзыва', 'Pending revocation')} {data.revoking}
          {data.lastRunAt && <> · {text('last', 'Последняя сверка', 'Last sync')} {new Date(data.lastRunAt).toLocaleString(activeLocale())}</>}
        </p>
        {data.lastFailed && <p role="alert">{text('retry', 'Сверка прошла с ошибкой. Проверьте ключ проекта и доступ к NEIX.', 'Sync failed. Check project credentials and connectivity.')}</p>}
        <fieldset disabled={!canEdit || save.isPending} className="grid gap-4 md:grid-cols-3">
          {switches.map(([field, label]) => (
            <label key={field} className="flex items-center gap-2">
              <Switch checked={settings[field]} onCheckedChange={(checked) => setDraft({ ...settings, [field]: checked })} />
              {label}
            </label>
          ))}
          {ranges.map(([field, label, min, max]) => (
            <label key={field} className="grid gap-1">
              {label} ({min}–{max})
              <Input type="number" min={min} max={max} value={settings[field] || ''}
                onChange={(e) => setDraft({ ...settings, [field]: Number(e.target.value) })} />
            </label>
          ))}
          <label className="grid gap-1 md:col-span-3">
            {text('support', 'Открытая ссылка поддержки (HTTPS, необязательно)', 'Public support link (HTTPS, optional)')}
            <Input type="url" maxLength={512} value={settings.supportUrl ?? ''}
              onChange={(e) => setDraft({ ...settings, supportUrl: e.target.value || null })} />
          </label>
        </fieldset>
        <p className="text-muted-foreground">{text('hint',
          'Отключение закроет сеансы NEIX и приостановит обмен. Привязки останутся. Ключи задаются на сервере.',
          'Disabling closes NEIX sessions and pauses sync. Bindings remain. Keys are configured on the server.')}</p>
        {stale && <p role="alert">{text('stale', 'Настройки уже изменились. Сбросьте черновик.', 'Settings changed. Discard the draft to reload.')}</p>}
        {canEdit && <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={!draft || !valid || stale || save.isPending}
            onClick={() => save.mutate({ ...settings, supportUrl: cleanSupport })}>
            {text('save', 'Сохранить NEIX', 'Save NEIX settings')}
          </Button>
          <Button type="button" variant="outline" disabled={!draft || save.isPending} onClick={() => setDraft(null)}>
            {text('reset', 'Сбросить черновик', 'Discard draft')}
          </Button>
        </div>}
      </div>
    </details>
  )
}
