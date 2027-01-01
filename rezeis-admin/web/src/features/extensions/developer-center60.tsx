import { lazyWithChunkRecovery as lazy } from '@/lib/lazy-chunk'
import { Suspense, useEffect, useRef, useState } from 'react'
import { CodeXml, FileSearch, FolderSync, Square } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { PreflightNotes } from './operations-view'
import { extensionsApi, type Review } from './extensions-api'
import { Doctor90 } from './doctor90'
import { useOperationsWords } from './use-extensions'

const Builder90 = lazy(() => import('./builder90'))
const Preview = lazy(() => import('./sandbox60').then(module => ({ default: module.Sandbox60 })))
type Picker = { showOpenFilePicker?: (options: { multiple: false }) => Promise<{getFile: () => Promise<File>}[]> }

export default function DeveloperCenter60({ inspect }: { inspect: (file: File) => void }) {
  const t = useOperationsWords()
  const [picked, setPicked] = useState<{getFile: () => Promise<File>} | null>(null)
  const [result, setResult] = useState<{review: Review; file: File}>()
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const [busy, setBusy] = useState(false)
  const [show, setShow] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const picker = window as Picker
  useEffect(() => {
    if (!picked) return
    let stopped = false
    let last = ''
    let timer: ReturnType<typeof setTimeout>
    async function update() {
      if (!picked || stopped) return
      try {
        const file = await picked.getFile()
        if (stopped) return
        if (!/\.rzx$/i.test(file.name) || !file.size || file.size > 50 * 1024 * 1024) throw Error()
        const stamp = file.lastModified + '/' + file.size
        if (last !== stamp) {
          last = stamp
          setBusy(true)
          const review = await extensionsApi.inspect(file)
          if (stopped) return
          if (!review.ui.business?.platform?.fullstack) throw Error()
          setResult({ review, file })
          setFailed(false)
        }
      } catch {
        if (!stopped) {
          // A handle can become temporarily unavailable during replacement.
          // An unchanged rejected upload must only be retried on request.
          setFailed(true); setShow(false); setResult(undefined)
        }
      } finally {
        if (!stopped) {
          setBusy(false)
          if (fileWatch) timer = setTimeout(update, 2500)
        }
      }
    }
    const fileWatch = 'kind' in picked
    void update()
    return () => { stopped = true; clearTimeout(timer) }
  }, [picked,retry])
  function choose(file: typeof picked) {
    setFailed(false)
    setShow(false)
    setResult(undefined)
    setBusy(!!file)
    setPicked(file)
  }
  async function watch() {
    try {
      const [handle] = await picker.showOpenFilePicker!({ multiple: false })
      if (handle) choose(handle)
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) setFailed(true)
    }
  }
  const review = result?.review
  const same = review?.currentVersion === review?.manifest.version
  const granted = review?.beforePermissions ?? []
  const changes = review && [
    ...review.manifest.permissions.filter(g => !granted.includes(g)).map(g => '+ ' + g),
    ...granted.filter(g => !review.manifest.permissions.includes(g)).map(g => '− ' + g),
  ]
  return <section className="mb-5 space-y-4 rounded-xl border bg-card p-4 text-sm">
    <h3 className="flex items-center gap-2 font-semibold"><CodeXml className="size-4" />
      {t('studio60','Стенд разработчика','Developer workspace')} · SDK {review?.manifest.apiVersion ?? '9.0'}</h3>
    <p className="text-muted-foreground">{t('previewHelp60',
      'Выберите тестовый .rzx. Панель проверит пакет на вашем сервере. Предпросмотр использует вымышленные данные. Установка подтверждается отдельно.',
      'Choose a test .rzx. Your server checks the package. Preview uses synthetic data. Installation requires separate confirmation.')}</p>
    <Suspense fallback={null}><Builder90 inspect={inspect} /></Suspense>
    <Doctor90 />
    <code className="block overflow-x-auto rounded-lg bg-muted p-3">node src/cli.mjs dev examples/app-guide</code>
    {picker.showOpenFilePicker && <p>{t('watchHelp60',
      'Для автопроверки выберите preview.rzx из вывода команды. Каждая изменённая сборка отправляется в панель, пока открыт этот раздел.',
      'To watch changes, choose preview.rzx from the command output. Each changed build is sent to this panel while this section is open.')}</p>}
    <div className="flex flex-wrap gap-2">
      <input type="file" accept=".rzx" hidden ref={input} onChange={event => {
        const file = event.target.files?.[0]
        if (file) choose({ getFile: async () => file })
        event.target.value = ''
      }} />
      <Button variant="outline" type="button" onClick={() => input.current?.click()}><FileSearch />{t('select60','Выбрать сборку','Choose build')}</Button>
      {picker.showOpenFilePicker && <Button variant="outline" type="button" onClick={() => void watch()}>
        <FolderSync />{t('watch60','Следить за изменениями','Watch changes')}</Button>}
      {picked && <Button variant="outline" type="button" onClick={() => choose(null)}><Square />{t('stop60','Остановить','Stop')}</Button>}
    </div>
    {busy && <p role="status">{t('checking60','Проверяем сборку…','Checking build…')}</p>}
    {failed && <p role="alert">{t('error90','Не удалось проверить пакет. Выберите .rzx для SDK 6.0–9.0 и запустите validate.','Package check failed. Choose an SDK 6.0–9.0 .rzx and run validate.')}</p>}
    {failed && picked && <Button variant="outline" type="button" disabled={busy}
      onClick={() => {setFailed(false);setBusy(true);setRetry(n => n+1)}}>
      {t('retry70','Проверить ещё раз','Retry check')}
    </Button>}
    {review && result && <div className="space-y-3">
      <p className="break-all font-medium">{review.manifest.id} · {review.currentVersion && !same && review.currentVersion + ' → '}{review.manifest.version}</p>
      {same ? <p className="text-muted-foreground">{t('same60','Версия уже установлена. Для обновления увеличьте номер сборки.','This version is already installed. Increase the version to update.')}</p> :
        <PreflightNotes data={review.preflight} />}
      {!!review.unsupported?.length && <p role="alert">{t('unsupported60','Сначала обновите кабинет','Update the cabinet first')} · {review.unsupported.join(', ')}</p>}
      <code className="block break-all text-xs text-muted-foreground">SHA256 {review.sha256}</code>
      <details><summary className="cursor-pointer">{t('changes60','Изменения разрешений','Permission changes')} · {changes?.length}</summary>
        {changes?.map(line => <code className="mt-1 block break-all" key={line}>{line}</code>)}</details>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={() => setShow(!show)}>{show ? t('close60','Закрыть просмотр','Close preview') :
          t('show60','Предпросмотр','Preview')}</Button>
        <Button type="button" disabled={busy} onClick={() => { choose(null); inspect(result.file) }}>
          {t('review60','Перейти к проверке прав','Review permissions')}</Button>
      </div>
      {show && review.ui.business && <Suspense fallback={null}><Preview key={review.sha256} business={review.ui.business}
        candidate={{id:review.manifest.id,version:review.manifest.version,sha256:review.sha256}} /></Suspense>}
    </div>}
  </section>
}
