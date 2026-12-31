import { Trial80 } from './trial80'
import { grantLabels } from './business-data'
import { GameOverview } from './game-overview'
import { PackagePreview, PreflightNotes } from './operations-view'
import { PackageFiles, PackageIssue } from './package-resources'
import { reviewedAssets } from './reviewed-assets'
import { useMemo } from 'react'
import { useMutation } from '@tanstack/react-query'
import { ArrowRight, Calculator, CircleCheck, Coins, FileSpreadsheet, Gamepad2, LayoutDashboard, Search, Smartphone, TriangleAlert, Upload } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { extensionsApi, type Detail, type Review, type Settings } from './extensions-api'
import { fixScope } from './extension-values'
import { TestFlow, TestSearch } from './extension-test'
import { NoticeCard } from './notice-card'
import { useLabels, useWrite } from './use-extensions'
import { EntryPreview } from './entry-preview'
import StudioView from './studio-view'
import { HomeFields } from './home-fields'
import { placementKeys } from './extension-slots'

const permissionLabels = {
  ...grantLabels,
  'run.studio': 'runStudio', 'store.self.state': 'saveStudio', 'store.admin.state': 'saveAdminStudio',
  'read.self.subscriptions': 'readSubscriptions', 'read.self.deviceLimit': 'readLimit', 'open.host': 'openHost',
  'layout.admin.home': 'adminHome', 'layout.cabinet.home': 'cabinetHome',
  'store.self.answers': 'storeAnswers',
  'ui.admin.dashboard': 'dashboard',
  'ui.cabinet.profile': 'profile',
  'display.self.points': 'personalPoints',
  'fix.users.search': 'fixSearch',
  'run.module.compute': 'compute',
  'fix.partners.search': 'partnersSearch',
  'fix.transactions.search': 'transactionSearch',
  'fix.withdrawals.search': 'withdrawalsSearch',
  'fix.users.csv': 'fixCsv',
  'run.cabinet.flow': 'module',
  'open.quests': 'quests',
  'open.plans': 'plans',
  'open.exchange': 'exchange',
} as const

export function Messages({ pkg, settings, previous, assetFiles }: {
  assetFiles?: ReadonlyMap<string, Blob>
  pkg: Detail['current']; settings: Settings; previous?: Review['previousAudience']
}) {
  const { text, translated, locale } = useLabels()
  const { hotfix, fields } = pkg.ui
  const values = previous ? undefined : settings.values
  const selected = fields?.scenario?.options.find(option => option.id === values?.scenario)
  const flow = selected?.flow ?? pkg.ui.flow
  const title = previous?.title ?? values?.title ?? pkg.manifest.name
  if (hotfix) return (
    <section className="space-y-3 rounded-lg border p-3 text-sm [overflow-wrap:anywhere]">
      <h3 className="font-semibold">{text('hotfix')} · {text(permissionLabels[`fix.${hotfix.target}`])}</h3>
      <p>{text('requiredPanel')} <b>{hotfix.panelVersion}</b> · {text('runningPanel')} <b>{pkg.panelVersion}</b></p>
      {hotfix.panelVersion !== pkg.panelVersion && <p role="alert">{text('incompatible')}</p>}
      <p lang="ru">{settings.message.ru}</p>
      <p lang="en">{settings.message.en}</p>
      {hotfix.target === 'users.csv' ? <div className="space-y-2 rounded-md bg-muted p-3">
        <p>{text(hotfix.bom ? 'withBom' : 'noBom')}</p>
        <code className="block" dir="ltr">username,email</code>
      </div> : <>
        <p className="text-xs text-muted-foreground">{text('fixRules')}</p>
        {hotfix.rules.map(rule => (
          <div key={rule.prefix} className="rounded-md bg-muted p-2">
            <code dir="ltr">{rule.prefix}Example{rule.stripTrailingSlash ? '/' : ''}</code>
            <span> → {text(rule.field)} </span><code>Example</code>
            {rule.stripTrailingSlash && <p className="text-xs">{text('optionalSlash')}</p>}
          </div>
        ))}
        <TestSearch rules={hotfix.rules} />
      </>}
    </section>
  )
  if (pkg.ui.business && !previous) return <GameOverview sdkVersion={pkg.manifest.apiVersion} game={pkg.ui.business} title={title} message={settings.message} />
  const program = pkg.ui.compute
  if (program && !previous) return (
    <section className="space-y-3 text-sm [overflow-wrap:anywhere]">
      {(['ru', 'en'] as const).map(lang => (
        <details key={lang} open={lang === locale} className="rounded-lg border p-3">
          <summary className="cursor-pointer font-medium">{text(lang)} · <bdi>{title[lang]}</bdi></summary>
          <p lang={lang} className="py-2">{settings.message[lang]}</p>
          {program.parameters.map(field => (
            <p key={field.key}><bdi>{field.label[lang]}</bdi> · {settings.parameters?.find(p => p.key === field.key && Number.isFinite(p.value))?.value ?? field.initial}</p>
          ))}
          {program.inputs.map((field, i) => <p key={i}><bdi>{field.label[lang]}</bdi> · {field.min} … {field.max}</p>)}
          <p className="my-2 border-t pt-2 font-semibold">{program.action[lang]}</p>
          {program.outputs.map((field, i) => <p key={i}><bdi>{field.label[lang]}</bdi> {field.labels?.map(v => v[lang]).join(' / ')}</p>)}
        </details>
      ))}
    </section>
  )
  if (flow) return (
    <section className="space-y-3 text-sm [overflow-wrap:anywhere]">
      <h3 className="font-medium">{text('module')} · {text('passMark')} {settings.passPercent}%</h3>
      {fields?.scenario && <p><bdi>{fields.scenario.label[locale]}</bdi> · <bdi>{(selected?.label ?? fields.scenario.base)[locale]}</bdi></p>}
      <TestFlow key={values?.scenario ?? ''} flow={flow} threshold={settings.passPercent ?? 100} />
      {(['ru', 'en'] as const).map(language => (
        <details key={language} className="rounded-lg border p-3">
          <summary className="cursor-pointer font-medium">{text(language)} · {text('steps')} {flow.length}</summary>
          <p className="pt-2 font-medium" lang={language}>{title[language]}</p>
          <p className="py-2" lang={language}>{settings.message[language]}</p>
          {flow.map((step, index) => (
            <div key={index} className="space-y-1 border-t py-2">
              <p lang={language} className="font-medium">{index + 1}. {step.text[language]}</p>
              {step.choices.map((choice, i) => <p key={i} className="text-muted-foreground">
                <bdi lang={language}>{choice.label[language]}</bdi> · +{choice.score} → {choice.next === flow.length ? text('finish') : choice.next + 1}
              </p>)}
            </div>
          ))}
        </details>
      ))}
    </section>
  )
  const auth = !previous && (settings.auth ?? pkg.ui.auth)
  const placement = !previous && (settings.placement ?? pkg.ui.placement)
  const content = previous ?? pkg.ui
  const { blocks } = content
  const page = content.page && {
    ...content.page,
    title: values?.pageTitle ?? content.page.title,
    message: values?.pageMessage ?? content.page.message,
    code: values?.pageCode ?? content.page.code,
  }
  const actions = previous ? undefined : pkg.ui.actions
  const goal = previous || !pkg.ui.pointsGoal ? undefined : { ...pkg.ui.pointsGoal, target: values?.goal ?? pkg.ui.pointsGoal.target }
  return (
    <div className="grid min-w-0 gap-3">
      {!previous && pkg.ui.studio && (['admin', 'cabinet'] as const).map(side => {
        const app = pkg.ui.studio?.[side]
        return app && <div key={side} className="space-y-2">
          <h4>{side === 'admin' ? 'Rezeis' : 'Reiwa'} · SDK {pkg.manifest.apiVersion ?? '2.0'}</h4>
          <StudioView preview assetFiles={assetFiles} app={app} side={side} locale={locale} facts={{ points: 120, subscriptions: 1, deviceLimit: 3 }} />
          <details><summary>{text('studioInput')}</summary><pre className="whitespace-pre-wrap text-xs">{JSON.stringify(app, null, 2)}</pre></details>
        </div>
      })}
      {!previous && pkg.ui.home && <HomeFields home={settings.home ?? pkg.ui.home} />}
      {!previous && pkg.ui.tab && <div className="space-y-2 text-sm [overflow-wrap:anywhere]">
        <p>{text(`${(settings.tabStyle ?? pkg.ui.tab).icon}Icon`)} · {text('placeOrder')} {(settings.tabStyle ?? pkg.ui.tab).order}</p>
        {pkg.ui.slots.includes('cabinet.tabs') && <p>{text('tabAudience')} · {settings.audience?.language === 'all' ? text('noFilter') : settings.audience?.language ?? text('noFilter')} · {text(settings.audience?.subscription === 'active' ? 'hasActive' : settings.audience?.subscription === 'inactive' ? 'noActive' : 'noFilter')} {settings.audience?.plan} {settings.audience?.users.join(', ')}</p>}
        {pkg.ui.tab.questions?.map((q,i) => <div key={i}>
          <strong>{i + 1}. {q.label.ru} / {q.label.en}</strong>
          {q.choices.map((c,j) => <p key={j}>{c.ru} / {c.en} {j === q.correct && '✓'}</p>)}
        </div>)}
      </div>}
      {placement && <p>{text(placement.position === 'before' ? 'placeBefore' : 'placeAfter')} · {text('placeOrder')} {placement.order}</p>}
      {auth && <div className="space-y-1 text-sm">
        <EntryPreview skin={pkg.ui.skin} banner={pkg.ui.skin?.bannerAsset ? assetFiles?.get(pkg.ui.skin.bannerAsset) : undefined}
          auth={auth} name={title} message={settings.message} language={locale} slot={pkg.ui.slots[0]} />
        <p>{text(auth.layout === 'providers-first' ? 'providersFirst' : 'formFirst')} · {text(auth.buttons)}</p>
        <p>{auth.order.join(' → ')}</p>
        {auth.accountButton === 'accent' && <p>{text('accentAccount')}</p>}
        {auth.registerTitle && <p>{auth.registerTitle.ru} · {auth.registerTitle.en}</p>}
        {auth.registerMessage && <p>{auth.registerMessage.ru} · {auth.registerMessage.en}</p>}
        {auth.collapse && <p>{text('collapseForm')}</p>}
        <code>{[auth.sheet, auth.width, auth.density, auth.format, auth.side, auth.visual, auth.providerShape].filter(Boolean).join(' · ')}</code>
      </div>}
      {(blocks || page || goal || actions) && (
        <p className="text-xs text-muted-foreground">{text('packageBlocks')}</p>
      )}
      {(['ru', 'en'] as const).map(language => (
        <div key={language} className="min-w-0 space-y-1">
          <p className="text-xs text-muted-foreground">{text(language)}</p>
          <NoticeCard {...settings} title={title} language={language}
            blocks={blocks} page={page} />
          {goal && <div className="rounded-lg border p-3 text-sm [overflow-wrap:anywhere]">
            <p className="font-medium">{text('target')} · {goal.target}</p>
            <dl className="mt-1 space-y-1">
              {(['below', 'reached'] as const).map(stage => (
                <div key={stage}>
                  <dt className="text-xs text-muted-foreground">{text(stage)}</dt>
                  <dd lang={language} dir="auto">{goal[stage][language]}</dd>
                </div>
              ))}
            </dl>
          </div>}
          {actions && (
            <div className="flex flex-wrap gap-2 pt-1" lang={language}>
              {actions.map(action => (
                <Button key={action} type="button" disabled variant="outline" size="sm">
                  {translated(action, language)}<ArrowRight aria-hidden />
                </Button>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  )
}

export function Permissions({ pkg }: { pkg: Detail['current'] }) {
  const { text } = useLabels()
  const { hotfix, compute, flow, pointsGoal } = pkg.ui
  const scope = hotfix ? fixScope(hotfix.target) : compute ? 'computeScope'
    : pkg.ui.studio ? 'studioScope' : pkg.ui.home ? 'homeScope' : pkg.ui.tab?.questions ? 'allowAnswers' : flow ? 'flowScope' : pointsGoal ? 'pointsScope' : 'restricted'
  return (
    <section className="space-y-3 text-sm">
      <h3 className="font-semibold">{text('permissions')}</h3>
      {pkg.packageStats && <PackageFiles stats={pkg.packageStats} />}
      {compute?.modules && <div className="rounded-lg border p-3 [overflow-wrap:anywhere]">
        <h4 className="font-medium">{text('wasmChain')} · {compute.modules.length}</h4>
        <ol className="mt-1 list-decimal space-y-1 pl-5 text-xs">
          {compute.modules.map(path => <li key={path}><code><bdi>{path}</bdi></code></li>)}
        </ol>
        {!pkg.ui.business && <p className="mt-2 text-xs text-muted-foreground">{text('wasmChainHint')}</p>}
      </div>}
      {pkg.manifest.permissions.map(grant => {
        const Icon = grant in grantLabels ? pkg.ui.business?.app ? LayoutDashboard : Gamepad2 : grant.startsWith('open.') ? ArrowRight : grant === 'display.self.points' ? Coins
          : grant === 'fix.users.csv' ? FileSpreadsheet
          : grant === 'run.module.compute' ? Calculator : grant.endsWith('.search') ? Search : grant === 'run.cabinet.flow' ? Gamepad2
          : grant.startsWith('ui.admin.') ? LayoutDashboard : Smartphone
        return (
          <div key={grant} className="flex items-center gap-3">
            <Icon aria-hidden className="size-4 text-muted-foreground" />
            <div className="min-w-0 [overflow-wrap:anywhere]">{text(grant === 'layout.admin.home' && pkg.ui.studio?.admin?.replaceActions ? 'studioReplaceAdmin' :
              grant === 'layout.cabinet.home' && pkg.ui.studio?.cabinet?.replaceActions ? 'studioReplaceCabinet' :
              grant in permissionLabels ? permissionLabels[grant as keyof typeof permissionLabels] : placementKeys[grant.slice(3) as keyof typeof placementKeys])}<code className="block text-xs text-muted-foreground">{grant}</code></div>
          </div>
        )
      })}
      {pkg.ui.actions && <p className="text-xs text-muted-foreground">{text('actionScope')}</p>}
      <p className="text-xs text-muted-foreground">{text(pkg.ui.business?.app ? 'appActivation' : pkg.ui.business ? 'bizScope' : scope)}</p>
    </section>
  )
}

function PackageReview({ pkg, file }: { pkg: Review; file: File }) {
  const { text, locale } = useLabels()
  const assetFiles = useMemo(() => reviewedAssets(file, pkg.packageStats), [file, pkg.packageStats])
  const before = pkg.beforePermissions ?? []
  const added = pkg.manifest.permissions.filter(key => !before.includes(key))
  const removed = before.filter(key => !pkg.manifest.permissions.includes(key))
  return (
    <>
      <div className="space-y-1 [overflow-wrap:anywhere]">
        <h3 className="font-semibold">{pkg.manifest.name[locale]} · {pkg.currentVersion && `${pkg.currentVersion} → `}{pkg.manifest.version}</h3>
        <code className="text-xs text-muted-foreground">{pkg.manifest.id}</code>
        <p className="text-xs text-muted-foreground">{text('source')} · <bdi>{file.name}</bdi>
          {pkg.manifest.apiVersion && <> · SDK {pkg.manifest.apiVersion}</>}</p>
      </div>
      <div className="rounded-lg border bg-muted/50 p-3 text-sm">
        <p className="flex items-center gap-2 font-medium"><TriangleAlert className="size-4 shrink-0" /><bdi>{text('unverified')}: {pkg.manifest.publisher}</bdi></p>
        <p className="mt-1">{text('caution')}</p>
      </div>
      {pkg.operation === 'update' && <div className="space-y-2 text-sm [overflow-wrap:anywhere]">
        {!!added.length && <p>{text('moreGrants')} · <code>{added.join(', ')}</code></p>}
        {!!removed.length && <p>{text('lessGrants')} · <code>{removed.join(', ')}</code></p>}
      </div>}
      <PreflightNotes data={pkg.preflight} />
      {pkg.operation==='update' && pkg.installationId && !pkg.preflight?.invalidUpdate && !pkg.preflight?.disableFirst &&
        <Trial80 key={pkg.review} id={pkg.installationId} generation={Number(pkg.review.split('.')[1])}
          version={pkg.manifest.version} sha256={pkg.sha256} file={file} />}
      <Permissions pkg={pkg} />
      <div className="space-y-2 border-t pt-3 text-sm">
        {pkg.ui.hotfix || pkg.preflight?.invalidUpdate || pkg.preflight?.disableFirst || pkg.preflight?.conflicts.length ? null : pkg.unsupported.length ? <p className="font-semibold">{text('unsupported')}</p>
          : <p className="flex items-center gap-2"><CircleCheck className="size-4" />{text('ready')}</p>}
        <p className="break-all font-mono text-xs text-muted-foreground">SHA-256 <span className="block">{pkg.sha256}</span></p>
      </div>
      {pkg.previousAudience && <>
        <p className="text-sm font-semibold">{text('internalBefore')}</p>
        <Messages pkg={pkg} previous={pkg.previousAudience} settings={pkg.previousAudience.settings} />
      </>}
      {pkg.ui.slots.some(place => place.startsWith('cabinet.')) && <p className="text-sm font-semibold">{text(pkg.ui.auth ? 'entryHint' : 'sectionPublish')}</p>}
      <PackagePreview><Messages pkg={pkg} settings={pkg.effectiveSettings} assetFiles={assetFiles} /></PackagePreview>
      {pkg.operation === 'update' && <p className="text-sm">{text(pkg.ui.hotfix || pkg.ui.skin || pkg.ui.studio || pkg.ui.tab || pkg.ui.home || pkg.ui.compute ? 'fixUpdate' : pkg.previousAudience?.enabled ? 'disableFirst' : 'updating')}</p>}
    </>
  )
}

export function PackageDialog({ file, expectedId, onCancel, onSaved, onError }: {
  onError: (error: unknown) => void
  file: File; expectedId?: string; onCancel: () => void; onSaved: (id: string) => void
}) {
  const { text } = useLabels()
  const save = useWrite(onSaved, onError)
  const inspect = useMutation({ mutationFn: extensionsApi.inspect, onError, gcTime: 0 })
  const pkg = inspect.data
  const mismatch = pkg && expectedId && pkg.installationId !== expectedId
  const error = inspect.error ?? save.error
  const invalidFile = !file.size || file.size > 50 * 1024 * 1024 || !file.name.toLowerCase().endsWith('.rzx')
  return (
    <Dialog open onOpenChange={open => { if (!open && !save.isPending) onCancel() }}>
      <DialogContent className="max-h-[92dvh] w-[95vw] max-w-xl grid-cols-[minmax(0,1fr)] overflow-y-auto rounded-xl p-4 sm:p-6">
        <DialogHeader>
          <DialogTitle>{text('review')}</DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">{pkg ? text('subtitle') : file.name}</DialogDescription>
        </DialogHeader>
        {invalidFile ? <p role="alert">{text('oversized')}</p> : mismatch ? <p role="alert">{text('wrongId')}</p>
          : pkg ? <PackageReview pkg={pkg} file={file} /> : <p className="text-sm">{text('initial')}</p>}
        {error && <PackageIssue error={error} />}
        <DialogFooter className="gap-2">
          <Button variant="outline" disabled={save.isPending} onClick={onCancel}>{text('cancel')}</Button>
          {!invalidFile && !mismatch && (pkg && !save.isError
            ? <Button disabled={save.isPending || pkg.previousAudience?.enabled || pkg.preflight?.invalidUpdate || pkg.preflight?.disableFirst} onClick={() => save.mutate(extensionsApi.confirm(file, pkg.review))}>{text(pkg.operation)}</Button>
            : <Button disabled={inspect.isPending} onClick={() => { save.reset(); inspect.mutate(file) }}>
              <Upload />{text(inspect.isPending ? 'checking' : error ? 'retry' : 'review')}
            </Button>)}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
