import { useState } from 'react'
import { Calculator } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { extensionsApi, type Tool } from './extensions-api'
import { NoticeCard } from './notice-card'
import { useLabels } from './use-extensions'

export function ComputeCard({ id, revision, compute, preview = false, ...notice }: Tool & { preview?: boolean }) {
  const { text, locale } = useLabels()
  const [values, setValues] = useState(() => compute.inputs.map(field => String(field.initial)))
  const [results, setResults] = useState<number[]>()
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const inputs = values.map(Number)
  const invalid = compute.inputs.map(({ min, max }, i) =>
    !values[i] || !Number.isInteger(inputs[i]) || inputs[i] < min || inputs[i] > max)

  async function submit() {
    setResults(undefined)
    setPending(true)
    setFailed(false)
    try {
      const next = await extensionsApi.compute(id, revision, inputs, preview)
      if (next.length !== compute.outputs.length || compute.outputs.some((o, i) => o.labels && !o.labels[next[i]])) {
        setFailed(true)
      } else setResults(next)
    } catch {
      setFailed(true)
    } finally {
      setPending(false)
    }
  }

  return (
    <section className="min-w-0 space-y-3 rounded-xl border bg-card p-4 text-sm [overflow-wrap:anywhere]">
      {preview ? <h4 className="font-semibold">{text('testCompute')}</h4> : <NoticeCard {...notice} />}
      <div className="grid gap-3 sm:grid-cols-2">
        {compute.inputs.map(({ label, min, max }, i) => (
          <label key={i} className="grid min-w-0 content-end gap-1">
            <bdi>{label[locale]}</bdi>
            <span className="text-xs text-muted-foreground">{min} … {max}</span>
            <input type="number" step={1} min={min} max={max} disabled={pending} aria-invalid={invalid[i]}
              className="min-w-0 rounded-md border bg-background p-2" value={values[i]}
              onChange={event => {
                setFailed(false)
                setResults(undefined)
                setValues(values.map((value, j) => i === j ? event.target.value : value))
              }} />
          </label>
        ))}
      </div>
      {invalid.some(Boolean) && <p role="alert">{text('integerRange')}</p>}
      <Button type="button" disabled={pending || invalid.some(Boolean)} onClick={submit} className="h-auto max-w-full whitespace-normal">
        <Calculator aria-hidden />{pending ? text('calculating') : compute.action[locale]}
      </Button>
      {failed && <p role="alert">{text('computeFailed')}</p>}
      <output className="grid gap-2" aria-live="polite">
        {results?.map((value, i) => (
          <span key={i} className="flex flex-wrap justify-between gap-2 rounded-md bg-muted p-2">
            <bdi>{compute.outputs[i].label[locale]}</bdi>
            <strong>{compute.outputs[i].labels?.[value][locale] ?? value.toLocaleString(locale)}</strong>
          </span>
        ))}
      </output>
    </section>
  )
}
