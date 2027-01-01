import { Select90 } from './select90'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Trophy, RefreshCw, TicketCheck } from 'lucide-react'
import { toast } from 'sonner'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { Amount } from './game-fields'
import { useLabels, useOperationsWords } from './use-extensions'

const action = z.enum(['configure','recalculate','reserve','issue','release','close','automatic','compensate','settle'])
const seat = z.object({refundReview:z.boolean().optional(),place:z.int(),days:z.int(),points:z.int().nullable(),
  state:z.enum(['held','issued','reversed','manual','settled','free'])})
const season = z.object({season:z.int(),start:z.iso.datetime(),end:z.iso.datetime(),claimable:z.boolean(),
  prior:z.boolean(),claimed:z.boolean(),mode:z.enum(['automatic','managed','closed']),revision:z.uuid().nullable(),
  stock:z.int(),budget:z.int(),threshold:z.int(),places:z.array(seat).max(10)})
const response = z.object({generation:z.int(),seasons:z.array(season),history:z.array(z.object({
  season:z.int(),at:z.iso.datetime(),action,place:z.int().nullable(),outcome:z.string(),
}))})
type Props = {id:string;generation:number;locked:boolean;refresh:()=>void}
type Pending = {action:z.infer<typeof action>;place?:number}

export function Tournament90(props:Props) {
  const [open,setOpen]=useState(false)
  const t=useOperationsWords()
  return <section className="mb-4 space-y-3 rounded-xl border bg-card p-4 text-sm">
    <button type="button" className="flex items-center gap-2 font-semibold" aria-expanded={open} onClick={()=>setOpen(!open)}>
      <Trophy aria-hidden className="size-4" />{t('awardTitle90','Призы турнира','Tournament awards')}
    </button>
    {!open && <p className="text-muted-foreground">{t('awardIntro90',
      'Выберите сезон и решите, кто выдаёт коды за места.', 'Choose a season and decide who issues prize codes.')}</p>}
    {open && <Seasons {...props} />}
  </section>
}

function Seasons({id,generation,locked,refresh}:Props) {
  const t=useOperationsWords()
  const {text,locale}=useLabels()
  const [chosen,setChosen]=useState<number>()
  const url='/admin/extensions/installations/'+id+'/tournament'
  const read=useQuery({queryKey:[...adminQueryKeys.extensions.all,'tournament90',id,generation],gcTime:0,retry:false,
    queryFn:async({signal})=>response.parse((await api.get(url,{params:{generation},signal})).data)})
  if(read.isError || read.data && read.data.generation!==generation) return <p role="alert">{text('loadError')}
    <Button type="button" variant="outline" onClick={()=>void read.refetch()}>{text('retry')}</Button></p>
  const data=read.data
  if(!data) return <p role="status">{text('checking')}</p>
  const current=data.seasons.find(row=>row.season===chosen)??data.seasons[0]
  if(!current) return <p>{t('awardNoSeason90','Сезон ещё не начался.','The season has not started yet.')}</p>
  const date=(s:string)=>new Date(s).toLocaleDateString(locale,{timeZone:'UTC'})
  const prefix=t('awardSeason90','Сезон','Season')
  return <>
    <div className="flex flex-wrap gap-2">
      <Select90 aria-label={prefix}
        value={current.season} onChange={e=>setChosen(Number(e.target.value))}>
        {data.seasons.map(row=><option key={row.season} value={row.season}>
          {prefix} {row.season} · {date(row.start)} — {date(row.end)} UTC
        </option>)}
      </Select90>
      <Button type="button" variant="outline" disabled={read.isFetching} onClick={()=>void read.refetch()}>
        <RefreshCw className="size-4" aria-hidden />{text('refreshStats')}
      </Button>
    </div>
    <Actions key={current.season+':'+current.revision} data={data} row={current} locked={locked||read.isFetching}
      url={url} refresh={()=>{void read.refetch();refresh()}} />
  </>
}

function Actions({row,locked,data,url,refresh}:{row:z.infer<typeof season>;data:z.infer<typeof response>;
  locked:boolean;url:string;refresh:()=>void}) {
  const t=useOperationsWords()
  const {locale}=useLabels()
  const [stock,setStock]=useState(row.stock)
  const [budget,setBudget]=useState(row.budget)
  const [threshold,setThreshold]=useState(row.threshold)
  const [pending,setPending]=useState<Pending>()
  const [busy,setBusy]=useState(false)
  const names={
    configure:t('awardConfigure90','Управлять вручную','Manage manually'),
    recalculate:t('awardCalculate90','Пересчитать места','Recalculate places'),
    reserve:t('awardReserve90','Резерв','Reserve'),issue:t('awardIssue90','Выдать код','Issue code'),
    release:t('awardRelease90','Снять резерв','Release'),
    automatic:t('awardAutomatic90','Вернуть самостоятельное получение','Restore self-service claims'),
    compensate:t('awardReverse90','Отозвать код','Revoke code'),
    settle:t('awardSettle90','Подтвердить разбор','Confirm review'),
    close:t('awardClose90','Закрыть выдачу','Close awards'),
  }
  const states={free:t('awardFree90','Свободно','Available'),held:t('awardHeld90','В резерве','Reserved'),
    issued:t('awardIssued90','Код выдан','Code issued'),reversed:t('awardReversed90','Отозван','Revoked'),
    manual:t('awardManual90','Ручной разбор','Review needed'),settled:t('awardSettled90','Разобрано','Reviewed')}
  const held=row.places.filter(p=>p.state!=='free')
  const issued=held.some(p=>p.state!=='held')
  const editable=!row.prior && !held.length && !row.claimed && row.mode!=='closed'
  const managed=row.mode==='managed'&&!row.prior
  const days=t('awardDays90','дн.','days')
  const used=held.reduce((n,r)=>n+r.days,0)
  const valid=Number.isInteger(stock)&&stock>=1&&stock<=row.places.length&&Number.isInteger(budget)&&budget>=1&&budget<=3650&&
    Number.isInteger(threshold)&&threshold>=1&&threshold<=90_000_000_000
  const button=(key:Pending['action'],place?:number,disabled=false)=><Button type="button" size="sm"
    disabled={locked||busy||disabled||!!pending} variant={key==='issue'||key==='configure'?'default':'outline'}
    onClick={()=>setPending({action:key,place})}>{names[key]}</Button>
  async function submit() {
    if(!pending||locked||busy)return
    setBusy(true)
    try{
      await api.post(url,{generation:data.generation,season:row.season,revision:row.revision,
        requestId:crypto.randomUUID(),confirm:true,...pending,
        ...(pending.action==='configure' && {stock,budget,threshold})})
      toast.success(t('awardDone90','Решение записано.','Decision saved.'))
    }catch{toast.error(t('awardConflict90','Проверьте результаты, лимиты и статус участника.','Review the results, limits and member status.'))}
    finally{setBusy(false);setPending(undefined);refresh()}
  }
  return <>
    <p>{row.mode==='automatic'?t('awardSelf90','Победители забирают коды сами.','Winners claim their own codes.'):
      row.mode==='closed'||row.prior?t('awardClosed90','Выдача завершена.','Awards have closed.'):
      row.claimable?t('awardReady90','Сезон завершён. Используются только подтверждённые результаты.',
        'Season complete. Only verified scores count.'):
        t('awardWait90','Выдача откроется после завершения сезона.','Awards open when this season ends.')}</p>
    {editable&&<fieldset disabled={locked||!!pending||busy} className="grid gap-3 sm:grid-cols-3">
      <Amount label={t('awardStock90','Запас кодов','Code supply')} min={1} max={row.places.length} value={stock} set={setStock}/>
      <Amount label={t('awardBudget90','Бюджет в днях','Day budget')} min={1} max={3650} value={budget} set={setBudget}/>
      <Amount label={t('awardMinimum90','Минимум очков','Minimum score')} min={1} max={90000000000} value={threshold} set={setThreshold}/>
    </fieldset>}
    <div className="flex flex-wrap gap-2">
      {editable&&button('configure',undefined,!valid)}
      {managed&&row.claimable&&!issued&&button('recalculate')}
      {managed&&!issued&&button('automatic')}
      {managed&&button('close')}
    </div>
    {row.mode!=='automatic'&&<>
      <p className="text-xs tabular-nums text-muted-foreground">
        {t('awardUsed90','Занято','Allocated')} {held.length}/{row.stock} · {used}/{row.budget} {days}
      </p>
      <ol className="divide-y">{row.places.map(place=><li key={place.place} className="flex flex-wrap items-center justify-between gap-2 py-2">
        <div><strong>#{place.place} · {place.days} {days}</strong>
          <div className="text-xs text-muted-foreground">{place.points??'—'} {t('awardScore90','очков','pts')} · {states[place.state]}</div>
        </div>
        <div className="flex flex-wrap gap-2">
          {managed&&row.claimable&&place.state==='free'&&button('reserve',place.place,
            !place.points||place.points<row.threshold||used+place.days>row.budget||held.length>=row.stock)}
          {managed&&row.claimable&&place.state==='held'&&<>{button('issue',place.place)}{button('release',place.place)}</>}
          {place.state==='issued'&&button('compensate',place.place)}
          {place.refundReview
            ?<p className="text-xs">{t('awardReviewRefund90','Для разбора возврата отключите игру и проверьте журнал.',
              'Disable the game to review the refund in the log.')}</p>
            :place.state==='manual'&&button('settle',place.place)}
        </div>
      </li>)}</ol>
    </>}
    {pending&&<div role="group" className="grid gap-2 rounded-lg border p-3">
      <strong>{names[pending.action]} {pending.place&&'#'+pending.place}</strong>
      <p className="text-xs">{pending.action==='configure'
        ?t('awardPolicy90','Разрешаю ручную выдачу только в этом сезоне. Действуют также общие лимиты игры.',
          'Approve manual awards for this season only. Game limits also apply.')
        :pending.action==='issue'||pending.action==='compensate'
          ?t('awardTerms90','Личный код действует 30 дней. Неиспользованный код можно отозвать. После активации нужен ручной разбор. Выданное место и бюджет повторно не используются.',
            'Personal codes last 30 days. Unused codes can be revoked. Redeemed codes require review. Issued places and budgets cannot be reused.')
          :pending.action==='settle'?t('awardReviewed90','Подтверждаю разбор вне панели. Баланс и подписка останутся без изменений.',
            'Confirm review outside the panel. Balance and subscription will not change.')
          :pending.action==='reserve'||pending.action==='release'
            ?t('awardHold90','Изменится резерв одного места. Победитель получит код только после выдачи.',
              'Only the reservation changes. The winner sees a code only after issuance.')
            :t('awardReset90','Все резервы этого сезона будут сняты. Закрытие выдачи необратимо.',
              'All reservations for this season will be released. Closing awards is permanent.')}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={()=>void submit()} disabled={locked||busy}>
          <TicketCheck className="size-4" aria-hidden/>{t('awardConfirm90','Подтвердить действие','Confirm action')}
        </Button>
        <Button variant="outline" type="button" disabled={busy} onClick={()=>setPending(undefined)}>{t('awardCancel90','Отмена','Cancel')}</Button>
      </div>
    </div>}
    <details>
      <summary className="cursor-pointer font-medium">{t('awardAudit90','История выдачи','Award history')}</summary>
      <ul className="divide-y text-xs">{data.history.map((item,n)=><li className="py-2" key={item.at+n}>
        {new Date(item.at).toLocaleString(locale)} · {names[item.action]} {item.place&&'#'+item.place} · {item.season}
        {item.outcome in states && ' · '+states[item.outcome as keyof typeof states]}
      </li>)}</ul>
    </details>
  </>
}
