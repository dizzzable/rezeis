import {expect,it} from 'vitest'
import {decodeScenario,encodeScenario,interactions90,replay,type ScenarioStep} from './scenario80'
import {simulateForm90,firstChange90} from './lab90'
import {compile90,fresh90} from './builder90-package'
import type {Business35} from './business35'

it('accepts fixed presets in scenario v2 only and keeps legacy JSON unchanged',async()=>{
  const legacy:ScenarioStep[]=[{type:'event',value:'signin'}]
  expect(JSON.parse(encodeScenario(legacy)).version).toBe(1)
  const steps=interactions90.map(value=>({type:'lab' as const,value}))
  expect(decodeScenario(encodeScenario(steps))).toEqual(steps)
  expect(JSON.parse(encodeScenario(steps)).version).toBe(2)
  expect(()=>decodeScenario(JSON.stringify({version:1,steps}))).toThrow()
  for (const data of [{type:'lab',value:'tapCenter',x:10,y:15},{type:'lab',value:'upload',file:'private'},{type:'lab',value:'fill',text:'key'}]) {
    expect(()=>decodeScenario(JSON.stringify({version:2,steps:[data]}))).toThrow()
  }
  expect(await replay(compile90(fresh90()).business,steps)).toHaveLength(steps.length)
})

it('uses only fixture values and the built-in PNG and compares the first changed state',()=>{
  const app={platform:{fullstack:{forms:[{id:'support',fields:[
    {type:'text',name:'description',required:true},{type:'image',name:'attachment',required:true},
  ]}]}}} as unknown as Business35
  expect(simulateForm90(app,true,false)?.valid).toBe(false)
  expect(simulateForm90(app,true,true)).toMatchObject({valid:true,values:{description:'demo',attachment:expect.stringMatching(/^iVBOR/)}})
  const value={status:'ok' as const,mark:142}
  expect(firstChange90([value,value],[value,value])).toBe(-1)
  expect(firstChange90([value,value],[value,{...value,mark:143}])).toBe(1)
})
