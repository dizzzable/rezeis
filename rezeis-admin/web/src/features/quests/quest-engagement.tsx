import { useTranslation } from 'react-i18next'
import { activeLocale } from '@/lib/utils'
import type { Quest } from './quests-api'

type Counts = NonNullable<Quest['engagement']>

function values({ completed, claimed, issued }: Counts) {
  return {
    completed,
    awaiting: completed - claimed,
    claimed,
    processing: claimed - issued,
    issued,
    conversion: completed ? (issued / completed).toLocaleString(activeLocale(), {
      style: 'percent', maximumFractionDigits: 1,
    }) : '—',
  }
}

function Metrics({ totals, overview }: { totals: Counts; overview?: boolean }) {
  const { t } = useTranslation()
  const labels = {
    completed: t('questsAdminPage.stats.completed', { defaultValue: 'Completed' }),
    awaiting: t('questsAdminPage.stats.awaiting', { defaultValue: 'Unclaimed' }),
    claimed: t('questsAdminPage.stats.claimed', { defaultValue: 'Claimed' }),
    processing: t('questsAdminPage.stats.processing', { defaultValue: 'Awaiting credit' }),
    issued: t('questsAdminPage.stats.issued', { defaultValue: 'Credited' }),
    conversion: t('questsAdminPage.stats.conversion', { defaultValue: 'Credited / completed' }),
  }
  const metrics = values(totals)
  return (
    <dl className={overview ? 'grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6' : 'mt-2 grid gap-1'}>
      {(Object.keys(metrics) as (keyof typeof metrics)[]).map((key) => (
        <div key={key} className={overview ? 'rounded-xl border bg-card px-3 py-2' : 'flex justify-between gap-2 text-xs'}>
          <dt className="text-muted-foreground">{labels[key]}</dt>
          <dd className={overview ? 'text-xl font-semibold tabular-nums' : 'tabular-nums'}>
            {typeof metrics[key] === 'number' ? metrics[key].toLocaleString(activeLocale()) : metrics[key]}
          </dd>
        </div>
      ))}
    </dl>
  )
}

export function QuestOverview({ rows }: { rows: readonly Quest[] }) {
  const { t } = useTranslation()
  if (!rows.length || rows.some(row => !row.engagement)) return null
  const totals = rows.reduce<Counts>((sum, row) => ({
    completed: sum.completed + row.engagement!.completed,
    claimed: sum.claimed + row.engagement!.claimed,
    issued: sum.issued + row.engagement!.issued,
  }), { completed: 0, claimed: 0, issued: 0 })
  return (
    <section className="space-y-2">
      <Metrics totals={totals} overview />
      <p className="text-xs text-muted-foreground">
        {t('questsAdminPage.stats.hint', { defaultValue: 'All listed quests, including repeated completions. Expand a row for details.' })}
      </p>
    </section>
  )
}

export function QuestResults({ quest }: { quest: Quest }) {
  const { t } = useTranslation()
  const stats = quest.engagement
  const remaining = quest.maxCompletionsGlobal === null ? null : Math.max(0, quest.maxCompletionsGlobal - quest.issuedCount)
  if (!stats) return remaining === null ? <>—</> : <>{quest.issuedCount} / {quest.maxCompletionsGlobal}</>
  return (
    <details className="min-w-36 text-sm">
      <summary className="cursor-pointer tabular-nums text-foreground">
        {t('questsAdminPage.stats.result', { defaultValue: '{{issued}} of {{completed}} credited', ...stats })}
      </summary>
      <Metrics totals={stats} />
      <p className="mt-2 text-xs">
        {remaining === null ? t('questsAdminPage.stats.unlimited', { defaultValue: 'No global limit' })
          : t('questsAdminPage.stats.limit', { defaultValue: 'Remaining {{remaining}} of {{limit}}', remaining, limit: quest.maxCompletionsGlobal })}
      </p>
    </details>
  )
}
