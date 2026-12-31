import { expect, it } from 'vitest'
import { mockProvider, previewView } from './platform-preview50'
import type { Platform50 } from './platform-spec50'

const platform = {
  ui: 'dom',
  routes: [
    {name:'today',trigger:'api',scope:'personal',operations:[{op:'list'}]},
    {name:'save',trigger:'api',scope:'personal',operations:[{op:'put'}]},
    {name:'earned',trigger:'move',scope:'shared',operations:[{op:'get'}],webhook:'hook'},
  ],
} as unknown as Platform50

it('projects only API names and uses synthetic data without executing storage or webhooks', async () => {
  expect(previewView(platform)).toEqual({ui:'dom',routes:['today','save'],readonly:['today'],shared:true,webhook:true})
  const test = mockProvider(platform,'{"today":[[{"id":"test","score":93}]]}')!
  const cmd = {route:'today',readonly:true,args:[],intervalMs:0}
  const signal = new AbortController().signal
  await test(cmd,signal, result => expect(result).toEqual({rows:[[{id:'test',score:93}]]}))
  await test({...cmd,route:'save',readonly:false},signal,result => expect(result).toBeNull())
  expect(mockProvider(platform,'{"save":[[]]}')).toBeNull()
  expect(mockProvider(platform,'{"earned":[[]]}')).toBeNull()
  expect(mockProvider(platform,'{"today":[[{"principal":"x"}]]}')).toBeNull()
  expect(mockProvider(platform,'{"today":[[{"id":{}}]]}')).toBeNull()
})
