import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CalendarClock, RefreshCw, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { api } from '@/lib/api'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { calendar70, serviceEventKinds70, serviceEvents70, type ServiceEvent70 } from './platform-spec50'
import { Events90 } from './events90'
import { Delivery80 } from './delivery80'
import { delivery80 } from './delivery80-state'
import { useLabels, useOperationsWords } from './use-extensions'

const response = z.object({
  delivery:delivery80.optional(),
  generation: z.int().positive(), revision: z.uuid().nullable(), stoppedRevision: z.uuid().optional(), unavailable: z.literal(true).optional(),
  events: serviceEvents70.nullable(), calendar: calendar70.nullable(),
  schedules: z.array(z.string()), kinds: z.array(z.enum(serviceEventKinds70)),
  targets: z.array(z.object({ alias:z.string(), origin:z.string() })),
  recent: z.array(z.object({
    id:z.uuid(), event:z.enum([...serviceEventKinds70,'calendar']), schedule:z.string().optional(),
    state:z.enum(['queued','sent','failed','expired','canceled']), attempts:z.int().nonnegative(),
    at:z.iso.datetime(), nextAt:z.iso.datetime(), expiresAt:z.iso.datetime(),
    reason:z.string().nullable(), reversal:z.enum(['partial','full','chargeback']).nullable(), reverses:z.uuid().nullable(),
  })),
})
type State = z.infer<typeof response>
type Props = { id:string; generation:number; enabled:boolean; locked?:boolean }
type Target = { secret:string; url:string }
const path = (id:string) => '/admin/extensions/installations/' + id + '/jobs'

export function Jobs70({id,generation,enabled,locked=false}:Props) {
  const { text } = useLabels()
  const t = useOperationsWords()
  const query = useQuery({
    queryKey:[...adminQueryKeys.extensions.all,'jobs',id,generation], enabled, gcTime:0, retry:false,
    queryFn:async ({signal})=>response.parse((await api.get(path(id),{signal})).data),
  })
  if (!enabled) return null
  const refresh = () => void query.refetch()
  if (query.isError || query.data && query.data.generation !== generation) return <p role="alert">
    {text('loadError')} <Button type="button" onClick={refresh}>{text('retry')}</Button>
  </p>
  if (!query.data) return <p role="status">{text('checking')}</p>
  const data = query.data
  return <section className="space-y-4 rounded-xl border p-4" aria-label={t('jobs70','События и расписание','Events and schedules')}>
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h4 className="flex items-center gap-2 font-semibold"><CalendarClock aria-hidden className="size-4" />
        {t('jobs70','События и расписание','Events and schedules')}
      </h4>
      <Button variant="outline" type="button" disabled={query.isFetching} onClick={refresh}>
        <RefreshCw aria-hidden className="size-4" />{t('jobsRefresh70','Обновить','Refresh')}
      </Button>
    </header>
    <Editor key={id + ':' + generation + ':' + (data.revision ?? data.stoppedRevision) + ':' + !!data.unavailable} id={id} data={data} refresh={refresh}
      locked={locked || query.isFetching} />
  </section>
}

function Editor({id,data,refresh,locked}:{id:string;data:State;refresh:()=>void;locked:boolean}) {
  const { text, locale } = useLabels()
  const t = useOperationsWords()
  const [kinds,setKinds] = useState(data.kinds)
  const [schedules,setSchedules] = useState(data.schedules)
  const [targets,setTargets] = useState<Record<string,Target>>({})
  const [busy,setBusy] = useState(false)
  const [confirm,setConfirm] = useState(false)
  const [editing,setEditing] = useState(!data.revision)
  const names = {
    purchaseConfirmed:t('jobsPaid70','Покупки','Purchases'),
    paymentReversed:t('jobsRefund70','Возвраты','Reversals'),
    planChanged:t('jobsPlan70','Смена тарифа','Plan changes'),
    supportReply:t('jobsSupport70','Ответы поддержки','Support replies'),
    calendar:t('jobsCalendar70','По расписанию','Scheduled'),
  }
  const state = {
    sent:t('jobsSent70','Доставлено','Delivered'), queued:t('jobsQueue70','В очереди','Queued'),
    failed:t('jobsFail70','Ошибка доставки','Delivery failed'), canceled:t('jobsCancel70','Доступ отозван','Access revoked'),
    expired:t('jobsExpiry70','Срок истёк','Expired'),
  }
  const reversal = {
    full:t('jobsFull70','Полный возврат','Full refund'), partial:t('jobsPart70','Частичный возврат','Partial refund'),
    chargeback:t('jobsCharge70','Чарджбэк','Chargeback'),
  }
  const days = locale === 'ru' ? ['Пн','Вт','Ср','Чт','Пт','Сб','Вс'] : ['Mon','Tue','Wed','Thu','Fri','Sat','Sun']
  const aliases = [...new Set([...(kinds.length && data.events ? [data.events.alias] : []),
    ...(schedules.length && data.calendar ? [data.calendar.alias] : [])])]
  const valid = aliases.length > 0 && aliases.every(alias => /^https:\/\//.test(targets[alias]?.url ?? '') &&
    /^[a-zA-Z0-9_=-]{32,128}$/.test(targets[alias]?.secret ?? ''))
  const flip = (kind:ServiceEvent70) => {
    const next = new Set(kinds)
    if (next.has(kind)) {
      next.delete(kind)
      if (kind === 'purchaseConfirmed') { next.delete('paymentReversed'); next.delete('planChanged') }
    } else {
      next.add(kind)
      if (kind === 'purchaseConfirmed' || kind === 'planChanged') {
        next.add('purchaseConfirmed')
        next.add('paymentReversed')
      }
    }
    setConfirm(false)
    setKinds([...next])
  }
  const update = (alias:string, patch:Partial<Target>) => {
    setConfirm(false)
    setTargets(previous=>({...previous, [alias]:{ ...(previous[alias] ?? {secret:'',url:''}), ...patch }}))
  }
  async function save(action:'configure'|'stop') {
    if (busy || locked || !confirm || (action === 'configure' && !valid)) return
    setBusy(true)
    try {
      await api.post(path(id),{ action, confirm:true, generation:data.generation, revision:data.revision ?? data.stoppedRevision ?? null,
        ...(action === 'configure' && { kinds,schedules,endpoints:aliases.map(alias=>({alias,...targets[alias]})) }) })
      setTargets({})
      toast.success(text('saved'))
    } catch { toast.error(t('jobsError70','Проверьте доступ, адреса и ключи.','Check access, URLs and keys.')) }
    finally { setBusy(false); setConfirm(false); refresh() }
  }
  const stamp = (value:string) => new Date(value).toLocaleString(locale,{dateStyle:'short',timeStyle:'short'})
  const blocked = locked || busy
  return <>
    {data.unavailable
      ? <p role="alert">{t('jobsUnavailable70',
        'Не удалось проверить разрешение или ключ. Отключите доставку и настройте её заново.',
        'Could not verify access or the key. Disable delivery and configure it again.')}</p>
      : <p className="text-muted-foreground">{data.revision
        ? t('jobsOn70','Доставка разрешена для этой версии.','Delivery approved for this version.')
        : t('jobsOff70','Доставка отключена. Выберите, что отправлять своему серверу.','Delivery is off. Choose what to send to your server.')}</p>}
    {data.targets.map(target=><div key={target.alias} className="break-all font-mono text-xs">{target.alias} → {target.origin}</div>)}
    <fieldset disabled={blocked || !editing} className="space-y-3">
      {data.events && <div className="grid gap-3 sm:grid-cols-2">
        {data.events.kinds.filter(k=>k !== 'paymentReversed').map(kind=><label key={kind} className="flex items-center gap-2">
          <input type="checkbox" checked={kinds.includes(kind)} onChange={()=>flip(kind)} />
          {kind === 'purchaseConfirmed' ? t('jobsPair70','Покупки и возвраты','Purchases and reversals') : names[kind]}
        </label>)}
      </div>}
      {data.calendar?.schedules.map(rule=><label key={rule.id} className="flex items-start gap-2">
        <input type="checkbox" checked={schedules.includes(rule.id)} onChange={()=>{
          setConfirm(false)
          setSchedules(previous=>previous.includes(rule.id) ? previous.filter(s=>s!==rule.id) : [...previous,rule.id])
        }} />
        <span className="min-w-0 break-words"><span className="font-medium">{rule.id} · {rule.time} · {rule.timeZone}</span>
          <span className="block text-xs text-muted-foreground">{rule.days.map(day=>days[day-1]).join(', ')} · {t('jobsTTL70','Срок','Lifetime')} {rule.ttlMinutes} {t('jobsMin70','мин','min')}</span>
        </span>
      </label>)}
      {editing && aliases.map(alias=><div key={alias} className="grid min-w-0 gap-3 sm:grid-cols-2">
        <label>HTTPS · {alias}<Input autoComplete="off" type="url" maxLength={512} value={targets[alias]?.url ?? ''}
          placeholder="https://hooks.example.org/v1/hooks/rezeis" onChange={e=>update(alias,{url:e.target.value})} /></label>
        <label>{t('jobsSecret70','Ключ событий','Event key')} · {alias}<Input autoComplete="new-password" type="password"
          maxLength={128} value={targets[alias]?.secret ?? ''} onChange={e=>update(alias,{secret:e.target.value})} /></label>
      </div>)}
    </fieldset>
    {editing && <p className="text-xs text-muted-foreground">
      {t('jobsPrivacy70','Личные события только для участников. Текст обращений и суммы не передаются. Расписание работает без привязки к пользователю.',
        'Only participants generate personal events. No ticket text or amounts are sent. Schedules run independently of users.')}
    </p>}
    <label className="flex items-start gap-2">
      <input type="checkbox" checked={confirm} disabled={blocked} onChange={e=>setConfirm(e.target.checked)} />
      {editing ? (data.revision
        ? t('jobsReplace70','Сменить настройки и отменить прежнюю очередь','Replace settings and cancel the existing queue')
        : t('jobsApprove70','Разрешаю передачу выбранных событий и заданий','Approve delivery of selected events and jobs'))
        : t('jobsConfirmStop70','Отключить доставку и отменить очередь','Disable delivery and cancel queued jobs')}
    </label>
    <div className="flex flex-wrap gap-2">
      {editing ? <Button type="button" disabled={blocked || !valid || !confirm} onClick={()=>void save('configure')}>
        <ShieldCheck className="size-4" aria-hidden />{t('jobsApply70','Подтвердить','Confirm')}
      </Button> : <Button type="button" variant="destructive" disabled={blocked || !confirm} onClick={()=>void save('stop')}>
        {t('jobsStop70','Отключить','Disable')}
      </Button>}
      {data.revision && !data.unavailable && <Button type="button" variant="outline" disabled={blocked} onClick={()=>{
        setTargets({}); setSchedules(data.schedules); setKinds(data.kinds); setConfirm(false); setEditing(!editing)
      }}>{editing ? t('jobsBack70','Отмена','Cancel') : t('jobsEdit70','Изменить','Edit')}</Button>}
    </div>
    {data.revision&&!data.unavailable&&<Events90 id={id} generation={data.generation} revision={data.revision}
      locked={blocked} recent={data.recent} names={names} refresh={refresh}/>}
    {data.delivery && <Delivery80 delivery={data.delivery} id={id} generation={data.generation}
      names={names} locked={blocked} variants={[...data.events?.kinds ?? [], ...(data.calendar ? ['calendar' as const] : [])]} />}
    <details className="border-t pt-3">
      <summary className="cursor-pointer font-medium">{t('jobsHistory70','Последние задания','Recent jobs')} · {data.recent.length}</summary>
      <ul className="divide-y">
        {data.recent.map(item=><li key={item.id} className="space-y-1 py-3">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <strong className="min-w-0 break-all">{item.reversal ? reversal[item.reversal] : names[item.event]}
              {item.schedule && ' · ' + item.schedule}</strong>
            <span>{state[item.state]}</span>
          </div>
          <div className="text-xs text-muted-foreground">
            {stamp(item.at)} · {t('jobsAttempts70','Попыток','Attempts')} {item.attempts}
            {item.reason === 'domain-limit' && <> · {t('deliveryHeld80','Ожидают лимита','Rate limited')}</>}
            {item.state === 'queued' && <> · {t('jobsRetry70','Проверка','Check')} {stamp(item.nextAt)}
              {' · '}{t('jobsUntil70','До','Until')} {stamp(item.expiresAt)}</>}
          </div>
          <code className="block break-all text-xs">{item.id}{item.reverses && ' ↩ ' + item.reverses}</code>
        </li>)}
      </ul>
    </details>
  </>
}
