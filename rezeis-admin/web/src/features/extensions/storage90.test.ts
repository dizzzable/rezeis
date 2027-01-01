import { expect, it } from 'vitest'
import { mockProvider } from './platform-preview50'
import { platform90 } from './platform-spec50'
import type { PlatformRows } from './runtime40/bridge'

it('previews cursor pages, decimal summaries and a stale batch without committing a partial write', async () => {
  const spec = platform90.parse({
    ui: 'dom', fullstack: { trust: 'standard' },
    storage: { version: 1, maxBytes: 8192, maxRows: 10,
      tables: [{ name: 'items', columns: [{ name: 'points', type: 'int' }] }] },
    routes: [
      {name: 'read', scope: 'personal', trigger: 'api', operations: [
        {op:'revision'}, {op:'page',table:'items',after:{arg:0},limit:1},
        {op:'aggregate',table:'items',fn:'avg',column:'points'},
      ]},
      {name: 'save', scope: 'personal', trigger: 'api', operations: [
        {op:'expect',revision:{arg:0}},{op:'put',table:'items',id:{arg:1},values:{points:{arg:2}}},{op:'revision'},
      ]},
    ],
  })
  const execute = mockProvider(spec,'{}')!
  const signal = new AbortController().signal
  async function call(route:string,args:(number|string)[]) {
    const replies:(PlatformRows|null)[]=[]
    await execute({route,args,readonly:route==='read',intervalMs:0},signal,response=>{replies.push(response)})
    return replies[0]?.rows
  }
  expect(await call('save',['00000000-0000-4000-8000-000000000001','unread',42])).toBeUndefined()
  const first = (await call('read',['']))![0][0].revision as string
  const next = (await call('save',[first,'a',12]))![2][0].revision as string
  expect(next).not.toEqual(first)
  expect(await call('save',[first,'a',999])).toBeUndefined()
  await call('save',[next,'b',15])
  expect((await call('read',['']))?.[1]).toEqual([{id:'a',points:12}])
  expect((await call('read',['a']))?.slice(1)).toEqual([[{id:'b',points:15}],[{value:'13.500000'}]])
})

it('matches database ordering for equal values, nulls and text beyond the BMP', async () => {
  const spec = platform90.parse({
    ui: 'dom', fullstack: { trust: 'standard' },
    storage: { version: 1, maxBytes: 8192, maxRows: 10,
      tables: [{ name: 'items', columns: [{name:'label',type:'text'}], indexes:['label'] }] },
    routes: [
      {name:'seed',scope:'personal',trigger:'api',operations:[
        {op:'put',table:'items',id:'a',values:{label:'tie'}},
        {op:'put',table:'items',id:'B',values:{label:'tie'}},
        {op:'put',table:'items',id:'missing',values:{label:null}},
        {op:'put',table:'items',id:'bmp',values:{label:'\uE000'}},
        {op:'put',table:'items',id:'astral',values:{label:'🌐'}},
      ]},
      {name:'read',scope:'personal',trigger:'api',operations:[
        {op:'list',table:'items',orderBy:'label',desc:true},
        {op:'page',table:'items',limit:10,after:''},
      ]},
    ],
  })
  const execute=mockProvider(spec,'{}')!
  const signal=new AbortController().signal
  await execute({route:'seed',args:[],readonly:false,intervalMs:0},signal,response=>expect(response).not.toBeNull())
  const replies:(PlatformRows|null)[]=[]
  await execute({route:'read',args:[],readonly:true,intervalMs:0},signal,response=>{replies.push(response)})
  expect(replies[0]?.rows.map(rows=>rows.map(r=>r.id))).toEqual([
    ['missing','astral','bmp','B','a'], ['B','a','astral','bmp','missing'],
  ])
})
