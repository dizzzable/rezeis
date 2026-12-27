import { z } from 'zod'
import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertTriangle,
  Check,
  Download,
  History,
  Monitor,
  Save,
  Smartphone,
  Tablet,
  Trash2,
  Upload,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import api from '@/lib/api'
import { BrandingPreview } from './branding-preview'
import {
  createInitialBrandingDraft,
  getBrandingChangedFields,
  type BrandingFormDraft,
  type BrandingFormSchema,
} from './branding-form-schema'
import {
  appearance,
  exportAppearance,
  MAX_THEME_BYTES,
  measureContrast,
  previewMode,
  readAppearance,
} from './branding-workspace-model'
import { editLocalDrafts, MAX_DRAFTS } from './branding-workspace-drafts'

const views = {
  phone: { width: 390, height: 720 },
  tablet: { width: 768, height: 850 },
  desktop: { width: 1200, height: 760 },
}
type Device = keyof typeof views
const revisions = z.array(z.object({
  id: z.number().int().positive(),
  fields: z.array(z.string()),
  createdAt: z.string().refine(value => Number.isFinite(Date.parse(value))),
})).max(12)
type Candidate = { values: BrandingFormDraft; hosts: string[]; label: string }
type Words = (key: string, ru: string, en: string) => string
interface Props {
  current: BrandingFormDraft
  saved: BrandingFormDraft
  schema: BrandingFormSchema
  focus: string
  restore: (next: BrandingFormDraft) => void
  labelOf: (field: string) => string
}

function Screen({
  draft,
  title,
  mode,
  device,
  focus,
  words,
}: {
  draft: BrandingFormDraft
  title: string
  mode: 'light' | 'dark'
  device: Device
  focus: string
  words: Words
}) {
  const values = previewMode(draft, mode)
  const { width, height } = views[device]
  const [zoom, setZoom] = useState(false)
  const [scale, resize] = useState(0.25)
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const node = host.current
    if (!node) return
    const fit = () =>
      resize(Math.min(1, node.clientWidth / width, Math.max(325, window.innerHeight * 0.55) / height))
    fit()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit)
    observer?.observe(node)
    window.addEventListener('resize', fit)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', fit)
    }
  }, [width, height])
  const contrast = measureContrast(values)
  return (
    <section className="min-w-0 space-y-3 rounded-xl border bg-card p-3 text-card-foreground">
      <div className="flex items-center justify-between gap-2">
        <h3 className="truncate text-sm font-medium">
          {title} · {values.brandName}
        </h3>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-pressed={zoom}
          onClick={() => setZoom(!zoom)}
          aria-label={
            (zoom ? words('fit', 'Уместить', 'Fit') : words('zoom', 'Увеличить', 'Zoom in')) + ' · ' + title
          }
        >
          {zoom ? <ZoomOut /> : <ZoomIn />}
          {zoom ? words('fit', 'Уместить', 'Fit') : '1∶1'}
        </Button>
      </div>
      <div
        ref={host}
        className={zoom ? 'relative overflow-auto' : 'relative overflow-hidden'}
        style={{ height: zoom ? Math.min(height, 520) : Math.ceil(height * scale) }}
        role={zoom ? 'region' : undefined}
        tabIndex={zoom ? 0 : undefined}
        aria-label={zoom ? title : undefined}
      >
        <div
          className={zoom ? 'mx-auto' : 'absolute left-1/2 top-0 origin-top'}
          style={{ width, height, transform: zoom ? undefined : 'translateX(-50%) scale(' + scale + ')' }}
        >
          <BrandingPreview values={values} focus={focus} viewport={views[device]} />
        </div>
      </div>
      <dl className="grid gap-1 text-xs">
        {(
          [
            [words('body', 'Текст', 'Text'), contrast.body],
            [words('muted', 'Подписи', 'Captions'), contrast.muted],
            [words('button', 'Кнопка', 'Button'), contrast.button],
          ] as const
        ).map(([name, value]) => {
          const good = value >= 4.5
          return (
            <div key={name} className="flex items-center justify-between gap-2">
              <dt>{name}</dt>
              <dd className="flex items-center gap-1 font-mono tabular-nums">
                {good ? (
                  <Check
                    className="size-3.5 text-primary"
                    aria-label={words('ok', 'Достаточно', 'Sufficient')}
                  />
                ) : (
                  <AlertTriangle
                    className="size-3.5 text-destructive"
                    aria-label={words('low', 'Недостаточный контраст', 'Low contrast')}
                  />
                )}
                {Number.isFinite(value) ? value.toFixed(2) + '∶1' : '—'}
              </dd>
            </div>
          )
        })}
      </dl>
    </section>
  )
}

export default function WorkspaceDialog({ current, saved, schema, focus, restore, labelOf }: Props) {
  const { t, i18n } = useTranslation()
  const ru = !i18n?.language?.startsWith('en')
  const words: Words = (key, a, b) => t('brandingPage.workspace.' + key, { defaultValue: ru ? a : b })
  const client = useQueryClient()
  const owner = client.getQueryData<{ id: string }>(['auth-me'])?.id
  const [tab, select] = useState('compare')
  const [device, choose] = useState<Device>('phone')
  const [mode, changeMode] = useState(current.themeDefaultMode)
  const [name, rename] = useState('')
  const [deleting, remove] = useState<string>()
  const [candidate, stage] = useState<Candidate>()
  const [review, ask] = useState<Candidate>()
  const [busy, setBusy] = useState(false)
  const [notice, explain] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const history = useQuery({
    queryKey: ['admin', 'branding-revisions'],
    queryFn: async ({ signal }) =>
      revisions.parse((await api.get<unknown>('/admin/settings/branding/revisions', { signal })).data),
    enabled: tab === 'history',
    retry: false,
    gcTime: 0,
  })
  const drafts = useQuery({
    queryKey: ['admin', 'branding-drafts', owner],
    queryFn: () => editLocalDrafts(owner!),
    enabled: !!owner && tab === 'drafts',
    retry: false,
    gcTime: 0,
  })
  const describe = (fields: string[]) => [...new Set(fields.map(labelOf))].join(' · ')
  const invalid = words(
    'invalid',
    'Не удалось прочитать оформление. Проверьте формат, поля и версию файла.',
    'Cannot read the appearance. Check the format, fields and file version.',
  )
  const storageProblem = words(
    'storageProblem',
    'Черновики недоступны. Проверьте доступ к хранилищу браузера или экспортируйте файл.',
    'Drafts unavailable. Check browser storage or export a file.',
  )
  const failed = words(
    'failed',
    'История недоступна. Проверьте подключение, версию панели и права на изменение настроек.',
    'History unavailable. Check your connection, panel version and settings permissions.',
  )
  const badDraft = words(
    'badDraft',
    'Проверьте значения полей и параметры эффектов перед сохранением файла.',
    'Check the field values and effect parameters before saving the file.',
  )
  const date = (value: string | number) => new Date(value).toLocaleString(ru ? 'ru' : 'en')
  const show = (value: Candidate) => {
    stage(value)
    ask(undefined)
    select('compare')
    explain('')
  }
  async function attempt(task: () => Promise<void>, problem: string) {
    if (busy) return
    explain('')
    setBusy(true)
    try {
      await task()
    } catch {
      explain(problem)
    } finally {
      setBusy(false)
    }
  }
  const fromFile = (text: string, label: string) => {
    const data = { ...readAppearance(text, schema, current), label }
    // External assets are never requested simply by picking a file.
    if (data.hosts.length) ask(data)
    else show(data)
  }
  function importFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    ask(undefined)
    void attempt(async () => {
      if (file.size > MAX_THEME_BYTES) throw Error('size')
      fromFile(await file.text(), file.name)
    }, invalid)
  }
  function download() {
    try {
      const data = exportAppearance(current, schema)
      const a = document.createElement('a')
      a.href = URL.createObjectURL(new Blob([data], { type: 'application/json' }))
      a.download = 'reiwa-appearance-' + new Date().toISOString().slice(0, 10) + '.json'
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 1000)
      explain('')
    } catch {
      explain(badDraft)
    }
  }
  function saveDraft() {
    if (!owner || !name.trim()) return
    let data: string
    try {
      data = exportAppearance(current, schema)
    } catch {
      explain(badDraft)
      return
    }
    void attempt(async () => {
      const item = {
        id: Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-'),
        name: name.trim(),
        savedAt: Date.now(),
        data,
      }
      const updated = await editLocalDrafts(owner, (list) => [item, ...list])
      client.setQueryData(['admin', 'branding-drafts', owner], updated)
      rename('')
      explain(words('draftSaved', 'Черновик сохранён в этом браузере.', 'Draft saved in this browser.'))
    }, storageProblem)
  }
  const target = candidate?.values ?? current
  const baseline = candidate ? current : saved
  const changes = describe(Object.keys(getBrandingChangedFields(target, baseline)))
  const compare = words('compare', 'Сравнение', 'Compare')
  const cancel = words('cancel', 'Отмена', 'Cancel')
  const hasVariants = baseline.themeVariants || target.themeVariants
  return (
    <DialogContent className="max-h-[92dvh] w-[96vw] min-w-0 max-w-5xl grid-cols-[minmax(0,1fr)] overflow-y-auto rounded-xl p-4 sm:p-6">
      <DialogHeader className="pr-7 text-left">
        <DialogTitle>{words('open', 'Версии и сравнение', 'Versions & compare')}</DialogTitle>
        <DialogDescription>
          {words(
            'intro',
            'Изменения попадут в кабинет только после сохранения в редакторе.',
            'Changes reach the cabinet only when you save in the editor.',
          )}
        </DialogDescription>
      </DialogHeader>
      <Tabs
        value={tab}
        onValueChange={(value) => {
          select(value)
          explain('')
          ask(undefined)
          remove(undefined)
        }}
      >
        <TabsList className="grid h-auto grid-cols-2 justify-start gap-1 sm:flex">
          <TabsTrigger value="compare">{compare}</TabsTrigger>
          <TabsTrigger value="history">{words('history', 'История', 'History')}</TabsTrigger>
          <TabsTrigger value="drafts">{words('drafts', 'Черновики', 'Drafts')}</TabsTrigger>
          <TabsTrigger value="file">{words('file', 'Файл', 'File')}</TabsTrigger>
        </TabsList>
      </Tabs>
      {notice && (
        <p role="status" className="rounded-lg border p-3 text-sm">
          {notice}
        </p>
      )}
      {review && (
        <section className="space-y-2 rounded-lg border p-3">
          <p className="break-all text-sm">
            {words(
              'hosts',
              'Предпросмотр загрузит изображения с этих адресов',
              'Preview will load assets from these hosts',
            )}{' '}
            · {review.hosts.join(', ')}
          </p>
          <Button type="button" size="sm" onClick={() => show(review)}>
            {words('allow', 'Разрешить предпросмотр', 'Allow preview')}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => ask(undefined)}>
            {cancel}
          </Button>
        </section>
      )}
      {tab === 'compare' && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  ['phone', Smartphone, words('phone', 'Телефон', 'Phone')],
                  ['tablet', Tablet, words('tablet', 'Планшет', 'Tablet')],
                  ['desktop', Monitor, words('desktop', 'Компьютер', 'Desktop')],
                ] as const
              ).map(([id, Icon, label]) => (
                <Button
                  type="button"
                  size="sm"
                  key={id}
                  aria-pressed={device === id}
                  variant={device === id ? 'default' : 'outline'}
                  onClick={() => choose(id)}
                >
                  <Icon />
                  {label}
                </Button>
              ))}
              <span className="px-1 text-xs tabular-nums text-muted-foreground">
                {views[device].width} × {views[device].height}
              </span>
            </div>
            {hasVariants && (
              <div className="flex gap-1">
                {(['light', 'dark'] as const).map((v) => (
                  <Button
                    type="button"
                    key={v}
                    size="sm"
                    variant={v === mode ? 'secondary' : 'ghost'}
                    aria-pressed={v === mode}
                    onClick={() => changeMode(v)}
                  >
                    {v === 'light' ? words('light', 'Светлая', 'Light') : words('dark', 'Тёмная', 'Dark')}
                  </Button>
                ))}
              </div>
            )}
          </div>
          {changes && (
            <p className="break-words text-sm text-muted-foreground">
              {words('changes', 'Изменены разделы', 'Changed sections')} · {changes}
            </p>
          )}
          <div className="grid gap-3 md:grid-cols-2">
            <Screen
              words={words}
              draft={baseline}
              title={
                candidate
                  ? words('current', 'В редакторе', 'In editor')
                  : words('saved', 'Сохранено', 'Saved')
              }
              mode={mode}
              device={device}
              focus={focus}
            />
            <Screen
              words={words}
              draft={target}
              title={candidate?.label ?? words('current', 'В редакторе', 'In editor')}
              mode={mode}
              device={device}
              focus={focus}
            />
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {words(
              'contrast',
              'Ориентир для текста — 4,5∶1. Оценка по цветам и статичному фону. На живом фоне контраст может меняться.',
              'Aim for 4.5∶1 for text. Estimates use colors and static backgrounds. Contrast may vary on animated backgrounds.',
            )}
          </p>
          {candidate && (
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => stage(undefined)}>
                {cancel}
              </Button>
              <Button type="button" disabled={!changes} onClick={() => restore(candidate.values)}>
                {words('apply', 'Перенести в редактор', 'Load into editor')}
              </Button>
            </div>
          )}
        </>
      )}
      {tab === 'history' && (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            {words(
              'retention',
              'До 12 версий оформления до сохранения. Для больших тем история может быть короче.',
              'Up to 12 versions from before each save. Large themes may have a shorter history.',
            )}
          </p>
          {history.isFetching && (
            <progress className="w-full" aria-label={words('loading', 'Загрузка', 'Loading')} />
          )}
          {history.isError ? (
            <p role="alert">{failed}</p>
          ) : history.data?.length === 0 ? (
            <p>
              {words(
                'noHistory',
                'После первого изменения здесь появится предыдущая версия.',
                'After your first change the previous version will appear here.',
              )}
            </p>
          ) : (
            history.data?.map((item) => (
              <div
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm"
              >
                <div className="min-w-0">
                  <span className="inline-flex items-center gap-2">
                    <History className="size-4" />
                    {date(item.createdAt)}
                  </span>
                  <p className="text-xs text-muted-foreground">{describe(item.fields)}</p>
                </div>
                <Button
                  type="button"
                  disabled={busy}
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    void attempt(async () => {
                      const { data } = await api.get<Partial<BrandingFormDraft>>(
                        '/admin/settings/branding/revisions/' + item.id,
                      )
                      show({
                        values: appearance(createInitialBrandingDraft(data)),
                        label: date(item.createdAt),
                        hosts: [],
                      })
                    }, failed)
                  }
                >
                  {compare}
                </Button>
              </div>
            ))
          )}
        </div>
      )}
      {tab === 'drafts' && (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            {words(
              'local',
              'До шести черновиков на этом устройстве. После очистки данных браузера они исчезнут.',
              'Up to six drafts on this device. Clearing browser data deletes them.',
            )}
          </p>
          {!owner || drafts.isError ? (
            <p role="alert">{storageProblem}</p>
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                <Input
                  className="min-w-32 flex-1"
                  value={name}
                  onChange={(event) => rename(event.target.value)}
                  maxLength={60}
                  placeholder={words('name', 'Название черновика', 'Draft name')}
                  aria-label={words('name', 'Название черновика', 'Draft name')}
                />
                <Button
                  type="button"
                  onClick={saveDraft}
                  disabled={busy || !name.trim() || !drafts.data || drafts.data.length >= MAX_DRAFTS}
                >
                  <Save />
                  {words('saveDraft', 'Сохранить черновик', 'Save draft')}
                </Button>
              </div>
              {drafts.data?.map((d) => (
                <div
                  key={d.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm">{d.name}</p>
                    <p className="text-xs text-muted-foreground">{date(d.savedAt)}</p>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {deleting === d.id ? (
                      <>
                        <Button type="button" size="sm" variant="outline" onClick={() => remove(undefined)}>
                          {cancel}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          disabled={busy}
                          onClick={() =>
                            void attempt(async () => {
                              const updated = await editLocalDrafts(owner, (list) =>
                                list.filter((item) => item.id !== d.id),
                              )
                              client.setQueryData(['admin', 'branding-drafts', owner], updated)
                              remove(undefined)
                            }, storageProblem)
                          }
                        >
                          {words('deleteDraft', 'Удалить черновик', 'Delete draft')}
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={() => void attempt(async () => fromFile(d.data, d.name), invalid)}
                        >
                          {compare}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          aria-label={words('deleteDraft', 'Удалить черновик', 'Delete draft') + ' ' + d.name}
                          onClick={() => remove(d.id)}
                        >
                          <Trash2 />
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </>
          )}
        </div>
      )}
      {tab === 'file' && (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            {words(
              'transfer',
              'Файл JSON до 10 МБ включает оформление, навигацию и Motion Studio. Загруженные файлы передаются ссылками. На другой панели проверьте доступность файлов и ID тарифов.',
              'JSON up to 10 MB includes appearance, navigation and Motion Studio. Uploads are referenced by URL. Verify file availability and plan IDs on another panel.',
            )}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" onClick={download}>
              <Download />
              {words('export', 'Экспортировать', 'Export')}
            </Button>
            <Button type="button" variant="outline" disabled={busy} onClick={() => input.current?.click()}>
              <Upload />
              {words('import', 'Импортировать', 'Import')}
            </Button>
            <input
              ref={input}
              type="file"
              hidden
              accept=".json,application/json"
              onChange={importFile}
              aria-label={words('file', 'Файл', 'File')}
            />
          </div>
        </div>
      )}
    </DialogContent>
  )
}
