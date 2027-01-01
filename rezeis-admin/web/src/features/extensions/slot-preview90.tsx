import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { usePermissionStore } from '@/features/rbac/use-permission-store'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { api } from '@/lib/api'
import { useOperationsWords } from './use-extensions'
import { extensionsApi } from './extensions-api'
import { decision60, type Section } from './fullstack-policy60'

function mayInspect(){
  const state=usePermissionStore.getState()
  return state.loaded && state.role==='DEV' && !state.mustChangePassword && state.extensionsPreview
}

async function visibleRows(own:string,place:Section['place'],signal:AbortSignal){
  if (!mayInspect() || signal.aborted) throw new Error('Unavailable')
  const rows=(await extensionsApi.list()).filter(row=>row.id!==own && row.extensionId!==own &&
    row.enabled && !row.removed && !row.autoDisabled && !row.waiting && !row.incompatible &&
    row.grants.some(grant=>grant==='runtime.'+place))
  // Retain anonymous ordering data only. Do not fetch any plugin bundle.
  const result:Section[]=[]
  for(let i=0;i<rows.length;i+=2){
    await Promise.all(rows.slice(i,i+2).map(async row=>{
      if(!mayInspect()||signal.aborted) throw new Error('Aborted')
      if(!row.grants.includes('fullstack.ui')){
        result.push({place,position:'after',order:90,replace:false})
        return
      }
      const {data}=await api.get('/admin/extensions/installations/'+row.id+'/platform',{signal})
      if(!mayInspect() || signal.aborted || data.generation!==row.generation || data.accessUnavailable) throw new Error('Changed')
      const approval=decision60.parse(data.approval)
      const location=approval.layout?.find(slot=>slot.place===place)
      if(!location && approval.layout)throw new Error('Unknown location')
      if(location?.position!=='hidden')result.push(location??{place,position:'after',order:90,replace:row.grants.includes('fullstack.replace')})
    }))
  }
  return result
}

export function SlotPreview90({own,current}:{own:string;current:Section}) {
  const t=useOperationsWords()
  const allowed=usePermissionStore(s=>s.loaded && s.role==='DEV' && !s.mustChangePassword && s.extensionsPreview)
  const [open,setOpen]=useState(false)
  const query=useQuery({
    queryKey:[...adminQueryKeys.extensions.all,'section-preview',own,current.place],
    queryFn:({signal})=>visibleRows(own,current.place,signal),enabled:allowed&&open,gcTime:0,staleTime:0,retry:false,
  })
  if(current.position==='hidden')return null
  const rows=allowed&&open&&!query.isFetching&&!query.isError&&!query.isPaused?query.data:undefined
  const scope=rows?.filter(r=>r.position===current.position)??[]
  const overlap=!!current.replace && rows?.some(item=>item.replace)
  const equal=scope.some(item=>item.order===current.order)
  const earlier=scope.filter(item=>item.order<current.order).length
  const native=<p className="rounded-lg border border-dashed py-4 text-center text-muted-foreground">
    {t('slotNative90','Основной экран','Native screen')}</p>
  return <details onToggle={e=>setOpen(e.currentTarget.open)} className="min-w-0 text-sm">
    <summary className="cursor-pointer py-2">{t('slotSim90','Проверить расположение на телефоне','Check mobile placement')}</summary>
    {open && <div className="mx-auto max-w-[390px] space-y-2 rounded-xl border bg-background p-2 text-foreground">
      <div className="mx-auto h-1 w-12 rounded-lg bg-muted-foreground" aria-hidden/>
      {current.position==='after' && native}
      {!!earlier && <p>{t('slotAbove90','Выше','Before')} · {earlier}</p>}
      <p className="rounded-xl bg-primary px-2 py-3 text-center font-medium text-primary-foreground">
        {t('slotCurrent90','Эта кнопка','This button')} · {current.order}</p>
      {scope.length>earlier && <p>{t('slotBelow90','Следом или рядом','Following or tied')} · {scope.length-earlier}</p>}
      {current.position==='before' && native}
      {!rows && <p role="status">{allowed&&query.isFetching?t('slotCheck90','Проверяем…','Checking…'):
        t('slotNoData90','Нет данных о соседних кнопках.','Other button positions are unavailable.')}</p>}
      {rows && <p className="text-xs text-muted-foreground">{t('slotCount90','Другие кнопки запуска приложений','Other app launch buttons')} · {rows.length}</p>}
      {equal && <p role="status">{t('slotTie90','Приоритет совпадает. Задайте другое число, чтобы зафиксировать порядок.','Priority tie. Choose a different number to fix ordering.')}</p>}
      {scope.length>=4 && <p>{t('slotPages90','Кнопки разделятся на страницы.','Launch buttons will span multiple pages.')}</p>}
      {overlap && <p role="alert">{t('slotConflict90','Уже разрешена другая замена. До устранения конфликта останутся обычные кнопки.',
        'Another replacement is approved. Only regular buttons will be available until the conflict is resolved.')}</p>}
    </div>}
  </details>
}
