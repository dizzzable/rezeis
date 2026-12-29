import { ArrowUp } from 'lucide-react'
import type { Detail, Settings } from './extensions-api'
import { useLabels } from './use-extensions'
import { entryVisualLabels } from './entry-visual-labels'

const controls = [
  ['format', 'entryFormat', { classic: 'entryClassic', split: 'entrySplit' }],
  ['side', 'entrySide', { left: 'entryLeft', right: 'entryRight' }],
  ['visual', 'entryVisual', entryVisualLabels],
  ['providerShape', 'providerShape', { soft: 'entrySoft', pill: 'entryPill' }],
] as const

export function LayoutFields({ ui, draft, change }: {
  ui: Detail['current']['ui']; draft: Settings; change: (next: Settings) => void
}) {
  const { text } = useLabels()
  const placement = draft.placement ?? ui.placement
  const auth = draft.auth ?? ui.auth
  const control = 'mt-1 block w-full rounded-md border bg-background p-2 text-sm'
  if (placement) return (
    <div className="grid gap-3 text-sm sm:grid-cols-2">
      <label>{text('placement')}
        <select className={control} value={placement.position}
          onChange={e => change({ ...draft, placement: { ...placement, position: e.target.value === 'after' ? 'after' : 'before' } })}>
          <option value="before">{text('placeBefore')}</option><option value="after">{text('placeAfter')}</option>
        </select>
      </label>
      <label>{text('placeOrder')}
        <input type="number" min={0} max={99} className={control} value={placement.order}
          onChange={e => change({ ...draft, placement: { ...placement, order: Math.max(0, Math.min(99, Math.trunc(Number(e.target.value)))) } })} />
      </label>
    </div>
  )
  if (!auth) return null
  const update = (patch: Partial<typeof auth>) => change({ ...draft, auth: { ...auth, ...patch } })
  const order = [...auth.order, ...(['TELEGRAM', 'GOOGLE', 'YANDEX', 'MAILRU'] as const).filter(id => !auth.order.includes(id))]
  return (
    <div className="grid gap-3 text-sm">
      <label>{text('entryLayout')}
        <select className={control} value={auth.layout} onChange={e => update(e.target.value === 'form-first'
          ? { layout: 'form-first', collapse: false } : { layout: 'providers-first' })}>
          <option value="providers-first">{text('providersFirst')}</option><option value="form-first">{text('formFirst')}</option>
        </select>
      </label>
      <label>{text('entryButtons')}
        <select className={control} value={auth.buttons} onChange={e => update({ buttons: e.target.value as typeof auth.buttons })}>
          <option value="adaptive">{text('adaptive')}</option><option value="rows">{text('rows')}</option><option value="icons">{text('icons')}</option>
        </select>
      </label>
      {auth.layout === 'providers-first' && <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-1" checked={auth.collapse} onChange={e => update({ collapse: e.target.checked })} />
        {text('collapseForm')}
      </label>}
      <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-1" checked={auth.accountButton === 'accent'}
          onChange={e => update({ accountButton: e.target.checked ? 'accent' : 'standard' })} />
        {text('accentAccount')}
      </label>
      {(['sheet', 'width', 'density'] as const).map(key => (
        <label key={key}>{text(key)}
          <select className={control} value={auth[key] ?? ''} onChange={e => update({ [key]: e.target.value || undefined })}>
            <option value="">{text('inherit')}</option>
            {(key === 'sheet' ? ['glass', 'none'] as const : key === 'width' ? ['narrow','medium','wide'] as const : ['compact','regular'] as const)
              .map(v => <option key={v} value={v}>{text(v)}</option>)}
          </select>
        </label>
      ))}
      <div className="grid gap-3 sm:grid-cols-2">
        {controls.map(([key, label, options]) => {
          if (auth.format === 'classic' && (key === 'side' || key === 'visual')) return null
          return <label key={key} className="min-w-0">{text(label)}
            <select className={control} value={auth[key] ?? ''} onChange={e => update({ [key]: e.target.value || undefined })}>
              <option value="">{text('inherit')}</option>
              {Object.entries(options).map(([value, name]) => <option key={value} value={value}>{text(name)}</option>)}
            </select>
          </label>
        })}
      </div>
      {auth.format !== 'classic' && <p className="text-xs text-muted-foreground">{text('entrySizeHint')}</p>}
      {!ui.slots.includes('cabinet.login') && (['registerTitle', 'registerMessage'] as const).map(key =>
        <div key={key} className="grid gap-3 sm:grid-cols-2">
          {(['ru','en'] as const).map(locale => <label key={locale}>{text(key)} · {locale.toUpperCase()}
            <input className={control} maxLength={key === 'registerTitle' ? 64 : 120} value={auth[key]?.[locale] ?? ''}
              onChange={e => {
                const next = { ru: '', en: '', ...auth[key], [locale]: e.target.value }
                update({ [key]: next.ru || next.en ? next : undefined })
              }} />
          </label>)}
        </div>)}

      <ol className="divide-y rounded-lg border px-3">
        {order.map((id, i) => <li key={id} className="flex min-h-11 items-center justify-between">
          {id}
          <button type="button" className="rounded-md p-2 hover:bg-muted disabled:opacity-30"
            aria-label={text('moveEarlier') + ' ' + id} disabled={!i} onClick={() => {
              const next = [...order]
              next.splice(i, 1)
              next.splice(i - 1, 0, id)
              update({ order: next })
            }}><ArrowUp className="size-4" /></button>
        </li>)}
      </ol>
    </div>
  )
}
