type Factory = (ports:unknown)=>(name:string)=>Record<string,any>
let resolve:ReturnType<Factory>|undefined
export function slot(name:string,member:string){return resolve?.(name)?.[member]}
export async function preload(){
 const host=globalThis as typeof globalThis & {__rzx36?:(factory:Factory)=>void}
 let script:HTMLScriptElement|undefined
 try{
  const c=new AbortController(),timer=setTimeout(()=>c.abort(),2500)
  const response=await fetch(base+'/current',{cache:'no-store',redirect:'error',signal:c.signal})
  clearTimeout(timer)
  if(!response.ok)return
  const {key,integrity}=await response.json()
  if(!/^[\w-]{1,128}:[1-9]\d*:[a-f0-9]{64}$/.test(key)||!/^sha256-[a-zA-Z0-9+/]{43}=$/.test(integrity))return
  const {ports}=await import('./native-ports')
  script=document.createElement('script')
  if(!('integrity' in script))return
  script.src=base+'/asset/'+encodeURIComponent(key)
  script.integrity=integrity
  script.crossOrigin='anonymous'
  await new Promise<void>((done,fail)=>{
    const stop=setTimeout(fail,6000)
    host.__rzx36=factory=>{
      if(!script||document.currentScript!==script)return
      resolve=factory(ports)
    }
    script!.onload=()=>{clearTimeout(stop);done()}
    script!.onerror=()=>{clearTimeout(stop);fail()}
    document.head.appendChild(script!)
  })
 }catch{resolve=undefined}
 finally{delete host.__rzx36;script?.remove()}
}
