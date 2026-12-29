import { studioApp, sdkPermissions, type StudioApp } from './studio'
import StudioView from './studio-view'
import { useRef, useState } from 'react'
import { ArrowDown, ArrowUp, GripVertical, Plus, Trash2 } from 'lucide-react'
import { strToU8, zipSync } from 'fflate'
import { Button } from '@/components/ui/button'
import { placementKeys, placementSlots } from './extension-slots'
import { EntryPreview } from './entry-preview'
import { HomeFields } from './home-fields'
import { TabStyle } from './extension-tabs'
import { LayoutFields } from './layout-fields'
import { NoticeCard } from './notice-card'
import { useLabels, type Label } from './use-extensions'
import { prepareStudioArchive, selectAssets, studioFiles, studioKinds, type Assets, type StudioKind } from './studio-package'
import type { Detail, Settings } from './extensions-api'

type Text = Settings['message']
type Ui = Detail['current']['ui']
type Question = NonNullable<NonNullable<Ui['tab']>['questions']>[number]
type Block = { type: 'details'; label: Text; body: Text }
type Kind = 'runStudio' | 'homeLayout' | 'createTab' | 'createSection' | 'createEntry'
const blank = () => ({ ru: '', en: '' })
const languages = ['ru', 'en'] as const
const input = 'mt-1 block w-full min-w-0 rounded-md border bg-background p-2 text-sm'
const authSlots = ['cabinet.auth', 'cabinet.login', 'cabinet.register'] as const
const valid = (t: Text) => languages.every(l => t[l].trim())
const initialAuth: NonNullable<Settings['auth']> = {
  buttons: 'adaptive', order: ['TELEGRAM', 'GOOGLE', 'YANDEX', 'MAILRU'],
  accountButton: 'accent', collapse: true, layout: 'providers-first',
}

function CopyFields({ label, value, set, max = 64 }: {
  label: string; value: Text; set: (next: Text) => void; max?: number
}) {
  const Field = max > 64 ? 'textarea' : 'input'
  return <div className="grid gap-2 sm:grid-cols-2">{languages.map(lang => (
    <label key={lang}>{label} · {lang.toUpperCase()}
      <Field className={input} lang={lang} value={value[lang]} maxLength={max}
        onChange={e => set({ ...value, [lang]: e.target.value })} />
    </label>
  ))}</div>
}

function buildDraft(id: string, publisher: string, version: string, name: Text,
  ui: Pick<Ui, 'slots' | 'component' | 'studio' | 'home' | 'tab' | 'auth' | 'blocks' | 'placement'> & { defaults: Settings },
  multi?: { kind: StudioKind; files: ReturnType<typeof studioFiles>; assets: Assets }) {
  const permissions: string[] = ui.slots.map(slot => 'ui.' + slot)
  if (ui.home?.admin) permissions.push('layout.admin.home')
  if (ui.home?.cabinet) permissions.push('layout.cabinet.home')
  if (ui.tab?.questions) permissions.push('store.self.answers')
  if (ui.tab?.destination) permissions.push('open.' + ui.tab.destination)
  const apiVersion = multi ? '3.3' : ui.studio ? '2.0' : '1-preview.1'
  const extra = sdkPermissions(apiVersion, ui)
  if (!extra) return
  permissions.push(...extra)
  const manifest = { manifestVersion: 1, apiVersion, type: 'declarative', id, publisher, version, name, permissions }
  const descriptor = { ...ui, fields: { title: { ru: 'Название', en: 'Title' } } }
  const filename = id + '-' + version + '.rzx'
  if (multi) return prepareStudioArchive(filename, multi.kind, { ...manifest, kind: multi.kind }, descriptor, multi.files, multi.assets)
  const contents = {
    'manifest.json': strToU8(JSON.stringify(manifest)),
    'ui.json': strToU8(JSON.stringify(descriptor)),
  }
  if (Object.values(contents).some(b => b.length > 8192)) return
  const bytes = zipSync(contents, { level: 0, mtime: new Date(2000, 0, 1) })
  return new File([new Uint8Array(bytes)], filename, { type: 'application/zip' })
}

const starter: StudioApp = {
  initial: [0], persist: true,
  theme: { surface: 'gradient', radius: 16 },
  motion: { trigger: 'enter', duration: 300, frames: [{ y: 12, opacity: 0 }] },
  pages: [{ title: { ru: 'Моя цель', en: 'My goal' }, items: [
    { type: 'progress', label: { ru: 'Прогресс', en: 'Progress' }, source: 0, max: 10 },
    { type: 'button', label: { ru: 'Ещё шаг', en: 'Next step' }, run: [{ op: 'add', target: 0, value: 1 }],
      when: { source: 0, op: 'lt', value: 10 } },
    { type: 'button', label: { ru: 'Сначала', en: 'Reset' }, run: [{ op: 'set', target: 0, value: 0 }] },
  ] }],
}
function parseStudio(raw: string) {
  try { return studioApp.safeParse(JSON.parse(raw)).data } catch { return undefined }
}

export default function Builder({ inspect }: { inspect: (file: File) => void }) {
  const { text, locale } = useLabels()
  const [kind, setKind] = useState<Kind>('createTab')
  const [id, setId] = useState('local.operator.club')
  const [publisher, setPublisher] = useState('operator')
  const [version, setVersion] = useState('1.0.0')
  const [name, setName] = useState<Text>({ ru: 'Клуб', en: 'Club' })
  const [message, setMessage] = useState<Text>(blank)
  const [target, setTarget] = useState('both')
  const [section, setSection] = useState<keyof typeof placementKeys>('cabinet.dashboard')
  const [entrySlot, setEntrySlot] = useState<typeof authSlots[number]>('cabinet.auth')
  const [style, setStyle] = useState<NonNullable<Settings['tabStyle']>>({ icon: 'star', order: 20 })
  const [destination, setDestination] = useState<NonNullable<Ui['tab']>['destination']>()
  const [entryDraft, setEntryDraft] = useState(initialAuth)
  // Keep the registration copy when switching templates, but never export it
  // or validate hidden inputs in a login-only package.
  const auth = entrySlot === 'cabinet.login'
    ? { ...entryDraft, registerTitle: undefined, registerMessage: undefined } : entryDraft
  const [placement, setPlacement] = useState<NonNullable<Settings['placement']>>({ position: 'before', order: 20 })
  const [questions, setQuestions] = useState<Question[]>([])
  const [details, setDetails] = useState<Block[]>([])
  const [previewWidth, setPreviewWidth] = useState('')
  const [previewTheme, setPreviewTheme] = useState('')
  const [language, setLanguage] = useState(locale)
  const drag = useRef<number | null>(null)
  const [layout, setLayout] = useState<NonNullable<Settings['home']>>({
    admin: ['metrics','actions','charts','health','attention','timeline'],
    cabinet: { columns: 2, order: ['connect','renew','upgrade','topUp'] },
  })
  const [drafts, setDrafts] = useState(() => {
    const raw = JSON.stringify(starter, null, 2)
    return { admin: raw, cabinet: raw }
  })
  const [editor, setEditor] = useState<'admin' | 'cabinet'>('cabinet')
  const [sdk, setSdk] = useState('2.0')
  const [studioKind, setStudioKind] = useState<StudioKind>('page')
  const [assets, setAssets] = useState<Assets>(() => new Map())
  const [assetError, setAssetError] = useState<Label>()
  const [packing, setPacking] = useState(false)
  const side = target === 'admin' || target === 'cabinet' ? target : editor
  const raw = drafts[side]
  const setRaw = (value: string) => setDrafts(previous => ({ ...previous, [side]: value }))
  const designing = kind === 'runStudio'
  const studio = designing ? {
    ...(target !== 'admin' && { cabinet: parseStudio(drafts.cabinet) }),
    ...(target !== 'cabinet' && { admin: parseStudio(drafts.admin) }),
  } : undefined
  const app = studio?.[side]
  const files = studio && sdk === '3.3' ? studioFiles(studio, assets) : undefined
  const needsAction = files && !files.interactive && (studioKind === 'module' || studioKind === 'game')
  function updateStudio(patch: Partial<StudioApp>) {
    setRaw(JSON.stringify({ ...app, ...patch }, null, 2))
  }
  const native = kind === 'homeLayout'
  const home = { ...(target !== 'cabinet' && { admin: layout.admin }), ...(target !== 'admin' && { cabinet: layout.cabinet }) }
  const tab = designing || kind === 'createTab'
  const entry = kind === 'createEntry'
  const interactive = !designing && tab && target !== 'admin'
  const blocks = !designing && !entry && details.length ? details : undefined
  const defaults: Settings = { tone: 'info', message }
  const slots: Ui['slots'] = native ? (target === 'admin' ? ['admin.dashboard'] : target === 'cabinet' ? ['cabinet.dashboard'] : ['admin.dashboard','cabinet.dashboard']) :
    entry ? [entrySlot] : !tab ? [section] :
    target === 'admin' ? ['admin.tabs'] : target === 'cabinet' ? ['cabinet.tabs'] : ['admin.tabs', 'cabinet.tabs']
  const ui = {
    slots, component: 'notice' as const, defaults, blocks, studio,
    ...(native ? { home } : tab ? { tab: { ...style, ...(interactive && { destination, questions: questions.length ? questions : undefined }) } }
      : entry ? { auth } : { placement }),
  }
  const ready = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*){2,5}$/.test(id) &&
    /^[a-z][a-z0-9-]*$/.test(publisher) && /^(0|[1-9]\d{0,5})(\.(0|[1-9]\d{0,5})){2}$/.test(version) &&
    !needsAction && (!designing || !!app) && valid(name) && valid(message) && (!entry || !auth.registerMessage || valid(auth.registerMessage)) &&
    (!entry || !auth.registerTitle || valid(auth.registerTitle)) &&
    (!blocks || blocks.every(b => valid(b.label) && valid(b.body))) &&
    (!interactive || questions.every(q => valid(q.label) && q.choices.every(valid)))
  const file = ready ? buildDraft(id, publisher, version, name, ui, files && { kind: studioKind, files, assets }) : undefined
  function changeLayout(next: Settings) {
    if (next.auth) {
      setEntryDraft(entrySlot === 'cabinet.login' ? {
        ...next.auth, registerMessage: entryDraft.registerMessage, registerTitle: entryDraft.registerTitle,
      } : next.auth)
    }
    if (next.placement) setPlacement(next.placement)
  }
  function move(from: number, to: number) {
    const next = [...questions]
    next.splice(to, 0, ...next.splice(from, 1))
    setQuestions(next)
  }
  function change(index: number, patch: Partial<Question>) {
    setQuestions(questions.map((q, i) => index === i ? { ...q, ...patch } : q))
  }
  async function submit(action: (output: File) => void) {
    if (!file || packing) return
    if (file instanceof File) return action(file)
    setPacking(true)
    setAssetError(undefined)
    try { action(await file.pack()) }
    catch { setAssetError('assetReadError') }
    finally { setPacking(false) }
  }
  function download(file: File) {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(file)
    a.download = file.name
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 5000)
  }
  return <div className="grid min-w-0 items-start gap-4 text-sm xl:grid-cols-[1.25fr_1fr]">
    <fieldset disabled={packing} className="grid min-w-0 gap-4 rounded-xl border bg-card p-4">
      <p className="text-muted-foreground">{text('startDraft')}</p>
      <label>{text('template')}
        <select className={input} value={kind} onChange={e => setKind(e.target.value as Kind)}>
          {(['createTab','createSection','createEntry','homeLayout','runStudio'] as const).map(v => <option value={v} key={v}>{text(v)}</option>)}
        </select>
      </label>
      <div className="grid gap-2 sm:grid-cols-3">
        <label>{text('packageKey')}<input className={input} value={id} maxLength={96} onChange={e => setId(e.target.value)} /></label>
        <label>{text('authorKey')}<input className={input} value={publisher} maxLength={48} onChange={e => setPublisher(e.target.value)} /></label>
        <label>{text('version')}<input className={input} value={version} maxLength={20} onChange={e => setVersion(e.target.value)} /></label>
      </div>
      <CopyFields label={text('tabName')} value={name} set={setName} />
      <CopyFields label={text('extensionBody')} value={message} set={setMessage} max={400} />
      <label>{text('tabDestination')}
        {tab || native ? <select className={input} value={target} onChange={e => setTarget(e.target.value)}>
          <option value="both">{text('tabBoth')}</option><option value="cabinet">Reiwa</option><option value="admin">Rezeis</option>
        </select> : <select className={input} value={entry ? entrySlot : section} onChange={e =>
          entry ? setEntrySlot(e.target.value as typeof entrySlot) : setSection(e.target.value as typeof section)}>
          {(entry ? authSlots : placementSlots.filter(s => !s.endsWith('.tabs') && !authSlots.some(a => a === s)))
            .map(s => <option key={s} value={s}>{text(placementKeys[s])}</option>)}
        </select>}
      </label>
      {native ? <HomeFields home={home} update={patch => setLayout({ ...layout,...patch })} /> : tab ? <TabStyle value={style} update={setStyle} /> :
        <LayoutFields ui={ui} draft={defaults} change={changeLayout} />}
      {designing && <>
        <div className="grid gap-3 sm:grid-cols-2">
          <label>{text('sdkFormat')}
            <select className={input} value={sdk} onChange={event => setSdk(event.target.value)}>
              <option value="2.0">SDK 2.0</option>
              <option value="3.3">SDK 3.3 · {text('multipleFiles')}</option>
            </select>
          </label>
          {files && <label>{text('typeOfPackage')}
            <select className={input} value={studioKind} onChange={event => setStudioKind(event.target.value as StudioKind)}>
              {studioKinds.map(item => <option key={item} value={item}>{text(`${item}Package`)}</option>)}
            </select>
          </label>}
        </div>
        {needsAction && <p role="alert">{text('studioNeedsAction')}</p>}
        {target === 'both' && <div className="flex flex-wrap gap-2">
          {(['cabinet', 'admin'] as const).map(item => <Button key={item} variant={item === side ? 'default' : 'outline'}
            aria-pressed={item === side} onClick={() => setEditor(item)}>{item === 'admin' ? 'Rezeis' : 'Reiwa'}</Button>)}
        </div>}
        {files && <section className="grid min-w-0 gap-3 rounded-lg border p-3">
          <label className="min-w-0 font-medium">{text('addAssets')}
            <input type="file" multiple accept=".png,.jpg,.jpeg,.webp,.woff2" className={input}
              onChange={event => {
                const next = selectAssets(assets, Array.from(event.target.files ?? []))
                event.target.value = ''
                if (typeof next === 'string') setAssetError(next)
                else { setAssets(next); setAssetError(undefined) }
              }} />
          </label>
          <p className="text-xs text-muted-foreground">{text('assetRules')}</p>
          <p className="text-xs text-muted-foreground">{text('assetUsage')}</p>
          {assetError && <p role="alert">{text(assetError)}</p>}
          {[...assets.keys()].map(path => <div key={path} className="flex flex-wrap items-center justify-between gap-1">
            <div className="min-w-0">
              <code className="text-xs [overflow-wrap:anywhere]">{path}</code>
              {!files.paths.has(path) && <p className="text-xs text-muted-foreground">{text('assetUnused')}</p>}
            </div>
            <Button variant="ghost" size="sm" aria-label={text('removeItem') + ' ' + path} onClick={() => {
              const next = new Map(assets)
              next.delete(path)
              setAssets(next)
              setAssetError(undefined)
            }}><Trash2 aria-hidden />{text('removeItem')}</Button>
          </div>)}
          {!!files.missing.length && <p role="alert" className="[overflow-wrap:anywhere]">{text('assetMissing')} {files.missing.join(', ')}</p>}
          {app && <div className="grid gap-3 sm:grid-cols-2">
            {(['backgroundAsset','fontAsset'] as const).map(field => <label key={field} className="min-w-0">{text(field)}
              <select value={app.theme?.[field] ?? ''} className={input} onChange={event => updateStudio({
                theme: { ...app.theme, [field]: event.target.value || undefined },
              })}>
                <option value="">{text('assetNone')}</option>
                {[...new Set([...assets.keys(), ...files.missing])].filter(path => path.endsWith('.woff2') === (field === 'fontAsset'))
                  .map(path => <option value={path} key={path}>{path}</option>)}
              </select>
            </label>)}
          </div>}
        </section>}
        {app && <div className="grid gap-3 sm:grid-cols-2">
          <label>{text('studioSurface')}
            <select className={input} value={app.theme?.surface ?? 'plain'} onChange={event => updateStudio({
              theme: { ...app.theme, surface: event.target.value as 'plain' | 'tint' | 'gradient' },
            })}>
              {(['plain','tint','gradient'] as const).map(value => <option key={value} value={value}>{text(value)}</option>)}
            </select>
          </label>
          <label>{text('studioFont')}
            <select className={input} value={app.theme?.font ?? 'inherit'} onChange={event => updateStudio({
              theme: { ...app.theme, font: event.target.value as NonNullable<StudioApp['theme']>['font'] },
            })}>
              {(['inherit','system','rounded','serif','mono'] as const).map(value => <option key={value} value={value}>{text(value)}</option>)}
            </select>
          </label>
          {(['accent','gradient'] as const).map(key => <label key={key}>{text(key === 'accent' ? 'studioAccent' : 'studioEnd')}
            <input type="color" className="block h-10 w-full cursor-pointer rounded border" value={app.theme?.[key] ?? (key === 'accent' ? '#8864f4' : '#16bfae')}
              onChange={event => updateStudio({ theme: { ...app.theme, [key]: event.target.value } })} />
          </label>)}
          <label>{text('studioTrigger')}
            <select className={input} value={app.motion?.trigger ?? 'off'} onChange={event => updateStudio({
              motion: event.target.value === 'off' ? undefined : {
                ...starter.motion!, ...app.motion, trigger: event.target.value as NonNullable<StudioApp['motion']>['trigger'],
              },
            })}>
              {(['off','enter','tap','visible','change'] as const).map(value => <option key={value} value={value}>{text(value)}</option>)}
            </select>
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" disabled={!app.initial.length} checked={!!app.persist}
              onChange={event => updateStudio({ persist: event.target.checked })} />{text('studioSave')}
          </label>
        </div>}
        <label>{text('studioInput')} · {side === 'admin' ? 'Rezeis' : 'Reiwa'}
          <textarea spellCheck={false} rows={16} maxLength={files ? 1024 * 1024 : 8192} className={input + ' font-mono text-xs'}
            value={raw} onChange={event => setRaw(event.target.value)} />
        </label>
        {(!app || !sdkPermissions(sdk, ui)) && <p role="alert">{text('studioInvalid')}</p>}
        {app && <div className="grid gap-3 sm:grid-cols-2">
          <label>{text('studioRadius')} · {app.theme?.radius ?? 16}
            <input type="range" min="0" max="32" className="block w-full" value={app.theme?.radius ?? 16}
              onChange={event => setRaw(JSON.stringify({ ...app, theme: { ...app.theme, radius: Number(event.target.value) } }, null, 2))} />
          </label>
          {app.motion && <label>{text('studioDuration')} · {app.motion.duration}
            <input type="range" min="80" max="900" step="10" className="block w-full" value={app.motion.duration}
              onChange={event => setRaw(JSON.stringify({ ...app, motion: { ...app.motion, duration: Number(event.target.value) } }, null, 2))} />
          </label>}
        </div>}
      </>}
      {!entry && !designing && <>
        {details.map((d,i) => <div key={i} className="grid gap-2 rounded-lg border p-3">
          <CopyFields label={text('tabName')} value={d.label} set={label => setDetails(details.map((v,j) => i === j ? { ...v,label } : v))} />
          <CopyFields label={text('extensionBody')} value={d.body} max={400} set={body => setDetails(details.map((v,j) => i === j ? { ...v,body } : v))} />
          <Button variant="ghost" onClick={() => setDetails(details.filter((_,j) => j !== i))}>{text('removeItem')}</Button>
        </div>)}
        <Button variant="outline" disabled={details.length >= 4} onClick={() => setDetails([...details, { type: 'details', label: blank(), body: blank() }])}>
          <Plus />{text('addDetail')}
        </Button>
      </>}
      {interactive && <>
        <label>{text('linkTo')}
          <select className={input} value={destination ?? ''} onChange={e => setDestination((e.target.value || undefined) as typeof destination)}>
            <option value="">{text('noLink')}</option>
            {(['plans','quests','exchange'] as const).map(k => <option value={k} key={k}>{text(k)}</option>)}
          </select>
        </label>
        {questions.length > 1 && <p>{text('dragQuestion')}</p>}
        {questions.map((q,i) => <div key={i} className="grid min-w-0 gap-3 rounded-lg border p-3" onDragOver={e => e.preventDefault()}
          onDrop={e => { e.preventDefault(); if (drag.current !== null) move(drag.current, i); drag.current = null }}>
          <div className="flex items-center gap-1">
            <span draggable onDragStart={e => { drag.current = i; e.dataTransfer.setData('text/plain', String(i)) }}
              onDragEnd={() => { drag.current = null }} className="mr-auto flex cursor-grab items-center gap-2"><GripVertical />{i+1}</span>
            <Button size="icon" variant="ghost" aria-label={text('moveEarlier')} disabled={!i} onClick={() => move(i,i-1)}><ArrowUp /></Button>
            <Button size="icon" variant="ghost" aria-label={text('moveDown')} disabled={i === questions.length-1} onClick={() => move(i,i+1)}><ArrowDown /></Button>
            <Button size="icon" variant="ghost" aria-label={text('removeItem')} onClick={() => setQuestions(questions.filter((_,j) => j !== i))}><Trash2 /></Button>
          </div>
          <CopyFields label={text('questionLabel')} max={200} value={q.label} set={label => change(i,{ label })} />
          {q.choices.map((c,j) => <CopyFields key={j} label={text('choiceLabel') + ' ' + (j+1)} value={c}
            set={value => change(i,{ choices: q.choices.map((v,k) => k === j ? value : v) })} />)}
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={q.choices.length >= 4} onClick={() => change(i,{ choices: [...q.choices,blank()] })}>{text('addChoice')}</Button>
            {q.choices.length > 2 && <Button variant="ghost" onClick={() => change(i,{ choices: q.choices.slice(0,-1),
              correct: q.correct === q.choices.length-1 ? undefined : q.correct })}>{text('removeItem')} {q.choices.length}</Button>}
          </div>
          <label>{text('correctChoice')}
            <select className={input} value={q.correct ?? ''} onChange={e => change(i,{ correct: e.target.value ? Number(e.target.value) : undefined })}>
              <option value="">{text('pollChoice')}</option>
              {q.choices.map((_,j) => <option key={j} value={j}>{text('choiceLabel')} {j+1}</option>)}
            </select>
          </label>
        </div>)}
        <Button variant="outline" disabled={questions.length >= 12} onClick={() => setQuestions([...questions, { label: blank(), choices: [blank(),blank()] }])}>
          <Plus />{text('addQuestion')}
        </Button>
      </>}
    </fieldset>
    <aside className="grid min-w-0 gap-4 rounded-xl border bg-card p-4 xl:sticky xl:top-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">{text('preview')}</h3>
        <select aria-label={text('preview')} value={language} onChange={e => setLanguage(e.target.value as typeof locale)} className="rounded-md border bg-background p-2">
          {languages.map(l => <option key={l} value={l}>{text(l)}</option>)}
        </select>
      </div>
      <div className="flex flex-wrap gap-2">
        <select aria-label={text('previewSize')} value={previewWidth} onChange={e => setPreviewWidth(e.target.value)}
          className="min-w-0 flex-1 rounded-md border bg-background p-2 text-sm">
          <option value="">{text('previewFit')}</option>
          {[320,360,390,430,768].map(width => <option key={width} value={width}>{width} px</option>)}
        </select>
        <select aria-label={text('previewTheme')} value={previewTheme} onChange={e => setPreviewTheme(e.target.value)}
          className="min-w-0 flex-1 rounded-md border bg-background p-2 text-sm">
          <option value="">{text('previewAuto')}</option>
          <option value="preview-light">{text('previewLight')}</option>
          <option value="dark">{text('previewDark')}</option>
        </select>
      </div>
      <div className="max-h-[50vh] min-w-0 overflow-auto">
        <div data-extension-preview="" className={previewTheme + ' mx-auto space-y-3 bg-background text-foreground [overflow-wrap:anywhere]'}
          style={{ width: previewWidth ? Number(previewWidth) : '100%' }}>
        {designing ? app && sdkPermissions(sdk, { slots: [side + '.tabs'], studio: { [side]: app } }) && <StudioView key={raw + side} preview
          side={side} locale={language} app={app} assetFiles={files ? assets : undefined}
          facts={{ points: 120, subscriptions: 1, deviceLimit: 3 }} /> : entry ? <EntryPreview slot={entrySlot} language={language} auth={auth} name={name} message={message} />
          : <NoticeCard {...defaults} title={name} blocks={blocks} language={language} />}
        {native && <HomeFields home={home} />}
        {interactive && questions.map((q,i) => <div className="grid gap-2" key={i}>
          <strong>{i+1}. {q.label[language]}</strong>
          {q.choices.map((c,j) => <p className="rounded-lg border p-2" key={j}>{c[language]} {q.correct === j && '✓'}</p>)}
        </div>)}
        </div>
      </div>
      {!file && <p className="text-muted-foreground">{text(files ? 'multiBounds' : 'draftBounds')}</p>}
      {file && !(file instanceof File) && <p className="text-muted-foreground">
        SDK 3.3 · {text('fileCount')} {file.count} · {Math.ceil(file.length / 1024)} {text('kib')}
      </p>}
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={!file || packing} onClick={() => void submit(download)}>{text('downloadKit')}</Button>
        <Button disabled={!file || packing} onClick={() => void submit(inspect)}>{text('reviewDraft')}</Button>
      </div>
    </aside>
  </div>
}
