import { Select90 } from './select90'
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
  clarify?: string | null
  replaces?: string | null
  requiresClaim?: boolean
  assignment?: 'vacant' | 'mine' | 'other'
  delivery: 'delivered' | 'local' | 'unconfirmed'
  values: Record<string, string> | null
}
type Reply = { more: boolean; items: Submission[] }

type Props = { workflow?: boolean; base: string; generation: number; forms: Form80[]; locked: boolean }

export function Inbox80(props: Props) {
  return <Launcher key={JSON.stringify([props.base, props.generation, props.locked])} {...props} />
}

function Launcher({ workflow, base, generation, forms, locked }: Props) {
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
      {open && !locked && <InboxPage workflow={workflow} base={base} generation={generation} forms={forms} />}
    </section>
  )
}

// Subscribe to private fields only while the operator is actually looking.
// Removing the observer aborts reads and lets gcTime=0 discard their results.
function InboxPage({ workflow, base, generation, forms }: Omit<Props, 'locked'>) {
  const { locale } = useLabels()
  const t = (ru: string, en: string) => (locale === 'ru' ? ru : en)
  const [page, go] = useState(0)
  const [filter, setFilter] = useState<Record<string, string>>({})
  const [lookup, setLookup] = useState('')
  const [fields, choose] = useState<Record<string, string>>({})
  function change(key: string, value: string) {
    go(0)
    setFilter((old) => ({ ...old, [key]: value }))
  }
  const input = Object.fromEntries(
    Object.entries(filter)
      .filter(([, v]) => v)
      .map(([k, v]) => [k, k === 'expiresInDays' ? Number(v) : v]),
  )
  const control = 'min-h-11 w-full min-w-0 rounded-lg border bg-background px-2'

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
    queryKey: ['extensionForms80', base, generation, page, filter],
    gcTime: 0,
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }) =>
      (await api.post<Reply>(base + '/forms', { generation, page, ...input }, { signal })).data,
  })
  const busy = saving || query.isPaused || query.isFetching
  const status = {
    pending: t('Ожидает', 'Pending'),
    accepted: t('Принята', 'Accepted'),
    declined: t('Отклонена', 'Declined'),
    withdrawn: t('Отозвана', 'Withdrawn'),
  }
  async function decide(requestId: string, state: 'accepted' | 'declined' | 'claim' | 'release' | 'clarify') {
    if (
      busy ||
      pending.current ||
      ((state === 'accepted' || state === 'declined') &&
        !window.confirm(
          t('Сохранить решение и удалить содержимое заявки?', 'Save the decision and erase the contents?'),
        ))
    )
      return
    const request = new AbortController()
    pending.current = request
    setSaving(true)
    warn(false)
    try {
      await api.post(
        base + '/forms',
        {
          generation,
          requestId,
          state,
          confirm: true,
          ...(state === 'clarify' && { field: fields[requestId] }),
        },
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
      <fieldset disabled={busy} className="grid gap-2 sm:grid-cols-2">
        <label>
          {t('Форма', 'Form')}
          <Select90
            value={filter.form ?? ''}
            onChange={(event) => change('form', event.target.value)}
          >
            <option value="">{t('Все формы', 'All forms')}</option>
            {forms.map((f) => (
              <option value={f.id} key={f.id}>
                {f.title[locale]}
              </option>
            ))}
          </Select90>
        </label>
        <label>
          {t('Решение', 'Decision')}
          <Select90
            value={filter.state ?? ''}
            onChange={(event) => change('state', event.target.value)}
          >
            <option value="">{t('Все статусы', 'All statuses')}</option>
            {Object.entries(status).map(([key, value]) => (
              <option value={key} key={key}>
                {value}
              </option>
            ))}
            {workflow && <option value="clarify">{t('На уточнении', 'Needs clarification')}</option>}
          </Select90>
        </label>
        {workflow && (
          <label>
            {t('Ответственный', 'Reviewer')}
            <Select90
              value={filter.owner ?? ''}
              onChange={(event) => change('owner', event.target.value)}
            >
              <option value="">{t('Все заявки', 'All requests')}</option>
              <option value="mine">{t('Мои', 'Assigned to me')}</option>
              <option value="vacant">{t('Без ответственного', 'Unassigned')}</option>
            </Select90>
          </label>
        )}
        <label>
          {t('До удаления', 'Time to deletion')}
          <Select90
            value={filter.expiresInDays ?? ''}
            onChange={(event) => change('expiresInDays', event.target.value)}
          >
            <option value="">{t('Любой срок', 'Any time')}</option>
            <option value="1">{t('До суток', 'Within 24 hours')}</option>
            <option value="7">{t('До недели', 'Within a week')}</option>
          </Select90>
        </label>
        <label className="sm:col-span-2">
          {t('Номер заявки', 'Request ID')}
          <span className="flex items-center gap-2">
            <input
              maxLength={36}
              className={control}
              value={lookup}
              onChange={(event) => setLookup(event.target.value)}
            />
            <Button
              type="button"
              disabled={!!lookup && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(lookup)}
              onClick={() => change('requestId', lookup.toLowerCase())}
            >
              {t('Найти', 'Search')}
            </Button>
            {filter.requestId && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setLookup('')
                  change('requestId', '')
                }}
              >
                {t('Сбросить', 'Reset')}
              </Button>
            )}
          </span>
        </label>
      </fieldset>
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
                <bdi>{r.id}</bdi> · {new Date(r.created).toLocaleString(locale)}
                <span className="block text-muted-foreground">
                  {t('Удаление', 'Deletion')} ·{' '}
                  {new Date(Date.parse(r.created) + 30 * 86400000).toLocaleString(locale)}
                </span>
                {r.replaces && (
                  <span className="block">
                    {t('Уточняет заявку', 'Revises request')} · {r.replaces}
                  </span>
                )}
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
              {workflow && r.state === 'pending' && (
                <div className="grid gap-2">
                  <p>
                    {r.assignment === 'mine'
                      ? t('У вас на проверке', 'Assigned to you')
                      : r.assignment === 'other'
                        ? t('На проверке у коллеги', 'Assigned to another reviewer')
                        : r.requiresClaim
                          ? t('Чтобы продолжить, возьмите заявку на проверку.', 'Assign this request to yourself to continue.')
                          : t('Без ответственного', 'Unassigned')}
                  </p>
                  {r.assignment !== 'other' && (
                    <Button
                      className="min-h-11"
                      type="button"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void decide(r.id, r.assignment === 'mine' ? 'release' : 'claim')}
                    >
                      {r.assignment === 'mine'
                        ? t('Освободить', 'Unassign')
                        : t('Взять на проверку', 'Assign to me')}
                    </Button>
                  )}
                  {r.clarify ? (
                    <p>
                      {t('Уточнить', 'Clarify')} ·{' '}
                      {f?.fields.find((x) => x.name === r.clarify)?.label[locale]}
                    </p>
                  ) : (
                    r.assignment !== 'other' && !r.requiresClaim && (
                      <div className="grid gap-2">
                        <Select90
                          aria-label={t('Поле для уточнения', 'Field to clarify')}
                          disabled={busy}
                          value={fields[r.id] ?? ''}
                          onChange={(event) => choose({ ...fields, [r.id]: event.target.value })}
                        >
                          <option value="">
                            {t('Выберите поле для уточнения', 'Select a field to clarify')}
                          </option>
                          {f?.fields.map((x) => (
                            <option key={x.name} value={x.name}>
                              {x.label[locale]}
                            </option>
                          ))}
                        </Select90>
                        <Button
                          type="button"
                          variant="outline"
                          className="min-h-11"
                          disabled={busy || !fields[r.id]}
                          onClick={() => void decide(r.id, 'clarify')}
                        >
                          {t('Запросить уточнение', 'Request clarification')}
                        </Button>
                      </div>
                    )
                  )}
                </div>
              )}
              {r.state === 'pending' && r.assignment !== 'other' && !r.requiresClaim && (
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    className="min-h-11"
                    disabled={busy || !!r.clarify}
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
