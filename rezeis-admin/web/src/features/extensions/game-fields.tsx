import { Input } from '@/components/ui/input'

export function Amount({ label, value, min = 0, max, set }: {
  label: string; value: number; min?: number; max: number; set: (value: number) => void
}) {
  return <label className="grid min-w-0 content-end gap-1">
    <span>{label}</span>
    <Input type="number" step={1} min={min} max={max} autoComplete="off"
      value={Number.isFinite(value) ? value : ''} aria-invalid={!Number.isInteger(value) || value < min || value > max}
      onChange={event => set(event.target.valueAsNumber)} />
    <span aria-hidden className="text-xs tabular-nums text-muted-foreground">{min} – {max}</span>
  </label>
}
