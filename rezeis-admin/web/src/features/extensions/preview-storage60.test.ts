import { expect, it } from 'vitest'
import type { Platform50 } from './platform-spec50'
import { mockProvider } from './platform-preview50'
import type { PlatformProvider, PlatformRows } from './runtime40/bridge'

const demo: Platform50 = {
  ui:'dom', fullstack:{trust:'standard'},
  storage:{version:1,maxBytes:4096,maxRows:1,tables:[{name:'records',columns:[{name:'n',type:'int'}]}]},
  routes:[
    { name:'set', trigger:'api', scope:'personal', operations:[{op:'put',table:'records',id:{arg:0},values:{n:{arg:1}}}] },
    { name:'read', trigger:'api', scope:'personal', operations:[{op:'list',table:'records'}] },
    { name:'shared', trigger:'api', scope:'shared', operations:[{op:'list',table:'records'}] },
  ],
}
async function call(provider: PlatformProvider, route: string, args: (string|number)[] = []) {
  let result: PlatformRows | null | undefined
  await provider({route,args,readonly:route !== 'set',intervalMs:0},new AbortController().signal,r=>{result=r})
  return result
}
it('SDK 6 previews have disposable data isolated by scope and preview instance', async () => {
  const local = mockProvider(demo,'{}')!
  const expected = {rows:[[{id:'row',n:2}]]}
  expect(await call(local,'set',['row',2])).toEqual(expected)
  expect(await call(local,'set',['another',5])).toBeNull()
  expect(await call(local,'set',['row','bad'])).toBeNull()
  expect(await call(local,'read')).toEqual(expected)
  expect(await call(local,'shared')).toEqual({rows:[[]]})
  expect(await call(mockProvider(demo,'{}')!,'read')).toEqual({rows:[[]]})
  expect(await call(mockProvider({...demo,fullstack:undefined},'{}')!,'set',['row',2])).toBeNull()
})
