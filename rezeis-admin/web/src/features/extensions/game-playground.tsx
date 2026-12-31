import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { ChevronDown, Play, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ExtensionSelect } from './game-studio/select'
import { Amount } from './game-fields'
import { lazyWithChunkRecovery as lazy } from '@/lib/lazy-chunk'
import { Suspense } from 'react'
import { businessApi, eventLabels, grantLabels, reasonLabels, requested, trial, validPolicy, type BusinessSnapshot, type Policy35, type Trial } from './business-data'
import type { Business35 } from './business35'
import { errorLabel, useLabels } from './use-extensions'

const RuntimePractice = lazy(() => import('./runtime-practice'))
const Practice = lazy(() => import('./game-studio/practice').then(m => ({ default: m.Practice })))

export function GamePlayground({ id, data, policy, game, locked, onError }: {
  id: string; data: BusinessSnapshot; policy: Policy35; game: Business35; locked: boolean; onError: (error: unknown) => void
}) {
  const { text, locale } = useLabels()
  // Only the isolated preview sees simulated approvals. Never write these to the policy editor.
  const sandbox = { ...policy, grants: requested(game) }
  const planId = policy.planIds[0] ?? data.plans[0]?.id ?? null
  const initial: Trial = {
    ...(game.runtime && { values: game.runtime.inputs.map(r => Math.min(r.max, Math.max(r.min, 0))), elapsedMs: -1,
      ...(game.runtime.rooms && { roomId: 1, roomVersion: 0, roomStorage: Array<number>(8).fill(0) }) }),
    ...(game.arena && { hits: 0 }), move: 1, event: null, roll: 77, state: [0, 0, 0], ageDays: 30, attempts: 0,
    daysLeft: planId ? 30 : -1, points: 100, paid: !!planId, planId,
  }
  const [input, setInput] = useState(initial)
  const [sceneIndex, setSceneIndex] = useState(0)
  const [run, setRun] = useState(0)
  const scene = game.studio?.scenes[sceneIndex]
  const needsRound = !!scene && !input.event && !input.samples
  const preview = useMutation({
    mutationFn: () => businessApi.preview(id, data.generation, sandbox, input), gcTime: 0, retry: false, onError,
  })
  const result = preview.data
  const reward = result?.reward ? game.rewards[result.reward - 1] : undefined
  const busy = locked || preview.isPending
  const valid = validPolicy(game, sandbox, data.plans)
  const eligible = !needsRound && valid && trial.safeParse(input).success &&
    (input.planId === null || data.plans.some(p => p.id === input.planId))
  function update(patch: Partial<Trial>) {
    preview.reset()
    setInput({ ...input, ...patch })
  }
  const select = 'h-11 w-full min-w-0 appearance-none truncate rounded-md border bg-background pl-3 pr-9 text-base text-foreground sm:text-sm focus-visible:outline-2 focus-visible:outline-ring'
  return <section className="space-y-4 text-sm">
    <div className="space-y-1">
      <h3 className="font-semibold">{text('bizSimulation')}</h3>
      <p className="text-muted-foreground">{text('bizTrialPermissions')} {text('bizPreviewHint')}</p>
    </div>
    {game.runtime?.placements.includes('admin') && <Suspense fallback={<p role="status">{text('checking')}</p>}>
      <RuntimePractice id={id} generation={data.generation} app={game.runtime} policy={sandbox}
        game={game} initial={initial} disabled={!valid || busy} onError={onError} />
    </Suspense>}
    {game.studio && scene && <div className="space-y-3">
      <label className="grid gap-1">{locale === 'ru' ? 'Проверить сцену или событие' : 'Test a scene or event'}
        <ExtensionSelect disabled={busy} value={input.event ?? sceneIndex} onChange={event => {
          const value = event.target.value
          const choice = game.events.find(id => id === value)
          if (!choice) setSceneIndex(Number(value))
          update({ move: choice ? 0 : 1, event: choice ?? null, samples: undefined, seed: undefined, sceneId: undefined })
        }}>
          {game.studio.scenes.map((item,i) => <option key={item.id} value={i}>{item.title[locale]}</option>)}
          {game.events.map(value => <option key={value} value={value}>{text(eventLabels[value])}</option>)}
        </ExtensionSelect>
      </label>
      {!input.event && <Suspense fallback={<p role="status">{text('checking')}</p>}>
        <Practice key={scene.id + ':' + run} scene={scene} sprites={game.studio.sprites} disabled={busy}
          onReady={round => update(round ?? { samples: undefined, seed: undefined, sceneId: undefined })} />
      </Suspense>}
    </div>}
    <form className="space-y-3 rounded-xl border bg-card p-4 sm:p-5" onSubmit={event => {
      event.preventDefault()
      if (eligible && !busy) preview.mutate()
    }}>
      <fieldset disabled={busy} className="grid min-w-0 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {game.runtime && <>
          <Amount label={locale === 'ru' ? 'Мс с прошлого хода (−1 для старта)' : 'Ms since previous move (−1 to start)'}
            min={-1} max={2147483647} value={input.elapsedMs ?? -1} set={elapsedMs => update({ elapsedMs })} />
          {!input.event && game.runtime.inputs.map(({ min, max }, index) => <Amount key={'v' + index}
            label={(locale === 'ru' ? 'Вход ' : 'Input ') + (index + 1)} min={min} max={max}
            value={input.values?.[index] ?? 0}
            set={n => { const values = [...(input.values ?? [])]; values[index] = n; update({ values }) }} />)}
          {game.runtime.rooms > 0 && <>
            <Amount label={locale === 'ru' ? 'Комната' : 'Room'} min={1} max={game.runtime.rooms}
              value={input.roomId ?? 1} set={roomId => update({ roomId })} />
            <Amount label={locale === 'ru' ? 'Версия комнаты' : 'Room version'} max={2147483646}
              value={input.roomVersion ?? 0} set={roomVersion => update({ roomVersion })} />
            {input.roomStorage?.map((value, i) => <Amount key={'r' + i} min={-2147483648} max={2147483647}
              label={(locale === 'ru' ? 'Ячейка комнаты ' : 'Room slot ') + (i + 1)} value={value}
              set={n => { const roomStorage = [...input.roomStorage!]; roomStorage[i] = n; update({ roomStorage }) }} />)}
          </>}
        </>}
        {game.studio ? null : game.arena ? <Amount label={locale === 'ru' ? 'Попадания в серии' : 'Hits in round'} min={0} max={game.arena.shots}
          value={input.hits ?? 0} set={hits => update({ hits, move: hits >= game.arena!.threshold ? 2 : 1 })} />
          : <label className="grid min-w-0 content-start gap-1">{text('bizChoose')}
          <span className="relative block min-w-0">
            <select className={select} value={input.event ?? input.move} onChange={event => {
              const raw = event.target.value
              const choice = game.events.find(value => value === raw)
              update(choice ? { event: choice, move: 0, values: undefined }
                : { move: Number(raw), event: null, values: input.values ?? initial.values })
            }}>
              <optgroup label={text('bizMoves')}>
                {game.moves.map((move, i) => <option key={i} value={i + 1}>{move.label[locale]}</option>)}
              </optgroup>
              {!!game.events.length && <optgroup label={text('bizEvents')}>
                {game.events.map(value => <option key={value} value={value}>{text(eventLabels[value])}</option>)}
              </optgroup>}
            </select>
            <ChevronDown aria-hidden className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2" />
          </span>
        </label>}
        <Amount label={text('bizRoll')} value={input.roll} max={9999} set={roll => update({ roll })} />
        <Amount label={text('bizTrialAge')} value={input.ageDays} max={100000} set={ageDays => update({ ageDays })} />
        <Amount label={text('bizTrialPoints')} value={input.points} max={1000000000} set={points => update({ points })} />
        <Amount label={text('bizTrialAttempts')} value={input.attempts} max={1000000} set={attempts => update({ attempts })} />
        <label className="grid min-w-0 content-start gap-1">{text('bizTrialPlan')}
          <span className="relative block min-w-0">
            <select className={select} value={input.planId ?? ''} onChange={event => {
              const next = event.target.value
              update(next ? { planId: next, daysLeft: input.planId ? input.daysLeft : 30 }
                : { planId: null, daysLeft: -1, paid: false })
            }}>
              <option value="">{text('bizTrialNone')}</option>
              {data.plans.map(p => <option value={p.id} key={p.id}>{p.name}</option>)}
            </select>
            <ChevronDown aria-hidden className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2" />
          </span>
        </label>
        <fieldset disabled={!input.planId} className="contents">
          <Amount label={text('bizTrialDays')} value={input.daysLeft} min={-1} max={100000} set={daysLeft => update({ daysLeft })} />
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={input.paid} onChange={e => update({ paid: e.target.checked })} />
            {text('bizTrialPaid')}
          </label>
        </fieldset>
        <p className="text-xs text-muted-foreground">{text('bizTrialHint')}</p>
        {input.state.map((value, i) => <Amount key={i} label={text('bizTrialState') + ' ' + (i + 1)} value={value} max={1000000}
          set={n => { const state: Trial['state'] = [...input.state]; state[i] = n; update({ state }) }} />)}
      </fieldset>
      {needsRound && <p role="status">{locale === 'ru' ? 'Завершите серию, чтобы проверить расчёт WASM.' : 'Complete a round to test the WASM result.'}</p>}
      {!valid && <p role="alert">{text('bizTrialPolicy')}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={!eligible || busy}><Play />{text('bizRun')}</Button>
        <Button type="button" variant="outline" onClick={() => { preview.reset(); setInput(initial); setRun(n => n + 1) }} disabled={busy}><RotateCcw />{text('bizRestart')}</Button>
      </div>
    </form>
    {preview.isError && <p role="alert" className="text-destructive">{text(errorLabel(preview.error))}</p>}
    <div aria-live="polite">
      {result && <div className="space-y-3 rounded-xl border bg-muted/40 p-4 [overflow-wrap:anywhere] motion-safe:animate-in motion-safe:fade-in">
        <h3 className="font-semibold">{text('bizResult')}</h3>
        {result.reason || (result.reward && !reward) ? <p>{text(result.reason ? reasonLabels[result.reason] : 'bizInvalid')}</p> : <>
          <p>{text('bizTrialState')} · {result.state.join(' / ')}</p>
          <p>{text('bizFee')} · {result.cost.toLocaleString(locale)}</p>
          <p>{reward ? <><bdi>{reward.label[locale]}</bdi> · {text(grantLabels[reward.kind])} · {reward.amount.toLocaleString(locale)}</> : text('bizNoReward')}</p>
          {game.runtime && result.storage && <div className="space-y-1 text-xs tabular-nums">
            {game.runtime.inventory > 0 && <p>{locale === 'ru' ? 'Инвентарь' : 'Inventory'} · {result.storage.slice(0, game.runtime.inventory).join(' / ')}</p>}
            {game.runtime.rooms > 0 && <p>{locale === 'ru' ? 'Общие значения' : 'Shared values'} · {result.storage.slice(40, 48).join(' / ')}</p>}
          </div>}
          {game.studio && result.storage && !input.event && <p className="text-muted-foreground">{locale === 'ru' ? 'Очки' : 'Score'} · {result.storage[57]} · {locale === 'ru' ? 'Попадания' : 'Hits'} · {result.storage[58]}</p>}
          <Button type="button" className="h-auto min-h-10 whitespace-normal" disabled={busy} onClick={() => {
            if (game.studio) setRun(n => n + 1)
            update({
              samples: undefined, seed: undefined, sceneId: undefined,
              ...(game.runtime && result.storage && {
                elapsedMs: input.event ? input.elapsedMs : 0,
                ...(game.runtime.rooms && { roomStorage: result.storage.slice(40,48), roomVersion: (input.roomVersion ?? 0) + 1 }),
              }),
              state: result.state, storage: result.storage,
              attempts: input.attempts + Number(input.move > 0),
              points: input.points - result.cost + (reward?.kind === 'points.credit' ? reward.amount : 0),
              daysLeft: input.daysLeft + (reward?.kind === 'subscription.extend' ? reward.amount : 0),
            })
          }}>{text('bizContinue')}</Button>
        </>}
      </div>}
    </div>
  </section>
}
