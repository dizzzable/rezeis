import { expect, it } from 'vitest'
import type { Business35 } from './business35'
import { mockProvider, previewView } from './platform-preview50'
import { captureProbe,checkLink,decodeScenario,encodeScenario,probes,replay,sampleInstallation,type ScenarioStep } from './scenario80'

const business={
  app:true,sdk70:true,readSubscription:true,moves:[],
  runtime:{placements:['profile','admin']},
  platform:{ui:'dom', fullstack:{trust:'server',
    integrations:[{route:'lookup',fields:['topic'],result:['id','message']},{route:'submit',fields:['name'],result:['id']}],
    forms:[{route:'submit'}]},
    storage:{version:1,maxRows:50,maxBytes:65536,tables:[{name:'tips',columns:[{name:'seen',type:'bool'}]}]},
    routes:[
      {name:'save',scope:'personal',trigger:'api',operations:[{op:'put',table:'tips',id:'recent',values:{seen:{arg:0}}}]},
      {name:'load',scope:'personal',trigger:'api',operations:[{op:'get',table:'tips',id:'recent'}]},
    ]},
} as unknown as Business35
const app=business.platform!
const step=(value:Extract<ScenarioStep,{type:'event'}>['value']):ScenarioStep=>({type:'event',value})
const write=captureProbe(app,'save')!
const read=captureProbe(app,'load')!
const api=captureProbe(app,'lookup')!

it('records only bounded synthetic commands and rejects extra keys and arbitrary destinations',()=>{
  const plan=[step('consent'),write,api,step('link')]
  const exported=encodeScenario(plan)
  expect(exported).not.toMatch(/lookup|topic|form|route|save|http/)
  expect(decodeScenario(exported)).toEqual(plan)
  for(const entry of [{...api,args:['a']},{...write,slot:96},{type:'link',value:'/path'},
    {...step('consent'),accountId:'member'}]){
    expect(()=>decodeScenario(JSON.stringify({version:1,steps:[entry]}))).toThrow()
  }
  expect(()=>encodeScenario(Array(65).fill(read))).toThrow()
  expect(()=>decodeScenario(' '.repeat(16385))).toThrow()
})

it('rejects stale, foreign and closed links without disclosing or navigating URLs',()=>{
  const path='/settings?app='+sampleInstallation.id+'.1&route=/help/ios'
  expect(checkLink(path,sampleInstallation,true)).toEqual({status:'ok',route:'/help/ios'})
  expect(checkLink(path,sampleInstallation,false).status).toBe('closed')
  expect(checkLink(path,{...sampleInstallation,generation:2},true).status).toBe('stale')
  expect(checkLink(path,{...sampleInstallation,id:'other'},true).status).toBe('other')
  for(const value of [path+'#abc',path+'&token=1',path.replace('/help','//help'),path.replace('/help','/..'),
    path.replace('/help','/%2f'), 'https://other.invalid'+path]) expect(checkLink(value,sampleInstallation,true).status).toBe('invalid')
})

it('replays isolated writes, confirmation loss, account changes, revocation and expiry without real delivery', async()=>{
  const steps:ScenarioStep[]=[read,step('consent'),read,step('dropAck'),write,read,
    {type:'account',value:'new'},read,step('consent'),read,{type:'account',value:'regular'},read,
    step('signout'),step('link'),step('signin'),step('timeout'),api,api,step('revoke'),read,step('consent'),
    step('expire'),read,{type:'plan',value:'active'},read]
  const results=await replay(business,steps)
  expect(results.map(x=>x.status)).toEqual(['denied','ok','ok','ready','lost','ok','ready','denied','ok','ok',
    'ready','ok','signedOut','signedOut','ready','ready','timeout','ok','denied','denied','ok','expired','expired','ready','ok'])
  expect([2,5,9,11,24].map(i=>results[i].count)).toEqual([0,1,0,1,1])
  expect(await replay(business,steps)).toEqual(results)
  const another={...app,routes:app.routes.map(row=>({...row,name:'new_'+row.name}))}
  expect((await replay({...business,platform:another},[step('consent'),read],app))[1].status).toBe('changed')
})

it('excludes host forms and validates mock integration inputs like the real host',async()=>{
  expect(previewView(app).routes).not.toContain('submit')
  expect(probes(app).integration).toEqual(['lookup'])
  const mock=mockProvider(app,'{}')!
  const call=async(route:string,arg:string|number)=>{
    let ok=false
    await mock({route,readonly:false,args:[arg],intervalMs:0},new AbortController().signal,result=>{ok=!!result})
    return ok
  }
  expect(await call('lookup','demo')).toBe(true)
  expect(await call('submit','demo')).toBe(false)
  for(const value of [42,'a'.repeat(257),'abc\n'])expect(await call('lookup',value)).toBe(false)
})

it('keeps test link eligibility aligned with the subscription and account',async()=>{
  const results=await replay(business,[step('consent'),step('link'),step('expire'),step('link'),step('signout'),step('link'),
    step('signin'),{type:'plan',value:'active'},step('link')])
  expect(results.map(x=>x.status)).toEqual(['ok','ok','expired','expired','signedOut','signedOut','ready','ready','ok'])
})
