/**
 * SystemButtonSwitch — the on/off of a button the bot adds by itself.
 *
 * The map showed these buttons behind a lock with only their caption and icon
 * editable, because reiwa builds them in code rather than storing them as
 * `BotFlowButton` rows. That is right for the SHAPE of the button — the bot
 * decides when a renewal door applies — but wrong for whether an operator
 * wants it at all: «Продлить» appeared for every customer with a subscription
 * and there was no control anywhere in the panel that could take it away
 * (owner's rule, 10.12.2026: every button is editable from «Карта бота»).
 *
 * So the state lives in a `bot.feature.*` `BotText` row, exactly as
 * `bot.feature.referrals` and `bot.feature.mini_app` already do, and reiwa
 * reads it from the config payload. One row per button, `visible: false`, so
 * it never leaks into the bot's i18n translations.
 *
 * The switch is optimistic in the direction that matters: a value is written
 * as the literal `'true'` / `'false'`, and `readFlag` on the panel keeps the
 * default when the row is absent or unreadable — writing `'false'` is the only
 * way to turn something off, so a typo can never do it by accident.
 */
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import { BOT_CONFIG_KEYS, botConfigApi } from '@/features/bot-config/bot-config-api'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'

interface SystemButtonSwitchProps {
  /** The `bot.feature.*` row this button reads. */
  readonly featureKey: string
  /** What turning it off hides, in the operator's words. */
  readonly hint: string
  readonly disabled?: boolean
  /**
   * What an absent row means for THIS button. `true` suits a button that
   * shipped before its switch; `false` a button that nobody saw before it
   * existed («Продлить»).
   */
  readonly defaultEnabled?: boolean
}

/**
 * Whether a `bot.feature.*` row means ON.
 *
 * Same rule as the panel's `readFlag`: an absent row and anything that is not
 * `true`/`false` keep the BUTTON'S OWN default. That default is passed in —
 * «Продлить» starts OFF (before it existed no customer saw it), and a switch
 * drawn as ON over an absent row would both lie and write `true` on the next
 * press.
 */
function readFeatureFlag(raw: string | undefined, fallback: boolean): boolean {
  if (typeof raw !== 'string') return fallback
  const value = raw.trim().toLowerCase()
  if (value === 'true') return true
  if (value === 'false') return false
  return fallback
}

export function SystemButtonSwitch({
  featureKey,
  hint,
  disabled = false,
  defaultEnabled = true,
}: SystemButtonSwitchProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()

  const { data: texts, isPending } = useQuery({
    queryKey: BOT_CONFIG_KEYS.texts,
    queryFn: botConfigApi.listTexts,
  })
  const row = texts?.find((r) => r.key === featureKey) ?? null
  // The button's own default, not a universal ON: see `readFeatureFlag`.
  const enabled = readFeatureFlag(row?.value, defaultEnabled)
  const id = `bot-feature-${featureKey.replace(/[^a-z0-9]+/gi, '-')}`

  const mutation = useMutation({
    mutationFn: async (next: boolean) => {
      const value = next ? 'true' : 'false'
      if (row !== null) {
        await botConfigApi.updateText(row.id, { value })
      } else {
        await botConfigApi.createText({ key: featureKey, value, visible: false })
      }
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: BOT_CONFIG_KEYS.texts })
      void queryClient.invalidateQueries({ queryKey: ['bot-texts'] })
      toast.success(t('botFlow.screenTexts.saved'))
    },
    onError: () => toast.error(t('botFlow.screenTexts.saveFailed')),
  })

  return (
    <div className="flex items-start justify-between gap-2">
      <div className="min-w-0 space-y-0.5">
        <Label htmlFor={id} className="text-[11px] font-medium">
          {t('botFlow.systemButtons.showButton')}
        </Label>
        <p className="text-[10px] leading-snug text-muted-foreground">{hint}</p>
      </div>
      <Switch
        id={id}
        checked={enabled}
        // Held until the texts have arrived: «on» is the default for an ABSENT
        // row, so a switch drawn from a cache that is still loading shows «on»
        // for a button the operator has already turned off — and a press there
        // would write `true` over their own setting.
        disabled={disabled || isPending || mutation.isPending}
        onCheckedChange={(next) => mutation.mutate(next)}
      />
    </div>
  )
}
