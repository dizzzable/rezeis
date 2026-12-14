import { CircleCheck, Info, TriangleAlert } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { Notice, Settings } from './extensions-api'

const icons = { info: Info, success: CircleCheck, warning: TriangleAlert }

export function NoticeCard({ title, message, tone, language }: Settings & {
  title: Notice['title']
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
      <p className="pt-2 text-xs text-muted-foreground">
        {t('adminNav.items.extensions', { defaultValue: 'Extensions' })}
      </p>
    </article>
  )
}
