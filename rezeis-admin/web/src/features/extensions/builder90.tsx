import { Select90 } from './select90'
import { useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, Download, Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SlotPreview90 } from './slot-preview90'
import { usePermissionStore } from '@/features/rbac/use-permission-store'
import type { Section } from './fullstack-policy60'
import { useLabels } from './use-extensions'
import { extensionsApi, type Summary } from './extensions-api'
import { compile90, draftIssue90, fresh90, kinds, labels90, palette, places, inspectSlots90,
  type Draft90, type Place90, type Copy90 } from './builder90-package'
import { replacePlacements60 } from './platform-spec50'
import { mockProvider, previewView } from './platform-preview50'
import Runtime40 from './runtime40'
import type { Business35 } from './business35'

const control='min-h-11 w-full min-w-0 rounded-lg border bg-background px-3 py-2 text-base text-foreground focus-visible:outline-2'
const line='grid min-w-0 gap-1 text-sm'
const icon='grid size-11 shrink-0 place-items-center rounded-lg border hover:bg-muted focus-visible:outline-2 disabled:opacity-40'

function fields(label:string,value:Copy90,set:(value:Copy90)=>void,multi=false) {
  return <div className="grid min-w-0 gap-2 sm:grid-cols-2">{(['ru','en'] as const).map(lang=>{
    const Field=multi?'textarea':'input'
    return <label className={line} key={lang}>
      {label} · {lang.toUpperCase()}
      <Field className={control} lang={lang} value={value[lang]} maxLength={multi?365:64}
        onChange={event=>set({...value,[lang]:event.target.value})}/>
    </label>
  })}</div>
}

function download(file:File){
  const href=URL.createObjectURL(file)
  const anchor=document.createElement('a')
  anchor.download=file.name;anchor.href=href;anchor.click()
  setTimeout(()=>URL.revokeObjectURL(href),1000)
}

function Surface({business,locale}:{business:Business35;locale:'ru'|'en'}){
  const {platform,runtime}=business
  const mock=useMemo(()=>platform && mockProvider(platform,'{}'),[platform])
  if(!platform||!runtime||!mock)return null
  return <Runtime40 locale={locale} app={{...runtime,platform:previewView(platform),serverNow:1}}
    application onPlatform={mock} locked={false} remaining={1} state={[0,0,0]} moveCount={0}/>
}

export default function Builder90({inspect}:{inspect:(file:File)=>void}){
  const {locale}=useLabels()
  const t=(ru:string,en:string)=>locale==='ru'?ru:en
  const allowed=usePermissionStore(s=>s.loaded && s.role==='DEV' && !s.mustChangePassword && s.extensionsPreview)
  const [open,toggle]=useState(false)
  const [draft,setDraft]=useState(fresh90)
  const [slot,pickSlot]=useState<Place90>('home')
  const [side,setSide]=useState<'before'|'after'>('after')
  const [mode,setMode]=useState<'current'|'light'|'dark'>('current')
  const [mobile,phone]=useState(true)
  const [language,setLanguage]=useState(locale)
  const [registry,setRegistry]=useState<Summary[]>()
  const [error,warn]=useState(false)
  const [busy,working]=useState(false)
  const [epoch,reset]=useState(0)
  const issue=draftIssue90(draft)
  const bundle=useMemo(()=>{try{return issue?null:compile90(draft)}catch{return null}},[issue,draft])
  const hints=allowed && registry ? inspectSlots90(draft,registry) : undefined
  const current=draft.places.includes(slot)?slot:draft.places[0]
  const collision=hints?.slots.find(entry=>entry.place===current)
  const notice={
    identity:t('Проверьте идентификатор, издателя и номер версии.','Check the ID, publisher and version.'),
    places:t('Выберите хотя бы один раздел кабинета.','Choose at least one cabinet section.'),
    replace:t('Выберите раздел с поддержкой замены, например главную.','Select a section that permits replacement, such as Home.'),
    blocks:t('Добавьте от 1 до 10 блоков.','Add 1 to 10 blocks.'),
    lines:t('Укажите одинаковое количество строк на обоих языках.','Use the same number of lines in each language.'),
    text:t('Заполните все переводы. Описание до 180 знаков, списки до 6 строк по 60 знаков.','Fill in all translations. Use up to 180 characters or six 60-character list items.'),
  }
  function change(patch:Partial<Draft90>) {setDraft(d=>({...d,...patch})); reset(n=>n+1)}
  function move(i:number,by:number){
    const blocks=draft.blocks.slice()
    const [item]=blocks.splice(i,1)
    blocks.splice(i+by,0,item)
    change({blocks})
  }
  function replace(i:number,patch:Partial<Draft90['blocks'][number]>){
    change({blocks:draft.blocks.map((row,n)=>n===i?{...row,...patch}:row)})
  }
  async function check(){
    if(!allowed)return
    working(true);warn(false);setRegistry(undefined)
    try {setRegistry(await extensionsApi.list())}catch{warn(true)}finally{working(false)}
  }
  function exportFile(kind:'source'|'package'|'inspect') {
    if(!bundle)return
    const file=bundle.archive(kind!=='source')
    if(kind==='inspect')inspect(file)
    else download(file)
  }
  const span=<p className="rounded-lg border border-dashed p-3 text-center text-xs text-muted-foreground">
    {t('Штатный раздел','Native section')} · {current && places[current][locale]}
  </p>
  return <details className="min-w-0 rounded-xl border p-3" onToggle={e=>toggle(e.currentTarget.open)}>
    <summary className="cursor-pointer py-1 font-semibold">{t('Конструктор приложения','App builder')} · SDK 9.0</summary>
    {open && <div className="mt-4 grid min-w-0 gap-5 xl:grid-cols-[minmax(0,1.3fr)_minmax(20rem,1fr)]">
      <div className="min-w-0 space-y-4">
        <p className="text-sm text-muted-foreground">{t('Новый модуль с личной настройкой. Все операции предпросмотра остаются в памяти браузера.',
          'A new app with one personal preference. Preview operations stay in browser memory.')}</p>
        <div className="grid min-w-0 gap-2 sm:grid-cols-2">
          <label className={line}>{t('Идентификатор','App ID')}<input className={control} value={draft.id} maxLength={96} onChange={e=>change({id:e.target.value})}/></label>
          <label className={line}>{t('Издатель','Publisher')}<input className={control} value={draft.publisher} maxLength={48} onChange={e=>change({publisher:e.target.value})}/></label>
          <label className={line}>{t('Версия','Version')}<input className={control} value={draft.version} maxLength={20} onChange={e=>change({version:e.target.value})}/></label>
        </div>
        {fields(t('Название','App name'),draft.name,name=>change({name}))}
        <div className="flex flex-wrap gap-2">{kinds.map(kind=><Button variant="outline" type="button" className="min-h-11" key={kind}
          disabled={draft.blocks.length>=10} onClick={()=>change({blocks:[...draft.blocks,palette[kind]]})}>
          <Plus aria-hidden/>{labels90[kind][locale]}
        </Button>)}</div>
        <ol className="space-y-2">{draft.blocks.map((block,i)=>{
          const label=labels90[block.kind][locale]+' '+(i+1)
          return <li key={i} className="min-w-0 rounded-lg border p-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <strong className="min-w-0 [overflow-wrap:anywhere]">{label}</strong>
              <div className="flex flex-wrap gap-1">
                <button className={icon} type="button" aria-label={t('Выше','Move up')+' '+label} disabled={!i} onClick={()=>move(i,-1)}><ArrowUp className="size-4" aria-hidden/></button>
                <button className={icon} type="button" aria-label={t('Ниже','Move down')+' '+label} disabled={i===draft.blocks.length-1} onClick={()=>move(i,1)}><ArrowDown className="size-4" aria-hidden/></button>
                <button className={icon} type="button" aria-label={t('Удалить','Delete')+' '+label} onClick={()=>change({blocks:draft.blocks.filter((_,n)=>n!==i)})}><Trash2 className="size-4" aria-hidden/></button>
              </div>
            </div>
            <details className="p-1">
              <summary className="cursor-pointer [overflow-wrap:anywhere]">{block.title[locale]||t('Изменить текст','Edit copy')}</summary>
              {fields(t('Заголовок','Title'),block.title,title=>replace(i,{title}))}
              {fields(block.kind==='actions'||block.kind==='list'?t('По пункту на строку','One item per line'):t('Описание','Description'),
                block.body,body=>replace(i,{body}),true)}
            </details>
          </li>
        })}</ol>
        <fieldset className="grid gap-1 sm:grid-cols-2">
          <legend className="mb-1 font-semibold">{t('Разделы запуска','Launch locations')}</legend>
          {(Object.keys(places) as Place90[]).map(place=>
            <label key={place} className="flex min-h-11 items-center gap-2">
              <input type="checkbox" className="size-5" checked={draft.places.includes(place)}
                onChange={e=>{
                  if(e.target.checked)pickSlot(place)
                  change({places:e.target.checked?[...draft.places,place]:draft.places.filter(p=>p!==place)})
                }}/>
              {places[place][locale]}
            </label>)}
        </fieldset>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={draft.replace} className="size-5"
          onChange={e=>change({replace:e.target.checked})}/>
          {t('Запрашивать замену содержимого после согласия. Потребуется отдельное доверие оператора.',
            'Request content replacement after consent. Separate operator trust is required.')}</label>
        <p className="text-xs text-muted-foreground">{t('Оплата, вход и подтверждения всегда остаются у сервиса.',
          'Payment, sign-in and confirmations always stay with the host.')}</p>
      </div>
      <div className="min-w-0 space-y-3 self-start xl:sticky xl:top-4">
        <div className="flex flex-wrap gap-2">
          <label className={line}>{t('Экран','Screen')}<Select90 value={current??''} onChange={e=>pickSlot(e.target.value as Place90)}>
            {draft.places.map(place=><option value={place} key={place}>{places[place][locale]}</option>)}
          </Select90></label>
          <label className={line}>{t('Оформление','Appearance')}<Select90 value={mode} onChange={e=>setMode(e.target.value as typeof mode)}>
            <option value="current">{t('Тема панели','Panel theme')}</option>
            <option value="light">{t('Светлая','Light')}</option>
            <option value="dark">{t('Тёмная','Dark')}</option>
          </Select90></label>
          <label className={line}>{t('Язык','Language')}<Select90 value={language} onChange={e=>setLanguage(e.target.value as typeof language)}>
            <option value="ru">Русский</option><option value="en">English</option>
          </Select90></label>
          {replacePlacements60.includes(current) && <label className={line}>{t('Пример позиции','Example position')}
            <Select90 value={side} onChange={e=>setSide(e.target.value as typeof side)}>
              <option value="before">{t('Перед разделом','Before section')}</option>
              <option value="after">{t('После раздела','After section')}</option>
            </Select90>
          </label>}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={()=>phone(v=>!v)}>{mobile?t('Показать шире','Widen preview'):t('Телефон','Phone')}</Button>
          <Button type="button" variant="outline" disabled={busy||!allowed} onClick={()=>void check()}>{t('Сверить разделы','Check locations')}</Button>
        </div>
        <p className="text-xs text-muted-foreground">{t(
          'Позиция временная. В архив входят выбранные разделы. Порядок и видимость подтверждает оператор после установки.',
          'Position is simulated. The package declares locations. After installation, the operator confirms order and visibility.')}</p>
        <div data-extension-preview="" className={'mx-auto min-w-0 space-y-3 overflow-hidden rounded-2xl border bg-background p-3 text-foreground '+(mode==='light'?'preview-light':mode==='dark'?'dark':'')}
          style={{maxWidth:mobile?390:'100%'}}>
          {mobile && <div className="mx-auto h-2 w-14 rounded-full bg-muted-foreground" aria-hidden/>}
          {side==='after' && span}
          {collision && collision.count>0 && <p role="status" className="text-sm">
            {t('Другие разрешённые кнопки','Other approved buttons')} · {collision.count}
            {collision.count>=4 && t(' · Следующая страница',' · Another page')}
          </p>}
          {collision?.overlap && <p role="alert" className="rounded-lg border border-destructive p-2 text-sm">{t(
            'Другой модуль уже запросил замену. При совпадении разрешённых замен кабинет оставит обычные кнопки.',
            'Another app requests replacement. Concurrent approvals keep both apps as separate launch buttons.')}</p>}
          {bundle && <Surface key={epoch+mode} business={bundle.business} locale={language}/>}
          {side==='before' && span}
        </div>
        {replacePlacements60.includes(current) && bundle &&
          <SlotPreview90 own={draft.id} current={{place:current as Section['place'],position:side,order:90,replace:draft.replace}}/>}
        {error && <p role="alert">{t('Не удалось проверить размещение.','Could not check locations.')}</p>}
        {hints?.full && <p role="alert">{t('Заняты все 24 места каталога.','All 24 catalog slots are occupied.')}</p>}
        {hints?.update && <p role="status">{t('Такой идентификатор уже установлен. Проверьте издателя и версию.',
          'That app ID is installed. Check publisher and version.')}</p>}
        {!bundle && <p role="alert">{issue?notice[issue]:t('Проверьте настройки проекта.','Check project settings.')}</p>}
        {bundle && <details><summary className="cursor-pointer">{t('Права','Permissions')} · {bundle.permissions.length}</summary>
          <p className="mt-1 break-all font-mono text-xs">{bundle.permissions.join(', ')}</p>
        </details>}
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" type="button" disabled={!bundle} onClick={()=>exportFile('source')}><Download aria-hidden/>{t('Исходники ZIP','Source ZIP')}</Button>
          <Button variant="outline" type="button" disabled={!bundle} onClick={()=>exportFile('package')}><Download aria-hidden/>.rzx</Button>
          <Button type="button" disabled={!bundle||hints?.full} onClick={()=>exportFile('inspect')}>{t('Проверить в панели','Check in panel')}</Button>
        </div>
      </div>
    </div>}
  </details>
}
