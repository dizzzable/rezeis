import { useState } from 'react'
import { Earth, Image, Sparkles, ChevronDown, KeyRound } from 'lucide-react'
import type { Settings, Detail } from './extensions-api'
import { entryVisualLabels } from './entry-visual-labels'
import { useLabels } from './use-extensions'

const names = { TELEGRAM: 'Telegram', GOOGLE: 'Google', YANDEX: 'Yandex', MAILRU: 'Mail.ru' }

export function EntryPreview({ auth, name, message, language, slot, skin, banner }: {
  skin?: Detail['current']['ui']['skin']
  banner?: Blob
  auth: NonNullable<Settings['auth']>; name: Settings['message']; message: Settings['message']
  language: 'ru' | 'en'; slot: string
}) {
  const { translated, text } = useLabels()
  const [signup, setSignup] = useState(false)
  const [show, setShow] = useState(false)
  const register = slot === 'cabinet.register' || (slot === 'cabinet.auth' && signup)
  const expanded = !auth.collapse || auth.layout === 'form-first' || show
  const rows = auth.buttons === 'rows' || (auth.buttons === 'adaptive' && !expanded)
  const order = [...auth.order, ...(['TELEGRAM','GOOGLE','YANDEX','MAILRU'] as const).filter(id => !auth.order.includes(id))]
  const Visual = auth.visual === 'brand' ? Image : auth.visual === 'effect' ? Sparkles : Earth
  const shape = auth.providerShape === 'soft' ? 'rounded-xl' : 'rounded-full'
  const providers = <div className={rows ? 'grid gap-2' : 'flex flex-wrap justify-center gap-2'}>
    {order.map(id => <div key={id} title={names[id]} className={shape + (rows
      ? ' flex min-h-10 items-center justify-center border bg-muted px-2 text-sm'
      : ' grid size-10 place-items-center border bg-muted font-semibold')}>
      {rows ? translated('entryWith', language) + ' ' + names[id] : names[id][0]}
    </div>)}
  </div>
  return <section className="space-y-3 text-center text-sm [overflow-wrap:anywhere]">
    {slot === 'cabinet.auth' && <div className="flex flex-wrap justify-center gap-1">
      {[false,true].map(value => <button key={String(value)} type="button" aria-pressed={register === value}
        className="rounded-full px-3 py-2 aria-pressed:bg-muted" onClick={() => setSignup(value)}>
        {text(value ? 'entryRegDemo' : 'entryLoginDemo')}
      </button>)}
    </div>}
    {auth.format === 'split' && <figure className="mx-auto max-w-sm space-y-1">
      <figcaption className="text-xs text-muted-foreground">{text('entryPreviewLayout')}</figcaption>
      <div className="grid grid-cols-2 gap-1 rounded-xl border p-1">
        <div className={'grid min-h-20 place-content-center gap-1 rounded-lg bg-primary/10 p-2 ' + (auth.side === 'right' ? 'order-last' : '')}>
          <span className="text-xs">{text(register ? 'entryRegDemo' : 'entryLoginDemo')}</span>
          <span className="mx-auto h-1 w-12 rounded-full bg-primary/40" />
          <span className="mx-auto h-1 w-12 rounded-full bg-primary/40" />
        </div>
        <div className="grid place-items-center content-center gap-1 rounded-lg bg-muted p-2 text-xs">
          {auth.visual && auth.visual !== 'none' && <Visual aria-hidden className="size-6 text-primary" />}
          {text(auth.visual ? entryVisualLabels[auth.visual] : 'inherit')}
        </div>
      </div>
      {!auth.side && <p className="text-xs text-muted-foreground">{text('entrySide')} · {text('inherit')}</p>}
    </figure>}
    <div lang={language} style={skin && {
      borderRadius: skin.radius, borderColor: skin.accent,
      backgroundImage: 'linear-gradient(125deg,' + skin.accent + '22,' + skin.gradient + '11)',
      fontFamily: { system: 'system-ui', rounded: 'ui-rounded,system-ui', serif: 'serif', mono: 'monospace', inherit: 'inherit' }[skin.font],
    }} className={'mx-auto rounded-xl p-4 ' +
      (auth.width === 'wide' ? 'max-w-lg ' : auth.width === 'medium' ? 'max-w-md ' : 'max-w-sm ') +
      (auth.sheet === 'none' ? '' : 'border bg-background ') +
      (auth.density === 'compact' ? 'space-y-2' : 'space-y-4')}>
      {banner && typeof URL.createObjectURL === 'function' && <img alt="" className="max-h-40 w-full rounded-lg object-cover"
        ref={node => {
          if (!node) return
          const url = URL.createObjectURL(banner)
          node.src = url
          return () => URL.revokeObjectURL(url)
        }} />}
      <div>
        <h4 className="text-xl font-semibold">{(register && auth.registerTitle || name)[language]}</h4>
        <p className="text-muted-foreground">{(register && auth.registerMessage || message)[language]}</p>
      </div>
      {auth.layout === 'providers-first' && providers}
      {auth.collapse && <button type="button" aria-expanded={expanded} onClick={() => setShow(!show)}
        className="flex min-h-11 w-full items-center justify-between gap-2 rounded-full border px-4 font-medium">
        <KeyRound className="size-4" />{translated(register ? 'entryRegDemo' : 'entryOpen', language)}
        <ChevronDown className={expanded ? 'size-4 rotate-180' : 'size-4'} />
      </button>}
      {expanded && <div className="grid gap-2">
        {(['entryUser','entryPassword'] as const).map(key => <div key={key} className="rounded-lg border p-3 text-start text-muted-foreground">{translated(key,language)}</div>)}
        <div className="rounded-full bg-primary p-3 font-semibold text-primary-foreground">{translated(register ? 'entryCreate' : 'entrySubmit', language)}</div>
      </div>}
      {auth.layout === 'form-first' && providers}
      {!register && <div className={auth.accountButton === 'accent' ? 'rounded-full border border-primary bg-primary/10 p-3 font-semibold' : 'p-2'}>
        {translated('entryCreate',language)}
      </div>}
    </div>
    <p className="text-xs text-muted-foreground">{text('entryDemo')}</p>
  </section>
}
