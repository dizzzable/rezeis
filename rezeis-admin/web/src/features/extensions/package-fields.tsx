import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import type { Detail, Settings } from './extensions-api'
import { localizedKeys, validText, validValues } from './extension-values'
import { useLabels } from './use-extensions'

type Values = NonNullable<Settings['values']>

const input = 'min-h-10 w-full min-w-0 rounded-md border bg-background px-3 py-2 text-sm'
export function PackageFields({ pkg, draft, change }: {
  pkg: Detail['current']
  draft: Settings
  change: (next: Settings) => void
}) {
  const { text, locale } = useLabels()
  const { fields, pointsGoal, page } = pkg.ui
  if (!fields) return null
  const values = draft.values ?? {}
  function update(patch: Values) {
    const next = Object.fromEntries(Object.entries({ ...values, ...patch }).filter(([, value]) => value !== undefined))
    change({ ...draft, values: Object.keys(next).length ? next : undefined })
  }
  const sources = { title: pkg.manifest.name, pageTitle: page?.title, pageMessage: page?.message }
  const scenario = fields.scenario
  return (
    <section className="min-w-0 space-y-4 border-b pb-4 [overflow-wrap:anywhere]">
      <h3 className="font-semibold">{text('packageFields')}</h3>
      {scenario && <label className="grid min-w-0 gap-2 text-sm">
        <bdi>{scenario.label[locale]}</bdi>
        <select className={input} value={values.scenario ?? ''}
          onChange={event => update({ scenario: event.target.value || undefined })}>
          <option value="">{scenario.base[locale]}</option>
          {scenario.options.map(item => <option key={item.id} value={item.id}>{item.label[locale]}</option>)}
        </select>
      </label>}
      {fields.goal && pointsGoal && <label className="grid gap-2 text-sm">
        <bdi>{fields.goal[locale]}</bdi>
        <input type="number" min={1} max={1_000_000} step={1} className={input}
          value={values.goal === 0 ? '' : values.goal ?? pointsGoal.target}
          aria-invalid={!validValues({ goal: values.goal })}
          onChange={event => update({ goal: Number(event.target.value) })} />
      </label>}
      {localizedKeys.map(key => {
        const label = fields[key]
        const current = values[key] ?? sources[key]
        if (!label || !current) return null
        const max = key === 'pageMessage' ? 400 : 64
        return <fieldset key={key} className="min-w-0 space-y-2">
          <legend className="text-sm font-medium"><bdi>{label[locale]}</bdi></legend>
          {(['ru', 'en'] as const).map(lang => {
            const props = {
              lang, value: current[lang], 'aria-invalid': !validText(current[lang], max),
              onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
                update({ [key]: { ...current, [lang]: event.target.value } }),
            }
            return <label key={lang} className="grid min-w-0 gap-1 text-xs">
              <span className="flex justify-between gap-2 text-muted-foreground">
                <span>{text(lang)}</span><span>{Array.from(current[lang]).length}/{max}</span>
              </span>
              {key === 'pageMessage' ? <Textarea {...props} /> : <input className={input} {...props} />}
            </label>
          })}
        </fieldset>
      })}
      {fields.pageCode && <label className="grid gap-2 text-sm">
        <bdi>{fields.pageCode[locale]}</bdi>
        <input type="text" className={input} dir="ltr" maxLength={48} value={values.pageCode ?? page?.code ?? ''}
          aria-invalid={!validValues({ pageCode: values.pageCode })}
          onChange={event => update({ pageCode: event.target.value })} />
        <span className="text-xs text-muted-foreground">{text('codeHelp')}</span>
      </label>}
      {!validValues(values) && <p role="alert" className="text-sm text-destructive">{text('fieldInvalid')}</p>}
      <Button type="button" size="sm" variant="outline" disabled={!draft.values}
        onClick={() => change({ ...draft, values: undefined })}>{text('resetFields')}</Button>
    </section>
  )
}
