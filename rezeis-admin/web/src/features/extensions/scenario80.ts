import { z } from 'zod'
import type { Business35 } from './business35'
import { isRead50, type Platform50, type Route50 } from './platform-spec50'
import { mockProvider, previewIntegrations } from './platform-preview50'
import type { PlatformProvider } from './runtime40/bridge'

export const personas = {
  new:{principal:'new-member',ageDays:1,points:0},
  regular:{principal:'regular-member',ageDays:90,points:200},
  veteran:{principal:'veteran-member',ageDays:540,points:10000},
}
export const plans = {
  none:{planId:'',daysLeft:-1}, active:{planId:'basic',daysLeft:30},
  expiring:{planId:'plus',daysLeft:1}, expired:{planId:'plus',daysLeft:0},
}
export const events = [
  'signout','signin','consent','revoke','expire','link','closed','stale','failure','restore','timeout','dropAck','move',
] as const
export const interactions90 = [
  'begin','sun','moon','still','offline','online','fill','attach','submit','accepted','declined','withdrawn',
  'button1','button2','button3','button4','button5','button6',
  'tapNW','tapN','tapNE','tapW','tapCenter','tapE','tapSW','tapS','tapSE',
  'wait1','wait5','wait30','pause','resume',
] as const
const step = z.discriminatedUnion('type',[
  z.strictObject({type:z.literal('lab'),value:z.enum(interactions90)}),
  z.strictObject({type:z.literal('account'),value:z.enum(['new','regular','veteran'])}),
  z.strictObject({type:z.literal('plan'),value:z.enum(['none','active','expiring','expired'])}),
  z.strictObject({type:z.literal('event'),value:z.enum(events)}),
  // Only indexes of synthetic probes. Never serialize identifiers, links,
  // user input, uploaded files, field values or responses from a package.
  z.strictObject({type:z.literal('probe'),value:z.enum(['read','write','integration']),slot:z.int().min(0).max(95)}),
])
const schema=z.strictObject({version:z.union([z.literal(1),z.literal(2)]),steps:z.array(step).min(1).max(64)})
  .refine(plan=>plan.version===2 || !plan.steps.some(s=>s.type==='lab'))
export type ScenarioStep = z.infer<typeof step>
export type Probe = Extract<ScenarioStep,{type:'probe'}>
export function encodeScenario(steps:ScenarioStep[]) {
  return JSON.stringify(schema.parse({version:steps.some(s=>s.type==='lab')?2:1,steps}),null,2)
}
export function decodeScenario(raw:string) {
  if (raw.length>16384) throw new RangeError('size')
  return schema.parse(JSON.parse(raw)).steps
}

export const sampleInstallation={id:'00000000-0000-4000-8000-000000000080',generation:1}
export type Installation = {id:string;generation:number}
export function checkLink(value:string, expected:Installation, profile:boolean) {
  if (value.length>240) return {status:'invalid' as const}
  const parsed=/^\/settings\?app=([a-f0-9-]{36})\.([1-9][0-9]{0,9})(?:&route=(\/[A-Za-z0-9_/-]{0,95}))?$/.exec(value)
  if (!parsed || parsed[3]?.includes('//')) return {status:'invalid' as const}
  if (parsed[1]!==expected.id) return {status:'other' as const}
  if (Number(parsed[2])!==expected.generation) return {status:'stale' as const}
  if (!profile) return {status:'closed' as const}
  return {status:'ok' as const,route:parsed[3] ?? '/'}
}

export function probes(app:Platform50) {
  const calls=app.routes.filter(r=>r.trigger==='api')
  return {
    read:calls.filter(isRead50).map(r=>r.name),
    write:calls.filter(r=>!isRead50(r)).map(r=>r.name),
    integration:previewIntegrations(app).map(r=>r.route),
  }
}
export function captureProbe(app:Platform50, name:string): Probe|undefined {
  const routes=probes(app)
  for(const kind of ['read','write','integration'] as const) {
    const slot=routes[kind].indexOf(name)
    if (slot>=0) return {type:'probe',value:kind,slot}
  }
}

function syntheticArgs(app:Platform50,route:Route50) {
  const args:(string|number|boolean)[]=[]
  for(const op of route.operations) {
    if (op.op==='revision') continue
    if (op.op==='expect') {
      args[op.revision.arg]='00000000-0000-4000-8000-000000000001'
      continue
    }
    if (op.op==='page' && typeof op.after==='object') args[op.after.arg]=''
    const fields=app.storage.tables.find(t=>t.name===op.table)?.columns
    const values='values' in op ? op.values : 'where' in op ? op.where : {}
    for(const [key,value] of Object.entries({...values,...('id' in op && {id:op.id})})) {
      if (!value || typeof value!=='object' || !('arg' in value)) continue
      const type=fields?.find(c=>c.name===key)?.type
      args[value.arg]=type==='bool'?true:type==='int'?7:'demo'
    }
  }
  return Array.from(args,value=>value ?? 'demo')
}

export type Outcome = 'ready'|'ok'|'expired'|'closed'|'signedOut'|'denied'|'stale'|'timeout'|'lost'|'missing'|'changed'
export type Result = {status:Outcome;count?:number}
// One disposable simulation per build. Interleave API probes with the actual
// lab steps so both see the same member's writes, consent and one-shot faults.
export function createScenario80(business:Business35, reference?:Platform50, interactive=false) {
  if(!business.platform?.fullstack) throw new Error('Unsupported')
  const app=business.platform
  const calls=probes(app)
  const base=reference && probes(reference)
  const stores=new Map<string,PlatformProvider>()
  const approved=new Set<string>(interactive?['regular']:[])
  const subscriptions=new Map<string,keyof typeof plans>()
  let user:keyof typeof personas='regular'
  let signed=true
  const faults={offline:false,timeout:false,drop:false}
  const signal=new AbortController().signal
  function backend() {
    const plan=subscriptions.get(user) ?? 'active'
    const scope=user+'/'+plan
    let provider=stores.get(scope)
    if(!provider){
      provider=mockProvider(app,'{}',{...personas[user],...plans[plan]}) ?? undefined
      if(provider) stores.set(scope,provider)
    }
    return provider
  }
  async function run(action:ScenarioStep):Promise<Result> {
    if(action.type==='account'){ user=action.value; signed=true; return {status:'ready'} }
    if(action.type==='plan'){ subscriptions.set(user,action.value); return {status:'ready'} }
    if(action.type==='event') {
      switch(action.value){
        case 'signout': signed=false;return {status:'signedOut'}
        case 'signin': signed=true;return {status:'ready'}
        case 'revoke': approved.delete(user);return {status:'denied'}
        case 'expire': subscriptions.set(user,'expired');return {status:'expired'}
        case 'restore': faults.timeout=faults.offline=faults.drop=false;return {status:'ready'}
        case 'failure': faults.offline=true;return {status:'ready'}
        case 'timeout': faults.timeout=true;return {status:'ready'}
        case 'dropAck': faults.drop=true;return {status:'ready'}
        case 'closed': return {status:'closed'}
        case 'stale': return {status:'stale'}
        case 'link': {
          if (!business.sdk70 || !business.runtime?.placements.includes('profile')) return {status:'closed'}
          if (!signed) return {status:'signedOut'}
          if (business.readSubscription && plans[subscriptions.get(user) ?? 'active'].daysLeft<=0) return {status:'expired'}
          return {status:approved.has(user)?'ok':'denied'}
        }
      }
    }
    const plan=subscriptions.get(user) ?? 'active'
    if(!signed) return {status:'signedOut'}
    if(business.readSubscription && plans[plan].daysLeft<=0) return {status:'expired'}
    if(action.type==='event' && action.value==='consent'){ approved.add(user);return {status:'ok'} }
    if(!approved.has(user)) return {status:'denied'}
    if(action.type==='lab'){
      if(action.value==='offline'||action.value==='online') faults.offline=action.value==='offline'
      return {status:'ready'}
    }
    if(faults.offline) return {status:'denied'}
    if(action.type==='event') return {status:business.moves.length?'ok':'missing'}
    const name=calls[action.value][action.slot]
    if(!name) return {status:'missing'}
    if(base && base[action.value][action.slot]!==name) return {status:'changed'}
    if(action.value==='integration' && faults.timeout){faults.timeout=false;return {status:'timeout'}}
    const provider=backend()
    if(!provider) return {status:'denied'}
    const local=app.routes.find(r=>r.name===name)
    const integration=app.fullstack?.integrations?.find(i=>i.route===name)
    const args=local?syntheticArgs(app,local):integration?.fields.map(()=> 'demo') ?? []
    let result:Result={status:'denied'}
    await provider({route:name,args,readonly:action.value==='read',intervalMs:0},signal,reply=>{
      if(!reply) return
      if(faults.drop && action.value!=='read') {
        // The isolated write has already committed. Never replay it here.
        faults.drop=false
        result={status:'lost'}
      } else result={status:'ok', count:reply.rows.reduce((total,row)=>total+row.length,0)}
    })
    return result
  }
  return {run,backend,faults}
}

export async function replay(business:Business35, raw:ScenarioStep[], reference?:Platform50) {
  const steps=schema.parse({version:2,steps:raw}).steps
  const {run}=createScenario80(business,reference,steps.some(action=>action.type==='lab'))
  const history:Result[]=[]
  for(const action of steps) history.push(await run(action))
  return history
}
