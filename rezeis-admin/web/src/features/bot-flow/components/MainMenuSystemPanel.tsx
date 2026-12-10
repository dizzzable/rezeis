/**
 * MainMenuSystemPanel — what the bot adds to its main menu by itself, under
 * the menu's own editor in the inspector of «Карта бота».
 *
 * The menu's editor lists the operator's buttons. reiwa builds more around
 * them (`start.ts`): a trial button on top for a customer without a
 * subscription, the greeting's fallback line and the subscription lines under
 * the greeting. None of it is a stored button, so none of it was anywhere on
 * the map — see `MAIN_MENU_SYSTEM_BUTTONS` / `MAIN_MENU_TEXT_KEYS`.
 *
 * Under the texts, the emoji slots those subscription lines are drawn with
 * (`MAIN_MENU_EMOJI_SLOTS`), each with what it draws: the icons of the lines
 * are not texts, so the list above could not show them, and the second
 * traffic line of a plan of two parts has an icon of its own, SUB_TRAFFIC_2.
 */
import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import { Lock } from 'lucide-react'

import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { botEmojiSlotName } from '@/features/custom-emoji/bot-emoji-slots'
import { useEmojiCatalog } from '@/features/custom-emoji/emoji-catalog'

import { MAIN_MENU_EMOJI_SLOTS, MAIN_MENU_SYSTEM_BUTTONS, MAIN_MENU_TEXT_KEYS } from '../system-screens'
import { SystemButtonCard } from './SystemButtonCard'
import { BotTextKeysSection } from './SystemScreenTexts'

export function MainMenuSystemPanel() {
  const { t } = useTranslation()
  const titleId = useId()

  return (
    <section aria-labelledby={titleId} className="space-y-2 pt-3">
      <Separator />
      <div className="flex items-center gap-1.5">
        <Lock className="h-3 w-3 text-muted-foreground" aria-hidden />
        <Label id={titleId} className="text-xs font-medium">
          {t('botFlow.mainMenu.title')}
        </Label>
      </div>
      <p className="text-[10px] leading-snug text-muted-foreground">{t('botFlow.mainMenu.hint')}</p>
      <div className="space-y-2">
        {MAIN_MENU_SYSTEM_BUTTONS.map((button) => (
          <SystemButtonCard
            key={button.key}
            label={t(button.labelKey)}
            condition={button.conditionKey !== undefined ? t(button.conditionKey) : null}
            iconKey={button.iconKey}
            textKey={button.textKey}
            featureKey={button.featureKey}
            disableHint={
              button.disableHintKey !== undefined ? t(button.disableHintKey) : undefined
            }
            enabledByDefault={button.enabledByDefault}
            styleKey={button.styleKey}
            styleDefaultHint={
              button.styleDefaultHintKey !== undefined
                ? t(button.styleDefaultHintKey)
                : undefined
            }
          />
        ))}
      </div>
      <BotTextKeysSection keys={MAIN_MENU_TEXT_KEYS} titleKey="botFlow.mainMenu.textsTitle" />
      <SubscriptionLineEmojiSlots />
    </section>
  )
}

/**
 * The emoji slots of the subscription lines, by name. Read-only: a slot is
 * edited on «Эмодзи-паки» → «Слоты эмодзи», and the hint says so.
 *
 * The glyph beside a key is the one the operator has in that slot now — the
 * catalog the text fields above already loaded — so a line of the greeting is
 * recognised by its icon. A slot the catalog does not hold shows no glyph.
 */
function SubscriptionLineEmojiSlots() {
  const { t } = useTranslation()
  const titleId = useId()
  const { slots } = useEmojiCatalog()

  return (
    <>
      <Separator />
      <div className="space-y-2">
        <div>
          <Label id={titleId} className="text-xs font-medium">
            {t('botFlow.mainMenu.emojiSlotsTitle', { defaultValue: 'Icons of the subscription lines' })}
          </Label>
          <p className="text-[10px] leading-snug text-muted-foreground">
            {t('botFlow.mainMenu.emojiSlotsHint', {
              defaultValue:
                'The icon that opens each subscription line and the dot in a traffic line come from emoji slots. The glyph and its premium emoji are changed on the «Emoji packs» page, «Emoji slots» tab.',
            })}
          </p>
        </div>
        <ul aria-labelledby={titleId} className="space-y-1">
          {MAIN_MENU_EMOJI_SLOTS.map((key) => {
            const name = botEmojiSlotName(key)
            const glyph = slots.get(key)?.unicode ?? ''
            return (
              <li key={key} className="rounded-md border bg-muted/20 px-2 py-1.5">
                {name !== null && (
                  <p className="text-[11px] font-medium leading-snug">
                    {t(name.nameKey, { defaultValue: name.defaultName })}
                  </p>
                )}
                <p className="flex items-center gap-1 text-[10px] text-muted-foreground">
                  {glyph.length > 0 && <span aria-hidden>{glyph}</span>}
                  <code className="truncate">{key}</code>
                </p>
              </li>
            )
          })}
        </ul>
      </div>
    </>
  )
}
