import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { RadioTower, Search, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { api } from '@/lib/api'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { Amount } from './game-fields'
import { useLabels, useOperationsWords } from './use-extensions'

const decision=z.object({decision:z.uuid(),group:z.string().nullable(),parallel:z.int(),rate:z.int(),receipts:z.boolean()})
const summary=z.object({
  decision:decision.nullable(),hosts:z.int(),usage:z.object({total:z.int(),active:z.int()}).nullable().optional(),
  totals:z.object({oldest:z.int().nullable(),late:z.int(),unknown:z.int(),failures:z.int()}),
  health:z.object({primary:z.boolean(),backup:z.boolean(),trace:z.boolean(),missing:z.int(),unverified:z.int()}),
})
const trace=z.object({event:z.string(),entry:z.object({state:z.string(),attempts:z.int(),reason:z.string().nullable(),
  at:z.iso.datetime(),expiresAt:z.iso.datetime(),reverses:z.uuid().nullable(),reversal:z.string().nullable()}).nullable(),
  source:z.object({state:z.string(),at:z.iso.datetime()}).nullable(),
  history:z.array(z.object({phase:z.string(),attempt:z.int(),reason:z.string().nullable(),at:z.iso.datetime()})),
})
const signed=z.strictObject({id:z.uuid(),timestamp:z.int(),outcome:z.enum(['received','absent']),signature:z.string().regex(/^[a-f0-9]{64}$/)})
function receipt(raw:string) {
  try {return signed.safeParse(JSON.parse(raw)).data} catch {return undefined}
}
type Props = {id:string;generation:number;revision:string;locked:boolean;refresh:()=>void;
  recent:{id:string;event:string}[];names:Record<string,string>}
const base=(id:string)=>'/admin/extensions/installations/'+id+'/events'

export function Events90(props:Props) {
  const t=useOperationsWords()
  const [open,setOpen]=useState(false)
  const {id,generation,revision}=props
  const read=useQuery({queryKey:[...adminQueryKeys.extensions.all,'events90',id,generation,revision],
    enabled:open,refetchInterval:open?15_000:false,gcTime:0,retry:false,
    queryFn:async({signal})=>summary.parse((await api.get(base(id),{params:{generation,revision},signal})).data)})
  return <section className="space-y-3 rounded-xl border bg-card p-3">
    <button type="button" className="flex items-center gap-2 font-semibold" aria-expanded={open} onClick={()=>setOpen(!open)}>
      <RadioTower aria-hidden className="size-4"/>{t('eventsTitle90','Центр событий','Event Center')}
    </button>
    {!open&&<p className="text-xs text-muted-foreground">{t('eventsIntro90','Проверка по ID, квитанции и общий лимит для доменов.',
      'Trace IDs, verify receipts and share a limit across domains.')}</p>}
    {open&&read.isError&&<Button type="button" variant="outline" onClick={()=>void read.refetch()}>{t('eventsRefresh90','Повторить запрос','Retry')}</Button>}
    {open&&read.isPending&&<p role="status">{t('eventsWait90','Проверяем журналы…','Checking logs…')}</p>}
    {open&&read.data&&<Console key={read.data.decision?.decision??'new'} {...props} data={read.data}
      refresh={()=>{void read.refetch();props.refresh()}} locked={props.locked||read.isFetching||read.isError}/>}
  </section>
}

function Console({id,generation,revision,names,recent,data,locked,refresh}:Props&{data:z.infer<typeof summary>}) {
  const t=useOperationsWords()
  const {text,locale}=useLabels()
  const {decision:old,health,totals}=data
  const [group,setGroup]=useState(old?.group??'')
  const [parallel,setParallel]=useState(old?.parallel??2)
  const [rate,setRate]=useState(old?.rate??30)
  const [required,setRequired]=useState(old?.receipts??false)
  const [approve,setApprove]=useState(false)
  const [busy,setBusy]=useState(false)
  const [input,setInput]=useState('')
  const [selected,setSelected]=useState('')
  const [raw,setRaw]=useState('')
  const [confirmed,setConfirmed]=useState(false)
  const blocked=busy||locked
  const valid=!group||(/^[a-z][a-z0-9_-]{0,31}$/.test(group)&&Number.isInteger(parallel)&&parallel>=1&&parallel<=2&&
    Number.isInteger(rate)&&rate>=1&&rate<=30)
  const stamp=(s:string)=>new Date(s).toLocaleString(locale)
  const ctx={generation,revision}
  const lookup=useQuery({queryKey:[...adminQueryKeys.extensions.all,'trace90',id,generation,revision,selected],
    enabled:!!selected,retry:false,gcTime:0,queryFn:async({signal})=>trace.parse((await api.get(base(id),
      {params:{...ctx,eventId:selected},signal})).data)})
  const packet=receipt(raw)
  const labels:Record<string,string>={
    captured:t('traceRecord90','Записано','Recorded'),queued:t('traceQueued90','В очереди','Queued'),
    missing:t('traceMissing90','Ожидает восстановления','Awaiting repair'),recovered:t('traceRepair90','Восстановлено','Recovered'),
    lease:t('traceLease90','В обработке','Processing'),dispatch:t('tracePosted90','Передача','Dispatch'),
    failed:t('traceFail90','Ошибка','Failed'),sent:t('traceSent90','Принято сервером','Accepted by server'),
    expired:t('traceExpired90','Истёк срок','Expired'),canceled:t('traceCanceled90','Отменено','Canceled'),
    denied:t('traceDenied90','Отклонено','Denied'),revoked:t('traceRevoked90','Разрешение отозвано','Access revoked'),
    unknown:t('traceUnknown90','Нет подтверждения','Outcome unknown'),delivery:t('traceDelivery90','Не доставлено','Delivery failed'),
    'awaiting-receipt':t('traceAwait90','Ожидает квитанции','Awaiting receipt'),
    'domain-limit':t('traceQuota90','Лимит домена','Domain limit'),
    verified:t('traceVerified90','Квитанция подтверждена','Receipt verified'),
    'retry-approved':t('traceRetry90','Повтор разрешён','Retry approved'),
    verifying:t('traceVerifying90','Сверка','Reconciling'),deadline:t('traceDeadline90','Истёк срок','Expired'),
  }
  async function save(mode:'receipt'|'policy'){
    if(blocked)return
    if(mode==='policy'&&(!approve||!valid))return
    if(mode==='receipt'&&(!confirmed||!packet||packet.id!==selected||lookup.data?.entry?.reason!=='unknown'))return
    setBusy(true)
    try{
      const payload=mode==='policy'?{decision:old?.decision??null,group:group||null,parallel:group?parallel:2,
        rate:group?rate:30,receipts:required}:{eventId:selected,receipt:packet,action:packet?.outcome==='received'?'received':'retry'}
      await api.post(base(id)+'/'+mode,{...ctx,...payload,confirm:true})
      toast.success(text('saved'))
    }catch{toast.error(t('eventsConflict90','Проверьте права, версию, лимиты и срок квитанции.',
      'Check access, revision, limits and receipt validity.'))}
    finally{setBusy(false);setRaw('');setConfirmed(false);setApprove(false);refresh();if(selected)void lookup.refetch()}
  }
  function show(value:string){
    setInput(value);setSelected(value);setRaw('');setConfirmed(false)
    if(selected===value)void lookup.refetch()
  }
  const details=lookup.data
  return <>
    <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
      {[[t('eventsLate90','Старше часа','Over an hour'),totals.late],
        [labels.unknown,totals.unknown],[t('eventsFailed90','Сбоев за сутки','Daily failures'),totals.failures],
        [t('eventsGroup90','Доменов в группе','Grouped domains'),data.hosts]].map(([label,value])=>
        <div key={label} className="min-w-0"><dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="font-semibold tabular-nums">{value}</dd></div>)}
    </dl>
    {old?.group&&data.usage&&<section aria-live="polite" className="space-y-2 rounded-lg bg-muted/50 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="break-all">{old.group}</strong>
        <Button type="button" variant="outline" size="sm" disabled={blocked} onClick={refresh}>
          {t('groupRefresh90','Обновить','Refresh')}
        </Button>
      </div>
      <dl className="grid gap-3 sm:grid-cols-2">
        <div>
          <dt className="text-xs text-muted-foreground">{t('groupBusy90','Занято слотов','Slots in use')}</dt>
          <dd className="tabular-nums">{data.usage.active} / {old.parallel}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t('groupLastMinute90','За последние 60 секунд','Last 60 seconds')}</dt>
          <dd className="tabular-nums">{data.usage.total} / {old.rate}</dd>
        </div>
      </dl>
      <p className="text-xs text-muted-foreground">{t('groupUpdate90',
        'Сумма по группе. Обновляется каждые 15 секунд, пока раздел открыт.',
        'Group totals refresh every 15 seconds while this section is open.')}</p>
    </section>}
    <div className="flex flex-wrap gap-2">
      {(['primary','backup','trace'] as const).map((field,index)=><span key={field}
        className={'rounded-md border px-2 py-1 text-xs '+(!health[field]?'text-destructive':'')}>
        {[t('primary90','Основной журнал','Primary log'),t('backupJournal90','Резервный журнал','Backup log'),
          t('traceJournal90','История доставки','Delivery history')][index]} · {health[field]?'✓':t('down90','Сбой','Fault')}
      </span>)}
    </div>
    <p className="text-xs text-muted-foreground">{t('missing90','Пропуски основного журнала за сутки','Daily primary gaps')} · {health.missing}
      {' · '}{t('unverified90','Без резервной записи','Missing backup')} · {health.unverified}</p>
    <details className="space-y-3 border-t pt-2">
      <summary className="cursor-pointer font-medium">{t('settings90','Группа и квитанции','Group and receipts')}</summary>
      <p className="text-xs text-muted-foreground">{t('groupHint90',
        'Укажите одинаковое имя и лимиты на нужных установках. В группу войдут только разрешённые домены этой доставки. Пустое имя исключает установку из группы.',
        'Use the same name and limits on each installation. Only approved destinations are grouped. An empty name removes this installation.')}</p>
      <fieldset disabled={blocked} className="grid gap-3 sm:grid-cols-3" onChange={()=>setApprove(false)}>
        <label>{t('groupName90','Имя группы','Group name')}
          <Input maxLength={32} placeholder="shop" value={group} onChange={e=>setGroup(e.target.value)}/>
          <span className="text-xs text-muted-foreground">a–z, 0–9, _ , -</span>
        </label>
        <Amount label={t('groupParallel90','Одновременно','Concurrent')} value={parallel} min={1} max={2} set={setParallel}/>
        <Amount label={t('groupRate90','В минуту','Per minute')} value={rate} min={1} max={30} set={setRate}/>
        <label className="flex items-start gap-2 sm:col-span-3"><input type="checkbox" checked={required} onChange={e=>setRequired(e.target.checked)}/>
          {t('receiptRequired90','Остановить повторы при неизвестном результате до сверки квитанции',
            'Pause retries after an unknown outcome until a receipt is verified')}</label>
      </fieldset>
      <p className="text-xs text-muted-foreground">{t('receiptHint90',
        'Нужен приёмник с подписанными квитанциями. Уже отправленные события нельзя отозвать.',
        'Requires a receiver that signs receipts. Requests already sent cannot be recalled.')}</p>
      <label className="flex items-start gap-2"><input type="checkbox" checked={approve} disabled={blocked}
        onChange={e=>setApprove(e.target.checked)}/>{t('groupApprove90','Подтверждаю правила для текущих адресов','Approve rules for these destinations')}</label>
      <Button type="button" disabled={!valid||!approve||blocked} onClick={()=>void save('policy')}>{t('groupApply90','Сохранить правила','Save rules')}</Button>
    </details>
    <section className="space-y-2 border-t pt-2">
      <label>{t('eventId90','ID события','Event ID')}
        <Input autoComplete="off" maxLength={36} value={input} onChange={e=>{setInput(e.target.value);setSelected('');setConfirmed(false);setRaw('')}}/>
      </label>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" disabled={!z.uuid().safeParse(input).success||blocked||lookup.isFetching} onClick={()=>show(input)}>
          <Search className="size-4" aria-hidden/>{t('checkEvent90','Проверить событие','Trace event')}
        </Button>
        {recent.slice(0,4).map(r=><Button variant="outline" type="button" size="sm" key={r.id} disabled={blocked} onClick={()=>show(r.id)}>
          {names[r.event]} · {r.id.slice(0,6)}
        </Button>)}
      </div>
      {lookup.isError&&<p role="alert">{t('eventMissing90','Событие недоступно для этого подключения.','Event unavailable for this connection.')}</p>}
      {selected&&details&&!lookup.isError&&<>
        <p className="font-medium">{names[details.event]} · {details.entry?labels[details.entry.state]:'—'}</p>
        <ol className="divide-y text-xs">
          {details.source&&<li className="py-2">{stamp(details.source.at)} · {labels[details.source.state]}</li>}
          {details.history.map((item,n)=><li className="py-2" key={n}>{stamp(item.at)} · {labels[item.phase]??'—'}
            {item.reason&&labels[item.reason]&&' · '+labels[item.reason]} · #{item.attempt}</li>)}
        </ol>
        {details.entry?.reverses&&<Button type="button" variant="outline" onClick={()=>show(details.entry!.reverses!)}>
          {t('originalEvent90','Исходная покупка','Original purchase')}
        </Button>}
        {old?.receipts&&details.entry?.reason==='unknown'&&<>
          <p className="text-xs">{t('receiptPaste90',
            'Скопируйте подписанную JSON-квитанцию с приёмника. Квитанция действует две минуты. При отсутствии события можно разрешить один повтор с прежним ID.',
            'Paste the receiver’s signed JSON receipt. It expires in two minutes. A confirmed absence allows one retry with the same ID.')}</p>
          <label>{t('receiptField90','Квитанция','Receipt')}
            <Input type="password" autoComplete="new-password" value={raw} maxLength={512}
              onChange={e=>{setRaw(e.target.value);setConfirmed(false)}}/>
          </label>
          <label className="flex items-start gap-2">
            <input type="checkbox" checked={confirmed} disabled={!packet||packet.id!==selected||blocked}
              onChange={e=>setConfirmed(e.target.checked)}/>
            {packet?.outcome==='absent'?t('allowRetry90','Подтверждаю повтор','Approve retry'):
              t('confirmReceipt90','Подтверждаю получение без повтора','Confirm receipt without retry')}
          </label>
          <Button type="button" disabled={!confirmed||blocked||lookup.isFetching} onClick={()=>void save('receipt')}>
            <ShieldCheck className="size-4" aria-hidden/>{t('verifyReceipt90','Сверить квитанцию','Verify receipt')}
          </Button>
        </>}
      </>}
    </section>
  </>
}
