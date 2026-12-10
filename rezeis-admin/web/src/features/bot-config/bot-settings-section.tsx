/**
 * Bot settings — the panel-side half of the bot card.
 *
 * Everything here persists as a `visible: false` `BotText` row, exactly like
 * `bot.banner_apply_all`: no migration, and the rows stay out of the
 * `translations` copy map so they never reach the i18n layer.
 *
 * ── Why only two feature switches ─────────────────────────────────────────
 *
 * The payload carries six feature flags. Reiwa reads two. The other four are
 * constants on the panel side with no reader anywhere in the bot, so a switch
 * for them would be a control that visibly does nothing — the worst kind of
 * setting, because the operator flips it, sees no change, and stops trusting
 * the rest of this screen. If a reader is added later, the switch belongs here
 * at that point and not before.
 *
 * ── Why the profile fields say "leave empty to keep" ──────────────────────
 *
 * Reiwa applies them with `setMyName` / `setMyDescription` /
 * `setMyShortDescription`, and treats an empty value as "leave whatever
 * Telegram already has" rather than as "clear it". Most installs never open
 * this screen, and their profile was written in @BotFather; the alternative
 * would wipe it on the next deploy. So there is deliberately no way to CLEAR a
 * field from here, and the hint says so instead of pretending otherwise.
 *
 * ── Why the English boxes need the Russian one first ──────────────────────
 *
 * Each Telegram setter takes a `language_code`, so the bot can serve a real
 * English profile. The English value lives in the `<key>@en` sibling row, and
 * `@` is not a legal operator key character — the server owns that row and
 * writes it through the base row's `valueEn` field. No base row, no id to
 * patch. That is also the right product rule: the default is what every
 * non-English user sees, so an English-only name would be a profile most
 * people never get.
 */
import { useEffect, useState, type JSX } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { api } from '@/lib/api'

export const SUPPORT_USERNAME_KEY = 'bot.support_username'
export const FEATURE_REFERRALS_KEY = 'bot.feature.referrals'
export const FEATURE_MINI_APP_KEY = 'bot.feature.mini_app'
// `bot.feature.renew_button` is NOT here: its switch lives on «Карта бота»,
// beside the button it hides (`system-screens.ts` → `FEATURE_RENEW_BUTTON_KEY`),
// and a second constant with no reader is how this card ended up offering
// switches for things the bot never read.
export const PROFILE_NAME_KEY = 'bot.profile.name'
export const PROFILE_DESCRIPTION_KEY = 'bot.profile.description'
export const PROFILE_SHORT_DESCRIPTION_KEY = 'bot.profile.short_description'
export const MENU_BUTTON_KEY = 'bot.menu_button'
export const MENU_BUTTON_TEXT_KEY = 'bot.menu_button_text'
/**
 * How the bot lays out the subscription summary under the greeting — read by
 * `internal-bot-config.service.ts` (`full | compact | minimal`, anything else
 * is `full`). It had no field anywhere, so the only way to change it was to
 * type the row by hand in «Тексты».
 */
export const SUBSCRIPTION_INFO_FORMAT_KEY = 'bot.subscription_info_format'

/** The format values the server accepts, in the order the UI offers them. */
export const SUBSCRIPTION_INFO_FORMATS = ['full', 'compact', 'minimal'] as const
export type SubscriptionInfoFormat = (typeof SUBSCRIPTION_INFO_FORMATS)[number]

/**
 * The stored row read the way `internal-bot-config.service.ts` reads it: the
 * three known words, case-insensitive; anything else (an empty or hand-typed
 * row) is the server's own default, `full`.
 */
export function normaliseSubscriptionInfoFormat(raw: string | null | undefined): SubscriptionInfoFormat {
  const value = (raw ?? '').trim().toLowerCase()
  return (SUBSCRIPTION_INFO_FORMATS as readonly string[]).includes(value)
    ? (value as SubscriptionInfoFormat)
    : 'full'
}

/** Telegram's own limits — the same numbers reiwa refuses to exceed. */
const LIMITS = {
  [PROFILE_NAME_KEY]: 64,
  [PROFILE_DESCRIPTION_KEY]: 512,
  [PROFILE_SHORT_DESCRIPTION_KEY]: 120,
} as const

export interface BotTextRow {
  readonly id: string
  readonly key: string
  readonly value: string
  readonly visible: boolean
  /** The `<key>@en` sibling, folded in by `listForAdmin`. `null` when absent. */
  readonly valueEn?: string | null
}

export interface BotSettingsSaveInput {
  readonly key: string
  readonly value: string
  readonly row: BotTextRow | null
  /**
   * English sibling. Only ever sent with an EXISTING row — see the header for
   * why the server owns the `@en` key.
   */
  readonly valueEn?: string
}

export interface BotSettingsSectionProps {
  readonly rows: readonly BotTextRow[] | undefined
  readonly onSave: (input: BotSettingsSaveInput) => void
  readonly disabled: boolean
}

function findRow(rows: readonly BotTextRow[] | undefined, key: string): BotTextRow | null {
  return rows?.find((r) => r.key === key) ?? null
}

/**
 * A text field that commits on blur rather than on every keystroke.
 *
 * Each save is a PATCH that triggers the reiwa cache-bust interceptor, so
 * saving per character would push a config invalidation per character — and
 * reiwa answers each of those by talking to Telegram.
 */
function SavedTextField(props: {
  readonly id: string
  readonly label: string
  readonly hint: string
  readonly placeholder?: string
  readonly value: string
  readonly limit?: number
  readonly multiline?: boolean
  readonly disabled: boolean
  readonly onCommit: (value: string) => void
}): JSX.Element {
  const [draft, setDraft] = useState(props.value)
  // Re-sync when the server value changes underneath (another tab, a refetch).
  // Guarded on equality so it never fights the operator mid-edit.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    setDraft(props.value)
  }, [props.value])
  /* eslint-enable react-hooks/set-state-in-effect */

  const over = props.limit !== undefined && draft.trim().length > props.limit
  const commit = (): void => {
    const next = draft.trim()
    if (next === props.value.trim()) return
    props.onCommit(next)
  }

  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-2">
        <Label htmlFor={props.id} className="text-xs">
          {props.label}
        </Label>
        {props.limit !== undefined ? (
          <span
            className={
              over
                ? 'text-[10px] font-medium text-destructive'
                : 'text-[10px] text-muted-foreground'
            }
          >
            {draft.trim().length}/{props.limit}
          </span>
        ) : null}
      </div>
      {props.multiline === true ? (
        <Textarea
          id={props.id}
          value={draft}
          rows={3}
          placeholder={props.placeholder}
          disabled={props.disabled}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
        />
      ) : (
        <Input
          id={props.id}
          value={draft}
          placeholder={props.placeholder}
          disabled={props.disabled}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
        />
      )}
      <p className="text-[10px] leading-snug text-muted-foreground">{props.hint}</p>
    </div>
  )
}

function SavedSwitch(props: {
  readonly label: string
  readonly hint: string
  readonly checked: boolean
  readonly disabled: boolean
  readonly onChange: (next: boolean) => void
}): JSX.Element {
  return (
    <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/20 p-2.5">
      <div className="min-w-0">
        <Label className="text-xs">{props.label}</Label>
        <p className="text-[10px] leading-snug text-muted-foreground">{props.hint}</p>
      </div>
      <Switch
        checked={props.checked}
        onCheckedChange={props.onChange}
        disabled={props.disabled}
        aria-label={props.label}
      />
    </div>
  )
}

/**
 * The English half of a profile field. Disabled until the base value exists,
 * because the `@en` row is written through the base row's id — see the file
 * header.
 *
 * MODULE SCOPE, not nested inside the section. Defined during render it would
 * get a fresh identity every time, and React reads a new identity as a
 * different component type: the input would remount and drop whatever the
 * operator was typing, the moment any sibling save refetched the rows.
 */
function EnglishVariant(props: {
  readonly id: string
  readonly baseKey: string
  readonly limit: number
  readonly multiline?: boolean
  readonly rows: readonly BotTextRow[] | undefined
  readonly disabled: boolean
  readonly onSave: (input: BotSettingsSaveInput) => void
}): JSX.Element {
  const { t } = useTranslation()
  const row = findRow(props.rows, props.baseKey)
  const hasBase = row !== null && row.value.trim().length > 0
  return (
    <SavedTextField
      id={props.id}
      label={t('botStudio.replyKeyboard.settings.englishVariant')}
      hint={
        hasBase
          ? t('botStudio.replyKeyboard.settings.englishVariantHint')
          : t('botStudio.replyKeyboard.settings.englishVariantLocked')
      }
      value={(row?.valueEn ?? '').trim()}
      limit={props.limit}
      {...(props.multiline === true ? { multiline: true } : {})}
      disabled={props.disabled || !hasBase}
      onCommit={(v) => {
        if (row === null) return
        props.onSave({ key: props.baseKey, value: row.value, row, valueEn: v })
      }}
    />
  )
}

export function BotSettingsSection({
  rows,
  onSave,
  disabled,
}: BotSettingsSectionProps): JSX.Element {
  const { t } = useTranslation()

  const read = (key: string): string => (findRow(rows, key)?.value ?? '').trim()
  /**
   * Absent row → the caller's default, NOT `false`. Both flags default to on,
   * and reading a missing row as off would switch features off for every
   * install that has never opened this screen. Mirrors `readFlag` on the
   * server, which has to make the same choice for the same reason.
   */
  const readFlag = (key: string): boolean => {
    const raw = read(key).toLowerCase()
    if (raw === 'true') return true
    if (raw === 'false') return false
    return true
  }
  const save = (key: string, value: string): void =>
    onSave({ key, value, row: findRow(rows, key) })

  const readFormat = (): SubscriptionInfoFormat =>
    normaliseSubscriptionInfoFormat(read(SUBSCRIPTION_INFO_FORMAT_KEY))

  const refreshMutation = useMutation({
    mutationFn: async (): Promise<{ ok: boolean }> =>
      (await api.post<{ ok: boolean }>('/admin/bot-config/refresh-bot')).data,
    onSuccess: (data) => {
      if (data.ok) toast.success(t('botStudio.toolbar.refreshBotSuccess'))
      else toast.error(t('botStudio.toolbar.refreshBotUnreachable'))
    },
    onError: () => toast.error(t('botStudio.toolbar.refreshBotError')),
  })

  const menuOpensApp = read(MENU_BUTTON_KEY) === 'web_app'

  return (
    <section className="space-y-3 rounded-md border p-3">
      <div>
        <h4 className="text-sm font-semibold">{t('botStudio.replyKeyboard.settings.title')}</h4>
        <p className="text-[11px] leading-snug text-muted-foreground">
          {t('botStudio.replyKeyboard.settings.subtitle')}
        </p>
      </div>

      <SavedTextField
        id="bot-support-username"
        label={t('botStudio.replyKeyboard.settings.supportUsername')}
        hint={t('botStudio.replyKeyboard.settings.supportUsernameHint')}
        placeholder="@support"
        value={read(SUPPORT_USERNAME_KEY)}
        disabled={disabled}
        onCommit={(v) => save(SUPPORT_USERNAME_KEY, v)}
      />

      <div className="space-y-1">
        <Label htmlFor="bot-subscription-format" className="text-xs">
          {t('botStudio.replyKeyboard.settings.subscriptionFormat', {
            defaultValue: 'Формат подписки под приветствием',
          })}
        </Label>
        <Select
          value={readFormat()}
          onValueChange={(v) => save(SUBSCRIPTION_INFO_FORMAT_KEY, v)}
          disabled={disabled}
        >
          <SelectTrigger id="bot-subscription-format" className="h-8 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {SUBSCRIPTION_INFO_FORMATS.map((format) => (
              <SelectItem key={format} value={format} className="text-xs">
                {t(`botStudio.replyKeyboard.settings.subscriptionFormatOptions.${format}`, {
                  defaultValue: format,
                })}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-[10px] leading-snug text-muted-foreground">
          {t('botStudio.replyKeyboard.settings.subscriptionFormatHint', {
            defaultValue:
              'Как бот показывает подписку под приветствием: полный блок, компактная строка или минимум.',
          })}
        </p>
      </div>

      <SavedSwitch
        label={t('botStudio.replyKeyboard.settings.referrals')}
        hint={t('botStudio.replyKeyboard.settings.referralsHint')}
        checked={readFlag(FEATURE_REFERRALS_KEY)}
        disabled={disabled}
        onChange={(next) => save(FEATURE_REFERRALS_KEY, next ? 'true' : 'false')}
      />

      <SavedSwitch
        label={t('botStudio.replyKeyboard.settings.miniApp')}
        hint={t('botStudio.replyKeyboard.settings.miniAppHint')}
        checked={readFlag(FEATURE_MINI_APP_KEY)}
        disabled={disabled}
        onChange={(next) => save(FEATURE_MINI_APP_KEY, next ? 'true' : 'false')}
      />

      <div className="space-y-3 rounded-md border border-dashed bg-muted/20 p-2.5">
        <div>
          <h5 className="text-xs font-semibold">
            {t('botStudio.replyKeyboard.settings.menuButtonTitle')}
          </h5>
          <p className="text-[10px] leading-snug text-muted-foreground">
            {t('botStudio.replyKeyboard.settings.menuButtonHint')}
          </p>
        </div>

        <SavedSwitch
          label={t('botStudio.replyKeyboard.settings.menuButtonWebApp')}
          hint={t('botStudio.replyKeyboard.settings.menuButtonWebAppHint')}
          checked={menuOpensApp}
          disabled={disabled}
          onChange={(next) => save(MENU_BUTTON_KEY, next ? 'web_app' : 'commands')}
        />

        {menuOpensApp ? (
          <SavedTextField
            id="bot-menu-button-text"
            label={t('botStudio.replyKeyboard.settings.menuButtonText')}
            hint={t('botStudio.replyKeyboard.settings.menuButtonTextHint')}
            value={read(MENU_BUTTON_TEXT_KEY)}
            disabled={disabled}
            onCommit={(v) => save(MENU_BUTTON_TEXT_KEY, v)}
          />
        ) : null}
      </div>

      <div className="space-y-3 rounded-md border border-dashed bg-muted/20 p-2.5">
        <div>
          <h5 className="text-xs font-semibold">
            {t('botStudio.replyKeyboard.settings.profileTitle')}
          </h5>
          <p className="text-[10px] leading-snug text-muted-foreground">
            {t('botStudio.replyKeyboard.settings.profileHint')}
          </p>
        </div>

        <SavedTextField
          id="bot-profile-name"
          label={t('botStudio.replyKeyboard.settings.profileName')}
          hint={t('botStudio.replyKeyboard.settings.profileNameHint')}
          placeholder="Rezeis VPN"
          value={read(PROFILE_NAME_KEY)}
          limit={LIMITS[PROFILE_NAME_KEY]}
          disabled={disabled}
          onCommit={(v) => save(PROFILE_NAME_KEY, v)}
        />
        <EnglishVariant
          id="bot-profile-name-en"
          baseKey={PROFILE_NAME_KEY}
          limit={LIMITS[PROFILE_NAME_KEY]}
          rows={rows}
          disabled={disabled}
          onSave={onSave}
        />

        <SavedTextField
          id="bot-profile-short-description"
          label={t('botStudio.replyKeyboard.settings.profileShortDescription')}
          hint={t('botStudio.replyKeyboard.settings.profileShortDescriptionHint')}
          value={read(PROFILE_SHORT_DESCRIPTION_KEY)}
          limit={LIMITS[PROFILE_SHORT_DESCRIPTION_KEY]}
          multiline
          disabled={disabled}
          onCommit={(v) => save(PROFILE_SHORT_DESCRIPTION_KEY, v)}
        />
        <EnglishVariant
          id="bot-profile-short-description-en"
          baseKey={PROFILE_SHORT_DESCRIPTION_KEY}
          limit={LIMITS[PROFILE_SHORT_DESCRIPTION_KEY]}
          multiline
          rows={rows}
          disabled={disabled}
          onSave={onSave}
        />

        <SavedTextField
          id="bot-profile-description"
          label={t('botStudio.replyKeyboard.settings.profileDescription')}
          hint={t('botStudio.replyKeyboard.settings.profileDescriptionHint')}
          value={read(PROFILE_DESCRIPTION_KEY)}
          limit={LIMITS[PROFILE_DESCRIPTION_KEY]}
          multiline
          disabled={disabled}
          onCommit={(v) => save(PROFILE_DESCRIPTION_KEY, v)}
        />
        <EnglishVariant
          id="bot-profile-description-en"
          baseKey={PROFILE_DESCRIPTION_KEY}
          limit={LIMITS[PROFILE_DESCRIPTION_KEY]}
          multiline
          rows={rows}
          disabled={disabled}
          onSave={onSave}
        />
      </div>

      {/* `POST /admin/bot-config/refresh-bot` existed with its copy but no
          caller: the cache-bust was unreachable from the interface, except by
          saving something. It pushes what a save would, without a change. */}
      <div className="flex items-center justify-between gap-2 rounded-md border border-dashed p-2.5">
        <div className="min-w-0">
          <Label className="text-xs">{t('botStudio.toolbar.refreshBot')}</Label>
          <p className="text-[10px] leading-snug text-muted-foreground">
            {t('botStudio.toolbar.refreshBotHint')}
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => refreshMutation.mutate()}
          disabled={refreshMutation.isPending}
          aria-label={t('botStudio.toolbar.refreshBotAria')}
        >
          <RefreshCw
            className={refreshMutation.isPending ? 'mr-1 h-3.5 w-3.5 animate-spin' : 'mr-1 h-3.5 w-3.5'}
            aria-hidden
          />
          {t('botStudio.toolbar.refreshBot')}
        </Button>
      </div>
    </section>
  )
}
