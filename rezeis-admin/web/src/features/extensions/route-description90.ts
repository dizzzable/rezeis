import type { Route50 } from './platform-spec50'

const metrics = {
  count:['число строк','row count'],sum:['сумма','sum'],min:['минимум','minimum'],max:['максимум','maximum'],avg:['среднее','average'],
} as const

export function describeOperations90(route:Route50,ru:boolean) {
  const values = route.operations.map(op=>{
    if (op.op==='revision') return ru?'Получить версию личных данных':'Read personal data revision'
    if (op.op==='expect') return ru?'Изменить только при совпадении версии':'Write only if revision matches'
    if (op.op==='page') return op.table+' · '+(ru?'Страница, до ':'Page, up to ')+op.limit+(ru?' строк':' rows')
    if (op.op==='aggregate') return op.table+(op.column?'.'+op.column:'')+' · '+metrics[op.fn][ru?0:1]
    return op.table
  })
  return [...new Set(values)].join(', ')
}
