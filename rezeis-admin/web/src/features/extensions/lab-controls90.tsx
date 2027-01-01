import { Select90 } from './select90'
import { useState } from 'react'
import { useLabels } from './use-extensions'
import { interactions90, type ScenarioStep } from './scenario80'
import { labLabel, simulateForm90 } from './lab90'
import type { Business35 } from './business35'

type Action=typeof interactions90[number]
const button='min-h-11 rounded-lg border px-3 py-2 text-sm hover:bg-muted disabled:opacity-50 focus-visible:outline-2'
export function LabSteps90({add,disabled,business}:{add:(step:ScenarioStep)=>void;disabled:boolean;business:Business35}){
  const ru=useLabels().locale==='ru'
  const [selected,select]=useState<Action>('begin')
  const form=business.platform?.fullstack?.forms?.[0]
  const sample=form && simulateForm90(business,true,true)
  const taps=interactions90.filter(item=>item.startsWith('tap'))
  return <details className="mb-3 rounded-xl border p-3">
    <summary className="cursor-pointer font-medium">{ru?'Взаимодействия SDK 9':'SDK 9 interactions'}</summary>
    <p className="my-2 text-xs text-muted-foreground">{ru?
      'При повторе откроется интерфейс плагина. Кнопки считаются среди видимых и доступных. Координаты фиксированы, время управляет sdk.frame. Заявка и квитанция остаются на стенде.':
      'Replay runs the interface. Buttons count visible, enabled controls. Positions are fixed and time controls sdk.frame. Test requests and receipts stay local.'}</p>
    {form && sample && <details className="mb-3 rounded-lg bg-muted p-3">
      <summary className="cursor-pointer">{ru?'Пример полей первой формы':'Sample data for the first form'} · {form.title[ru?'ru':'en']}</summary>
      <dl className="mt-2 grid gap-2 text-sm">{form.fields.map(field=>
        <div key={field.name} className="[overflow-wrap:anywhere]">
          <dt className="text-muted-foreground">{field.label[ru?'ru':'en']}</dt>
          <dd>{field.type==='image'?<img width={32} height={32} alt={ru?'Тестовый PNG':'Test PNG'}
            src={'data:image/png;base64,'+sample.values[field.name]}/>:
            <bdi>{sample.values[field.name]}</bdi>}</dd>
        </div>)}</dl>
    </details>}
    <div className="grid min-w-0 gap-2">
      <Select90 value={selected}
        aria-label={ru?'Взаимодействие':'Interaction'} onChange={event=>select(event.target.value as Action)}>
        {interactions90.filter(item=>!item.startsWith('tap')).map(value=>
          <option value={value} key={value}>{labLabel(value,ru?0:1)}</option>)}
      </Select90>
      <button type="button" className={button} disabled={disabled} onClick={()=>add({type:'lab',value:selected})}>
        {ru?'Добавить действие':'Add interaction'}
      </button>
    </div>
    <div className="mt-2 grid grid-cols-3 gap-1">{taps.map(value=>
      <button type="button" className={button} key={value} disabled={disabled} onClick={()=>add({type:'lab',value})}>
        {labLabel(value,ru?0:1)}
      </button>)}</div>
  </details>
}
