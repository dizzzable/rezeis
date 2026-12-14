import { useState } from 'react'
import { ArrowLeft, History, Power, SlidersHorizontal, Trash2, Upload } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { extensionsApi, type Action, type Detail } from './extensions-api'
import { Messages, Permissions } from './extension-review'
import { errorLabel, useLabels, useWrite } from './use-extensions'

export function ExtensionSettings({ row, back, upload, reload }: {
  row: Detail; back: () => void; upload: () => void; reload: () => void
}) {
  const { text, locale } = useLabels()
  const [draft, setDraft] = useState(row.effectiveSettings)
  const [pointsConsent, setPointsConsent] = useState(false)
  const [action, setAction] = useState<Action>()
  const save = useWrite(() => { if (action === 'uninstall') back() })
  const { current: pkg, enabled, removed, effectiveSettings } = row
  const publicNotice = enabled && pkg.ui.slots.includes('cabinet.profile')
  const dirty = draft.tone !== effectiveSettings.tone || draft.message.ru !== effectiveSettings.message.ru ||
    draft.message.en !== effectiveSettings.message.en
  const valid = Object.values(draft.message).every(s => s.trim() && Array.from(s).length <= 400)
  const busy = save.isPending
  const failure = save.error && (
    <div role="alert" className="space-y-2 text-sm text-destructive">
      <p>{text(errorLabel(save.error))}</p>
      <Button variant="outline" onClick={() => { save.reset(); setAction(undefined); reload() }}>{text('reload')}</Button>
    </div>
  )
  function confirm(selected: Action) {
    save.mutate(extensionsApi.command(row, selected === 'activate'
      ? { action: selected, grants: pkg.manifest.permissions, sha256: pkg.sha256 }
      : { action: selected }))
  }

  return (
    <div className="space-y-5">
      <Button variant="ghost" className="px-0" disabled={busy} onClick={back}><ArrowLeft />{text('back')}</Button>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <h2 className="text-xl font-semibold"><bdi>{pkg.manifest.name[locale]}</bdi></h2>
          <code className="text-xs text-muted-foreground">{row.extensionId} / {row.currentVersion}</code>
        </div>
        <span className="rounded-md border bg-muted/50 px-3 py-1 text-sm">
          {text(removed ? 'removed' : pkg.unsupported.length ? 'waiting' : enabled ? 'enabled' : 'disabled')}
        </span>
      </header>
      {removed ? (
        <div className="space-y-4 rounded-xl border bg-card p-5">
          <p>{text('restoreHint')}</p>
          <Button onClick={upload}><Upload />{text('choose')}</Button>
        </div>
      ) : (
        <Tabs defaultValue="settings">
          <TabsList className="flex-wrap">
            <TabsTrigger value="settings" className="gap-2"><SlidersHorizontal className="size-4" />{text('settings')}</TabsTrigger>
            <TabsTrigger value="versions" className="gap-2"><History className="size-4" />{text('versions')}</TabsTrigger>
          </TabsList>
          <TabsContent value="settings" className="mt-5 space-y-4">
            <div className="grid min-w-0 gap-4 xl:grid-cols-[1.25fr_1fr]">
              <fieldset disabled={enabled || busy} className="min-w-0 space-y-4 rounded-xl border bg-card p-4 sm:p-5">
                <fieldset className="space-y-2">
                  <legend className="text-sm font-medium">{text('tone')}</legend>
                  <div className="flex flex-wrap gap-2">
                    {(['info', 'success', 'warning'] as const).map(tone => (
                      <Button key={tone} size="sm" variant={draft.tone === tone ? 'default' : 'outline'}
                        aria-pressed={draft.tone === tone} onClick={() => setDraft({ ...draft, tone })}>{text(tone)}</Button>
                    ))}
                  </div>
                </fieldset>
                {(['ru', 'en'] as const).map(lang => (
                  <div key={lang} className="space-y-2">
                    <div className="flex justify-between text-sm">
                      <label htmlFor={`message-${lang}`}>{text(lang)}</label>
                      <span className="text-muted-foreground">{Array.from(draft.message[lang]).length}/400</span>
                    </div>
                    <Textarea id={`message-${lang}`} lang={lang} value={draft.message[lang]}
                      aria-invalid={!draft.message[lang].trim() || Array.from(draft.message[lang]).length > 400}
                      onChange={e => setDraft({ ...draft, message: { ...draft.message, [lang]: e.target.value } })} />
                  </div>
                ))}
                <Permissions pkg={pkg} />
              </fieldset>
              <aside className="min-w-0 space-y-4 rounded-xl border bg-card p-4 sm:p-5">
                <h3 className="font-semibold">{text('preview')}</h3>
                <Messages pkg={pkg} settings={draft} />
                <p className="break-all font-mono text-xs text-muted-foreground">SHA-256 · {pkg.sha256}</p>
              </aside>
            </div>
            {pkg.unsupported.length > 0 && <p className="rounded-lg border p-3 text-sm">{text('unsupported')}</p>}
            <div className="flex flex-wrap items-center justify-end gap-3">
              <p className="mr-auto max-w-md text-sm text-muted-foreground">{text(enabled ? 'editHint' : 'saveHint')}</p>
              {!enabled && <Button variant="outline" disabled={busy || !dirty || !valid}
                onClick={() => save.mutate(extensionsApi.command(row, { action: 'configure', settings: draft }))}>{text('draft')}</Button>}
              <Button disabled={busy || (!enabled && (dirty || !valid || !!pkg.unsupported.length))}
                onClick={() => { setPointsConsent(false); setAction(enabled ? 'disable' : 'activate') }}><Power />{text(enabled ? 'disable' : 'activate')}</Button>
            </div>
          </TabsContent>
          <TabsContent value="versions" className="mt-5 space-y-5 rounded-xl border bg-card p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span>{text('version')} <code>{row.currentVersion}</code></span>
              <Button disabled={busy || dirty} onClick={upload}><Upload />{text('replace')}</Button>
            </div>
            {row.previousVersion && <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
              <code>{row.previousVersion}</code>
              {publicNotice ? <p className="text-sm">{text('rollbackDisabled')}</p>
                : <Button variant="outline" disabled={busy || dirty} onClick={() => setAction('rollback')}>{text('rollback')}</Button>}
            </div>}
            {dirty && <p className="text-sm">{text('saveHint')}</p>}
            <Button variant="destructive" disabled={busy || dirty} onClick={() => setAction('uninstall')}><Trash2 />{text('uninstall')}</Button>
          </TabsContent>
        </Tabs>
      )}
      {!action && failure}
      {action && <Dialog open onOpenChange={open => { if (!open && !busy) { setAction(undefined); save.reset() } }}>
        <DialogContent className="max-h-[92dvh] w-[95vw] grid-cols-[minmax(0,1fr)] overflow-y-auto rounded-xl">
          <DialogHeader>
            <DialogTitle>{text(action)} · {action === 'rollback' ? row.previousVersion : row.currentVersion}</DialogTitle>
            <DialogDescription>{text(action === 'activate' && pkg.ui.slots.includes('cabinet.profile') ? 'publishHint' : `${action}Hint`)}</DialogDescription>
          </DialogHeader>
          {action === 'activate' && <><Permissions pkg={pkg} /><Messages pkg={pkg} settings={effectiveSettings} /></>}
          {action === 'activate' && pkg.ui.pointsGoal && (
            <label className="flex items-start gap-2 rounded-lg border p-3 text-sm">
              <input type="checkbox" className="mt-1" checked={pointsConsent} disabled={busy}
                onChange={event => setPointsConsent(event.target.checked)} />
              {text('allowPoints')}
            </label>
          )}
          {failure}
          <DialogFooter className="gap-2">
            <Button variant="outline" disabled={busy} onClick={() => { setAction(undefined); save.reset() }}>{text('cancel')}</Button>
            <Button variant={action === 'uninstall' ? 'destructive' : 'default'} disabled={busy || save.isError || (action === 'activate' &&
              (!!pkg.unsupported.length || (!!pkg.ui.pointsGoal && !pointsConsent)))}
              onClick={() => confirm(action)}>{text(action)}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>}
    </div>
  )
}
