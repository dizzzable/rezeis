import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import Runtime40 from './runtime40'
import type { Business35, Runtime40 as Source } from './business35'
import { businessApi, reasonLabels, type Policy35, type Trial } from './business-data'
import { useLabels, errorLabel } from './use-extensions'

type Step = { move: number; values: number[]; score: number; reward: number; elapsed: number }
type Session = { input: Trial; lastMoveAt: number | null; now: number; steps: Step[] }

export default function RuntimePractice({ id, generation, app, policy, game, initial, disabled, onError }: {
  id: string; generation: number; app: Source; policy: Policy35; game: Business35; initial: Trial
  disabled: boolean; onError: (error: unknown) => void
}) {
  const { locale, text } = useLabels()
  const fresh = (): Session => ({ input: initial, lastMoveAt: null, now: Date.now(), steps: [] })
  const [{ input, lastMoveAt, now, steps }, set] = useState(fresh)
  const [reset, restart] = useState(0)
  const ru = locale === 'ru'
  const simulation = useMutation({
    mutationFn: (command: Trial) => businessApi.preview(id, generation, policy, command),
    gcTime: 0, retry: false, onError,
    onSuccess(result, command) {
      if (result.reason || !result.storage) return
      const now = Date.now()
      const reward = game.rewards[result.reward - 1]
      const entry = { move: command.move, values: command.values ?? [], score: result.state[0],
        reward: result.reward, elapsed: command.elapsedMs ?? -1 }
      set({
        lastMoveAt: now, now, steps: [entry, ...steps.slice(0, 9)],
        input: {
          ...command, state: result.state, storage: result.storage, attempts: input.attempts + 1,
          points: input.points - result.cost + (reward?.kind === 'points.credit' ? reward.amount : 0),
          daysLeft: input.daysLeft + (reward?.kind === 'subscription.extend' ? reward.amount : 0),
          ...(app.rooms && { roomStorage: result.storage.slice(40, 48), roomVersion: (input.roomVersion ?? 0) + 1 }),
        },
      })
    },
  })
  const remaining = Math.max(0, policy.attemptsPerDay - input.attempts)
  const locked = disabled || simulation.isPending || !remaining
  const room = app.rooms ? { id: 1, version: input.roomVersion ?? 0, values: input.roomStorage ?? Array<number>(8).fill(0) } : null
  const inventoryValues = input.storage?.slice(0, app.inventory) ?? Array<number>(app.inventory).fill(0)
  const result = simulation.data
  return <section className="space-y-3 rounded-xl border bg-card p-3 sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h4 className="font-semibold">{ru ? 'Пробный запуск' : 'Interactive test'}</h4>
      <Button type="button" disabled={simulation.isPending} variant="outline" size="sm"
        onClick={() => { simulation.reset(); set(fresh()); restart(n => n + 1) }}>
        <RotateCcw />{ru ? 'Сначала' : 'Reset'}
      </Button>
    </div>
    <p className="text-muted-foreground">{ru
      ? 'Временный игрок и отдельная комната. Все начисления и списания учебные. Подробные параметры хода можно проверить ниже.'
      : 'Temporary player and isolated room. Credits and charges are simulated. Test individual inputs below.'}</p>
    <Runtime40 key={reset} app={{ ...app, inventoryValues, serverNow: now, lastMoveAt, room }}
      state={input.state} locale={locale} remaining={remaining} sequence={input.attempts} receivedAt={now} locked={locked} moveCount={game.moves.length}
      onMove={(move, values) => {
        if (!locked && game.moves[move - 1]) simulation.mutate({ ...input, move, values,
          elapsedMs: lastMoveAt === null ? -1 : Math.max(0, Math.min(2147483647, Date.now() - lastMoveAt)) })
      }} />
    <div role="status" className="space-y-1 tabular-nums">
      <p>{ru ? 'Осталось ходов' : 'Turns left'} · {remaining}</p>
      {simulation.isError && <p className="text-destructive">{text(errorLabel(simulation.error))}</p>}
      {result?.reason && <p>{text(reasonLabels[result.reason])}</p>}
    </div>
    {steps.length > 0 && <details open>
      <summary className="cursor-pointer">{ru ? 'Последние ходы' : 'Recent moves'}</summary>
      <ol className="mt-2 max-h-52 overflow-auto text-xs">
        {steps.map((step, index) => <li key={steps.length - index} className="border-t py-2 [overflow-wrap:anywhere]">
          <bdi>{game.moves[step.move - 1].label[locale]}</bdi> · [{step.values.join(', ')}] · {step.score}
          {step.elapsed >= 0 && ' · ' + step.elapsed + (ru ? ' мс' : ' ms')}
          {game.rewards[step.reward - 1] && <> · <bdi>{game.rewards[step.reward - 1].label[locale]}</bdi></>}
        </li>)}
      </ol>
    </details>}
  </section>
}
