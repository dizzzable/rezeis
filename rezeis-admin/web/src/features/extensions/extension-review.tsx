import { useMutation } from '@tanstack/react-query'
import { ArrowRight, CircleCheck, Coins, FileSpreadsheet, Gamepad2, LayoutDashboard, Search, Smartphone, TriangleAlert, Upload } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { extensionsApi, type Detail, type Review, type Settings } from './extensions-api'
import { TestFlow, TestSearch } from './extension-test'
import { NoticeCard } from './notice-card'
import { errorLabel, useLabels, useWrite } from './use-extensions'

const permissionLabels = {
  'ui.admin.dashboard': 'dashboard',
  'ui.cabinet.profile': 'profile',
  'display.self.points': 'personalPoints',
  'fix.users.search': 'fixSearch',
  'fix.users.csv': 'fixCsv',
  'run.cabinet.flow': 'module',
  'open.quests': 'quests',
  'open.plans': 'plans',
  'open.exchange': 'exchange',
} as const

export function Messages({ pkg, settings, previous }: {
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
      <h3 className="font-semibold">{text('hotfix')} · {text(hotfix.target === 'users.csv' ? 'fixCsv' : 'fixSearch')}</h3>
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
  return (
    <section className="space-y-3 text-sm">
      <h3 className="font-semibold">{text('permissions')}</h3>
      {pkg.manifest.permissions.map(grant => {
        const Icon = grant.startsWith('open.') ? ArrowRight : grant === 'display.self.points' ? Coins
          : grant === 'fix.users.csv' ? FileSpreadsheet
          : grant === 'fix.users.search' ? Search : grant === 'run.cabinet.flow' ? Gamepad2
          : grant === 'ui.admin.dashboard' ? LayoutDashboard : Smartphone
        return (
          <div key={grant} className="flex items-center gap-3">
            <Icon aria-hidden className="size-4 text-muted-foreground" />
            <div>{text(permissionLabels[grant])}<code className="block text-xs text-muted-foreground">{grant}</code></div>
          </div>
        )
      })}
      {pkg.ui.actions && <p className="text-xs text-muted-foreground">{text('actionScope')}</p>}
      <p className="text-xs text-muted-foreground">{text(pkg.ui.hotfix ? (pkg.ui.hotfix.target === 'users.csv' ? 'csvScope' : 'fixScope') : pkg.ui.flow ? 'flowScope' : pkg.ui.pointsGoal ? 'pointsScope' : 'restricted')}</p>
    </section>
  )
}

function PackageReview({ pkg, file }: { pkg: Review; file: File }) {
  const { text, locale } = useLabels()
  return (
    <>
      <div className="space-y-1 [overflow-wrap:anywhere]">
        <h3 className="font-semibold">{pkg.manifest.name[locale]} · {pkg.currentVersion && `${pkg.currentVersion} → `}{pkg.manifest.version}</h3>
        <code className="text-xs text-muted-foreground">{pkg.manifest.id}</code>
        <p className="text-xs text-muted-foreground">{text('source')} · {file.name}</p>
      </div>
      <div className="rounded-lg border bg-muted/50 p-3 text-sm">
        <p className="flex items-center gap-2 font-medium"><TriangleAlert className="size-4 shrink-0" /><bdi>{text('unverified')}: {pkg.manifest.publisher}</bdi></p>
        <p className="mt-1">{text('caution')}</p>
      </div>
      <Permissions pkg={pkg} />
      <div className="space-y-2 border-t pt-3 text-sm">
        {pkg.ui.hotfix ? null : pkg.unsupported.length ? <p className="font-semibold">{text('unsupported')}</p>
          : <p className="flex items-center gap-2"><CircleCheck className="size-4" />{text('ready')}</p>}
        <p className="break-all font-mono text-xs text-muted-foreground">SHA-256 <span className="block">{pkg.sha256}</span></p>
      </div>
      {pkg.previousAudience && <>
        <p className="text-sm font-semibold">{text('internalBefore')}</p>
        <Messages pkg={pkg} previous={pkg.previousAudience} settings={pkg.previousAudience.settings} />
      </>}
      {pkg.ui.slots.includes('cabinet.profile') && <p className="text-sm font-semibold">{text('publishHint')}</p>}
      <Messages pkg={pkg} settings={pkg.effectiveSettings} />
      {pkg.operation === 'update' && <p className="text-sm">{text(pkg.ui.hotfix ? 'fixUpdate' : pkg.previousAudience?.enabled ? 'disableFirst' : 'updating')}</p>}
    </>
  )
}

export function PackageDialog({ file, expectedId, onCancel, onSaved }: {
  file: File; expectedId?: string; onCancel: () => void; onSaved: (id: string) => void
}) {
  const { text } = useLabels()
  const save = useWrite(onSaved)
  const inspect = useMutation({ mutationFn: extensionsApi.inspect, gcTime: 0 })
  const pkg = inspect.data
  const mismatch = pkg && expectedId && pkg.installationId !== expectedId
  const error = inspect.error ?? save.error
  const invalidFile = file.size > 18 * 1024 || !file.name.toLowerCase().endsWith('.rzx')
  return (
    <Dialog open onOpenChange={open => { if (!open && !save.isPending) onCancel() }}>
      <DialogContent className="max-h-[92dvh] w-[95vw] max-w-xl grid-cols-[minmax(0,1fr)] overflow-y-auto rounded-xl p-4 sm:p-6">
        <DialogHeader>
          <DialogTitle>{text('review')}</DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">{pkg ? text('subtitle') : file.name}</DialogDescription>
        </DialogHeader>
        {invalidFile ? <p role="alert">{text('oversized')}</p> : mismatch ? <p role="alert">{text('wrongId')}</p>
          : pkg ? <PackageReview pkg={pkg} file={file} /> : <p className="text-sm">{text('initial')}</p>}
        {error && <p role="alert" className="text-sm text-destructive">{text(errorLabel(error))}</p>}
        <DialogFooter className="gap-2">
          <Button variant="outline" disabled={save.isPending} onClick={onCancel}>{text('cancel')}</Button>
          {!invalidFile && !mismatch && (pkg && !save.isError
            ? <Button disabled={save.isPending || pkg.previousAudience?.enabled} onClick={() => save.mutate(extensionsApi.confirm(file, pkg.review))}>{text(pkg.operation)}</Button>
            : <Button disabled={inspect.isPending} onClick={() => { save.reset(); inspect.mutate(file) }}>
              <Upload />{text(inspect.isPending ? 'checking' : error ? 'retry' : 'review')}
            </Button>)}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
