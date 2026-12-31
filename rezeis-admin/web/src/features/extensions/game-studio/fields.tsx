import { useState } from 'react'
import { ExtensionSelect } from './select'
import { Input } from '@/components/ui/input'

export function NumberField({ label, value, min = 0, max, change }: {
  label: string; value: number; min?: number; max: number; change: (n: number) => void
}) {
  const [raw, setRaw] = useState<string>()
  const invalid = raw !== undefined && (!raw.trim() || !Number.isInteger(Number(raw)) || Number(raw) < min || Number(raw) > max)
  return <label className="grid min-w-0 content-start gap-1 text-xs">
    <span className="text-muted-foreground">{label}</span>
    <Input type="number" step={1} min={min} max={max} autoComplete="off" className="h-10 min-w-0 tabular-nums"
      value={raw ?? value} aria-invalid={invalid} onBlur={() => setRaw(undefined)}
      onChange={event => {
        const { value: text, valueAsNumber: next } = event.target
        setRaw(text)
        if (Number.isInteger(next) && next >= min && next <= max && next !== value) change(next)
      }} />
    {invalid && <span className="text-destructive">{min} – {max}</span>}
  </label>
}

export function Choice<T extends string>({ label, value, options, change }: {
  label: string; value: T; options: ReadonlyArray<readonly [T, string]>; change: (value: T) => void
}) {
  return <label className="grid min-w-0 content-start gap-1 text-xs">
    <span className="text-muted-foreground">{label}</span>
    <ExtensionSelect value={value}
      onChange={event => {
        const item = options.find(([key]) => key === event.target.value)
        if (item) change(item[0])
      }}>{options.map(([key, title]) => <option value={key} key={key}>{title}</option>)}</ExtensionSelect>
  </label>
}
