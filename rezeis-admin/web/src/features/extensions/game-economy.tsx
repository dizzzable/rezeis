import { ShieldCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { budgetFields, grantLabels, maximums, requested, type BusinessSnapshot, type Policy35 } from './business-data'
import type { Business35 } from './business35'
import { Amount } from './game-fields'
import type { Economy } from './use-business'
import { RuntimeReview } from './runtime-review'
import { StudioReview } from './game-studio/review'
import { useLabels } from './use-extensions'

const labels = {
  perAction: 'bizAction', perUserDay: 'bizDaily', perUserMonth: 'bizMonthly', totalMonth: 'bizTotal',
} as const

export function PolicySummary({ policy, plans, game, sdkVersion }: {
  sdkVersion?: string; policy: Policy35; plans: BusinessSnapshot['plans']; game: Business35
}) {
  const { text, locale } = useLabels()
  return <section className="space-y-2 rounded-lg border p-3 text-sm [overflow-wrap:anywhere]">
    <h3 className="font-semibold">{text(game.app ? 'appAccess' : 'bizEconomy')}</h3>
    {game.arena && <ArenaRules game={game} />}
    {game.runtime && <RuntimeReview sdkVersion={sdkVersion} sdk70={game.sdk70} simple={game.app} app={game.runtime} platform={game.platform} rewards={game.rewards} />}
    {game.studio && <StudioReview game={game} />}
    {!game.app && <p>{text('bizAttempts')} · {policy.attemptsPerDay}</p>}
    <p>{text('bizAge')} · {policy.minAgeDays}</p>
    {policy.paidOnly && <p>{text('bizPaid')}</p>}
    {game.events.includes('schedule') && <p>{text('bizInterval')} · {policy.scheduleHours}</p>}
    <p>{policy.planIds.length ? text('bizPlans') + ' · ' + policy.planIds.map(id => plans.find(p => p.id === id)?.name ?? id).join(', ')
      : text('bizAllPlans')}</p>
    {policy.budgets.map(b => <div key={b.kind} className="border-t pt-2">
      <h4 className="font-medium">{text(grantLabels[b.kind])}</h4>
      <dl className="grid grid-cols-2 gap-2 text-xs">
        {budgetFields.map(field => <div key={field}>
          <dt className="text-muted-foreground">{text(labels[field])}</dt>
          <dd className="font-medium tabular-nums">{b[field].toLocaleString(locale)}</dd>
        </div>)}
      </dl>
    </div>)}
  </section>
}

export function GameEconomy({ economy, policy, data, game, sdkVersion, locked, enabled }: {
  sdkVersion?: string; economy: Economy; policy: Policy35; data: BusinessSnapshot; game: Business35; locked: boolean; enabled: boolean
}) {
  const { text, locale } = useLabels()
  const { change, valid, edited, write } = economy
  const grants = requested(game)
  const selected = policy.grants
  const caps = maximums(game)
  const blocked = enabled || locked || data.paused
  function patch(changes: Partial<Policy35>) { change({ ...policy, ...changes }) }
  const missing = policy.planIds.filter(id => !data.plans.some(p => p.id === id))
  return <form className="min-w-0 space-y-4 text-sm" onSubmit={event => {
    event.preventDefault()
    if (!blocked && valid && edited) write.mutate({ policy })
  }}>
    {enabled && <p className="rounded-lg border p-3">{text(game.app ? 'appDisable' : 'bizNeedDisable')}</p>}
    <fieldset disabled={blocked} className="min-w-0 space-y-4">
      {game.arena && <ArenaRules game={game} />}
      {game.runtime && <RuntimeReview sdkVersion={sdkVersion} sdk70={game.sdk70} simple={game.app} app={game.runtime} platform={game.platform} rewards={game.rewards} />}
      {game.studio && <StudioReview game={game} />}
      {game.board && <div className="rounded-lg border p-3 text-sm text-muted-foreground">
        {locale === 'ru'
          ? 'Игровое поле использует обычные ходы. Каждое принятое нажатие расходует попытку. Учитывайте заполнение шкал и остальные действия вместе. Лимит обновляется в 00:00 UTC, расписание игры работает отдельно.'
          : 'Each accepted tap uses a turn. Include meters and other actions in the same budget. The turn limit resets at 00:00 UTC. The game schedule runs separately.'}
      </div>}
      <section className="space-y-3 rounded-xl border bg-card p-4 sm:p-5">
        <h3 className="flex items-center gap-2 font-semibold">
          <ShieldCheck className="size-4" aria-hidden />{text('permissions')} · {selected.length}/{grants.length}
        </h3>
        <p className="text-muted-foreground">{text('bizPermissionNote')}</p>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {grants.map(grant => <label key={grant} className="flex min-w-0 items-center gap-3 rounded-lg border p-3 has-checked:bg-muted/50">
            <input type="checkbox" className="size-4 shrink-0 accent-primary" checked={selected.includes(grant)}
              onChange={e => patch({ grants: grants.filter(g => g === grant ? e.target.checked : selected.includes(g)) })} />
            <span className="min-w-0 [overflow-wrap:anywhere]">{text(grantLabels[grant])}
              <code className="block text-xs text-muted-foreground">{grant}</code>
            </span>
          </label>)}
        </div>
      </section>
      <section className="space-y-3 rounded-xl border bg-card p-4 sm:p-5">
        <h3 className="font-semibold">{text('bizEligibility')}</h3>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {!game.app && <Amount label={text('bizAttempts')} min={1} max={game.board ? 1500 : 1000} value={policy.attemptsPerDay} set={attemptsPerDay => patch({ attemptsPerDay })} />}
          <Amount label={text('bizAge')} max={3650} value={policy.minAgeDays} set={minAgeDays => patch({ minAgeDays })} />
          {game.events.includes('schedule') && <Amount label={text('bizInterval')} min={1} max={720}
            value={policy.scheduleHours} set={scheduleHours => patch({ scheduleHours })} />}
        </div>
        <label className="flex items-center gap-2 py-1">
          <input type="checkbox" checked={policy.paidOnly} onChange={e => patch({ paidOnly: e.target.checked })} />
          {text('bizPaid')}
        </label>
        <h4 className="font-medium">{text('bizPlans')}</h4>
        {!policy.planIds.length && <p className="text-muted-foreground">{text('bizAllPlans')}</p>}
        {!!missing.length && <p role="alert" className="text-destructive">{text('bizMissingPlan')}</p>}
        <div className="grid max-h-60 gap-2 overflow-auto sm:grid-cols-2 xl:grid-cols-3">
          {[...data.plans, ...missing.map(id => ({ id, name: id }))].map(plan => (
            <label key={plan.id} className="flex min-w-0 items-center gap-2 rounded-lg bg-muted/50 px-3 py-2">
              <input type="checkbox" checked={policy.planIds.includes(plan.id)}
                onChange={e => patch({ planIds: e.target.checked ? [...policy.planIds, plan.id] : policy.planIds.filter(id => id !== plan.id) })} />
              <bdi className="[overflow-wrap:anywhere]">{plan.name}</bdi>
            </label>
          ))}
        </div>
      </section>
      {!!policy.budgets.length && <section className="space-y-4 rounded-xl border bg-card p-4 sm:p-5">
        <h3 className="font-semibold">{text('bizBudgets')}</h3>
        <p className="text-muted-foreground">{text('bizBudgetHint')}</p>
        {policy.budgets.map((b, i) => <fieldset key={b.kind} className="min-w-0 space-y-2 border-t pt-2">
          <legend className="pr-3 font-medium">{text(grantLabels[b.kind])}</legend>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {budgetFields.map((key, j) => <Amount key={key} label={text(labels[key])} value={b[key]}
              min={j ? b[budgetFields[j - 1]] || 1 : 1} max={1_000_000_000}
              set={value => patch({ budgets: policy.budgets.map((item, n) => n === i ? { ...item, [key]: value } : item) })} />)}
          </div>
          {b.perAction < (caps.get(b.kind) ?? 0) && <p role="status" className="rounded-lg bg-muted p-2">
            {text('bizTooLow')} · {caps.get(b.kind)?.toLocaleString(locale)}
          </p>}
        </fieldset>)}
      </section>}
    </fieldset>
    {!enabled && <div className="space-y-3">
      {!game.app && <p className="text-muted-foreground">{text('bizNotLive')}</p>}
      {!valid && <p role="status">{text(selected.length !== grants.length ? 'bizCheckAll' : 'bizDraftError')}</p>}
      <div className="flex flex-wrap gap-2">
        <Button className="h-auto min-h-10 whitespace-normal" disabled={blocked || !valid || !edited}>{text(game.app ? 'appSave' : 'bizSave')}</Button>
        <Button type="button" variant="outline" disabled={!edited || write.isPending} onClick={() => change()}>{text('bizClear')}</Button>
      </div>
    </div>}
  </form>
}

function ArenaRules({ game }: { game: Business35 }) {
  const { locale } = useLabels()
  const a = game.arena
  if (!a) return null
  const ru = locale === 'ru'
  return <section className="space-y-3 rounded-xl border bg-card p-4">
    <h4 className="font-semibold">{ru ? 'Игровое поле' : 'Game board'} · {a.scene}</h4>
    <div className="flex flex-wrap items-center gap-4">
      <svg viewBox="0 0 1000 1000" className="size-32 rounded-lg bg-muted text-primary" aria-hidden>
        {a.targets.map((target, i) => <circle key={i} cx={target.x} cy={target.y} r={target.radius}
          fill="currentColor" fillOpacity={0.24} stroke="currentColor" strokeWidth={8} />)}
      </svg>
      <div className="space-y-1 text-sm">
        <p>{ru ? 'Целей' : 'Targets'} · {a.targets.length}</p>
        <p>{ru ? 'Порог попаданий' : 'Hits required'} · {a.threshold}/{a.shots}</p>
        <p>{ru ? 'Серия' : 'Round'} · {a.seconds} {ru ? 'с' : 's'}</p>
        <p>{ru ? 'Интервал' : 'Interval'} · {a.intervalMs} {ru ? 'мс' : 'ms'}</p>
      </div>
    </div>
    <p className="text-xs text-muted-foreground">{ru
      ? 'Лимит ходов определяет число серий в сутки UTC. Старт расходует попытку. Координаты и время проверяет сервер. Автоматические клики всё ещё возможны, ограничьте бюджет.'
      : 'Daily turns limit rounds per UTC day. Starting uses an attempt. The server checks positions and time. Set budgets as automated input remains possible.'}</p>
    {a.dailyCodes.map((id, i) => <p key={i}>#{i + 1} · {ru ? 'Промокод на продление, дней' : 'Extension code, days'} · {game.rewards[id - 1]?.amount}</p>)}
  </section>
}
