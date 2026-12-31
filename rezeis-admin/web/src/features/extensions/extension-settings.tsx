import { useState } from 'react'
import { PlatformSettings } from './platform50-settings'
import { GamePanels } from './game-panels'
import { PolicySummary } from './game-economy'
import { useBusiness } from './use-business'
import { ArchiveTools } from './operations-view'
import { PlacementCheck } from './placement-check'
import { ArrowLeft, BookOpenCheck, Gamepad2, ShieldCheck, History, Power, SlidersHorizontal, Trash2, Upload } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { extensionsApi, type Action, type Detail, type Settings } from './extensions-api'
import { fixScope, validValues } from './extension-values'
import { ComputeCard } from './compute-card'
import { HomeFields } from './home-fields'
import { TabFields, TabReport } from './extension-tabs'
import { LayoutFields } from './layout-fields'
import { PackageFields } from './package-fields'
import { Messages, Permissions } from './extension-review'
import { errorLabel, useLabels, useWrite } from './use-extensions'

export function ExtensionSettings({ row: latest, stale, back, upload, reload, onError }: {
  onError: (error: unknown) => void
  row: Detail; stale: boolean; back: () => void; upload: () => void; reload: () => void
}) {
  const { text, locale } = useLabels()
  // A polling response may carry a different manifest. Keep a draft bound
  // to the exact generation the operator saw until they explicitly discard it.
  const [editing, setEditing] = useState<{ base: Detail; draft: Settings }>()
  const row = editing?.base ?? latest
  const draft = editing?.draft ?? row.effectiveSettings
  const setDraft = (next: Settings) => setEditing({ base: row, draft: next })
  const conflict = row.generation !== latest.generation
  const [consent, setConsent] = useState(false)
  const [confirmation, setConfirmation] = useState<{ action: Action; generation: number }>()
  const action = confirmation?.generation === row.generation ? confirmation.action : undefined
  function setAction(next?: Action) {
    setConfirmation(next ? { action: next, generation: row.generation } : undefined)
  }
  const save = useWrite(() => {
    setEditing(undefined)
    setAction()
    if (action === 'uninstall') back()
  }, onError)
  const { current: pkg, enabled, removed, effectiveSettings } = row
  const fix = pkg.ui.hotfix
  const game = pkg.ui.business
  const economy = useBusiness(row, onError)
  const needsPlatform = !!game?.platform && !economy.data?.platformReady
  const canActivate = !game || (economy.approved && !needsPlatform)
  const csv = fix?.target === 'users.csv'
  const program = pkg.ui.compute
  const activationScope = fix ? fixScope(fix.target) : program ? 'computeScope'
    : pkg.ui.auth ? 'entryHint' : pkg.ui.slots.includes('cabinet.profile') ? 'publishHint'
      : pkg.ui.slots.some(place => place.startsWith('cabinet.')) ? 'sectionPublish' : 'sectionAdmin'
  const consentLabel = game?.app ? 'appConsent' : fix ? (csv ? 'allowCsv' : fix.target === 'users.search' ? 'allowFix' : fix.target === 'transactions.search' ? 'transactionScope' : 'allowList')
    : pkg.ui.home ? 'homeScope' : pkg.ui.tab?.questions ? 'allowAnswers' : pkg.ui.auth ? 'entryConsent' : program ? 'allowCompute' : pkg.ui.pointsGoal ? 'allowPoints' : undefined
  const validParameters = draft.parameters?.every(({ key, value }) =>
    program?.parameters.some(field => key === field.key && Number.isInteger(value) && value >= field.min && value <= field.max)) ?? true
  const incompatible = !!fix && fix.panelVersion !== pkg.panelVersion
  const publicNotice = enabled && (!!fix || !!program || pkg.ui.slots.some(place => place.startsWith('cabinet.')))
  const dirty = JSON.stringify(draft.home) !== JSON.stringify(effectiveSettings.home) ||
    JSON.stringify(draft.tabStyle) !== JSON.stringify(effectiveSettings.tabStyle) ||
    JSON.stringify(draft.audience) !== JSON.stringify(effectiveSettings.audience) ||
    JSON.stringify(draft.auth) !== JSON.stringify(effectiveSettings.auth) ||
    JSON.stringify(draft.placement) !== JSON.stringify(effectiveSettings.placement) ||
    JSON.stringify(draft.parameters) !== JSON.stringify(effectiveSettings.parameters) ||
    JSON.stringify(draft.values) !== JSON.stringify(effectiveSettings.values) ||
    draft.passPercent !== effectiveSettings.passPercent || draft.tone !== effectiveSettings.tone || draft.message.ru !== effectiveSettings.message.ru ||
    draft.message.en !== effectiveSettings.message.en
  const valid = (!draft.audience || (draft.audience.users.length <= 50 &&
    draft.audience.users.every(id => /^[A-Za-z0-9_-]{1,96}$/.test(id)) &&
    (!draft.audience.plan || (draft.audience.subscription !== 'inactive' && /^[A-Za-z0-9_-]{1,96}$/.test(draft.audience.plan))))) &&
    (!draft.auth?.registerTitle || Object.values(draft.auth.registerTitle).every(s => s.trim())) &&
    (!draft.auth?.registerMessage || Object.values(draft.auth.registerMessage).every(s => s.trim())) &&
    validParameters && validValues(draft.values) && (!pkg.ui.flow || (!!draft.passPercent && draft.passPercent >= 1 && draft.passPercent <= 100 && Number.isInteger(draft.passPercent))) &&
    Object.values(draft.message).every(s => s.trim() && Array.from(s).length <= 400)
  const busy = save.isPending || stale || conflict
  const saving = !!game && economy.write.isPending
  const pendingPolicy = !!game && economy.edited
  const failure = save.error && (
    <div role="alert" className="space-y-2 text-sm text-destructive">
      <p>{text(errorLabel(save.error))}</p>
      <Button variant="outline" onClick={() => { save.reset(); setAction(undefined); reload() }}>{text('reload')}</Button>
    </div>
  )
  function confirm(selected: Action) {
    if (busy || saving || (selected === 'activate' && !canActivate)) return
    save.mutate(extensionsApi.command(row, selected === 'activate'
      ? { action: selected, grants: pkg.manifest.permissions, sha256: pkg.sha256 }
      : { action: selected }))
  }

  return (
    <div className="space-y-5">
      <Button variant="ghost" className="px-0" disabled={save.isPending || saving} onClick={back}><ArrowLeft />{text('back')}</Button>
      {conflict && (
        <div role="alert" className="space-y-2 rounded-xl border p-4 text-sm">
          <p>{text('conflict')}</p>
          <Button variant="outline" disabled={stale || save.isPending}
            onClick={() => { setEditing(undefined); setAction(); save.reset() }}>
            {text('discardAndReload')}
          </Button>
        </div>
      )}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <h2 className="text-xl font-semibold"><bdi>{pkg.manifest.name[locale]}</bdi></h2>
          <code className="text-xs text-muted-foreground">{row.extensionId} / {row.currentVersion}</code>
        </div>
        <span role="status" className="rounded-md border bg-muted/50 px-3 py-1 text-sm">
          {text(removed ? 'removed' : enabled ? 'enabled' : row.autoDisabled ? 'wasmStopped' : 'disabled')}
          {!removed && (incompatible || !!pkg.unsupported.length) &&
            <span className="ml-2 border-l pl-2">{text(incompatible ? 'incompatible' : 'waiting')}</span>}
        </span>
      </header>
      {!removed && !enabled && row.autoDisabled && (
        <p role="alert" className="rounded-xl border bg-muted/50 p-4 text-sm">{text('wasmResume')}</p>
      )}
      {removed ? (
        <div className="space-y-4 rounded-xl border bg-card p-5">
          <p>{text('restoreHint')}</p>
          <Button disabled={busy} onClick={upload}><Upload />{text('choose')}</Button>
        </div>
      ) : (
        <Tabs defaultValue="settings" className="space-y-4">
          <TabsList className="max-w-full flex-wrap">
            <TabsTrigger value="settings" className="gap-2"><SlidersHorizontal className="size-4" />{text('settings')}</TabsTrigger>
            {game && <>
              <TabsTrigger value="economy" className="gap-2 whitespace-normal"><ShieldCheck className="size-4 shrink-0" />{text(game.app ? 'appAccess' : 'bizEconomy')}</TabsTrigger>
              {!game.app && <TabsTrigger value="play" className="gap-2"><Gamepad2 className="size-4" />{text('bizPlayground')}</TabsTrigger>}
              {game.platform && <TabsTrigger value="platform">{locale === 'ru' ? 'Данные и API' : 'Data & API'}</TabsTrigger>}
              {!game.app && <TabsTrigger value="journal" className="gap-2"><BookOpenCheck className="size-4" />{text('bizJournal')}</TabsTrigger>}
            </>}
            <TabsTrigger value="versions" className="gap-2"><History className="size-4" />{text('versions')}</TabsTrigger>
          </TabsList>
          {game?.platform && <TabsContent value="platform">
            <PlatformSettings sdkVersion={pkg.manifest.apiVersion} key={row.id + row.generation} sdk70={game.sdk70} simple={game.app} app={game.platform} places={game.runtime?.placements} id={row.id} enabled={enabled}
              generation={row.generation} approved={economy.approved} locked={busy || saving || pendingPolicy || dirty} />
          </TabsContent>}
          {game && <GamePanels sdkVersion={pkg.manifest.apiVersion} id={row.id} enabled={enabled} game={game} economy={economy} busy={busy} dirty={dirty}
            onError={onError} reload={reload} />}
          <TabsContent value="settings" className="mt-5 space-y-4">
            {game && !enabled && economy.data && !economy.data.paused && <p className="rounded-lg bg-muted p-3 text-sm">
              {needsPlatform && economy.approved ? (locale === 'ru'
                ? 'Подтвердите методы и лимиты во вкладке «Данные и API».'
                : 'Confirm methods and limits on the Data & API tab.')
                : text(pendingPolicy ? game.app ? 'appUnsaved' : 'bizUnsaved' : game.app ? economy.data.policy ? 'appReady' : 'appHint' : economy.data.policy ? 'bizReady' : 'bizHint')}
            </p>}
            {!fix && <PlacementCheck key={row.generation} row={row} busy={busy} onError={onError} reload={reload} />}
            {pkg.ui.tab?.questions && <TabReport row={row} />}
            <div className="grid min-w-0 gap-4 xl:grid-cols-[1.25fr_1fr]">
              {fix ? <Permissions pkg={pkg} /> : <fieldset disabled={enabled || busy} className="min-w-0 space-y-4 rounded-xl border bg-card p-4 sm:p-5">
                {pkg.ui.home && <HomeFields home={draft.home ?? pkg.ui.home} update={home => setDraft({ ...draft, home })} />}
                {(draft.auth || draft.placement || draft.home || draft.tabStyle) && <Button type="button" variant="outline"
                  onClick={() => setDraft({ ...draft, auth: undefined, placement: undefined, home: undefined, tabStyle: undefined })}>
                  {text('resetLayout')}
                </Button>}
                <TabFields ui={pkg.ui} draft={draft} change={setDraft} />
                <LayoutFields ui={pkg.ui} draft={draft} change={setDraft} />
                <PackageFields pkg={pkg} draft={draft} change={setDraft} />
                {program?.parameters.map(({ key, label, min, max, initial }) => {
                  const value = draft.parameters?.find(p => p.key === key)?.value ?? initial
                  return (
                    <label className="grid gap-1 text-sm" key={key}>
                      <bdi>{label[locale]}</bdi>
                      <span className="text-xs text-muted-foreground">{min} … {max}</span>
                      <input type="number" step={1} min={min} max={max} className="min-w-0 rounded-md border bg-background p-2"
                        aria-invalid={!Number.isInteger(value) || value < min || value > max}
                        value={Number.isFinite(value) ? value : ''} onChange={event => {
                          const rest = draft.parameters?.filter(p => p.key !== key) ?? []
                          setDraft({ ...draft, parameters: [...rest, { key, value: event.target.valueAsNumber }] })
                        }} />
                    </label>
                  )
                })}
                {!validParameters && <p role="alert">{text('integerRange')}</p>}
                {draft.parameters && <Button variant="outline" type="button"
                  onClick={() => setDraft({ ...draft, parameters: undefined })}>{text('resetParameters')}</Button>}
                {pkg.ui.flow && <label className="grid gap-2 text-sm">
                  {text('passPercent')}
                  <input type="number" min={1} max={100} step={1} className="rounded-md border bg-background p-2"
                    value={draft.passPercent || ''} onChange={event => setDraft({ ...draft, passPercent: Number(event.target.value) })} />
                </label>}
                {!pkg.ui.auth && <fieldset className="space-y-2">
                  <legend className="text-sm font-medium">{text('tone')}</legend>
                  <div className="flex flex-wrap gap-2">
                    {(['info', 'success', 'warning'] as const).map(tone => (
                      <Button key={tone} size="sm" variant={draft.tone === tone ? 'default' : 'outline'}
                        aria-pressed={draft.tone === tone} onClick={() => setDraft({ ...draft, tone })}>{text(tone)}</Button>
                    ))}
                  </div>
                </fieldset>}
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
              </fieldset>}
              <aside className="min-w-0 space-y-4 rounded-xl border bg-card p-4 sm:p-5">
                <h3 className="font-semibold">{text('preview')}</h3>
                <Messages pkg={pkg} settings={draft} />
                {program && !game && !enabled && (dirty || busy
                  ? <p>{text('computeSave')}</p>
                  : <ComputeCard key={row.generation} preview id={row.id} component="compute" revision={row.generation}
                      title={pkg.manifest.name} compute={program} {...effectiveSettings} />)}
                <p className="break-all font-mono text-xs text-muted-foreground">SHA-256 · {pkg.sha256}</p>
              </aside>
            </div>
            {pkg.unsupported.length > 0 && <p className="rounded-lg border p-3 text-sm">{text(game ? 'bizWait' : 'unsupported')}</p>}
            <div className="flex flex-wrap items-center justify-end gap-3">
              <p className="mr-auto max-w-md text-sm text-muted-foreground">{text(fix ? 'fixUpdate' : enabled ? 'editHint' : 'saveHint')}</p>
              {!fix && !enabled && <Button variant="outline" disabled={busy || !dirty || !valid}
                onClick={() => save.mutate(extensionsApi.command(row, { action: 'configure', settings: draft }))}>{text('draft')}</Button>}
              {game && dirty && <Button variant="outline" type="button" disabled={saving || busy}
                onClick={() => setEditing(undefined)}>{text('bizClear')}</Button>}
              <Button disabled={busy || saving || (!enabled && (!canActivate || dirty || !valid || incompatible || !!pkg.unsupported.length))}
                onClick={() => { setConsent(false); setAction(enabled ? 'disable' : 'activate') }}><Power />{text(enabled ? 'disable' : 'activate')}</Button>
            </div>
          </TabsContent>
          <TabsContent value="versions" className="mt-5 space-y-5 rounded-xl border bg-card p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span>{text('version')} <code>{row.currentVersion}</code></span>
              <Button disabled={busy || saving || pendingPolicy || dirty} onClick={upload}><Upload />{text('replace')}</Button>
            </div>
            <ArchiveTools key={row.generation} row={row} locked={busy || saving || pendingPolicy || dirty} onError={onError} />
            {row.previousVersion && <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
              <code>{row.previousVersion}</code>
              {publicNotice ? <p className="text-sm">{text(fix || program ? 'fixUpdate' : 'rollbackDisabled')}</p>
                : <Button variant="outline" disabled={busy || saving || pendingPolicy || dirty} onClick={() => setAction('rollback')}>{text('rollback')}</Button>}
            </div>}
            {dirty && <p className="text-sm">{text('saveHint')}</p>}
            <Button variant="destructive" disabled={busy || saving || pendingPolicy || dirty} onClick={() => setAction('uninstall')}><Trash2 />{text('uninstall')}</Button>
          </TabsContent>
        </Tabs>
      )}
      {!action && failure}
      {action && !stale && !conflict && <Dialog open onOpenChange={open => { if (!open && !busy) { setAction(undefined); save.reset() } }}>
        <DialogContent className="max-h-[92dvh] w-[95vw] grid-cols-[minmax(0,1fr)] overflow-y-auto rounded-xl">
          <DialogHeader>
            <DialogTitle>{text(action)} · {action === 'rollback' ? row.previousVersion : row.currentVersion}</DialogTitle>
            <DialogDescription>{text(action === 'activate' ? game?.app ? 'appActivation' : game ? 'bizActivation' : activationScope : `${action}Hint`)}</DialogDescription>
          </DialogHeader>
          {enabled && game?.platform?.fullstack?.forms && (action === 'disable' || action === 'uninstall') &&
            <p role="alert" className="rounded-lg border p-3 text-sm">{locale === 'ru'
              ? 'Все заявки на рассмотрении будут отозваны, а их содержимое удалено. Сначала проверьте очередь в разделе «Данные и API».'
              : 'All pending requests will be withdrawn and their contents erased. Review the queue in Data & API first.'}</p>}
          {action === 'activate' && <><Permissions pkg={pkg} /><Messages pkg={pkg} settings={effectiveSettings} /></>}
          {action === 'activate' && game && economy.data?.policy && (
            <PolicySummary sdkVersion={pkg.manifest.apiVersion} policy={economy.data.policy} game={game} plans={economy.data.plans} />
          )}
          {action === 'activate' && consentLabel && (
            <label className="flex items-start gap-2 rounded-lg border p-3 text-sm">
              <input type="checkbox" className="mt-1" checked={consent} disabled={busy}
                onChange={event => setConsent(event.target.checked)} />
              {text(game?.app ? 'appConsent' : game ? 'bizConsent' : consentLabel)}
            </label>
          )}
          {failure}
          <DialogFooter className="gap-2">
            <Button variant="outline" disabled={busy} onClick={() => { setAction(undefined); save.reset() }}>{text('cancel')}</Button>
            <Button variant={action === 'uninstall' ? 'destructive' : 'default'} disabled={busy || save.isError || (action === 'activate' &&
              (!canActivate || incompatible || !!pkg.unsupported.length || (!!consentLabel && !consent)))}
              onClick={() => confirm(action)}>{text(action)}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>}
    </div>
  )
}
