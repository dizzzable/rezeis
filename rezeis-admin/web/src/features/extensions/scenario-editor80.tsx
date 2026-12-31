import { useState } from 'react'
import { Download, Play, RotateCcw, Upload } from 'lucide-react'
import { useLabels } from './use-extensions'
import { extensionsApi } from './extensions-api'
import type { Business35 } from './business35'
import { checkLink, decodeScenario, encodeScenario, events, probes, replay, sampleInstallation,
  type Installation, type Outcome, type Result, type ScenarioStep } from './scenario80'

export type Candidate = {id:string;version:string;sha256:string}
type Comparison = {business:Business35;version:string}
type Props = {
  business:Business35;candidate?:Candidate;installation?:Installation
  steps:ScenarioStep[]; setSteps:(steps:ScenarioStep[])=>void
  recording:boolean; record:(value:boolean)=>void
  launch:(route:string)=>void
}
const key='rezeis:synthetic-scenario:v1'
const button='inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border bg-background px-3 py-2 text-sm text-foreground hover:bg-muted focus-visible:outline-2 disabled:opacity-50'
const outline='rounded-xl border bg-background p-3'
const labels={
  signout:['Выйти','Sign out'],signin:['Повторный вход','Sign back in'],consent:['Разрешить доступ','Allow access'],
  revoke:['Отозвать доступ','Revoke access'],expire:['Срок подписки истёк','Expire subscription'],
  link:['Переход из бота','Bot link'],stale:['Старое поколение','Old generation'],closed:['Закрытый раздел','Closed section'],
  failure:['Отключить API','Disable API'],restore:['Восстановить API','Restore API'],
  timeout:['Таймаут следующего внешнего вызова','Next external call times out'],
  dropAck:['Потерять ответ следующей записи','Lose the next write reply'],move:['Пробный ход','Simulate move'],
  read:['Чтение','Read'],write:['Запись','Write'],integration:['Внешний вызов','External call'],
  new:['Новичок','New member'],regular:['Постоянный участник','Regular member'],veteran:['Опытный участник','Veteran'],
  none:['Без подписки','No plan'],active:['Подписка активна','Active plan'],expired:['Подписка истекла','Expired plan'],expiring:['Последний день','Last day'],
  ready:['Готово','Ready'],ok:['Успешно','Success'],signedOut:['Требуется вход','Sign in required'],
  denied:['Отказ','Denied'],lost:['Ответ потерян','Response lost'],missing:['Недоступно','Unavailable'],changed:['Метод изменён','Method changed'],
  invalid:['Недопустимый путь','Invalid path'],other:['Другое приложение','Different installation'],
} as const
const outcome:Record<Outcome,readonly [string,string]>={...labels,timeout:['Таймаут','Timed out']}

export function ScenarioEditor80({business,candidate,installation,steps,setSteps,recording,record,launch}:Props) {
  const {locale}=useLabels()
  const t=(ru:string,en:string)=>locale==='ru'?ru:en
  const language=locale==='ru'?0:1
  const expected=installation ?? sampleInstallation
  const sample='/settings?app='+expected.id+'.'+expected.generation+'&route=/help/ios'
  const [link,setLink]=useState(sample)
  const [status,setStatus]=useState<string>()
  const [message,setMessage]=useState('')
  const [busy,setBusy]=useState(false)
  const [comparison,setComparison]=useState<Comparison>()
  const [output,setOutput]=useState<{input:ScenarioStep[];results:Result[];other?:Result[]}>()
  const routes=business.platform && probes(business.platform)
  const options:ScenarioStep[]=[
    ...events.map(value=>({type:'event' as const,value})),
    ...(['new','regular','veteran'] as const).map(value=>({type:'account' as const,value})),
    ...(['none','active','expiring','expired'] as const).map(value=>({type:'plan' as const,value})),
    ...(['read','write','integration'] as const).flatMap(value=>routes?.[value].map((_,slot)=>({type:'probe' as const,value,slot}))??[]),
  ]
  function describe(step:ScenarioStep) {
    return labels[step.value][language]+(step.type==='probe' ?
      ' · '+(routes?.[step.value][step.slot] ?? '#'+(step.slot+1)):'')
  }
  const [choice,choose]=useState(0)
  const canEdit=steps.length<64 && !busy
  function add(step:ScenarioStep){if(canEdit)setSteps([...steps,step])}
  function verify(){
    const result=checkLink(link,expected,!!business.sdk70 && !!business.runtime?.placements.includes('profile'))
    setStatus(result.status==='ok' ? t('Ссылка подходит. Откройте приложение ниже для проверки экрана.',
      'Link accepted. Open the app below to check its screen.') : labels[result.status][language])
    launch(result.status==='ok' ? result.route : '/')
    if(recording && ['ok','closed','stale'].includes(result.status))add({type:'event',value:
      result.status==='stale'?'stale':result.status==='closed'?'closed':'link'})
  }
  function failed(){setMessage(t('Не удалось выполнить действие. Проверьте формат и доступ к файлу.',
    'Could not complete the action. Check file access and format.'))}
  function local(action:'save'|'load'|'clear'|'export'){
    try{
      if(action==='save')localStorage.setItem(key,encodeScenario(steps))
      if(action==='clear')localStorage.removeItem(key)
      if(action==='load'){record(false);setSteps(decodeScenario(localStorage.getItem(key)??''))}
      if(action==='export'){
        const url=URL.createObjectURL(new Blob([encodeScenario(steps)],{type:'application/json'}))
        const anchor=document.createElement('a')
        anchor.href=url;anchor.download='plugin-scenario.json';anchor.click()
        setTimeout(()=>URL.revokeObjectURL(url),1000)
      }
      setMessage(t('Готово','Done'))
    }catch{failed()}
  }
  async function upload(file:File,archive:boolean){
    setBusy(true);setMessage('');record(false)
    try{
      if(archive){
        if(!candidate||!file.name.toLowerCase().endsWith('.rzx')||file.size>50*1024*1024)throw new Error()
        const review=await extensionsApi.inspect(file)
        if(!review.ui.business?.platform?.fullstack || review.manifest.id!==candidate.id || review.sha256===candidate.sha256){
          setMessage(t('Выберите другую сборку этого приложения.','Choose a different build of the same app.'))
          return
        }
        setComparison({business:review.ui.business,version:review.manifest.version})
        setOutput(undefined)
      }else{
        if(file.size>16384)throw new Error()
        setSteps(decodeScenario(await file.text()))
      }
    }catch{failed()}finally{setBusy(false)}
  }
  async function run(){
    record(false);setBusy(true);setMessage('')
    try{
      const results=await replay(business,steps)
      const other=comparison && await replay(comparison.business,steps,business.platform)
      setOutput({input:steps,results,other})
    }catch{failed()}finally{setBusy(false)}
  }
  function result(cell:Result){
    return outcome[cell.status][language]+(cell.count!==undefined?' · '+cell.count:'')
  }
  const current=output?.input===steps?output:undefined
  return <div className="space-y-2">
    {business.sdk70 && <details className={outline}>
      <summary className="cursor-pointer font-medium">{t('Ссылка из карты бота','Bot map link')}</summary>
      <p className="my-2 text-xs text-muted-foreground">{installation?
        t('Проверяются установка, поколение и доступность профиля. Маршрут проверяйте в просмотре.',
          'Checks the installation, generation and profile placement. Check the route in preview.'):
        t('Для черновика используется тестовая установка. Настоящую ссылку проверяйте на карточке включённого плагина.',
          'Drafts use a test installation. Check a real link on the enabled plugin card.')}</p>
      <input className="w-full rounded-lg border bg-background px-3 py-2 font-mono text-sm" aria-label={t('Путь приложения','App path')}
        value={link} spellCheck={false} autoComplete="off" maxLength={240} onChange={event=>{setLink(event.target.value);setStatus(undefined)}} />
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className={button} onClick={verify}>{t('Проверить ссылку','Check link')}</button>
        <button type="button" className={button} onClick={()=>{setLink(sample);setStatus(undefined)}}>{t('Пример','Example')}</button>
      </div>
      {status && <p className="mt-2" role="status">{status}</p>}
    </details>}
    <details className={outline}>
      <summary className="cursor-pointer font-medium">{t('Сценарии проверки','Test scenarios')} · {steps.length}/64</summary>
      <p className="my-2 text-xs text-muted-foreground">{t(
        'Запись сохраняет смену участника, подписки и вызовы API. В обычном режиме у тестового участника есть доступ. Повтор использует тестовые значения без ввода пользователя и внешних запросов.',
        'Recording captures account and plan changes and API calls. Normal mode gives test members access. Replay uses synthetic values without user input or external requests.')}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={busy || (!canEdit && !recording)} aria-pressed={recording}
          onClick={()=>record(!recording)}>{recording?t('Остановить запись','Stop recording'):t('Начать запись','Start recording')}</button>
        <button type="button" className={button} disabled={busy||!steps.length} onClick={()=>void run()}><Play className="size-4" aria-hidden/>{t('Повторить','Replay')}</button>
        <button type="button" className={button} disabled={busy||!steps.length} onClick={()=>setSteps(steps.slice(0,-1))}>
          {t('Отменить шаг','Undo step')}</button>
        <button type="button" className={button} disabled={busy} onClick={()=>{record(false);setSteps([]);setOutput(undefined);setMessage('')}}>
          <RotateCcw className="size-4" aria-hidden/>{t('Очистить','Clear')}</button>
      </div>
      <div className="my-2 flex flex-wrap gap-2">
        <select className={button+' min-w-0 max-w-full flex-1'} aria-label={t('Шаг сценария','Scenario step')}
          value={choice} onChange={event=>choose(Number(event.target.value))}>
          {options.map((step,index)=><option key={index} value={index}>{describe(step)}</option>)}
        </select>
        <button type="button" className={button} disabled={!canEdit} onClick={()=>add(options[choice])}>{t('Добавить шаг','Add step')}</button>
      </div>
      {candidate && <details className="my-2">
        <summary className="cursor-pointer">{t('Сравнить с другой сборкой','Compare another build')}</summary>
        <p className="my-2 text-xs text-muted-foreground">{t(
          'Панель проверит второй .rzx на сервере. Сравнение использует изолированные копии данных и те же шаги, без установки.',
          'The panel checks the second .rzx on the server. Comparison uses isolated data and the same steps without installation.')}</p>
        <label className={button+' relative focus-within:outline-2'}>
          <Upload className="size-4" aria-hidden/>{t('Второй пакет','Second package')}
          <input type="file" accept=".rzx" className="absolute inset-0 w-full cursor-pointer opacity-0" disabled={busy}
            onChange={event=>{const file=event.target.files?.[0];if(file)void upload(file,true);event.target.value=''}}/>
        </label>
        {comparison && <button className={button} type="button" disabled={busy} onClick={()=>{setComparison(undefined);setOutput(undefined)}}>
          {t('Убрать версию','Remove version')} {comparison.version}</button>}
      </details>}
      {!!steps.length && <div className="my-2 max-h-80 overflow-auto">
        <table className="w-full text-start text-xs">
          <thead><tr className="text-muted-foreground">
            <th scope="col" className="py-2 text-start">{t('Шаг','Step')}</th>
            <th scope="col" className="text-start">{candidate?.version??t('Результат','Result')}</th>
            {comparison && <th scope="col" className="text-start">{comparison.version}</th>}
          </tr></thead>
          <tbody>{steps.map((step,index)=>{
            const cell=current?.results[index]
            const other=current?.other?.[index]
            const changed=other && (other.status!==cell?.status || other.count!==cell?.count)
            return <tr key={index} className="border-t">
              <td className="py-2 pe-2 [overflow-wrap:anywhere]">{index+1}. {describe(step)}</td>
              <td className="pe-2">{cell?result(cell):'—'}</td>
              {comparison && <td>{changed && <strong>{t('Отличие','Changed')} · </strong>}{other?result(other):'—'}</td>}
            </tr>
          })}</tbody>
        </table>
      </div>}
      <p className="my-2 text-xs text-muted-foreground">{t(
        'В браузере сохраняется один сценарий. Файл содержит только тестовые команды и номера методов.',
        'The browser stores one scenario. The file contains test commands and method indexes only.')}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={!steps.length||busy} onClick={()=>local('save')}>{t('Сохранить','Save')}</button>
        <button type="button" className={button} disabled={busy} onClick={()=>local('load')}>{t('Загрузить','Load')}</button>
        <button type="button" className={button} disabled={busy} onClick={()=>local('clear')}>{t('Удалить копию','Delete saved copy')}</button>
        <button type="button" className={button} disabled={!steps.length||busy} onClick={()=>local('export')}>
          <Download className="size-4" aria-hidden/>JSON</button>
        <label className={button+' relative focus-within:outline-2'}>
          <Upload className="size-4" aria-hidden/>{t('Импорт','Import')}
          <input type="file" disabled={busy} className="absolute inset-0 w-full cursor-pointer opacity-0" accept=".json,application/json"
            onChange={event=>{const file=event.target.files?.[0];if(file)void upload(file,false);event.target.value=''}}/>
        </label>
      </div>
      {steps.length===64 && <p role="status">{t('Достигнут предел в 64 шага. Сохраните сценарий или удалите шаг.',
        'Limit of 64 steps reached. Save the scenario or remove a step.')}</p>}
      <p role="status" className="mt-1 text-xs">{busy?t('Проверка…','Checking…'):message}</p>
    </details>
  </div>
}
