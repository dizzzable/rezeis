import type { Business35 } from './business35'
import { mockProvider,previewView } from './platform-preview50'
import { parseMarkup } from './runtime40/markup'
import { acquireRuntime,releaseRuntime,preferences,snapshot,readMove,platformBridge,type RuntimeProps } from './runtime40/bridge'
import { decodeScenario,encodeScenario,interactions90,personas,plans,type ScenarioStep,type Result } from './scenario80'

type Action=typeof interactions90[number]
const commands:Record<Action,[string,string]>={
  begin:['Открыть стенд','Open lab'],sun:['Светлая тема','Light theme'],moon:['Тёмная тема','Dark theme'],
  still:['Меньше движения','Reduce motion'],offline:['Отключить сеть','Disconnect'],online:['Вернуть сеть','Reconnect'],
  fill:['Тестовые поля','Sample fields'],attach:['Встроенный PNG','Built-in PNG'],submit:['Пробная заявка','Test request'],
  accepted:['Принять заявку','Accept request'],declined:['Отклонить заявку','Decline request'],withdrawn:['Отозвать заявку','Withdraw request'],
  button1:['Кнопка 1','Button 1'],button2:['Кнопка 2','Button 2'],button3:['Кнопка 3','Button 3'],
  button4:['Кнопка 4','Button 4'],button5:['Кнопка 5','Button 5'],button6:['Кнопка 6','Button 6'],
  tapNW:['↖ Верх слева','↖ Top left'],tapN:['↑ Сверху','↑ Top'],tapNE:['↗ Верх справа','↗ Top right'],
  tapW:['← Слева','← Left'],tapCenter:['◎ Центр','◎ Center'],tapE:['→ Справа','→ Right'],
  tapSW:['↙ Низ слева','↙ Bottom left'],tapS:['↓ Снизу','↓ Bottom'],tapSE:['↘ Низ справа','↘ Bottom right'],
  wait1:['+1 с','+1 sec'],wait5:['+5 с','+5 sec'],wait30:['+30 с','+30 sec'],pause:['Пауза','Pause'],resume:['Продолжить','Resume'],
}
export const labLabel=(value:Action,lang:0|1)=>commands[value][lang]
const png='iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAGElEQVR4nGMIZ9z6P7U56T9Dem3QfxAHAEk5CJe77h8RAAAAAElFTkSuQmCC'
export type Observation = Result & {mark?:number;buttons?:number;elapsed:number;moves:number;calls:number;stepState:string}
type Sample = {ok:boolean;mark:number;buttons:number;size:number}
type Input = {op:'button';slot:number}|{op:'tap';x:number;y:number}|{op:'tick';elapsed:number}|{op:'sample'}
type Control = {offline:boolean;timeout:boolean;drop:boolean;reduced:boolean;elapsed:number;calls:number;moves:number;last:string}
const empty=():Control=>({offline:false,timeout:false,drop:false,reduced:false,elapsed:0,calls:0,moves:0,last:''})
const stamp=(values:number[])=>values.reduce((sum,n)=>(Math.imul(sum,31)+n)>>>0,0)

// The editor's lab has no account id, API transport, live movement callback,
// external credentials, or reward processing. Both builds get separate stores.
async function start(target:HTMLElement,business:Business35,control:Control,locale:'ru'|'en',signal:AbortSignal,
  user:keyof typeof personas,plan:keyof typeof plans){
  const {platform,runtime}=business
  if(!platform?.fullstack||!runtime||signal.aborted)throw new Error('Unsupported')
  const spec=previewView(platform)
  const backend=mockProvider(platform,'{}',{...personas[user],...plans[plan]})
  if(!backend)throw new Error('Invalid simulation')
  const app={...parseMarkup(runtime.html,runtime.css,platform.ui!=='canvas',true),
    simulation90:true,js:runtime.js,width:runtime.width,height:runtime.height,surface:runtime.surface,
    audio:runtime.audio,platform:spec,route:'/'}
  const frame=document.createElement('iframe')
  frame.sandbox.add('allow-scripts')
  frame.referrerPolicy='no-referrer'
  frame.title=locale==='ru'?'Повтор теста':'Test replay'
  frame.inert=true
  frame.className='block h-56 w-full max-w-full rounded-lg border'
  const reservation=Symbol()
  if(!acquireRuntime(reservation))throw new Error('Busy')
  const {port1,port2}=new MessageChannel()
  const props:RuntimeProps={app:{...runtime,platform:spec,serverNow:1_800_000_000_000},locale,state:[0,0,0],locked:false,
    remaining:100,moveCount:business.moves.length,
    onPlatform:async(call,abort,deliver)=>{
      control.calls++
      const remote=platform.fullstack?.integrations?.some(i=>i.route===call.route)
      if(control.offline || (remote&&control.timeout)){
        if(remote)control.timeout=false
        control.last=control.offline?'unavailable':'timeout'; deliver(null);return
      }
      await backend({...call,intervalMs:0},abort,value=>{
        if(!call.readonly&&control.drop){control.drop=false;control.last='lost';deliver(null);return}
        control.last=value?'ok':'denied'
        deliver(value)
      })
    }}
  const bridge=platformBridge(port1,()=>props)
  const state=()=>({...snapshot(props,control.elapsed),...preferences(frame),
    reducedMotion:control.reduced||window.matchMedia('(prefers-reduced-motion: reduce)').matches})
  let next=0,closed=false
  let resolve:((sample:Sample)=>void)|undefined
  let reject:((error:Error)=>void)|undefined
  let timer:number|undefined
  function fail(){
    if(closed)return
    closed=true;clearTimeout(timer);signal.removeEventListener('abort',fail)
    bridge.close();port1.postMessage({type:'stop'});port1.close();port2.close()
    frame.remove();releaseRuntime(reservation)
    reject?.(new Error('Lab ended'))
  }
  signal.addEventListener('abort',fail,{once:true})
  const wait=(ms:number)=>new Promise<Sample>((done,stop)=>{
    if(closed)return stop(new Error('Closed'))
    resolve=done;reject=stop;timer=window.setTimeout(fail,ms)
  })
  function finish(sample:Sample) {
    clearTimeout(timer);resolve?.(sample);resolve=undefined;reject=undefined
  }
  port1.onmessage=({data})=>{
    if(closed||!data)return
    if(data.type==='failure')return fail()
    if(data.type==='ready'&&next===0)return finish({mark:0,ok:true,buttons:0,size:0})
    if(data.type==='lab-api'||data.type==='lab-cancel'){
      return bridge.request({...data,type:data.type==='lab-api'?'api':'cancel'})
    }
    if(data.type==='lab-move'){
      const input=readMove({...data,type:'move'},props)
      if(input){control.moves++;control.last='move-'+stamp([input.index,...input.values])}
    }
    if(data.type==='lab-state'&&data.id===next&&Number.isSafeInteger(data.mark)&&
      Number.isSafeInteger(data.buttons)&&Number.isSafeInteger(data.size))finish(data)
  }
  port1.onmessageerror=fail
  frame.onerror=fail
  frame.onload=()=>{
    if(closed||!frame.contentWindow)return fail()
    try {frame.contentWindow.postMessage({type:'lab90',app,initial:state()},'*',[port2])}
    catch {fail()}
  }
  const startup=wait(6000)
  frame.src='/runtime40.html'
  target.replaceChildren(frame)
  await startup
  async function send(input:Input){
    if(closed)throw new Error('Closed')
    const result=wait(2400)
    port1.postMessage({type:'state',value:state()})
    port1.postMessage({type:'lab-command',id:++next,...input})
    return result
  }
  await send({op:'tick',elapsed:control.elapsed})
  return {
    stop:fail,send,
    receipt:(form:string,status:string)=>port1.postMessage({type:'receipt',value:{form,state:status}}),
  }
}

export function simulateForm90(business:Business35,filled:boolean,image:boolean){
  const form=business.platform?.fullstack?.forms?.[0]
  if(!form)return null
  const values=Object.fromEntries(form.fields.map(field=>[field.name,
    field.type==='image' ? image?png:'' : !filled?'':field.type==='select'?field.options?.[0]??'':
      field.type==='checkbox'?'true':field.type==='integer'?'7':'demo']))
  return {id:form.id,values,valid:form.fields.every(f=>!f.required||!!values[f.name])}
}

export async function playLab90(target:HTMLElement,business:Business35,raw:ScenarioStep[],base:Result[],
  locale:'ru'|'en',signal:AbortSignal){
  const steps=decodeScenario(encodeScenario(raw))
  const output:Observation[]=[]
  const control=empty()
  target.className=''
  let player:Awaited<ReturnType<typeof start>>|undefined
  let user:keyof typeof personas='regular',plan:keyof typeof plans='active'
  let signed=true,permission=true,paused=false,filled=false,image=false,pending=false
  const stop=()=>{player?.stop();player=undefined;filled=image=pending=false;control.elapsed=0;paused=false}
  function apply(action:ScenarioStep) {
    if(action.type==='account'){stop();user=action.value;signed=true;permission=false}
    if(action.type==='plan'){stop();plan=action.value}
    if(action.type!=='event')return
    switch(action.value){
      case 'signout':stop();signed=false;break
      case 'signin':signed=true;break
      case 'consent':permission=true;break
      case 'revoke':stop();permission=false;break
      case 'expire':plan='expired';if(business.readSubscription)stop();break
      case 'restore':control.timeout=control.offline=control.drop=false;break
      case 'failure':control.offline=true;break
      case 'timeout':control.timeout=true;break
      case 'dropAck':control.drop=true;break
    }
  }
  try{
    for(const [index,action] of steps.entries()){
      if(signal.aborted)throw new Error('Stopped')
      apply(action)
      let result={...base[index]}
      let sample:Sample|undefined
      if(action.type==='lab'){
        const value=action.value
        if(!signed)result={status:'signedOut'}
        else if(!permission)result={status:'denied'}
        else if(business.readSubscription && plans[plan].daysLeft<=0)result={status:'expired'}
        else {
          if(value==='sun'||value==='moon')target.className=value==='moon'?'dark':'preview-light'
          if(value==='still')control.reduced=true
          if(value==='offline'||value==='online')control.offline=value==='offline'
          if(value==='pause'||value==='resume')paused=value==='pause'
          if(value.startsWith('wait')&&!paused)control.elapsed+=Number(value.slice(4))*1000
          if(!player)player=await start(target,business,control,locale,signal,user,plan)
          let input:Input={op:'sample'}
          const tap=interactions90.filter(x=>x.startsWith('tap')).indexOf(value)
          if(tap>=0)input={op:'tap',x:[125,500,875][tap%3],y:[125,500,875][Math.floor(tap/3)]}
          if(value.startsWith('button'))input={op:'button',slot:Number(value.slice(6))-1}
          if(value==='begin'||(value.startsWith('wait')&&!paused))input={op:'tick',elapsed:control.elapsed}
          if(value==='fill'||value==='attach'||value==='submit'){
            const hasImage=business.platform?.fullstack?.forms?.[0]?.fields.some(f=>f.type==='image')
            if(value==='fill' && !pending)filled=true
            if(value==='attach'&&hasImage && !pending)image=true
            const form=simulateForm90(business,filled,image)
            if(pending)result={status:'denied'}
            else if(!form||(value==='attach'&&!hasImage))result={status:'missing'}
            else if(value==='submit'){
              if(control.offline||!form.valid||pending)result={status:'denied'}
              else{
                pending=true
                result={status:control.drop?'lost':'ok',count:Object.keys(form.values).length}
                control.drop=false
              }
            }else result={status:'ok',count:Object.values(form.values).filter(Boolean).length}
          }
          if(value==='accepted'||value==='declined'||value==='withdrawn'){
            const full=business.platform?.fullstack
            const form=full?.forms?.[0]
            if(!form||!full?.receipts)result={status:'missing'}
            else if(!pending||control.offline) result={status:'denied'}
            else{pending=filled=image=false;player.receipt(form.id,value);result={status:'ok'}}
          }
          const before=control.calls
          sample=await player.send(input)
          if(result.status==='ready'){
            const invoked=control.calls!==before
            if (invoked && control.last==='lost') result={status:'lost'}
            else if (invoked && control.last==='timeout') result={status:'timeout'}
            else if (invoked && ['unavailable','denied'].includes(control.last)) result={status:'denied'}
            else result={status:sample.ok?'ok':'missing'}
          }
        }
      }
      const stepState=[control.last,Number(paused),Number(control.offline),Number(pending),Number(filled),
        Number(image),target.className,Number(control.reduced)].join('|')
      output.push({...result,mark:sample?.mark,buttons:sample?.buttons,elapsed:control.elapsed,moves:control.moves,calls:control.calls,stepState})
    }
    return output
  }finally{stop()}
}

export function firstChange90(left:Result[],right:Result[]) {
  return left.findIndex((value,i)=>JSON.stringify(value)!==JSON.stringify(right[i]))
}
