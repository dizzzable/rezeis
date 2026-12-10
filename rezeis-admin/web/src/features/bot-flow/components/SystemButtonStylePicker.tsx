/**
 * SystemButtonStylePicker — the colour of a button the bot adds by itself.
 *
 * Every button an operator creates has a colour (`DEFAULT | PRIMARY | SUCCESS |
 * DANGER`); the code-generated ones had none they could change, so «Продлить»
 * was whatever reiwa wrote into it. The value lives in a `bot.sysbtn_style.<key>`
 * `BotText` row — the sibling of the `bot.sysbtn_icon.<key>` slots the card
 * already writes — and reiwa reads it through `systemButtonStyles`.
 *
 * `DEFAULT` means «no override»: Telegram has no default colour for an inline
 * button, so reiwa sends no `style` at all and the app draws its own. That is
 * also why the option is offered rather than hidden — it is how an operator
 * takes a colour back.
 */
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import { BOT_CONFIG_KEYS, botConfigApi } from '@/features/bot-config/bot-config-api'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

const SYSBTN_STYLE_PREFIX = 'bot.sysbtn_style.'

/** The four styles, in the order the button editor offers them. */
const STYLES = ['DEFAULT', 'PRIMARY', 'SUCCESS', 'DANGER'] as const
type ButtonStyle = (typeof STYLES)[number]

interface SystemButtonStylePickerProps {
  /** The system-button id — `renew`, `back`, … (`bot.sysbtn_style.<key>`). */
  readonly storageKey: string
  /** What the bot draws when the operator picks nothing, in words. */
  readonly defaultHint: string
  readonly disabled?: boolean
}

export function SystemButtonStylePicker({
  storageKey,
  defaultHint,
  disabled = false,
}: SystemButtonStylePickerProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const fullKey = `${SYSBTN_STYLE_PREFIX}${storageKey}`

  const { data: texts, isPending } = useQuery({
    queryKey: BOT_CONFIG_KEYS.texts,
    queryFn: botConfigApi.listTexts,
  })
  const row = texts?.find((r) => r.key === fullKey) ?? null
  const raw = row?.value.trim().toUpperCase() ?? ''
  const current: ButtonStyle = (STYLES as readonly string[]).includes(raw)
    ? (raw as ButtonStyle)
    : 'DEFAULT'

  const mutation = useMutation({
    mutationFn: async (next: ButtonStyle) => {
      if (row !== null) {
        // Soft-clear with `DEFAULT` rather than an empty value: the row keeps
        // its unique key, and `DEFAULT` already means «no colour».
        await botConfigApi.updateText(row.id, { value: next })
      } else {
        await botConfigApi.createText({ key: fullKey, value: next, visible: false })
      }
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: BOT_CONFIG_KEYS.texts })
      void queryClient.invalidateQueries({ queryKey: ['bot-texts'] })
      toast.success(t('botFlow.screenTexts.saved'))
    },
    onError: () => toast.error(t('botFlow.screenTexts.saveFailed')),
  })

  const id = `bot-style-${storageKey.replace(/[^a-z0-9]+/gi, '-')}`

  return (
    <div className="space-y-1">
      <Label htmlFor={id} className="text-[11px] font-medium">
        {t('botFlow.systemButtons.colour')}
      </Label>
      <Select
        value={current}
        onValueChange={(next) => mutation.mutate(next as ButtonStyle)}
        disabled={disabled || isPending || mutation.isPending}
      >
        <SelectTrigger id={id} className="h-8 text-xs">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {STYLES.map((style) => (
            <SelectItem key={style} value={style} className="text-xs">
              {t(`botConfigPage.buttons.styles.${style}`)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-[10px] leading-snug text-muted-foreground">{defaultHint}</p>
    </div>
  )
}
