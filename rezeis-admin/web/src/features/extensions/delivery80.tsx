import { useState } from 'react'
import { Activity, CheckCircle2, FlaskConical } from 'lucide-react'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api'
import { delivery80, event } from './delivery80-state'
import { useLabels, useOperationsWords } from './use-extensions'

const result = z.object({ event,first:z.literal(201),replay:z.literal(200),tampered:z.literal(401),
  conflict:z.literal(409),outbound:z.literal(false) })
type EventName = z.infer<typeof event>
type Props = {
  delivery:z.infer<typeof delivery80>
  id:string
  generation:number
  locked:boolean
  names:Record<EventName,string>
  variants:EventName[]
}

export function Delivery80({delivery,id,generation,locked,names,variants}:Props) {
  const t = useOperationsWords()
  const { locale } = useLabels()
  const { byEvent, repair, decisions, limits } = delivery
  const [kind, setKind] = useState<EventName | undefined>(variants[0])
  const [probe, setProbe] = useState<'idle'|'pending'|'passed'|'error'>('idle')
  const oldest = Math.max(0,...byEvent.map(item=>item.oldest ?? 0))
  const amount = (n:number) => n.toLocaleString(locale)
  const date = (value:string) => new Date(value).toLocaleString(locale,{dateStyle:'short',timeStyle:'short'})
  const total = (key:'sent'|'queued'|'failed'|'expired') => byEvent.reduce((n,row)=>n+row[key],0)
  const age = total('queued') === 0 ? '—' : oldest<60 ? oldest+' '+t('deliverySeconds80','с','s')
    : oldest<3600 ? Math.floor(oldest/60)+' '+t('jobsMin70','мин','min')
      : Math.floor(oldest/3600)+' '+t('deliveryHours80','ч','h')+' '+Math.floor(oldest%3600/60)+' '+t('jobsMin70','мин','min')
  const labels = {
    sent:t('deliverySent80','Доставлено','Delivered'), queued:t('jobsQueue70','В очереди','Queued'),
    failed:t('deliveryFailed80','Ошибки','Failed'), expired:t('deliveryExpired80','Истёк срок','Expired'),
    canceled:t('deliveryCanceled80','Отменено','Canceled'), throttled:t('deliveryHeld80','Ожидают лимита','Rate limited'),
  }
  async function check() {
    if (!kind || locked || probe==='pending') return
    setProbe('pending')
    try {
      const response = await api.post('/admin/extensions/installations/'+id+'/jobs/probe',{generation,event:kind})
      const verified = result.parse(response.data)
      setProbe(verified.event===kind ? 'passed' : 'error')
    } catch { setProbe('error') }
  }
  return <section className="space-y-3 rounded-xl border bg-card p-3">
    <h5 className="flex items-center gap-2 font-semibold"><Activity aria-hidden className="size-4" />
      {t('deliveryTitle80','Доставка за 24 часа','Delivery over 24 hours')}</h5>
    <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
      {[[labels.sent,amount(total('sent'))],[labels.queued,amount(total('queued'))],
        [t('deliveryOldest80','Старейшее в очереди','Oldest queued'),age],
        [t('deliveryLoss80','Ошибки и истечения','Failed and expired'),amount(total('failed')+total('expired'))]]
        .map(([label,value])=><div key={label} className="min-w-0">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="mt-1 break-words text-base font-semibold tabular-nums">{value}</dd>
        </div>)}
    </dl>
    <details className="border-t pt-2">
      <summary className="cursor-pointer font-medium">{t('deliverySplit80','События и восстановление','Events and recovery')}</summary>
      <div className="mt-2 space-y-3">
        {byEvent.map(item=><div key={item.event} className="rounded-lg bg-muted/50 p-3">
          <strong>{names[item.event]}</strong>
          <dl className="mt-2 grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
            {(['queued','sent','failed','expired','canceled','throttled'] as const).map(key=><div key={key}>
              <dt className="text-muted-foreground">{labels[key]}</dt>
              <dd className="font-medium tabular-nums">{amount(item[key])}</dd>
            </div>)}
          </dl>
        </div>)}
        {!byEvent.length && <p className="text-muted-foreground">{t('deliveryEmpty80','Событий пока нет.','No events yet.')}</p>}
        <p className="text-xs text-muted-foreground">
          {t('deliveryLimits80','Общий лимит на домен','Shared limit per domain')} · {limits.concurrent}{' '}
          {t('deliveryParallel80','одновременно','at once')} · {limits.perMinute}{' '}
          {t('deliveryMinute80','в минуту','per minute')}
        </p>
        <h6 className="font-medium">{t('deliveryProof80','Восстановление пропусков','Recovery of missed events')}</h6>
        <p className="text-xs text-muted-foreground">{t('deliveryRecovery80',
          'Восстановление идёт автоматически. Нужны подтверждённое событие и непрерывное согласие участника и оператора.',
          'Recovery runs automatically. It requires a verified event and uninterrupted member and operator consent.')}</p>
        <dl className="grid grid-cols-2 gap-2 text-xs">
          {[[t('deliveryMissing80','Ждут проверки','Awaiting checks'),repair.missing],
            [t('deliveryRestored80','Вернулись в очередь','Requeued'),repair.recovered],
            [t('deliveryDenied80','Нет допуска','Not authorized'),repair.denied],[labels.expired,repair.expired]]
            .map(([label,value])=><div key={label}><dt className="text-muted-foreground">{label}</dt>
              <dd className="font-medium tabular-nums">{value}</dd></div>)}
        </dl>
      </div>
    </details>
    {decisions.length>0 && <details className="border-t pt-2">
      <summary className="cursor-pointer font-medium">{t('deliveryAccess80','История разрешений','Approval history')}</summary>
      <ol className="divide-y text-xs">{decisions.map((record,n)=><li className="space-y-1 py-2" key={record.opened+n}>
        <p className="font-medium">{date(record.opened)} — {record.closed ? date(record.closed) : t('deliveryActive80','Действует','Active')}</p>
        <p className="text-muted-foreground">{[...record.kinds.map(key=>names[key]),
          ...(record.schedules ? [names.calendar+' × '+record.schedules] : [])].join(' · ')}</p>
      </li>)}</ol>
    </details>}
    {variants.length>0 && <details className="border-t pt-2">
      <summary className="cursor-pointer font-medium">{t('deliveryLocal80','Локальный приёмник','Local receiver')}</summary>
      <div className="mt-3 space-y-2">
        <p className="text-xs text-muted-foreground">{t('deliveryInfo80',
          'Панель использует тестовое событие и одноразовый ключ. Запросов на ваш сервер и реальных начислений не будет.',
          'The panel uses a simulated event and a temporary key. It sends nothing to your server and issues no rewards.')}</p>
        <div className="flex flex-wrap gap-2">
          <select aria-label={t('deliveryKind80','Тестовое событие','Test event')}
            className="min-w-0 flex-1 rounded-md border bg-background px-2 py-1 text-sm text-foreground"
            disabled={locked||probe==='pending'} value={kind} onChange={e=>{ setKind(event.parse(e.target.value)); setProbe('idle') }}>
            {variants.map(k=><option key={k} value={k}>{names[k]}</option>)}
          </select>
          <Button type="button" disabled={locked||probe==='pending'} variant="outline" onClick={()=>void check()}>
            <FlaskConical aria-hidden className="size-4" />{t('deliveryProbe80','Проверить приём','Test receiver')}
          </Button>
        </div>
        <div role="status" aria-live="polite" className="text-xs">
          {probe==='pending' && t('deliveryBusy80','Идёт проверка…','Testing…')}
          {probe==='passed' && <p className="flex items-start gap-1">
            <CheckCircle2 aria-hidden className="size-4 shrink-0" />
            {t('deliveryPass80','Подпись принята. Повтор учтён один раз. Подмена и конфликт отклонены.',
              'Signature accepted. Replay counted once. Tampering and conflict rejected.')}
          </p>}
          {probe==='error' && t('deliveryFail80','Проверка не прошла. Обновите настройки и повторите.',
            'Test failed. Refresh settings and retry.')}
        </div>
      </div>
    </details>}
  </section>
}
