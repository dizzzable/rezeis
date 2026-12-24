import { useState } from 'react'
import { Link } from 'react-router'
import { ArrowLeft, ArrowRight, Copy, CircleCheck, Info, TriangleAlert } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useLabels } from './use-extensions'
import type { Notice, Settings } from './extensions-api'

const icons = { info: Info, success: CircleCheck, warning: TriangleAlert }

export function NoticeCard({ title, message, tone, blocks, page, id, language, inline }: Settings & {
  title: Notice['title']
  blocks?: Notice['blocks']
  page?: Notice['page']
  inline?: boolean
  id?: string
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
      {!language && page && <Cover image={page.image} locale={locale} />}
      <p className="whitespace-pre-wrap leading-relaxed" dir="auto">{message[locale]}</p>
      {blocks && <NoticeBlocks blocks={blocks} locale={locale} review={!!language} />}
      {page && (language ? (
        <div className="grid gap-3 border-t pt-3">
          <p className="flex items-center gap-2 font-medium" dir="auto">
            <ArrowRight aria-hidden className="size-4 shrink-0" />{page.label[locale]}
          </p>
          <PageContent page={page} locale={locale} review />
        </div>
      ) : inline ? (
        <details>
          <summary className="cursor-pointer py-2 font-semibold">{page.label[locale]}</summary>
          <PageContent page={page} locale={locale} />
        </details>
      ) : id && (
        <Link to={'/?extensionPage=' + id}
          className="flex min-h-11 items-center justify-between gap-2 rounded-lg bg-primary px-4 py-2 font-medium text-primary-foreground">
          <bdi>{page.label[locale]}</bdi><ArrowRight aria-hidden className="size-4 shrink-0" />
        </Link>
      ))}
      <p className="pt-2 text-xs text-muted-foreground">
        {t('adminNav.items.extensions', { defaultValue: locale === 'ru' ? 'Расширения' : 'Extensions' })}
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

type ExtensionPage = NonNullable<Notice['page']>

function Cover({ image, locale }: { image: ExtensionPage['image']; locale: 'ru' | 'en' }) {
  return image ? (
    <img alt={image.alt[locale]} src={'data:image/png;base64,' + image.png}
      className="mx-auto max-h-64 max-w-full rounded-lg object-contain" />
  ) : null
}

function PageContent({ page, locale, review = false }: {
  page: ExtensionPage
  locale: 'ru' | 'en'
  review?: boolean
}) {
  const Heading = review ? 'h4' : 'h1'
  return (
    <div className="grid min-w-0 gap-4 text-sm [overflow-wrap:anywhere]">
      <Heading className="text-xl font-semibold tracking-tight" dir="auto">{page.title[locale]}</Heading>
      <Cover image={page.image} locale={locale} />
      <p className="whitespace-pre-wrap leading-relaxed" dir="auto">{page.message[locale]}</p>
      {page.blocks && <NoticeBlocks blocks={page.blocks} locale={locale} review={review} />}
      {page.code && <VisibleCode key={page.code} code={page.code} review={review} />}
    </div>
  )
}

export function DashboardExtensionPage({ card, loading }: { card?: Notice; loading: boolean }) {
  const { text, locale } = useLabels()
  return (
    <section lang={locale} className="mx-auto grid max-w-xl gap-4">
      <Link to="/" replace className="inline-flex min-h-11 items-center gap-2 justify-self-start text-sm">
        <ArrowLeft aria-hidden className="size-4" />{text('backDashboard')}
      </Link>
      {card?.page ? (
        <article className="grid min-w-0 gap-3 rounded-xl border bg-card p-5 text-card-foreground">
          <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{text('title')} · {card.title[locale]}</p>
          <PageContent page={card.page} locale={locale} />
        </article>
      ) : <p role="status">{text(loading ? 'pageLoading' : 'pageUnavailable')}</p>}
    </section>
  )
}

function VisibleCode({ code, review }: { code: string; review: boolean }) {
  const { text } = useLabels()
  const [result, setResult] = useState<'codeCopied' | 'copyFailed' | null>(null)
  async function copy() {
    try {
      await navigator.clipboard.writeText(code)
      setResult('codeCopied')
    } catch {
      setResult('copyFailed')
    }
  }
  return (
    <div className="space-y-2 rounded-lg border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <code dir="ltr" className="select-all font-semibold tracking-wide">{code}</code>
        <button type="button" disabled={review} onClick={copy}
          className="flex min-h-11 items-center gap-2 rounded-lg bg-primary px-4 font-medium text-primary-foreground disabled:opacity-60">
          <Copy aria-hidden className="size-4" />{text('copyCode')}
        </button>
      </div>
      <span role="status" className="text-xs">{result && text(result)}</span>
    </div>
  )
}
