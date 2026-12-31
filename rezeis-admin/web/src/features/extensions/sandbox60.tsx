import { ScenarioEditor80, type Candidate } from './scenario-editor80'
import { captureProbe, personas, plans, type Installation, type ScenarioStep } from './scenario80'
import { useMemo, useState } from 'react'
import { useLabels } from './use-extensions'
import type { Business35 } from './business35'
import { mockProvider, previewView } from './platform-preview50'
import Runtime40 from './runtime40'
import type { PlatformProvider } from './runtime40/bridge'

const sizes = { phone:320, tablet:768, desktop:1280 }
const control='min-h-10 rounded-lg border bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-2'
type Device = keyof typeof sizes
type Journal = { device:Device; action:string; ok:boolean }
type Choice<T extends string> = {value:T; options:Record<T,string>; title:string; change:(value:T)=>void}

function Select<T extends string>({value,options,title,change}:Choice<T>) {
  return <label className="grid min-w-0 gap-1">
    <span className="text-xs text-muted-foreground">{title}</span>
    <select value={value} className={control} onChange={event=>change(event.currentTarget.value as T)}>
      {Object.entries<string>(options).map(([id,label])=><option key={id} value={id}>{label}</option>)}
    </select>
  </label>
}

// A new case starts a separate memory-only instance. No installation id,
// authenticated API client or subscriber context is passed to the renderer.
export function Sandbox60({ business,candidate,installation }: {
  business: Business35; candidate?:Candidate; installation?:Installation
}) {
  const { locale } = useLabels()
  const t=(ru:string,en:string)=>locale==='ru'?ru:en
  const [persona,setPersona]=useState<keyof typeof personas>('regular')
  const [plan,setPlan]=useState<keyof typeof plans>('active')
  const [device,setDevice]=useState<Device|'compare'>('desktop')
  const [mode,setMode]=useState<'ready'|'failure'|'revoked'>('ready')
  const [revision,reset]=useState(0)
  const [route,setRoute]=useState('/')
  const [steps,setSteps]=useState<ScenarioStep[]>([])
  const [recording,setRecording]=useState(false)
  function record(start:boolean){
    setRecording(start)
    if(start && !steps.length) setSteps([
      {type:'account',value:persona},{type:'plan',value:plan},{type:'event',value:'consent'},
      ...(mode==='ready'?[]:[{type:'event' as const,value:mode==='revoked'?'revoke' as const:'failure' as const}]),
    ])
  }
  function capture(next?:ScenarioStep){
    if (!recording || !next) return
    setSteps(list=>list.length>=64 ? list : [...list,next])
  }
  function choosePersona(value:keyof typeof personas) {
    setPersona(value)
    // Picking a live preview persona starts it with the visible subscription
    // and scenario. Manual account steps in the editor still require opt-in.
    capture({type:'account',value})
    capture({type:'plan',value:plan})
    capture({type:'event',value:mode==='revoked'?'revoke':'consent'})
  }
  function chooseMode(value:typeof mode) {
    setMode(value)
    capture({type:'event',value:value==='failure'?'failure':value==='revoked'?'revoke':'restore'})
    if (mode==='revoked' && value!=='revoked') capture({type:'event',value:'consent'})
  }
  function action(value:string){
    if (!business.platform) return
    if (value.startsWith('#')) capture({type:'event',value:'move'})
    else capture(captureProbe(business.platform,value))
  }
  const [journal,setJournal]=useState<Journal[]>([])
  const devices = {phone:t('Телефон','Phone'),tablet:t('Планшет','Tablet'),desktop:t('Компьютер','Desktop')}
  const targets:Device[]=device==='compare'?['phone','desktop']:[device]
  if (!business.runtime || !business.platform?.fullstack) return null
  return <section className="min-w-0 space-y-3 rounded-xl border bg-card p-3 text-sm text-card-foreground sm:p-4">
    <p className="text-muted-foreground">{t('Пробный запуск. Данные и ответы сервера смоделированы. Смена сценария сбрасывает тестовые записи.',
      'Local preview with simulated data and server responses. Changing the scenario clears test records.')}</p>
    <ScenarioEditor80 business={business} steps={steps} setSteps={setSteps} record={record}
      installation={installation} candidate={candidate} recording={recording}
      launch={next=>{setRoute(next);reset(n=>n+1)}} />
    <div className="grid gap-3 sm:grid-cols-2">
      <Select title={t('Участник','Member')} value={persona} change={choosePersona} options={{
        new:t('Новичок · 0 баллов','New · 0 points'), regular:t('Постоянный · 200 баллов','Regular · 200 points'),
        veteran:t('Опытный · 10 000 баллов','Veteran · 10,000 points')}} />
      <Select title={t('Подписка','Subscription')} value={plan} change={value=>{setPlan(value);capture({type:'plan',value})}} options={{
        none:t('Нет подписки','No plan'),active:t('Basic · 30 дней','Basic · 30 days'),
        expiring:t('Plus · 1 день','Plus · 1 day'),expired:t('Plus · истекла','Plus · expired')}} />
      <Select title={t('Экран','Screen')} value={device} change={setDevice} options={{
        ...devices,compare:t('Сравнить два экрана','Compare two screens')}} />
      <Select title={t('Сценарий','Scenario')} value={mode} change={chooseMode} options={{
        ready:t('Обычная работа','Normal'),failure:t('Ошибка API','API error'),revoked:t('Доступ отозван','Access revoked')}} />
    </div>
    {mode === 'revoked' ? <p role="status">{t('Сеанс завершён. Выберите другой сценарий для нового запуска.',
      'Session closed. Choose a different scenario to start again.')}</p> :
      <div className="flex min-w-0 flex-wrap gap-3">
        {targets.map(target=><div key={[persona,plan,mode,revision,device,target].join('/')}
          className="min-w-0 max-w-full space-y-2" style={{width:sizes[target],flex:target==='desktop'?'1 1 420px':undefined}}>
          <p className="text-xs text-muted-foreground">{devices[target]} · ≤ {sizes[target]} px</p>
          <Trial business={business} user={persona} plan={plan} route={route} capture={action} failure={mode==='failure'} record={(action,ok)=>
            setJournal(events=>[{action,ok,device:target},...events.slice(0,19)])} />
        </div>)}
      </div>}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <details className="min-w-0">
        <summary className="cursor-pointer">{t('Журнал теста','Test log')} · {journal.length}</summary>
        <ol className="mt-2 space-y-1 text-xs">
          {journal.map((entry,i)=><li key={i}>{devices[entry.device]} · <bdi>{entry.action}</bdi> · {entry.ok ?
            t('Принято','Accepted') : t('Отклонено','Rejected')}</li>)}
        </ol>
      </details>
      <button type="button" className={control} onClick={()=>{reset(n=>n+1);setRoute('/');setJournal([]);setMode('ready');setRecording(false)}}>
        {t('Сбросить стенд','Reset preview')}
      </button>
    </div>
  </section>
}

function Trial({business,user,plan,failure,record,route,capture}: {
  route:string;capture:(action:string)=>void
  business:Business35;user:keyof typeof personas;plan:keyof typeof plans;failure:boolean;record:(action:string,ok:boolean)=>void
}) {
  const {locale}=useLabels()
  const [epoch] = useState(() => Date.now())
  const [sequence,step]=useState(0)
  const { runtime, platform } = business
  const backend = useMemo(() => platform && mockProvider(platform, '{}', {...personas[user],...plans[plan]}), [platform,user,plan])
  if (!runtime || !platform?.fullstack || !backend) return null
  const provider:PlatformProvider=async (call,signal,deliver)=>{
    capture(call.route)
    if (failure) {record(call.route,false); deliver(null);return}
    await backend(call,signal,result=>{
      if (!signal.aborted) {record(call.route,!!result);deliver(result)}
    })
  }
  return <Runtime40 locale={locale} app={{ ...runtime, platform: previewView(platform), serverNow: epoch,
    inventoryValues: Array(runtime.inventory).fill(0), lastMoveAt: null,
    room: runtime.rooms ? { id: 1, version: 0, values: Array(8).fill(0) } : null }}
    initialRoute={route} application={business.sdk70 ? !!business.app : undefined}
    onPlatform={provider} locked={false} remaining={100} state={[0,0,0]} moveCount={business.moves.length}
    sequence={sequence} onMove={index=>{step(n=>n+1);capture('#'+index);record('#'+index,true)}} />
}
