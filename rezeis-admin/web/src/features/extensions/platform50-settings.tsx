import { Doctor90 } from './doctor90'
import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Database, Download, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react'
import { z } from 'zod'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { api } from '@/lib/api'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { extensionsChanged } from './extension-sync'
import { useLabels, useOperationsWords } from './use-extensions'
import { describeOperations90 } from './route-description90'
import { isRead50, type Platform50 } from './platform-spec50'
import { approval60, decision60, initial60 } from './fullstack-policy60'
import { Permissions60, Server60 } from './fullstack-controls60'
import { downloadArchive80, uploadArchive80, type Download80 } from './transfer80'
import { maxArchive70 } from './transfer70'
import { Inbox80 } from './inbox80'
import { Jobs70 } from './jobs70'
import { Amount } from './game-fields'

const count = z.number().nonnegative()
const status = z.object({
  accessUnavailable: z.boolean().optional(), approval: decision60.optional(), generation: z.int(), disabled: z.array(z.string()), quota: z.int(), calls: count, elapsed: count,
  storage: z.object({ version: count, rows: count, bytes: count, maxRows: count, maxBytes: count }),
  connectorExpiresAt: z.int().positive().optional(),
  integrations: z.array(z.object({ alias: z.string(), host: z.string() })).optional(),
  destinations: z.array(z.object({ alias: z.string(), origin: z.string() })),
  deliveries: z.record(z.string(), count),
  recent: z.array(z.object({ event: z.string(), route: z.string(), status: z.string(), attempts: count, createdAt: z.string() })),
  wasm: z.object({ peakPages: count, cpuMs: count, errors: count, calls: count }).nullable(),
})
type Target = { alias: string; url: string; secret: string }
type Props = { sdkVersion?: string; sdk70?: boolean; simple?: boolean; id: string; generation: number; app: Platform50; places?: readonly string[]; enabled: boolean; approved: boolean; locked: boolean }
const base = (id: string) => '/admin/extensions/installations/' + id + '/platform'

export function PlatformSettings(props: Props) {
  const { text } = useLabels()
  const { id, generation } = props
  const read = useQuery({
    queryKey: [...adminQueryKeys.extensions.all, 'platform', id, generation], gcTime: 0, retry: false,
    queryFn: async ({ signal }) => status.parse((await api.get(base(id), { signal })).data),
  })
  if (read.isError || (read.data && read.data.generation !== generation)) return <div role="alert">
    {text('loadError')} <Button type="button" onClick={() => void read.refetch()}>{text('retry')}</Button>
  </div>
  if (!read.data) return <p role="status">{text('checking')}</p>
  return <Controls key={id + ':' + generation} {...props} data={read.data} refresh={() => void read.refetch()} />
}

function Lease90({expires}:{expires:number}) {
  const {locale}=useLabels()
  const [expired,mark]=useState(()=>expires<=Date.now())
  useEffect(()=>{
    if (expired) return
    const handle=window.setTimeout(()=>mark(true), Math.max(0,expires-Date.now()))
    return ()=>window.clearTimeout(handle)
  },[expired,expires])
  return <p role="status">{locale==='ru'?(expired?'Срок доступа истёк':'Доступ к данным до'):(expired?'Access expired':'Data access until')} · {new Date(expires).toLocaleString(locale)}</p>
}

function Controls({ sdkVersion, sdk70, simple, id, generation, app, places, enabled, locked, approved, data, refresh }: Props & {
  data: z.infer<typeof status>; refresh: () => void
}) {
  const t = useOperationsWords()
  const { text, locale } = useLabels()
  const client = useQueryClient()
  const [options, setOptions] = useState(() => initial60(app, data.approval, places))
  const fullstack = app.fullstack ? approval60(app, options, places) : undefined
  const [disabled, setDisabled] = useState(data.disabled)
  const [quota, setQuota] = useState(data.quota)
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [file, setFile] = useState<File>()
  const resume = useRef<Download80 | undefined>(undefined)
  const [restart, setRestart] = useState(false)
  const [progress, setProgress] = useState<number>()
  const [connections, setConnections] = useState<Target[]>([])
  const connector = app.fullstack?.connector
  const [minutes, setMinutes] = useState<number>()
  const connected = connector && connections.some(d => d.alias===connector.route)
  const [targets, setTargets] = useState<Target[]>([])
  const aliases = [...new Set(app.routes.flatMap(r => r.webhook && !disabled.includes(r.name) ? [r.webhook] : []))]
  const blocked = enabled || locked || busy
  const storage = data.storage
  const endpoints = targets.filter(d => aliases.includes(d.alias) && (d.url || d.secret))
  const valid = (!connected || (minutes!==undefined && Number.isInteger(minutes) && minutes>=5 && minutes<=connector.ttlMinutes)) && fullstack !== null && quota >= 1 && quota <= 120 && Number.isInteger(quota) &&
    [...endpoints, ...connections].every(d => d.url.startsWith('https://') && /^[a-zA-Z0-9_=-]{32,128}$/.test(d.secret))
  const states: Record<string, string> = {
    queued: t('queue', 'В очереди', 'Queued'), delivered: t('sent', 'Доставлено', 'Delivered'),
    failed: t('failed', 'Ошибка', 'Failed'), canceled: t('canceled', 'Отменено', 'Canceled'),
  }
  async function submit(action: 'archive' | 'export' | 'restore' | 'erase' | 'configure') {
    if (blocked || (action !== 'export' && action !== 'archive' && !confirm)) return
    setBusy(true)
    try {
      if (action === 'export' || action === 'archive') {
        const { data: bytes } = action === 'archive'
          ? { data: await downloadArchive80(base(id),generation,resume,setProgress) }
          : await api.post<Blob>(base(id), { action, generation }, { responseType: 'blob' })
        const url = URL.createObjectURL(bytes)
        const link = document.createElement('a')
        link.href = url
        link.download = id + (action === 'archive' ? '.rzx70' : '.rzxdata')
        link.click()
        setTimeout(() => URL.revokeObjectURL(url), 10000)
        return
      }
      if (action === 'restore' && file && file.name.toLowerCase().endsWith('.rzx70')) {
        resume.current=undefined
        if (!await uploadArchive80(base(id), generation, file, setProgress,
          () => window.confirm(t('apply80','Все части загружены. Проверить копию и заменить данные?','All parts uploaded. Verify and replace data?')), restart)) return
        setFile(undefined)
      } else if (action === 'restore' && file) {
        const form = new FormData()
        form.append('file', file)
        form.append('generation', String(generation))
        form.append('confirm', 'true')
        await api.post(base(id) + '/restore', form, { timeout: 95000 })
      } else {
        await api.post(base(id), { action, generation, confirm: true,
          ...(action === 'configure' && { endpoints, disabled, quota, ...(fullstack && { fullstack: { ...fullstack, ...(connected && {connectorMinutes: minutes}), ...(connections.length && { integrations: connections }) } }) }) })
      }
      toast.success(text('saved'))
    } catch { toast.error(t('platformError', 'Проверьте версию, параметры и права доступа.', 'Check the revision, settings and permissions.')) }
    finally {
      setRestart(false)
      setProgress(undefined)
      setBusy(false)
      setConfirm(false)
      if (action !== 'export' && action !== 'archive') await extensionsChanged(client)
    }
  }
  return <section className="min-w-0 space-y-4 text-sm">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="flex items-center gap-2 font-semibold"><Database className="size-4" aria-hidden />{sdk70 ? 'Plugin SDK ' + (sdkVersion ?? '7.0') : app.fullstack ? 'FullStack Platform · SDK 6.0' : 'Developer Platform · SDK 5.0'}</h3>
      <Button type="button" variant="outline" disabled={busy} onClick={refresh}><RefreshCw className="size-4" />{t('refresh50','Обновить','Refresh')}</Button>
    </header>
    {data.accessUnavailable && <p role="alert" className="rounded-xl border p-3">{t('invalidAccess70',
      'Не удалось проверить сохранённые подключения. Отключите расширение и заново сохраните доступ и адреса перед включением.',
      'Saved connections could not be verified. Disable the extension and save its access and destinations again before enabling it.')}</p>}
    <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {[
        [t('data50','Строки','Rows'), storage.rows + ' / ' + (storage.maxRows || app.storage.maxRows)],
        [t('size50','Данные, КиБ','Data, KiB'), Math.ceil(storage.bytes / 1024) + ' / ' + Math.floor((storage.maxBytes || app.storage.maxBytes) / 1024)],
        [t('api50','Вызовы API за сутки','API calls in 24 h'), data.calls + ' · ' + data.elapsed + ' ms'],
        ['WASM · CPU / RAM', Math.round(data.wasm?.cpuMs ?? 0) + ' ms / ' + (data.wasm?.peakPages ?? 0) * 64 + ' KiB'],
      ].slice(0, simple ? 3 : undefined).map(([label, value]) => <div key={label} className="rounded-xl border bg-card p-4">
        <dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-1 font-medium tabular-nums">{value}</dd>
      </div>)}
    </dl>
    <details className="rounded-xl border p-4">
      <summary className="cursor-pointer font-medium">PostgreSQL · v{app.storage.version} · {app.storage.tables.length} {t('tables50','табл.','tables')}</summary>
      {app.storage.tables.map(table => <div key={table.name} className="mt-3 break-words border-t pt-2">
        <code>{table.name}</code><p className="text-xs text-muted-foreground">{table.columns.map(c => c.name + ' · ' + c.type +
          (c.references ? ' → ' + c.references : '') + (table.indexes?.includes(c.name) ? ' [index]' : '')).join(', ')}</p>
      </div>)}
    </details>
    <p className="text-muted-foreground">{enabled ? text(simple ? 'appDisable' : 'bizNeedDisable') : approved ?
      t('routeHelp','Снимите отметку, чтобы отключить отдельный метод или обработчик.','Uncheck a method or handler to disable it.') :
      simple ? text('appHint') : t('approve50','Сначала сохраните разрешения и лимиты наград во вкладке экономики.','Save permissions and reward limits on the economy tab first.')}</p>
    {enabled && app.fullstack?.service && data.approval?.control &&
      <Server60 url={base(id)} generation={generation} locked={locked || busy} />}
    <fieldset disabled={blocked || !approved} className="space-y-3">
      {app.fullstack && <Permissions60 installationId={id} app={app} places={places} enabled={enabled} options={options} set={setOptions} />}
      <Amount label={t('quota50','Запросов в минуту на участника','Requests per member per minute')} value={quota} min={1} max={120} set={setQuota} />
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline"
          onClick={() => setDisabled(app.routes.filter(r => !isRead50(r) || r.webhook).map(r => r.name))}>
          {t('onlyRead50','Только чтение','Read only')}</Button>
        <Button type="button" size="sm" variant="outline"
          onClick={() => setDisabled(app.routes.filter(r => r.scope === 'shared' || r.webhook).map(r => r.name))}>
          {t('onlySelf50','Личные данные','Personal data')}</Button>
        <Button type="button" size="sm" variant="outline" onClick={() => setDisabled([])}>
          {t('all50','Все методы','All methods')}</Button>
      </div>
      <p className="text-xs text-muted-foreground">{t('scope50',
        'Выбор действует только на методы и обработчики хранилища. Начисления и списания регулируются отдельно.',
        'This selection only applies to storage methods and hooks. Rewards and debits have separate controls.')}</p>
      <div className="grid gap-2 lg:grid-cols-2">
        {app.routes.map(r => <label key={r.name} className="flex min-w-0 gap-3 rounded-lg border p-3 has-checked:bg-muted/40">
          <input type="checkbox" checked={!disabled.includes(r.name)} onChange={event => setDisabled(event.target.checked ?
            disabled.filter(d => d !== r.name) : [...disabled, r.name])} />
          <span className="min-w-0 [overflow-wrap:anywhere]"><strong>{r.name}</strong> · {r.trigger}
            <span className="block text-xs text-muted-foreground">{r.scope === 'shared' ? t('shared50','Общие','Shared') : t('personal50','Личные','Personal')}
              {' · '}{isRead50(r) ? t('read50','Чтение','Read') : t('write50','Изменение','Write')}{' · '}{describeOperations90(r,locale==='ru')}</span>
          </span>
        </label>)}
      </div>
      {app.fullstack?.integrations?.map(method => {
        const target = connections.find(t => t.alias === method.route)
        const update = (patch: Partial<Target>) => setConnections(list => list.map(t =>
          t.alias === method.route ? { ...t, ...patch } : t))
        return <section className="space-y-3 rounded-xl border p-4 [overflow-wrap:anywhere]" key={method.route}>
          <label className="flex items-center gap-2 font-semibold">
            <input type="checkbox" checked={!!target} onChange={event => setConnections(event.target.checked
              ? [...connections, { alias: method.route, url: '', secret: '' }]
              : connections.filter(t => t.alias !== method.route))} />
            {t('external70','Подключить внешний API','Connect external API')} · {method.route}
          </label>
          <p>POST ({method.fields.join(', ')}) → {method.result.join(', ')}</p>
          <p className="text-muted-foreground">{t('externalHelp70',
            'Участник сможет передавать эти поля внешнему сервису. Используйте отдельный секрет подписи. Без адреса метод недоступен.',
            'Members can send these fields to the external service. Use a separate signing secret. No endpoint means no access.')}</p>
          {target && connector && connector.route===method.route && <label className="block">
            {t('lease90','Срок доступа к данным в минутах','Data access duration in minutes')} · 5–{connector.ttlMinutes}
            <Input required type="number" min={5} max={connector.ttlMinutes} value={minutes??''} onChange={event=>setMinutes(event.target.value ? Number(event.target.value) : undefined)} />
            <span className="text-muted-foreground">{t('leaseHelp90','Срок начинается при сохранении. Автоматического продления нет. Для нового доступа введите адрес, секрет и срок заново.','Starts when saved. No automatic renewal. Re-enter the endpoint, secret and duration to grant access again.')}</span>
          </label>}
          {target && <div className="grid gap-3 lg:grid-cols-2">
            <label>HTTPS URL<Input type="url" maxLength={512} value={target.url} autoComplete="off"
              onChange={e => update({ url: e.target.value })} /></label>
            <label>{t('sign50','Секрет подписи','Signing secret')}<Input type="password" autoComplete="new-password" maxLength={128}
              value={target.secret} onChange={e => update({ secret: e.target.value })} /></label>
          </div>}
        </section>
      })}
      {!!aliases.length && <div className="space-y-3 rounded-xl border p-4">
        <h4 className="font-medium">Webhooks · HTTPS</h4>
        <p>{t('safeHook','Только адрес HTTPS без параметров и отдельный секрет из 32–128 символов. Пустые поля отключают доставку. Повторное сохранение заменит все адреса.',
          'Use HTTPS without a query and a separate 32–128 character secret. Blank fields disable delivery. Saving replaces all destinations.')}</p>
        {aliases.map(alias => {
          const target = targets.find(v => v.alias === alias) ?? { alias, url: '', secret: '' }
          const update = (patch: Partial<Target>) => setTargets([...targets.filter(v => v.alias !== alias), { ...target, ...patch }])
          return <div key={alias} className="grid gap-2 sm:grid-cols-2">
            <label>{alias} · HTTPS<Input type="url" maxLength={512} value={target.url} placeholder="https://hooks.example.org/events"
              autoComplete="off" onChange={event => update({ url: event.target.value })} /></label>
            <label>{t('sign50','Секрет подписи','Signing secret')}<Input type="password" autoComplete="new-password" maxLength={128}
              value={target.secret} onChange={event => update({ secret: event.target.value })} /></label>
          </div>
        })}
      </div>}
    </fieldset>
    {data.connectorExpiresAt && <Lease90 key={data.connectorExpiresAt} expires={data.connectorExpiresAt} />}
    {enabled && app.fullstack && !locked && <Doctor90 scope={{id,generation}} />}
    {data.integrations?.map(item => <p className="break-all" key={item.alias}>{item.alias} → {item.host}</p>)}
    {app.fullstack?.forms && <div className="space-y-2 rounded-xl border p-3">
      <strong>{t('forms80','Формы кабинета','Cabinet forms')}</strong>
      {app.fullstack.forms.map(f=><div key={f.id}>
        <bdi>{f.title[locale]}</bdi> · {f.route??t('local80','только панель','panel only')}
        <p className="text-sm text-muted-foreground">{f.fields.map(field=>field.label[locale]+(field.required?' *':'')).join(' · ')}</p>
      </div>)}
      {enabled&&<Inbox80 workflow={sdkVersion==='9.0'} key={id+':'+generation} forms={app.fullstack.forms} base={base(id)} generation={generation} locked={locked||busy}/>}
    </div>}
    {enabled && (app.fullstack?.events || app.fullstack?.calendar) && <Jobs70 locked={locked || busy} id={id} generation={generation} enabled={enabled} />}
    {data.destinations.map(d => <p key={d.alias} className="break-all">{d.alias} → {d.origin}</p>)}
    <details className="rounded-xl border p-4">
      <summary className="cursor-pointer">{t('deliver50','Доставка за неделю','Deliveries in 7 days')} · {Object.values(data.deliveries).reduce((a,b) => a+b, 0)}</summary>
      {data.recent.map((d,i) => <p key={i} className="mt-2 break-all">{new Date(d.createdAt).toLocaleString(locale)} · {d.route} · {d.event} · {states[d.status]} ({d.attempts})</p>)}
    </details>
    {!enabled && <fieldset disabled={blocked} className="space-y-4 rounded-xl border bg-card p-4">
      <label className="flex items-center gap-2"><input type="checkbox" checked={confirm} onChange={event => setConfirm(event.target.checked)} />
        {t('confirm50','Подтверждаю изменения для этой версии','Confirm changes for this revision')}</label>
      <Button type="button" disabled={!approved || !valid || !confirm} onClick={() => void submit('configure')}>
        <ShieldCheck className="size-4" />{t('save50','Сохранить доступ','Save access')}</Button>
      <h4 className="border-t pt-3 font-semibold">{t('backup50','Данные расширения','Extension data')}</h4>
      <p className="text-muted-foreground">{t('copy50','Копия содержит данные участников. Храните её в защищённом месте. Восстановление заменит таблицы этой установки. Журнал начислений не изменится.',
        'The backup contains member data. Keep it private. Restoring replaces the tables of this installation. The reward ledger is preserved.')}</p>
      <Button variant="outline" type="button" disabled={!storage.version} onClick={() => void submit('archive')}><Download className="size-4" />
        {t('archive70','Скачать зашифрованную копию','Download encrypted backup')} · .rzx70</Button>
      <p className="text-muted-foreground">{t('restoreKey70',
        'До 300 МиБ. Для восстановления нужны эта установка и исходный ключ панели. Старый формат .rzxdata без шифрования ограничен 16 МиБ.',
        'Up to 300 MiB. Restoring requires this installation and the original panel key. Legacy unencrypted .rzxdata files are limited to 16 MiB.')}</p>
      <p className="text-muted-foreground">{t('resumeDownload80',
        'После обрыва снова нажмите «Скачать» в этой вкладке в течение 10 минут. Закрытие вкладки сбрасывает прогресс скачивания.',
        'If interrupted, click Download again in this tab within 10 minutes. Closing the tab resets download progress.')}</p>
      {file?.name.toLowerCase().endsWith('.rzx70') && <>
        <p>{t('resume80','После обрыва выберите ту же копию в течение 10 минут. Проверка и замена данных начнутся после отдельного подтверждения.',
          'After a disconnect, select the same file within 10 minutes. Verification and replacement require separate confirmation.')}</p>
        <label><input type="checkbox" checked={restart} onChange={ev => setRestart(ev.target.checked)} /> {t('restart80','Загрузить с начала','Restart transfer')}</label>
      </>}
      {progress !== undefined && <div role="status">{progress>100 ? t('checking80','Проверяем копию и применяем изменения…','Verifying backup and applying changes…') : progress+'%'}
        <progress className="w-full" max={100} value={progress>100 ? undefined : progress} /></div>}
      <Button variant="outline" type="button" disabled={!storage.version || storage.bytes >= 16 * 1024 * 1024} onClick={() => void submit('export')}><Download className="size-4" />
        {t('export50','Скачать копию','Download backup')} · .rzxdata</Button>
      <Input type="file" accept=".rzxdata,.rzx70" aria-label={t('backupFile50','Файл копии','Backup file')} onChange={event => setFile(event.target.files?.[0])} />
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" disabled={!confirm || !file || file.size > (file.name.toLowerCase().endsWith('.rzx70') ? maxArchive70 : 16 * 1024 * 1024)}
          onClick={() => { if (file?.name.toLowerCase().endsWith('.rzx70') || window.confirm(t('restoreConfirm50','Заменить данные расширения из копии?','Replace extension data from this backup?'))) void submit('restore') }}>
          {t('restore50','Восстановить','Restore')}</Button>
        <Button type="button" variant="destructive" disabled={!confirm || !storage.version}
          onClick={() => { if (window.confirm(t('eraseConfirm50','Безвозвратно удалить таблицы этого расширения?','Permanently delete the tables of this extension?'))) void submit('erase') }}>
          <Trash2 className="size-4" />{t('erase50','Удалить данные','Erase data')}</Button>
      </div>
    </fieldset>}
  </section>
}
