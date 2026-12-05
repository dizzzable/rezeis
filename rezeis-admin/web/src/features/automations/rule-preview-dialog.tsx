import { useState, type RefObject } from 'react'
import { useMutation } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { CheckCircle2, Loader2, XCircle } from 'lucide-react'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'

import { translateAutomationError, translateAutomationSentence } from './automation-errors'
import { previewRule, type AutomationRule, type AutomationRulePreview } from './automations-api'
import { parseParamsField } from './json-field'
import { actionLabel } from './rule-action-labels'

/**
 * «Проверить на примере» — a DRY RUN of a saved rule.
 *
 * ── Что это решает ─────────────────────────────────────────────────────────
 *
 * Правило с условиями нельзя было проверить до включения. «Запустить сейчас» —
 * настоящий запуск: вебхук уходит, клиент блокируется, подсказка ставится в
 * очередь. Единственным способом узнать, совпали ли условия, было дать действиям
 * произойти и потом прочитать журнал — то есть проверять правило на живых людях.
 *
 * Здесь оператор вводит данные события, панель считает на них условия той же
 * функцией, что и движок (`evaluateCondition`), перечисляет действия и для
 * «Показать подсказку по расписанию» считает аудиторию, никого не подсказывая.
 * Ничего не выполняется и ничего не записывается.
 *
 * ── Почему результат, а не тост ────────────────────────────────────────────
 *
 * Ответ длиннее одной строки: условие (совпало / не совпало / не читается) плюс
 * список действий плюс аудитория. Тост показал бы треть, и оператор не увидел бы,
 * какое именно действие не выполнилось бы.
 */
export function RulePreviewDialog({
  open,
  onOpenChange,
  rule,
  returnFocusTo,
}: {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly rule: AutomationRule
  /** Куда вернуть фокус: у окна нет Radix-триггера, кнопка открывает его извне. */
  readonly returnFocusTo?: RefObject<HTMLButtonElement | null>
}) {
  const { t } = useTranslation()
  const [payloadText, setPayloadText] = useState('{}')
  const parsed = parseParamsField(payloadText)
  const preview = useMutation({
    mutationFn: (triggerData: Record<string, unknown>) => previewRule(rule.id, triggerData),
  })

  const run = (): void => {
    if (!parsed.ok) return
    preview.mutate(parsed.value)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-2xl"
        onCloseAutoFocus={(event) => {
          const opener = returnFocusTo?.current
          if (opener === null || opener === undefined) return
          event.preventDefault()
          opener.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>{t('automationsPage.preview.title', { name: rule.name })}</DialogTitle>
          <DialogDescription>{t('automationsPage.preview.what')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-1.5">
          <Label htmlFor="automation-preview-payload">
            {t('automationsPage.preview.payloadLabel')}
          </Label>
          <Textarea
            id="automation-preview-payload"
            value={payloadText}
            onChange={(event) => setPayloadText(event.target.value)}
            rows={7}
            className="font-mono text-xs"
            aria-invalid={parsed.ok ? undefined : true}
            aria-describedby={
              parsed.ok ? 'automation-preview-payload-hint' : 'automation-preview-payload-error'
            }
          />
          {parsed.ok ? (
            <p id="automation-preview-payload-hint" className="text-xs text-muted-foreground">
              {t('automationsPage.preview.payloadHint')}
            </p>
          ) : (
            <p id="automation-preview-payload-error" className="text-xs text-destructive">
              {t('automationsPage.preview.payloadInvalid', {
                message:
                  parsed.problem === 'notObject'
                    ? t('automationsPage.config.invalidJsonObject')
                    : t('automationsPage.config.invalidJson'),
              })}
            </p>
          )}
        </div>

        {preview.isError && (
          <Alert variant="destructive">
            <AlertTitle>{t('automationsPage.errors.title')}</AlertTitle>
            <AlertDescription>
              {t('automationsPage.preview.failed', {
                message: translateAutomationError(t, preview.error),
              })}
            </AlertDescription>
          </Alert>
        )}

        {preview.data !== undefined && <PreviewResult result={preview.data} />}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('automationsPage.preview.close')}
          </Button>
          <Button onClick={run} disabled={!parsed.ok || preview.isPending}>
            {preview.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {preview.isPending ? t('automationsPage.preview.checking') : t('automationsPage.preview.run')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function PreviewResult({ result }: { readonly result: AutomationRulePreview }) {
  const { t } = useTranslation()
  const conditionLine = () => {
    if (result.conditions.problem !== null) {
      return (
        <p className="text-xs text-destructive">
          {t('automationsPage.preview.conditionsBroken', {
            problem: translateAutomationSentence(t, result.conditions.problem),
          })}
        </p>
      )
    }
    if (!result.conditions.configured) {
      return <p className="text-xs text-muted-foreground">{t('automationsPage.preview.conditionsNone')}</p>
    }
    return (
      <p className={result.conditions.matched ? 'text-xs text-emerald-600' : 'text-xs text-amber-600'}>
        {result.conditions.matched
          ? t('automationsPage.preview.conditionsMatched')
          : t('automationsPage.preview.conditionsMissed')}
      </p>
    )
  }

  return (
    <div className="space-y-3 rounded-md border p-3">
      <p className="text-sm font-semibold">{t('automationsPage.preview.resultTitle')}</p>

      <div className="space-y-1">
        <p className="text-xs font-medium">{t('automationsPage.preview.conditionsTitle')}</p>
        {conditionLine()}
      </div>

      <div className="space-y-1">
        <p className="text-xs font-medium">{t('automationsPage.preview.actionsTitle')}</p>
        <ul className="space-y-0.5 text-xs">
          {result.actions.map((action) => (
            <li key={action.index} className="flex items-center gap-1.5">
              {action.wouldRun ? (
                <CheckCircle2 className="h-3 w-3 text-emerald-600" />
              ) : (
                <XCircle className="h-3 w-3 text-muted-foreground" />
              )}
              <span>{actionLabel(t, action.type)}</span>
              <span className="text-muted-foreground">
                —{' '}
                {action.wouldRun
                  ? t('automationsPage.preview.actionWouldRun')
                  : t('automationsPage.preview.actionWouldNot')}
              </span>
            </li>
          ))}
        </ul>
      </div>

      {result.audiences.length > 0 && (
        <div className="space-y-1">
          <p className="text-xs font-medium">{t('automationsPage.preview.audiencesTitle')}</p>
          <ul className="space-y-0.5 text-xs text-muted-foreground">
            {result.audiences.map((audience) => (
              <li key={audience.index}>
                {audienceLine(t, audience)}
                {audience.kind === 'resolved' && audience.truncated && ` ${t('automationsPage.preview.audienceTruncated')}`}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

function audienceLine(
  t: TFunction,
  audience: AutomationRulePreview['audiences'][number],
): string {
  const name = audience.audience ?? ''
  switch (audience.kind) {
    case 'resolved':
      return String(
        t('automationsPage.preview.audienceMatched', {
          audience: name,
          count: audience.matched ?? 0,
          hintKey: audience.hintKey ?? '',
        }),
      )
    case 'refused':
      return String(
        t('automationsPage.preview.audienceRefused', { audience: name, limit: audience.limit ?? 0 }),
      )
    case 'unavailable':
      return String(t('automationsPage.preview.audienceUnavailable'))
    case 'blind':
      return String(t('automationsPage.preview.audienceBlind', { audience: name }))
  }
}
