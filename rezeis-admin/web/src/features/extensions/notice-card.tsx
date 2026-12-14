import { CircleCheck, Info, TriangleAlert } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { Notice, Settings } from './extensions-api'

const icons = { info: Info, success: CircleCheck, warning: TriangleAlert }

export function NoticeCard({ title, message, tone, blocks, language }: Settings & {
  title: Notice['title']
  blocks?: Notice['blocks']
  language?: 'ru' | 'en'
}) {
  const { t, i18n } = useTranslation()
  const locale = language ?? (i18n.language.startsWith('ru') ? 'ru' : 'en')
  const Icon = icons[tone]
  return (
    <article lang={locale} className="min-w-0 space-y-2 rounded-xl border bg-card p-4 text-sm text-card-foreground [overflow-wrap:anywhere]">
      <h3 className="flex items-start gap-2 font-semibold">
        <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />
        <bdi>{title[locale]}</bdi>
      </h3>
      <p className="whitespace-pre-wrap leading-relaxed" dir="auto">{message[locale]}</p>
      {blocks && <NoticeBlocks blocks={blocks} locale={locale} review={!!language} />}
      <p className="pt-2 text-xs text-muted-foreground">
        {t('adminNav.items.extensions', { defaultValue: 'Extensions' })}
      </p>
    </article>
  )
}

function NoticeBlocks({ blocks, locale, review = false }: {
  blocks: NonNullable<Notice['blocks']>
  locale: 'ru' | 'en'
  review?: boolean
}) {
  return (
    <div className="grid min-w-0 gap-3 pt-2">
      {blocks.map((block, index) => {
        const key = index + JSON.stringify(block)
        if (block.type === 'list') {
          return (
            <ul key={key} className="list-disc space-y-1 ps-5 marker:text-primary">
              {block.items.map((item, i) => <li key={i + item[locale]} dir="auto">{item[locale]}</li>)}
            </ul>
          )
        }
        const label = block.label[locale]
        if (block.type === 'details') {
          return (
            <details key={key} open={review} className="rounded-lg bg-muted px-3">
              <summary className="cursor-pointer py-3 font-medium focus-visible:outline-2" dir="auto">{label}</summary>
              <p className="whitespace-pre-wrap pb-3 leading-relaxed text-muted-foreground" dir="auto">{block.body[locale]}</p>
            </details>
          )
        }
        if (block.type === 'metric') {
          return (
            <dl key={key} className="flex flex-wrap items-baseline justify-between gap-x-3">
              <dt className="text-muted-foreground" dir="auto">{label}</dt>
              <dd className="text-lg font-semibold tabular-nums" dir="auto">{block.value[locale]}</dd>
            </dl>
          )
        }
        return (
          <div key={key} className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <bdi>{label}</bdi>
              <span className="font-semibold tabular-nums">{block.percent}%</span>
            </div>
            <div role="progressbar" aria-label={label} aria-valuenow={block.percent}
              className="h-2 overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-primary" style={{ width: block.percent + '%' }} />
            </div>
          </div>
        )
      })}
    </div>
  )
}
