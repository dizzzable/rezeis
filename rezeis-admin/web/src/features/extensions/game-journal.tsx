import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { businessApi, eventLabels, grantLabels, statusLabels, type BusinessSnapshot } from './business-data'
import { Amount } from './game-fields'
import type { Economy } from './use-business'
import { errorLabel, useLabels } from './use-extensions'

function Birthday({ id, generation, locked, onError }: {
  id: string; generation: number; locked: boolean; onError: (error: unknown) => void
}) {
  const { text } = useLabels()
  const [user, setUser] = useState('')
  const [month, setMonth] = useState(NaN)
  const [day, setDay] = useState(NaN)
  const save = useMutation({
    gcTime: 0, retry: false, onError,
    mutationFn: () => businessApi.birthday(id, generation, user.trim(), month, day),
    onSuccess: () => { setUser(''); setMonth(NaN); setDay(NaN) },
  })
  const maxDay = Number.isInteger(month) && month >= 1 && month <= 12 ? new Date(Date.UTC(2000, month, 0)).getUTCDate() : 31
  const valid = !!user.trim() && Number.isInteger(month) && month >= 1 && month <= 12 && Number.isInteger(day) && day >= 1 && day <= maxDay
  return <details className="space-y-3 rounded-xl border bg-card p-4">
    <summary className="cursor-pointer font-medium">{text('bizBirthday')}</summary>
    <p className="text-muted-foreground">{text('bizBirthdayHint')}</p>
    <form className="space-y-3" autoComplete="off" onSubmit={event => {
      event.preventDefault()
      if (valid && !locked && !save.isPending) save.mutate()
    }}>
      <fieldset disabled={locked || save.isPending} className="grid min-w-0 gap-3 sm:grid-cols-[2fr_1fr_1fr]" onChange={() => save.reset()}>
        <label className="grid min-w-0 content-start gap-1">{text('bizUserId')}
          <Input value={user} maxLength={96} onChange={event => setUser(event.target.value)} />
        </label>
        <Amount label={text('bizMonth')} min={1} max={12} value={month} set={setMonth} />
        <Amount label={text('bizDay')} min={1} max={maxDay} value={day} set={setDay} />
      </fieldset>
      <Button type="submit" disabled={!valid || locked || save.isPending}>{text('bizBirthSave')}</Button>
      {save.isSuccess && <p role="status">{text('saved')}</p>}
      {save.isError && <p role="alert">{text(errorLabel(save.error))}</p>}
    </form>
  </details>
}

export function GameJournal({ id, economy, data, locked, enabled, birthday, onError }: {
  id: string; economy: Economy; data: BusinessSnapshot; locked: boolean; enabled: boolean; birthday: boolean; onError: (error: unknown) => void
}) {
  const { text, locale } = useLabels()
  const studioEvents = locale === 'ru'
    ? { start: 'Старт серии', result: 'Результат серии', prize: 'Награда за место' }
    : { start: 'Round started', result: 'Round result', prize: 'Tournament prize' }
  const [target, setTarget] = useState<string>()
  const [consent, setConsent] = useState(false)
  const { write, read } = economy
  const current = data.journal.find(entry => entry.id === target && entry.status === 'manual')
  const blocked = enabled || locked || read.isFetching || write.isPending || economy.edited
  return <section className="space-y-3 text-sm [overflow-wrap:anywhere]">
    {birthday && <Birthday id={id} generation={data.generation} locked={locked} onError={onError} />}
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <p>{text('bizJournalHint')}</p>
        <p className="text-muted-foreground">{text('bizJournalOrder')}</p>
      </div>
      <Button type="button" variant="outline" disabled={read.isFetching || write.isPending} onClick={() => void read.refetch()}>
        <RefreshCw className={read.isFetching ? 'motion-safe:animate-spin' : ''} />{text('refreshStats')}
      </Button>
    </div>
    {data.paused && enabled && <p role="alert">{text('bizReviewOff')}</p>}
    {economy.edited && <p role="status">{text('bizUnsaved')}</p>}
    {!data.journal.length && <p className="rounded-xl border p-5 text-muted-foreground">{text('bizNothing')}</p>}
    {data.journal.map(entry => <article key={entry.id} className="space-y-2 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">{entry.studio ? studioEvents[entry.studio.type] : text(eventLabels[entry.event])}</h3>
        <span className="rounded-lg bg-muted px-2 py-1 text-xs">{text(statusLabels[entry.status])}</span>
      </div>
      <time className="block text-xs text-muted-foreground" dateTime={entry.at}>{new Date(entry.at).toLocaleString(locale)}</time>
      {entry.studio && <p className="flex flex-wrap gap-3 text-xs tabular-nums">
        {entry.studio.sceneId && <code>{entry.studio.sceneId}</code>}
        {entry.studio.season !== undefined && <span>{locale === 'ru' ? 'Сезон' : 'Season'} · {entry.studio.season}</span>}
        {entry.studio.score !== undefined && <span>{locale === 'ru' ? 'Очки' : 'Score'} · {entry.studio.score}</span>}
        {entry.studio.rank !== undefined && <span>{locale === 'ru' ? 'Место' : 'Rank'} · {entry.studio.rank}</span>}
      </p>}
      {entry.kind && <p>{text(grantLabels[entry.kind])} · {entry.amount.toLocaleString(locale)}</p>}
      {entry.cost > 0 && <p>{text('bizFee')} · {entry.cost.toLocaleString(locale)}</p>}
      <p className="text-xs text-muted-foreground">{text('bizEntry')} · <code>{entry.id}</code></p>
      {entry.status === 'manual' && <>
        {entry.userId && <p>{text('bizUserId')} · <code>{entry.userId}</code></p>}
        {entry.sourceId && <p>{text('bizTransaction')} · <code>{entry.sourceId}</code></p>}
        <Button type="button" variant="outline" disabled={blocked}
          onClick={() => { setConsent(false); setTarget(entry.id) }}>{text('bizResolve')}</Button>
      </>}
    </article>)}
    {current && <Dialog open onOpenChange={open => { if (!open) setTarget(undefined) }}>
      <DialogContent className="max-h-[92dvh] w-[95vw] overflow-auto rounded-xl [overflow-wrap:anywhere]">
        <DialogHeader>
          <DialogTitle>{text('bizResolve')}</DialogTitle>
          <DialogDescription>{text('bizResolveHint')}</DialogDescription>
        </DialogHeader>
        <p>{text(eventLabels[current.event])} · <code>{current.id}</code></p>
        <label className="flex items-start gap-2 rounded-lg border p-3">
          <input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />
          {text('bizReviewConfirm')}
        </label>
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" onClick={() => setTarget(undefined)}>{text('cancel')}</Button>
          <Button type="button" disabled={!consent || blocked}
            onClick={() => { setTarget(undefined); write.mutate({ id: current.id }) }}>{text('bizResolve')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>}
  </section>
}
