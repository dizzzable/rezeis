import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { useLabels } from './use-extensions'
import type { Form80 } from './platform-spec50'

type Submission = {
  id: string
  form: string
  state: 'pending' | 'accepted' | 'declined' | 'withdrawn'
  created: string
  delivery: 'delivered' | 'local' | 'unconfirmed'
  values: Record<string, string> | null
}
type Reply = { more: boolean; items: Submission[] }

type Props = { base: string; generation: number; forms: Form80[]; locked: boolean }

export function Inbox80(props: Props) {
  return <Launcher key={JSON.stringify([props.base, props.generation, props.locked])} {...props} />
}

function Launcher({ base, generation, forms, locked }: Props) {
  const { locale } = useLabels()
  const [open, toggle] = useState(false)
  useEffect(() => {
    function hide() {
      if (document.hidden || !navigator.onLine) toggle(false)
    }
    document.addEventListener('visibilitychange', hide)
    window.addEventListener('offline', hide)
    return () => {
      document.removeEventListener('visibilitychange', hide)
      window.removeEventListener('offline', hide)
    }
  }, [])
  return (
    <section className="space-y-3 rounded-xl border p-3 text-sm [overflow-wrap:anywhere]">
      <Button
        type="button"
        className="min-h-11"
        variant="outline"
        aria-expanded={open}
        disabled={locked}
        onClick={() => toggle(!open)}
      >
        {open
          ? locale === 'ru'
            ? 'Скрыть заявки'
            : 'Hide requests'
          : locale === 'ru'
            ? 'Посмотреть заявки'
            : 'View requests'}
      </Button>
      {open && !locked && <InboxPage base={base} generation={generation} forms={forms} />}
    </section>
  )
}

// Subscribe to private fields only while the operator is actually looking.
// Removing the observer aborts reads and lets gcTime=0 discard their results.
function InboxPage({ base, generation, forms }: Omit<Props, 'locked'>) {
  const { locale } = useLabels()
  const t = (ru: string, en: string) => (locale === 'ru' ? ru : en)
  const [page, go] = useState(0)
  const pending = useRef<AbortController | null>(null)
  useEffect(
    () => () => {
      pending.current?.abort()
      pending.current = null
    },
    [],
  )
  const [saving, setSaving] = useState(false)
  const [failed, warn] = useState(false)
  const query = useQuery({
    queryKey: ['extensionForms80', base, generation, page],
    gcTime: 0,
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }) =>
      (await api.post<Reply>(base + '/forms', { generation, page }, { signal })).data,
  })
  const busy = saving || query.isPaused || query.isFetching
  const status = {
    pending: t('Ожидает', 'Pending'),
    accepted: t('Принята', 'Accepted'),
    declined: t('Отклонена', 'Declined'),
    withdrawn: t('Отозвана', 'Withdrawn'),
  }
  async function decide(requestId: string, state: 'accepted' | 'declined') {
    if (
      busy ||
      pending.current ||
      !window.confirm(
        t('Сохранить решение и удалить содержимое заявки?', 'Save the decision and erase the contents?'),
      )
    )
      return
    const request = new AbortController()
    pending.current = request
    setSaving(true)
    warn(false)
    try {
      await api.post(
        base + '/forms',
        { generation, requestId, state, confirm: true },
        { signal: request.signal },
      )
    } catch {
      if (!request.signal.aborted) warn(true)
    } finally {
      if (!request.signal.aborted) await query.refetch()
      if (pending.current === request) {
        pending.current = null
        setSaving(false)
      }
    }
  }
  return (
    <>
      <p className="text-muted-foreground">
        {t(
          'Хранятся до 30 дней. Решение изменит статус и удалит содержимое. Оно не выдаёт призов.',
          'Kept for up to 30 days. A decision sets the status and erases the contents. It does not award prizes.',
        )}
      </p>
      {(failed || query.isError) && (
        <p role="alert">{t('Проверьте доступ и состояние заявки.', 'Check access and request status.')}</p>
      )}
      {query.isFetching && <p role="status">{t('Загрузка…', 'Loading…')}</p>}
      {!query.isError &&
        query.isFetchedAfterMount &&
        !query.isPaused &&
        !query.isFetching &&
        query.data?.items.map((r) => {
          const f = forms.find((f) => f.id === r.form)
          return (
            <article className="space-y-2 border-t pt-3" key={r.id}>
              <strong>
                {f?.title[locale]} · {status[r.state]}
              </strong>
              <p>
                #{r.id.slice(0, 8)} · {new Date(r.created).toLocaleString(locale)}
              </p>
              {r.delivery !== 'local' && (
                <p>
                  {r.delivery === 'delivered'
                    ? t('Доставлено в сервис', 'Delivered to service')
                    : t('Нет подтверждения доставки', 'Delivery unconfirmed')}
                </p>
              )}
              {r.state === 'pending' &&
                r.values &&
                f?.fields.map((field) => {
                  const value = r.values?.[field.name]
                  return (
                    <div key={field.name}>
                      <span className="text-muted-foreground">{field.label[locale]} · </span>
                      {value && field.type === 'image' ? (
                        <img
                          className="max-w-full"
                          alt={field.label[locale]}
                          src={'data:image/png;base64,' + value}
                        />
                      ) : (
                        <bdi>
                          {field.type === 'checkbox'
                            ? value === 'true'
                              ? t('Да', 'Yes')
                              : t('Нет', 'No')
                            : value || '—'}
                        </bdi>
                      )}
                    </div>
                  )
                })}
              {r.state === 'pending' && (
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    className="min-h-11"
                    disabled={busy}
                    onClick={() => void decide(r.id, 'accepted')}
                  >
                    {t('Принять', 'Accept')}
                  </Button>
                  <Button
                    type="button"
                    className="min-h-11"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void decide(r.id, 'declined')}
                  >
                    {t('Отклонить', 'Decline')}
                  </Button>
                </div>
              )}
            </article>
          )
        })}
      {!query.isFetching && !query.isError && !query.isPaused && query.data?.items.length === 0 && (
        <p>{t('Заявок нет', 'No requests')}</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          className="min-h-11"
          variant="outline"
          disabled={busy || !page}
          onClick={() => go(page - 1)}
        >
          {t('Назад', 'Back')}
        </Button>
        <Button
          type="button"
          className="min-h-11"
          variant="outline"
          disabled={busy}
          onClick={() => void query.refetch()}
        >
          {t('Обновить', 'Refresh')}
        </Button>
        <Button
          type="button"
          className="min-h-11"
          variant="outline"
          disabled={busy || !query.data?.more}
          onClick={() => go(page + 1)}
        >
          {t('Далее', 'Next')}
        </Button>
      </div>
    </>
  )
}
