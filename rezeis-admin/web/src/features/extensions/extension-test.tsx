import { useState } from 'react'
import { Button } from '@/components/ui/button'
import type { Detail } from './extensions-api'
import { useLabels } from './use-extensions'

type UserFix = Extract<NonNullable<Detail['current']['ui']['hotfix']>, { target: 'users.search' }>
type Flow = NonNullable<Detail['current']['ui']['flow']>

export function TestSearch({ rules }: { rules: UserFix['rules'] }) {
  const { text } = useLabels()
  const [input, setInput] = useState('')
  const raw = input.trim()
  let result = text('nativeSearch')
  for (const rule of rules) {
    if (!raw.startsWith(rule.prefix)) continue
    const remainder = raw.slice(rule.prefix.length)
    const value = rule.stripTrailingSlash ? remainder.replace(/\/$/, '') : remainder
    if (/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
      result = text(rule.field) + ' → ' + value
      break
    }
  }
  return (
    <div className="space-y-2 border-t pt-3">
      <label className="grid gap-2 font-medium">
        {text('testSearch')}
        <input type="text" autoComplete="off" maxLength={200} value={input} dir="ltr"
          className="min-w-0 rounded-md border bg-background p-2 text-sm" onChange={event => setInput(event.target.value)} />
      </label>
      <output className="block text-sm" aria-live="polite">{result}</output>
      <p className="text-xs text-muted-foreground">{text('testSearchHint')}</p>
    </div>
  )
}

// Each choice adds 100 * score - threshold. A non-negative terminal sum wins.
// Track the best possible result rather than enumerating all paths.
function canWin(flow: Flow, threshold: number) {
  const best = Array<number>(flow.length + 1).fill(0)
  for (let i = flow.length - 1; i >= 0; i--) {
    best[i] = Math.max(...flow[i].choices.map(choice => 100 * choice.score - threshold + best[choice.next]))
  }
  return best[0] >= 0
}

export function TestFlow({ flow, threshold }: { flow: Flow; threshold: number }) {
  const { locale, text } = useLabels()
  const [path, setPath] = useState<number[] | null>(null)
  if (!path) return <>
    {!canWin(flow, threshold) && <p role="status" className="text-sm font-medium">{text('unwinnable')}</p>}
    <Button type="button" variant="outline" onClick={() => setPath([])}>{text('testFlow')}</Button>
  </>
  let step = 0
  let score = 0
  for (const index of path) {
    const choice = flow[step]?.choices[index]
    if (!choice) break
    score += choice.score
    step = choice.next
  }
  const current = flow[step]
  return (
    <section className="space-y-3 rounded-lg border bg-muted/30 p-3" aria-live="polite">
      <h4 className="font-semibold">{text('testFlow')}</h4>
      {current ? <>
        <p dir="auto">{current.text[locale]}</p>
        <div className="grid gap-2">
          {current.choices.map((choice, index) => (
            <Button key={index} type="button" variant="outline" className="h-auto min-h-10 whitespace-normal"
              onClick={() => setPath([...path, index])}><bdi>{choice.label[locale]}</bdi></Button>
          ))}
        </div>
      </> : <p>{text(100 * score >= threshold * path.length ? 'passed' : 'missed')} · {score}/{path.length}</p>}
      <Button type="button" size="sm" variant="ghost" onClick={() => setPath(null)}>{text('stopTest')}</Button>
    </section>
  )
}
