import { strToU8, zipSync } from 'fflate'
import { business35, businessGrants35, type Business35, type Runtime40 } from './business35'
import { replacePlacements60 } from './platform-spec50'
import type { Summary } from './extensions-api'

export const kinds = ['card','list','dialog','actions','sound','motion'] as const
export type BlockType = typeof kinds[number]
export type Copy90 = {ru:string;en:string}
type Block = {kind:BlockType;title:Copy90;body:Copy90}
export type Place90 = Runtime40['placements'][number]
export type Draft90 = {id:string;publisher:string;version:string;name:Copy90;blocks:Block[];places:Place90[];replace:boolean}
export const places:Record<Place90,Copy90> = {
  profile:{ru:'Профиль',en:'Profile'}, home:{ru:'Главная',en:'Home'},
  subscriptions:{ru:'Подписки',en:'Subscriptions'}, plans:{ru:'Тарифы',en:'Plans'},
  support:{ru:'Поддержка',en:'Support'}, referrals:{ru:'Приглашения',en:'Invitations'},
  transactions:{ru:'Транзакции',en:'Transactions'},notifications:{ru:'Уведомления',en:'Notifications'},
  faq:{ru:'Вопросы',en:'FAQ'},promo:{ru:'Промокоды',en:'Promo codes'},events:{ru:'События',en:'Events'},
  bonuses:{ru:'Бонусы',en:'Rewards'},admin:{ru:'Стенд панели',en:'Admin preview'},
}
export const palette:Record<BlockType,Block>={
  card:{kind:'card',title:{ru:'Первые шаги',en:'First steps'},body:{ru:'Подготовьте устройство и проверьте подключение.',en:'Set up your device and check the connection.'}},
  list:{kind:'list',title:{ru:'Что понадобится',en:'What you need'},body:{ru:'Активная подписка\nУстановленное приложение',en:'Active subscription\nInstalled app'}},
  dialog:{kind:'dialog',title:{ru:'Где найти ссылку?',en:'Where is my link?'},body:{ru:'Откройте карточку подписки и нажмите «Подключить».',en:'Open your subscription card and choose Connect.'}},
  actions:{kind:'actions',title:{ru:'Моё устройство',en:'My device'},body:{ru:'Телефон\nКомпьютер',en:'Phone\nComputer'}},
  sound:{kind:'sound',title:{ru:'Проверить звук',en:'Test sound'},body:{ru:'Включите звук на панели приложения.',en:'Enable sound in the app toolbar.'}},
  motion:{kind:'motion',title:{ru:'Статус',en:'Status'},body:{ru:'Всё готово',en:'All set'}},
}
export const fresh90=():Draft90=>({
  id:'org.example.welcome',publisher:'example',version:'1.0.0',name:{ru:'Мой помощник',en:'My guide'},
  blocks:[palette.card,palette.list,palette.actions,palette.dialog],places:['profile','home','admin'],replace:false,
})
export const labels90:Record<BlockType,Copy90>={
  card:{ru:'Карточка',en:'Card'},list:{ru:'Список',en:'List'},dialog:{ru:'Диалог',en:'Dialog'},
  actions:{ru:'Панель действий',en:'Action bar'},sound:{ru:'Звук',en:'Sound'},motion:{ru:'Анимация',en:'Animation'},
}

const css = `.page{display:grid;gap:12px;padding:12px;color:var(--text)}
.box{display:grid;gap:8px;padding:14px;border-color:var(--muted);border-width:1px;border-style:solid;border-radius:16px}
.heading{font-size:18px;font-weight:700}
.copy{font-size:15px}
.row{display:flex;flex-wrap:wrap;gap:8px}
.choice{padding:10px 14px;border-radius:16px;font-weight:600;background-color:var(--surface);color:var(--text);border-style:solid;border-color:var(--muted);border-width:1px}
.selected{background-color:var(--accent);color:var(--accent-text);border-color:var(--accent)}
.signal{font-size:20px;font-weight:700;color:var(--accent);transition:opacity 240ms ease}
.dim{opacity:0.4}
`

// All authored strings become JSON literals. No HTML, CSS, URLs, credentials or
// executable author fragments are interpolated into this fixed program.
const source = `const root = sdk.document.getElementById("guide")
let lang = "", selected = 0, dialog = -1, reduced = true, pulse = false
const t = (ru,en) => lang === "ru" ? ru : en
const el = (parent, tag, cls, text) => {
  const node = sdk.document.createElement(tag)
  node.className = cls
  if (text) node.textContent = text
  parent.appendChild(node)
  return node
}
function button(parent, id, label, action, active) {
  const node = el(parent, "button", "choice" + (active ? " selected" : ""), label)
  node.id = id
  node.onclick = action
}
function draw() {
  root.replaceChildren()
  if (dialog >= 0) {
    const item = blocks[dialog], box = el(root,"section","box")
    el(box,"h2","heading",item.title[lang])
    el(box,"p","copy",item.body[lang])
    button(box,"back",t("Назад","Back"),()=>{dialog=-1;draw()},true)
    return
  }
  blocks.forEach((item,index)=>{
    const box=el(root,"section","box"), title=item.title[lang], text=item.body[lang], id="row"+index
    if (item.kind==="dialog") {
      button(box,id,title,()=>{dialog=index;draw()},false)
      return
    }
    if (item.kind==="sound") {
      el(box,"small","copy",text)
      button(box,id,title,()=>sdk.sound(620,140),true)
      return
    }
    if (item.kind==="motion") el(box,"span","signal","●")
    el(box,"h2","heading",title)
    if (item.kind==="list") {
      const list=el(box,"ul","copy")
      for(const row of text.split("\\n"))el(list,"li","copy",row)
    } else if (item.kind==="actions") {
      const group=el(box,"div","row")
      text.split("\\n").forEach((label,i)=>{
        const value=index*10+i+1
        button(group,id+"_"+i,label,async()=>{
          try {
            await sdk.api("save",[value])
            selected=value; draw()
          } catch { el(box,"small","copy",t("Не удалось сохранить выбор","Could not save your choice")) }
        },value===selected)
      })
    } else el(box,"p","copy",text)
  })
}
sdk.on("state",state=>{
  if (lang!==state.locale || reduced!==state.reducedMotion) {
    lang=state.locale; reduced=state.reducedMotion; pulse=false; draw()
  }
})
sdk.frame(ms=>{
  if (reduced) return
  const next=ms%1800>900
  if (next!==pulse) {
    pulse=next
    for(const node of root.querySelectorAll(".signal"))node.classList.toggle("dim",pulse)
  }
})
sdk.api("load").then(data=>{
  selected=data.rows[0][0]?.choice || 0
  if (lang) draw()
}).catch(()=>{})
`

const valid = (text:string,length:number) => !!text.trim() && text.length<=length && !/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(text)
export function draftIssue90(draft:Draft90) {
  if (!/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*){2,5}$/.test(draft.id) || draft.id.length>96 ||
    !/^[a-z][a-z0-9-]{0,47}$/.test(draft.publisher) || !/^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/.test(draft.version)) return 'identity'
  if (!draft.places.length || !draft.places.some(p=>p!=='admin') || new Set(draft.places).size!==draft.places.length ||
      draft.places.some(p=>!Object.hasOwn(places,p))) return 'places'
  if (draft.replace && !draft.places.some(place=>replacePlacements60.includes(place))) return 'replace'
  if (!draft.blocks.length || draft.blocks.length>10) return 'blocks'
  for(const lang of ['ru','en'] as const) {
    if(!valid(draft.name[lang],64)) return 'text'
    for(const item of draft.blocks) {
      if(!kinds.includes(item.kind) || !valid(item.title[lang],64)) return 'text'
      const rows=item.body[lang].split('\n')
      const list=item.kind==='actions'||item.kind==='list'
      if(rows.length>(list?6:1)||rows.some(row=>!valid(row,list?60:180)))return 'text'
      if(list && rows.length!==item.body.en.split('\n').length)return 'lines'
    }
  }
}

export function compile90(draft:Draft90) {
  if (draftIssue90(draft)) throw new Error('Invalid builder draft')
  const markup='<main id="guide" class="page"></main>'
  const script='const blocks = '+JSON.stringify(draft.blocks).replaceAll('<','\\u003c')+'\n'+source
  const runtime = {placements:draft.places, audio:draft.blocks.some(b=>b.kind==='sound')}
  const platform={
    ui:'dom',fullstack:draft.replace ? {trust:'trusted',replace:true} : {trust:'standard'},
    storage:{version:1,maxRows:1,maxBytes:4096,tables:[{name:'preferences',columns:[{name:'choice',type:'int'}]}]},
    routes:[
      {name:'load',scope:'personal',trigger:'api',operations:[{op:'get',table:'preferences',id:'current'}]},
      {name:'save',scope:'personal',trigger:'api',operations:[{op:'put',table:'preferences',id:'current',values:{choice:{arg:0}}}]},
    ],
  }
  // Keep the emitted field order identical to Kit's application compiler.
  const expanded={
    sdk70:true,sdk90:true,app:true,
    schema:1,moves:[],rewards:[],leaderboard:false,events:[],readUser:false,readSubscription:false,
    runtime:{width:640,height:320,surface:'2d',audio:runtime.audio,inputs:[],inventory:0,rooms:0,
      placements:runtime.placements,js:script,html:markup,css},platform,
  }
  const business=business35.parse(expanded)
  const permissions=['ui.cabinet.profile',...businessGrants35(business)]
  const manifest={manifestVersion:1,apiVersion:'9.0',type:'module',kind:'app',id:draft.id,
    version:draft.version,publisher:draft.publisher,name:draft.name,permissions}
  const ui={component:'app',slots:['cabinet.profile'],defaults:{tone:'info',message:draft.name}}
  const json=(value:unknown)=>strToU8(JSON.stringify(value))
  const files=(compiled:boolean):Record<string,Uint8Array>=>({
    'manifest.json':json(manifest),'ui.json':json({...ui,business:compiled?expanded:{runtime,platform}}),
    ...(compiled ? {} : {'runtime/main.js':strToU8(script),'runtime/view.html':strToU8(markup),'runtime/style.css':strToU8(css)}),
  })
  function archive(compiled:boolean){
    const bytes=zipSync(files(compiled),{level:0,mtime:new Date(2000,0,1)})
    return new File([new Uint8Array(bytes)],draft.id+'-'+draft.version+(compiled?'.rzx':'-source.zip'),{type:'application/zip'})
  }
  return {business,permissions,files,archive}
}

export function inspectSlots90(draft:Draft90, installed:readonly Summary[]) {
  const live=installed.filter(row=>row.enabled && !row.removed && !row.autoDisabled && row.extensionId!==draft.id)
  const catalog=live.filter(row=>row.grants.includes('catalog.launch'))
  return {
    full:catalog.length>=24,
    update:installed.some(row=>row.extensionId===draft.id),
    slots:draft.places.map(place=>{
      const candidates=live.filter(row=>row.grants.some(grant=>grant===(place==='profile'?'ui.cabinet.profile':'runtime.'+place)))
      return {place,count:candidates.length,overlap:draft.replace && replacePlacements60.includes(place) &&
        candidates.some(row=>row.grants.includes('fullstack.replace'))}
    }),
  }
}
export type Bundle90 = {business:Business35; permissions:string[];archive:(compiled:boolean)=>File}
