import type { Archive, Preflight } from './operations-data'
import { PackagePreview, PreflightNotes, VersionHistory } from './operations-view'
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Copy, FileUp, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { StepUpField, useStepUpFactor, stepUpRefusalMessage } from '@/features/auth/step-up-field'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { api } from '@/lib/api'
import { copyTextToClipboard } from '@/lib/copy-to-clipboard'

const url = '/admin/extensions/hot'
const key = ['extensions','hot'] as const
type Text = { ru: string; en: string }
type Operation = 'premium.status' | 'native.summary'
type Entry = {
  extensionId: string; generation: number; version: string; sha256: string; publisher: string
  title: Text; message: Text; operations: Operation[]; permissions: string[]
  preview?: {action:Text; inputs:{ label:Text; initial:number }[]; outputs:{label:Text}[]}
  preflight?: Preflight; currentVersion?: string
}
type Row = Entry & {
  installationId: string; enabled: boolean; removed: boolean; previousVersion?: string
  unavailable?: boolean; profile?: { ownerId: string }
}
type Intent = { action:'install'; item:Entry; file:string } |
  { action:'activate'|'disable'|'rollback'|'remove'|'purge'; item:Row; target?:Archive }

function useWords() {
  const { t,i18n } = useTranslation()
  const locale: keyof Text = i18n.language.startsWith('ru') ? 'ru' : 'en'
  return { locale, w:(name:string, ru:string, en:string) =>
    t('extensions.hot.' + name, { defaultValue: locale === 'ru' ? ru : en }) }
}

function useNames() {
  const { w } = useWords()
  return {
    install:w('install','Установить','Install'), activate:w('activate','Включить','Enable'),
    disable:w('disable','Отключить','Disable'), rollback:w('rollback','Откатить','Roll back'),
    remove:w('remove','Удалить с сохранением','Remove and keep data'), purge:w('purge','Удалить навсегда','Erase permanently'),
    'sandbox.execute':w('sandbox','Расчёт в отдельном процессе','Isolated calculation'),
    'sandbox.admin.dashboard':w('dashboard','Карточка на главной панели','Dashboard card'),
    'sandbox.cabinet.profile':w('profile','Вкладка в профиле клиента','Subscriber profile tab'),
    'broker.premium.status':w('plan','Статус тарифа и оставшиеся дни','Plan status and days left'),
    'broker.native.summary':w('counts','Сводка устройств одного домена','Device totals for one domain'),
  }
}

function Confirm({ intent, close }: { intent: Intent; close: () => void }) {
  const { locale, w } = useWords()
  const names = useNames()
  const { t } = useTranslation()
  const factor = useStepUpFactor()
  const cache = useQueryClient()
  const [secret,setSecret] = useState('')
  const [error,setError] = useState('')
  const [busy,setBusy] = useState(false)
  const { item, action } = intent
  const { generation, sha256 } = item
  const consequence = action === 'purge'
    ? w('lost','Файлы и настройки этой установки будут удалены без восстановления. Журнал останется.','This permanently erases the files and settings for this installation. The audit log remains.')
    : action === 'activate'
      ? w('allow','Подтвердите каждое из перечисленных прав. Данные провайдера видит только владелец.','Approve the listed permissions. Only the owner sees provider data.')
      : action === 'remove' ? w('restore','Для восстановления понадобится тот же файл.','Restoring this installation requires the same file.')
      : w('paused','Плагин будет отключён. Для включения понадобится заново подтвердить права.','The plugin will be disabled. Approve permissions again to enable it.')
  async function submit() {
    if (busy || !secret) return
    const credential = { [factor === 'totp' ? 'confirmCode' : 'confirmPassword']:secret }
    setBusy(true)
    setSecret('')
    setError('')
    try {
      if (intent.action === 'install') {
        await api.post(url + '/install', { file:intent.file, approval:{generation,sha256}, ...credential },{ submitsCredential:true })
      } else {
        const command = { action, generation, ...(action === 'activate' && { grants:item.permissions, sha256 }),
          ...(action === 'rollback' && intent.target && { target:intent.target }),
          ...(action === 'purge' && { confirm:'erase-local-data' }) }
        await api.post(url + '/' + intent.item.installationId + '/command', {command,...credential},{ submitsCredential:true })
      }
      await Promise.all([cache.invalidateQueries({queryKey:key}),cache.invalidateQueries({queryKey:adminQueryKeys.extensions.all})])
      close()
      toast.success(w('saved','Изменения сохранены','Changes saved'))
    } catch (e) {
      setError(stepUpRefusalMessage(e,t) ?? w('stale','Откройте список заново и проверьте версию и права.','Reopen the list and check the version and permissions.'))
      void cache.invalidateQueries({queryKey:key})
    } finally { setBusy(false) }
  }
  return <Dialog open onOpenChange={v => { if (!v && !busy) close() }}>
    <DialogContent className="max-h-[90dvh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>{names[action]} · <bdi>{item.title?.[locale] ?? item.extensionId}</bdi></DialogTitle>
        <DialogDescription>{consequence}</DialogDescription>
      </DialogHeader>
      <p className="break-all text-sm">{item.extensionId} · {item.version}
        {intent.action === 'rollback' && ' → ' + (intent.target?.version ?? intent.item.previousVersion)}</p>
      {intent.action === 'rollback' && intent.target &&
        <code className="break-all text-xs">SHA-256 · {intent.target.sha256}</code>}
      {action === 'install' && <>
        <PreflightNotes data={item.preflight}/>
        {item.currentVersion && <p>{item.currentVersion} → {item.version}</p>}
        {item.preview && <PackagePreview>
          <strong>{item.title[locale]}</strong>
          <p>{item.message[locale]}</p>
          {item.preview.inputs.map((field,i)=><div key={i}>{field.label[locale]} · {field.initial}</div>)}
          <Button type="button" disabled>{item.preview.action[locale]}</Button>
          {item.preview.outputs.map((field,i)=><div key={i}>{field.label[locale]} · —</div>)}
        </PackagePreview>}
      </>}
      {(action === 'install' || action === 'activate') && <>
        <p className="text-sm">{item.message[locale]}</p>
        <ul className="space-y-1 text-sm">{item.permissions.map(p =>
          <li key={p}>✓ {names[p as keyof typeof names] ?? p}</li>)}</ul>
        <code className="break-all text-xs">SHA-256 · {item.sha256}</code>
      </>}
      <StepUpField factor={factor} value={secret} onChange={setSecret} id="hot-confirm" />
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <DialogFooter>
        <Button variant="outline" disabled={busy} onClick={close}>{w('cancel','Отмена','Cancel')}</Button>
        <Button disabled={busy || !secret || !!item.preflight?.invalidUpdate} variant={action === 'purge' ? 'destructive':'default'} onClick={submit}>{names[action]}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}

function HostFacts({ row }: { row:Row }) {
  const { w } = useWords()
  const names = useNames()
  const [values,setValues] = useState<Partial<Record<Operation,string>>>({})
  const [busy,setBusy] = useState(false)
  const { generation, installationId, extensionId, version, sha256, profile, operations } = row
  if (!profile || !operations.length) return null
  const publicPart = JSON.stringify({ installationId, generation, extensionId, version, sha256,
    ownerId:profile.ownerId, operations },null,2)
  async function read(operation:Operation) {
    if (busy) return
    setBusy(true)
    setValues({})
    try {
      const { data } = await api.post(url + '/' + installationId + '/read', { operation, generation },{ timeout:8000 })
      const label = operation === 'premium.status'
        ? w('active','Тариф активен · осталось дней','Active · days left') + ' ' + data.daysLeft
        : w('total','Всего','Total') + ' ' + data.devices + ' · ' + w('online','Онлайн','Online') + ' ' + data.online + ' · Push ' + data.push
      setValues({ [operation]:label })
    } catch { setValues({ [operation]:w('denied','Нет данных. Проверьте доступ и профиль подключения.','Unavailable. Check access and the connection profile.') }) }
    finally { setBusy(false) }
  }
  return <section className="space-y-2 border-t pt-3">
    <strong className="flex items-center gap-2"><ShieldCheck className="size-4 text-primary" />
      {w('host','Данные владельца · только в панели','Owner data · panel only')}</strong>
    <p>{w('hint','После смены версии или прав обновите профиль у провайдера. Ключи сюда вводить не нужно.',
      'Update the provider profile after version or permission changes. No keys are needed here.')}</p>
    <Button size="sm" variant="outline" onClick={async () => {
      if (await copyTextToClipboard(publicPart)) toast.success(w('copied','Профиль скопирован','Profile copied'))
      else toast.error(w('copyFailed','Не удалось скопировать','Copy failed'))
    }}><Copy className="size-4" />{w('copy','Скопировать профиль','Copy profile')}</Button>
    <div className="flex flex-wrap gap-2">{operations.map(op =>
      <Button key={op} disabled={busy} size="sm" variant="secondary" className="h-auto min-h-9 whitespace-normal"
        onClick={() => read(op)}>{names[('broker.' + op) as keyof typeof names]}</Button>)}</div>
    <output aria-live="polite">{busy ? '…' : Object.values(values).join(' ')}</output>
  </section>
}

export default function HotPanel() {
  const { w, locale } = useWords()
  const names = useNames()
  const [intent,setIntent] = useState<Intent>()
  const [checking,setChecking] = useState(false)
  const list = useQuery({ queryKey:key, queryFn:async () => (await api.get<{ items:Row[]; recovery?:boolean } | null>(url)).data,
    retry:false, refetchInterval:10000, gcTime:0, refetchOnWindowFocus:true })
  const rows = !list.isPaused && !list.isError && list.isFetchedAfterMount ? list.data?.items : undefined
  const paused = list.data?.recovery === true
  async function inspect(file: File) {
    setChecking(true)
    try {
      if (file.size > 18432 || !file.name.toLowerCase().endsWith('.rzx')) throw new Error()
      const bytes = btoa(String.fromCharCode(...new Uint8Array(await file.arrayBuffer())))
      const { data } = await api.post<Entry>(url + '/inspect',{ file:bytes })
      setIntent({action:'install',item:data,file:bytes})
    } catch {
      toast.error(w('file','Проверьте подпись, разрешения издателя и размер файла до 18 КиБ.',
        'Check the signature, publisher permissions and 18 KiB file limit.'))
    } finally { setChecking(false) }
  }
  return <section className="space-y-3 rounded-xl border bg-card p-4 text-sm">
    <p>{w('intro','Установка и обновление без перезапуска. В изолированный процесс передаются только числа.',
      'Install and update without restarting. The sandbox receives numbers only.')}</p>
    {paused && <p role="status">{w('recovery','В безопасном режиме расчёты и запросы приостановлены.',
      'Safe mode pauses calculations and requests.')}</p>}
    {!rows ? <p role="status">{list.isFetching ? '…' : w('off','Нет доступа. Проверьте доверенных издателей на сервере.',
      'Unavailable. Check trusted publishers on the server.')}</p> : <>
      <label className="flex min-h-11 w-fit cursor-pointer items-center gap-2 rounded-lg border px-3 focus-within:ring-2">
        <FileUp className="size-4" />{checking ? '…' : w('open','Проверить .rzx','Review .rzx')}
        <input className="sr-only" type="file" accept=".rzx" disabled={paused || checking || !!intent} onChange={event => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) void inspect(file)
        }} />
      </label>
      {rows.map(row => {
        const act = (action:Exclude<Intent['action'],'install'>) =>
          <Button size="sm" variant={action === 'purge' ? 'destructive':'outline'} onClick={() => setIntent({item:row,action})}>{names[action]}</Button>
        return <article key={row.installationId + ':' + row.generation} className="space-y-3 border-t pt-3 [overflow-wrap:anywhere]">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <strong><bdi>{row.title?.[locale] ?? row.extensionId}</bdi> · {row.version}</strong>
            <span>{row.unavailable ? w('blocked','Доступ отозван','Access revoked') :
              row.removed ? w('removed','Данные сохранены','Data kept') :
              row.enabled ? w('on','Включён','Enabled') : w('paused','Отключён','Disabled')}</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {row.enabled && act('disable')}
            {!row.enabled && !row.removed && !row.unavailable && !paused && act('activate')}
            {!row.removed && !row.unavailable && row.previousVersion && act('rollback')}
            {!row.removed && act('remove')}
            {!row.enabled && act('purge')}
          </div>
          {!row.unavailable && <VersionHistory id={row.installationId} current={row.version}
            generation={row.generation} hot locked={row.removed || !!intent}
            onPick={target=>setIntent({ action:'rollback',item:row,target })}/>}
          {!paused && row.enabled && !row.unavailable && <HostFacts row={row} />}
        </article>
      })}
    </>}
    {intent && <Confirm intent={intent} close={() => setIntent(undefined)} />}
  </section>
}
