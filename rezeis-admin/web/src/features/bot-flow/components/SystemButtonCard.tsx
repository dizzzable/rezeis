/**
 * SystemButtonCard — one button the bot adds by itself, as the inspectors of
 * «Карта бота» list it: its default caption, WHEN the bot shows it, its
 * premium icon and the caption the operator can rewrite.
 *
 * The condition is not decoration. reiwa builds most of these buttons behind
 * an `if` — an https cabinet, a bot username, a support @username, partner
 * status — and a card without it reads as a button every customer gets.
 *
 * `iconKey` is given only where reiwa reads an icon slot for the button
 * (`renderSystemButton(…, '<iconKey>', …)` → `bot.sysbtn_icon.<iconKey>`): a
 * picker on a button the bot renders without one would save an icon nobody
 * ever sees. `textKey` is the bot text the caption comes from.
 */
import { Lock } from 'lucide-react'

import { SystemButtonIconPicker } from './SystemButtonIconPicker'
import { TextKeyEditor } from './SystemScreenTexts'
import { SystemButtonStylePicker } from './SystemButtonStylePicker'
import { SystemButtonSwitch } from './SystemButtonSwitch'

interface SystemButtonCardProps {
  readonly label: string
  readonly condition: string | null
  readonly iconKey?: string
  readonly textKey?: string
  /** The `bot.feature.*` row reiwa reads, when the button can be turned off. */
  readonly featureKey?: string
  /** What turning it off hides, in the operator's words. */
  readonly disableHint?: string
  /** What an absent `bot.feature.*` row means for this button. */
  readonly enabledByDefault?: boolean
  /**
   * The system-button id its colour is stored under (`bot.sysbtn_style.<key>`).
   * Given only where reiwa reads one — a picker on a button with no reader is a
   * control that saves nothing.
   */
  readonly styleKey?: string
  /** The colour the bot draws when the operator picks nothing. */
  readonly styleDefaultHint?: string
}

export function SystemButtonCard({
  label,
  condition,
  iconKey,
  textKey,
  featureKey,
  disableHint,
  enabledByDefault,
  styleKey,
  styleDefaultHint,
}: SystemButtonCardProps) {
  return (
    <div role="group" aria-label={label} className="space-y-2 rounded-md border bg-muted/20 p-3">
      <div className="flex items-center gap-2">
        <Lock className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />
        <span className="truncate text-[11px] font-medium">{label}</span>
      </div>
      {condition !== null ? (
        <p data-condition className="text-[10px] leading-snug text-amber-700 dark:text-amber-400">
          {condition}
        </p>
      ) : null}
      {featureKey !== undefined ? (
        <SystemButtonSwitch
          featureKey={featureKey}
          hint={disableHint ?? ''}
          defaultEnabled={enabledByDefault ?? true}
        />
      ) : null}
      {iconKey !== undefined ? <SystemButtonIconPicker storageKey={iconKey} /> : null}
      {styleKey !== undefined ? (
        <SystemButtonStylePicker storageKey={styleKey} defaultHint={styleDefaultHint ?? ''} />
      ) : null}
      {textKey !== undefined ? <TextKeyEditor textKey={textKey} layout="buttonLabel" /> : null}
    </div>
  )
}
