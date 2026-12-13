import { useRef, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ArrowDown, Save, Loader2, Coins, Upload, Globe2, PanelsTopLeft, SlidersHorizontal } from 'lucide-react'
import { Link } from 'react-router'
import { toast } from 'sonner'

import { api } from '@/lib/api'
import { enablePush } from '@/lib/push'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { InfoTip } from '@/components/ui/info-tip'
import { useHasPermission } from '@/features/rbac'
import { Label } from '@/components/ui/label'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Separator } from '@/components/ui/separator'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'

import { instantToLocalInput, localInputToInstant } from './channel-new-users'
import { readPlatformTimezoneRefusal } from './platform-timezone'
import { PlatformTimezoneField } from './platform-timezone-field'

const ACCESS_MODES = ['PUBLIC', 'INVITED', 'PURCHASE_BLOCKED', 'REG_BLOCKED', 'RESTRICTED'] as const
const CURRENCIES = ['RUB', 'USD', 'EUR', 'XTR', 'USDT', 'TON'] as const

/**
 * The entry pane's media slot. A clip is the reason this exists: a 1080p loop
 * exported from an editor or a phone is 70–100 MB, and the field used to accept
 * only an https URL — the operator had to park the file on some host of their
 * own before the panel would take it. Uploads now land on the same endpoint as
 * «Фон экранов входа» (`AUTH_BACKGROUND_VIDEO_MAX_FILE_SIZE` = 100 MB on the
 * server, 110m at the edge, 300 s at the request-timeout middleware) and the
 * cabinet relays `/uploads/branding/*` from its own origin, video included.
 */
const ENTRY_MEDIA_ACCEPT = 'image/png,image/jpeg,image/webp,video/mp4,video/webm'
const ENTRY_MEDIA_VIDEO_MAX_BYTES = 100 * 1024 * 1024
const ENTRY_MEDIA_IMAGE_MAX_BYTES = 8 * 1024 * 1024

/**
 * No Telegram templates. «Верификация (RU/EN)» and «Сброс пароля (RU/EN)» were
 * offered here and never sent by anything — a reset link goes out with the
 * bot's own text, an e-mail code with the e-mail's own. The card neither shows
 * nor sends them; the panel keeps what an install stored, untouched.
 */
interface BrandingSettings {
  readonly projectName?: string
  /** «Часовой пояс», edited on the «Настройки платформы» card; `null` — none, UTC. */
  readonly timezone?: string | null
  readonly webTitle?: string
  readonly channelUsername?: string
  readonly channelRecheck?: boolean
  readonly requireTelegramWebCredentials?: boolean
  /** «Восстановление пароля по ссылке подписки»; absent reads as ON, as on the server. */
  readonly subscriptionLinkRecovery?: boolean
  /** «Регистрация и вход по e-mail»; absent reads as OFF, as on the server. */
  readonly emailRegistration?: boolean
  /** «Экран входа» — see `EntryScreenSettings`. Absent reads as the shipped screen. */
  readonly entry?: EntryScreenSettings
  /** «Цены в кабинете» — see `PricingDisplaySettings`. */
  readonly pricingDisplay?: PricingDisplaySettings
}

/**
 * «Экран входа» (owner, 04.12.2026): what the cabinet's sign-in and sign-up
 * screens are made of. Every key optional — the panel sends the whole object on
 * save, and the server merges it key by key, so an older SPA that never knew the
 * section cannot reset it.
 */
type EntryVisual = 'none' | 'globe' | 'globe-mesh' | 'dither' | 'media' | 'brand' | 'effect'

/**
 * «Цены в кабинете» (owner, 05.12.2026): emr prints the effective monthly rate —
 * the number a customer compares across durations — and showPeriodTotal keeps
 * the period's own total beside it, so the rate can be checked.
 */
interface EntryPlaceForm {
  readonly code: string
  readonly city: string | null
  readonly pingMs: number | null
}

interface PricingDisplaySettings {
  readonly emr?: boolean
  readonly showPeriodTotal?: boolean
}
interface EntryScreenSettings {
  readonly showLogo?: boolean
  readonly showSubtitle?: boolean
  /** `null` — the cabinet's own, translated heading. */
  readonly title?: string | null
  /** `null` — the cabinet's own, translated explanation. */
  readonly subtitle?: string | null
  readonly showCreateAccount?: boolean
  readonly showProviders?: boolean
  readonly showSupport?: boolean
  /** «Показывать тарифы гостям»: the cabinet's public `/tariffs` and its link. */
  readonly showTariffs?: boolean
  readonly sheet?: 'glass' | 'none'
  readonly width?: 'narrow' | 'medium' | 'wide'
  readonly density?: 'compact' | 'regular'
  /** `classic` — the centred sheet; `split` — the form beside a visual, from `lg` up. */
  readonly format?: 'classic' | 'split'
  readonly side?: 'left' | 'right'
  /** What stands opposite the form: the cabinet's own planets, media, the mark, an effect. */
  readonly visual?: 'none' | 'globe' | 'globe-mesh' | 'dither' | 'media' | 'brand' | 'effect'
  readonly mediaUrl?: string | null
  /** How far the media is darkened under the copy, in percent: 0–80. */
  readonly mediaScrim?: number
  /** Draw the planet's country markers; off leaves it bare. */
  readonly showMarkers?: boolean
  /** The planet's size in percent of its default: 60–140. */
  readonly planetSize?: number
  /** The strip of country cards under the planet. */
  readonly placeStrip?: boolean
  /** Country names beside the markers, and the routes between them. */
  readonly showRoutes?: boolean
  /** `#rrggbb` for the names over the planet; `null` follows the markers. */
  readonly labelColor?: string | null
  /** `#rrggbb` for the routes; `null` follows the markers. */
  readonly routeColor?: string | null
  /** The operator's places; empty = the shipped set. */
  readonly places?: EntryPlaceForm[]
  /** Route animation speed. */
  readonly routeSpeed?: 'slow' | 'normal' | 'fast'
}

/**
 * How long the partner balance is held after a recovery by subscription link —
 * no withdrawal, and no purchase paid with it — `RECOVERY_WITHDRAWAL_HOLD_HOURS`
 * on the server. Stated in the (i) of the switch that turns that recovery on.
 */
export const RECOVERY_WITHDRAWAL_HOLD_HOURS = 72

interface MultiSubscriptionSettings {
  readonly enabled?: boolean
  readonly defaultMaxSubscriptions?: number
}

interface AdminSettings {
  readonly accessMode?: string
  readonly defaultCurrency?: string
  readonly rulesRequired?: boolean
  readonly channelRequired?: boolean
  readonly rulesLink?: string
  readonly channelLink?: string
  readonly channelId?: string | number | bigint | null
  /** «Проверять только новых»: ISO instant, or `null` when every account is asked. */
  readonly channelNewUsersSince?: string | null
  readonly userNotifications?: Record<string, unknown>
  readonly systemNotifications?: Record<string, unknown>
  readonly brandingSettings?: BrandingSettings
  readonly platformBranding?: BrandingSettings
  readonly multiSubscriptionSettings?: MultiSubscriptionSettings
  readonly botTokenConfigured?: boolean
  readonly webPush?: {
    readonly configured: boolean
    readonly publicKey: string
  }
  readonly pointsSettings?: {
    readonly cashback?: { readonly enabled?: boolean; readonly percent?: number }
  }
}

export default function SettingsPage() {
  const { t } = useTranslation()
  const { data: settings, isLoading } = useQuery<AdminSettings>({
    queryKey: ['admin', 'settings'],
    queryFn: async () => (await api.get<AdminSettings>('/admin/settings')).data,
  })

  if (isLoading) return <div className="space-y-4"><Skeleton className="h-8 w-48" /><Skeleton className="h-64 w-full" /></div>

  return (
    <div className="w-full space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{t('settingsPage.title')}</h1>
          <p className="text-muted-foreground">{t('settingsPage.subtitle')}</p>
        </div>
        <Button asChild variant="outline" size="sm">
          <a href="#platform-branding">
            {t('settingsPage.branding.title', { defaultValue: 'Брендинг' })}
            <ArrowDown aria-hidden />
          </a>
        </Button>
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-2 xl:grid-cols-3">
        <PlatformTab settings={settings} />
        <div className="min-w-0 space-y-6">
          <BotTokenSection settings={settings} />
          <MultiSubTab settings={settings} />
        </div>
        <div className="grid min-w-0 items-start gap-6 lg:col-span-2 lg:grid-cols-2 xl:col-span-1 xl:grid-cols-1">
          <WebPushSection settings={settings} />
          <PointsSection settings={settings} />
        </div>
      </div>
      <BrandingTab settings={settings} />
    </div>
  )
}

/**
 * The way into Settings → Points from the platform settings grid: what the
 * cashback rule is right now, and one button to the page that owns it.
 */
export function PointsSection({ settings }: { settings: AdminSettings | undefined }) {
  const { t } = useTranslation()
  const cashback = settings?.pointsSettings?.cashback
  const enabled = cashback?.enabled === true
  const percent = typeof cashback?.percent === 'number' ? cashback.percent : 0
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Coins className="h-5 w-5 text-muted-foreground" />
          {t('pointsSettingsPage.hub.title')}
        </CardTitle>
        <CardDescription>{t('pointsSettingsPage.hub.description')}</CardDescription>
      </CardHeader>
      <CardContent className="flex items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {enabled
            ? t('pointsSettingsPage.hub.cashbackOn', { percent })
            : t('pointsSettingsPage.hub.cashbackOff')}
        </p>
        <Button asChild type="button" variant="outline" size="sm">
          <Link to="/settings/points">{t('pointsSettingsPage.hub.open')}</Link>
        </Button>
      </CardContent>
    </Card>
  )
}

export function PlatformTab({ settings }: { settings: AdminSettings | undefined }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [accessMode, setAccessMode] = useState(settings?.accessMode ?? 'PUBLIC')
  const [defaultCurrency, setDefaultCurrency] = useState(settings?.defaultCurrency ?? 'RUB')
  const [rulesRequired, setRulesRequired] = useState(settings?.rulesRequired ?? false)
  const [channelRequired, setChannelRequired] = useState(settings?.channelRequired ?? false)
  const [rulesLink, setRulesLink] = useState(settings?.rulesLink ?? '')
  const [channelLink, setChannelLink] = useState(settings?.channelLink ?? '')
  const [channelId, setChannelId] = useState(settings?.channelId?.toString() ?? '')
  // The switch and the date are two states, not one. A `datetime-local` input
  // reports '' the moment ONE part of it is cleared, so with the switch read
  // off the value, Backspace in the day turned «Проверять только новых» off and
  // took the field away mid-edit. «ON with no readable date» is still never
  // saved — the column holds a moment or NULL, and NULL means «ask everyone»,
  // the opposite of what the switch shows — the save button waits instead.
  const [channelNewUsersOnly, setChannelNewUsersOnly] = useState(
    instantToLocalInput(settings?.channelNewUsersSince) !== '',
  )
  const [channelNewUsersSince, setChannelNewUsersSince] = useState(
    instantToLocalInput(settings?.channelNewUsersSince),
  )
  const channelNewUsersInstant = localInputToInstant(channelNewUsersSince)
  const channelNewUsersDateMissing = channelRequired && channelNewUsersOnly && channelNewUsersInstant === null
  // «Часовой пояс» lives in `platformBranding` on the server, and is sent only
  // when the operator changed it: an older value an import stored that the
  // save would now refuse must not block saving the rest of this card.
  const savedTimezone = settings?.platformBranding?.timezone ?? ''
  const [timezone, setTimezone] = useState(savedTimezone)

  const mutation = useMutation({
    mutationFn: (data: {
      readonly accessMode: string
      readonly defaultCurrency: string
      readonly rulesRequired: boolean
      readonly channelRequired: boolean
      readonly rulesLink: string | null
      readonly channelLink: string | null
      readonly channelId: string | null
      /** Absent: leave the stored moment as it is (see `handleSave`). */
      readonly channelNewUsersSince?: string | null
      readonly platformBranding?: { readonly timezone: string | null }
    }) => api.patch('/admin/settings/platform', data),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['admin', 'settings'] }); toast.success(t('settingsPage.platform.saved')) },
    onError: (error: unknown) => {
      // The server names why it refused a zone; say it in the operator's words.
      const refusal = readPlatformTimezoneRefusal(error)
      toast.error(
        refusal === null
          ? t('settingsPage.platform.saveFailed')
          : t(`settingsPage.platform.timezone.errors.${refusal}`, { zone: timezone }),
      )
    },
  })

  const handleSave = () => {
    // The platform DTO validates rulesLink/channelLink with @IsUrl and
    // channelId with a numeric-string regex, each guarded by
    // `@ValidateIf(value !== null)`. An empty string is NOT null, so it
    // still hits @IsUrl and 400s. Normalise blanks to null. channelId
    // must be sent as a string (the DTO matches /^-?\d+$/) — never a
    // BigInt, which axios' JSON.stringify cannot serialise.
    const normalize = (v: string): string | null => {
      const trimmed = v.trim()
      return trimmed.length > 0 ? trimmed : null
    }
    mutation.mutate({
      accessMode,
      defaultCurrency,
      rulesRequired,
      channelRequired,
      rulesLink: normalize(rulesLink),
      channelLink: normalize(channelLink),
      channelId: normalize(channelId),
      // Half a date under the switch can only be saved while «Канал
      // обязателен» is off and the field is out of sight (otherwise the button
      // waits): leave the stored moment alone rather than wipe it unseen.
      ...(channelNewUsersOnly && channelNewUsersInstant === null
        ? {}
        : { channelNewUsersSince: channelNewUsersOnly ? channelNewUsersInstant : null }),
      ...(timezone === savedTimezone ? {} : { platformBranding: { timezone: normalize(timezone) } }),
    })
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settingsPage.platform.title')}</CardTitle>
        <CardDescription>{t('settingsPage.platform.description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-2">
            <Label>{t('settingsPage.platform.accessMode')}</Label>
            <Select value={accessMode} onValueChange={setAccessMode}>
              <SelectTrigger aria-label={t('settingsPage.platform.accessMode')}><SelectValue /></SelectTrigger>
              <SelectContent>
                {ACCESS_MODES.map((m) => (
                  <SelectItem key={m} value={m}>
                    {t(`settingsPage.platform.accessModeLabels.${m}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              {t(`settingsPage.platform.accessModeHints.${accessMode}`)}
            </p>
          </div>
          <div className="space-y-2">
            <Label>{t('settingsPage.platform.defaultCurrency')}</Label>
            <Select value={defaultCurrency} onValueChange={setDefaultCurrency}>
              <SelectTrigger aria-label={t('settingsPage.platform.defaultCurrency')}><SelectValue /></SelectTrigger>
              <SelectContent>
                {CURRENCIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="md:col-span-2">
            <PlatformTimezoneField value={timezone} onChange={setTimezone} />
          </div>
        </div>

        <Separator />

        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <Label>{t('settingsPage.platform.rulesRequired')}</Label>
              <p className="text-xs text-muted-foreground">{t('settingsPage.platform.rulesRequiredHint')}</p>
            </div>
            <Switch
              checked={rulesRequired}
              onCheckedChange={setRulesRequired}
              aria-label={t('settingsPage.platform.rulesRequired')}
            />
          </div>
          {rulesRequired && (
            <div className="space-y-2 pl-4 border-l-2">
              <Label htmlFor="platform-rules-link">{t('settingsPage.platform.rulesLink')}</Label>
              <Input
                id="platform-rules-link"
                value={rulesLink}
                onChange={(e) => setRulesLink(e.target.value)}
                placeholder={t('settingsPage.platform.rulesLinkPlaceholder')}
              />
            </div>
          )}
        </div>

        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <Label>{t('settingsPage.platform.channelRequired')}</Label>
              <p className="text-xs text-muted-foreground">{t('settingsPage.platform.channelRequiredHint')}</p>
            </div>
            <Switch
              checked={channelRequired}
              onCheckedChange={setChannelRequired}
              aria-label={t('settingsPage.platform.channelRequired')}
            />
          </div>
          {channelRequired && (
            <div className="space-y-3 pl-4 border-l-2">
              <div className="space-y-2">
                <Label htmlFor="platform-channel-link">{t('settingsPage.platform.channelLink')}</Label>
                <Input
                  id="platform-channel-link"
                  value={channelLink}
                  onChange={(e) => setChannelLink(e.target.value)}
                  placeholder={t('settingsPage.platform.channelLinkPlaceholder')}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="platform-channel-id">{t('settingsPage.platform.channelId')}</Label>
                <Input
                  id="platform-channel-id"
                  value={channelId}
                  onChange={(e) => setChannelId(e.target.value)}
                  placeholder="-1001234567890"
                />
              </div>
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <Label>{t('settingsPage.platform.channelNewUsersOnly')}</Label>
                    <p className="text-xs text-muted-foreground">{t('settingsPage.platform.channelNewUsersOnlyHint')}</p>
                  </div>
                  <Switch
                    checked={channelNewUsersOnly}
                    onCheckedChange={(on) => {
                      setChannelNewUsersOnly(on)
                      // ON starts from now — everyone who is here already stays
                      // in — unless a readable date is already in the field.
                      if (on && channelNewUsersInstant === null) {
                        setChannelNewUsersSince(instantToLocalInput(new Date().toISOString()))
                      }
                    }}
                    aria-label={t('settingsPage.platform.channelNewUsersOnly')}
                  />
                </div>
                {channelNewUsersOnly && (
                  <div className="space-y-2">
                    <Label htmlFor="platform-channel-new-users-since">
                      {t('settingsPage.platform.channelNewUsersSince')}
                    </Label>
                    <Input
                      id="platform-channel-new-users-since"
                      type="datetime-local"
                      value={channelNewUsersSince}
                      onChange={(e) => setChannelNewUsersSince(e.target.value)}
                    />
                    <p className="text-xs text-muted-foreground">
                      {t('settingsPage.platform.channelNewUsersSinceHint')}
                    </p>
                    {channelNewUsersDateMissing && (
                      <p role="alert" className="text-xs text-destructive">
                        {t('settingsPage.platform.channelNewUsersSinceMissing')}
                      </p>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        <Separator />

        <Button className="h-auto min-h-9 max-w-full whitespace-normal" onClick={handleSave} disabled={mutation.isPending || channelNewUsersDateMissing}>
          {mutation.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Save className="h-4 w-4 mr-2" />}
          {t('settingsPage.platform.saveButton')}
        </Button>
      </CardContent>
    </Card>
  )
}

export function BotTokenSection({ settings }: { settings: AdminSettings | undefined }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const configured = settings?.botTokenConfigured ?? false
  const [botToken, setBotToken] = useState('')

  const mutation = useMutation({
    mutationFn: (token: string) => api.patch('/admin/settings/platform', { botToken: token }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'settings'] })
      setBotToken('')
      toast.success(t('settingsPage.botToken.saved'))
    },
    onError: () => toast.error(t('settingsPage.botToken.saveFailed')),
  })

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settingsPage.botToken.title')}</CardTitle>
        <CardDescription>{t('settingsPage.botToken.description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="rounded-lg border p-3 text-sm">
          {configured
            ? t('settingsPage.botToken.statusConfigured')
            : t('settingsPage.botToken.statusMissing')}
        </div>
        <div className="space-y-2">
          <Label htmlFor="settings-bot-token">{t('settingsPage.botToken.field')}</Label>
          <Input
            id="settings-bot-token"
            type="password"
            autoComplete="off"
            value={botToken}
            onChange={(e) => setBotToken(e.target.value)}
            placeholder={t('settingsPage.botToken.placeholder')}
          />
          <p className="text-xs text-muted-foreground">{t('settingsPage.botToken.hint')}</p>
        </div>
        <div className="flex gap-2">
          <Button onClick={() => mutation.mutate(botToken.trim())} disabled={mutation.isPending || botToken.trim().length === 0}>
            {mutation.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Save className="h-4 w-4 mr-2" />}
            {t('settingsPage.botToken.saveButton')}
          </Button>
          {configured && (
            <Button
              variant="outline"
              onClick={() => mutation.mutate('')}
              disabled={mutation.isPending}
            >
              {t('settingsPage.botToken.clearButton')}
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  )
}

export function WebPushSection({ settings }: { settings: AdminSettings | undefined }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const configured = settings?.webPush?.configured ?? false
  const publicKey = settings?.webPush?.publicKey ?? ''
  const [contactEmail, setContactEmail] = useState('')

  const generate = useMutation({
    mutationFn: (email: string) =>
      api.post('/admin/settings/web-push/generate', { contactEmail: email }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'settings'] })
      setContactEmail('')
      toast.success(t('settingsPage.webPush.generated'))
    },
    onError: (err: { response?: { data?: { message?: string } } }) =>
      toast.error(err.response?.data?.message ?? t('settingsPage.webPush.generateFailed')),
  })

  const clear = useMutation({
    mutationFn: () => api.post('/admin/settings/web-push/clear', {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'settings'] })
      toast.success(t('settingsPage.webPush.cleared'))
    },
    onError: () => toast.error(t('settingsPage.webPush.generateFailed')),
  })

  const test = useMutation({
    mutationFn: async () => {
      // Granting browser permission isn't enough — the admin browser must also
      // have a push SUBSCRIPTION. Ensure one exists (idempotent) before the
      // server tries to deliver, so the test works in one click right after the
      // permission prompt.
      const result = await enablePush()
      if (result === 'permission-denied') throw new Error(t('settingsPage.webPush.permissionDenied'))
      if (result === 'push-disabled') throw new Error(t('settingsPage.webPush.disabledServer'))
      if (result === 'unsupported') throw new Error(t('settingsPage.webPush.unsupported'))
      return api.post('/admin/push/test', {})
    },
    onSuccess: () => toast.success(t('settingsPage.webPush.testSent')),
    onError: (err: Error & { response?: { data?: { message?: string } } }) =>
      toast.error(err.response?.data?.message ?? err.message ?? t('settingsPage.webPush.testFailed')),
  })

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settingsPage.webPush.title')}</CardTitle>
        <CardDescription>{t('settingsPage.webPush.description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {/*
          The unconfigured state is styled as a warning, not as neutral copy.
          The `.env` fallback used to cover it, so "not configured" was mostly
          cosmetic; now it means every push is a no-op, and this card is the
          surface an operator checks when they ask why push stopped. The
          matching server-side signal is `system.web_push_unconfigured`.
        */}
        <div
          className={
            configured
              ? 'rounded-lg border p-3 text-sm'
              : 'rounded-lg border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive'
          }
        >
          {configured
            ? t('settingsPage.webPush.statusConfigured')
            : t('settingsPage.webPush.statusMissing')}
        </div>
        {configured && publicKey.length > 0 && (
          <div className="space-y-1">
            <Label>{t('settingsPage.webPush.publicKeyLabel')}</Label>
            <Input readOnly value={publicKey} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
          </div>
        )}
        <Separator />
        <div className="space-y-2">
          <Label htmlFor="settings-vapid-email">{t('settingsPage.webPush.emailLabel')}</Label>
          <Input
            id="settings-vapid-email"
            type="email"
            autoComplete="off"
            value={contactEmail}
            onChange={(e) => setContactEmail(e.target.value)}
            placeholder={t('settingsPage.webPush.emailPlaceholder')}
          />
          <p className="text-xs text-muted-foreground">{t('settingsPage.webPush.hint')}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            onClick={() => generate.mutate(contactEmail.trim())}
            disabled={generate.isPending || !contactEmail.includes('@')}
          >
            {generate.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Save className="h-4 w-4 mr-2" />}
            {configured ? t('settingsPage.webPush.regenerateButton') : t('settingsPage.webPush.generateButton')}
          </Button>
          <Button variant="outline" onClick={() => test.mutate()} disabled={test.isPending || !configured}>
            {test.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : null}
            {t('settingsPage.webPush.testButton')}
          </Button>
          {configured && (
            <Button variant="outline" onClick={() => clear.mutate()} disabled={clear.isPending}>
              {t('settingsPage.webPush.clearButton')}
            </Button>
          )}
        </div>
        <p className="text-xs text-muted-foreground">{t('settingsPage.webPush.testHint')}</p>
      </CardContent>
    </Card>
  )
}


// ── Branding Tab ──────────────────────────────────────────────────────────────

export function BrandingTab({ settings }: { settings: AdminSettings | undefined }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  // The save is `PATCH /admin/settings/platform`, which needs `settings:edit`.
  // The admin client has no global 403 handler, so without the right nothing
  // may go out: the write affordances are disabled instead.
  const canEdit = useHasPermission('settings', 'edit')
  const branding = settings?.platformBranding ?? {}

  const [projectName, setProjectName] = useState(branding.projectName ?? '')
  const [webTitle, setWebTitle] = useState(branding.webTitle ?? '')
  const [channelUsername, setChannelUsername] = useState(branding.channelUsername ?? '')
  const [channelRecheck, setChannelRecheck] = useState(branding.channelRecheck ?? true)
  const [requireTelegramWebCredentials, setRequireTelegramWebCredentials] = useState(
    branding.requireTelegramWebCredentials ?? false,
  )
  const [subscriptionLinkRecovery, setSubscriptionLinkRecovery] = useState(
    branding.subscriptionLinkRecovery ?? true,
  )
  const [emailRegistration, setEmailRegistration] = useState(branding.emailRegistration ?? false)
  // «Экран входа» — one state per control, seeded from the stored section with
  // the shipped defaults (every missing key reads as what a fresh install has).
  const entry = branding.entry ?? {}
  const [entryTitle, setEntryTitle] = useState(entry.title ?? '')
  const [entrySubtitle, setEntrySubtitle] = useState(entry.subtitle ?? '')
  const [entryShowLogo, setEntryShowLogo] = useState(entry.showLogo ?? true)
  const [entryShowSubtitle, setEntryShowSubtitle] = useState(entry.showSubtitle ?? true)
  const [entryShowCreateAccount, setEntryShowCreateAccount] = useState(entry.showCreateAccount ?? true)
  const [entryShowProviders, setEntryShowProviders] = useState(entry.showProviders ?? true)
  const [entryShowSupport, setEntryShowSupport] = useState(entry.showSupport ?? true)
  const [entryShowTariffs, setEntryShowTariffs] = useState(entry.showTariffs ?? false)
  const [entrySheet, setEntrySheet] = useState<'glass' | 'none'>(entry.sheet ?? 'glass')
  const [entryWidth, setEntryWidth] = useState<'narrow' | 'medium' | 'wide'>(entry.width ?? 'medium')
  const [entryDensity, setEntryDensity] = useState<'compact' | 'regular'>(entry.density ?? 'regular')
  const [entryFormat, setEntryFormat] = useState<'classic' | 'split'>(entry.format ?? 'classic')
  const [entrySide, setEntrySide] = useState<'left' | 'right'>(entry.side ?? 'left')
  const [entryVisual, setEntryVisual] = useState<EntryVisual>((entry.visual as EntryVisual) ?? 'none')
  const [entryMediaUrl, setEntryMediaUrl] = useState(entry.mediaUrl ?? '')
  const [entryMediaScrim, setEntryMediaScrim] = useState(entry.mediaScrim ?? 35)
  const [entryShowMarkers, setEntryShowMarkers] = useState(entry.showMarkers ?? true)
  const [entryPlanetSize, setEntryPlanetSize] = useState(entry.planetSize ?? 100)
  const [entryPlaceStrip, setEntryPlaceStrip] = useState(entry.placeStrip ?? true)
  const [entryShowRoutes, setEntryShowRoutes] = useState(entry.showRoutes ?? false)
  // An empty string means «как у маркеров» — a colour input cannot express
  // "unset", so the absence travels as an empty value and becomes null on save.
  const [entryLabelColor, setEntryLabelColor] = useState(entry.labelColor ?? '')
  const [entryRouteColor, setEntryRouteColor] = useState(entry.routeColor ?? '')
  const [entryPlaces, setEntryPlaces] = useState<EntryPlaceForm[]>(
    (entry.places ?? []).map((place) => ({
      code: place.code,
      city: place.city ?? '',
      pingMs: place.pingMs ?? null,
    })),
  )
  const [entryRouteSpeed, setEntryRouteSpeed] = useState<'slow' | 'normal' | 'fast'>(
    entry.routeSpeed ?? 'normal',
  )
  const entryMediaInputRef = useRef<HTMLInputElement>(null)
  const [isEntryMediaUploading, setIsEntryMediaUploading] = useState(false)
  // «Цены в кабинете»: OFF / ON, the shipped pair — period total, no rate.
  const pricingDisplay = branding.pricingDisplay ?? {}
  const [pricingEmr, setPricingEmr] = useState(pricingDisplay.emr ?? false)
  const [pricingShowPeriodTotal, setPricingShowPeriodTotal] = useState(
    pricingDisplay.showPeriodTotal ?? true,
  )

  const mutation = useMutation({
    mutationFn: (data: BrandingSettings) => api.patch('/admin/settings/platform', { platformBranding: data }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['admin', 'settings'] }); toast.success(t('settingsPage.branding.saved')) },
    onError: () => toast.error(t('settingsPage.branding.saveFailed')),
  })

  /**
   * Upload the entry pane's still or clip and put its `/uploads/branding/...`
   * path into the field. Refused locally before the round trip when the file is
   * over the server's ceiling, so a 300 MB export does not spend a minute on
   * the wire only to be told no.
   */
  const uploadEntryMedia = async (file: File): Promise<void> => {
    const isVideo = file.type === 'video/mp4' || file.type === 'video/webm'
    const limit = isVideo ? ENTRY_MEDIA_VIDEO_MAX_BYTES : ENTRY_MEDIA_IMAGE_MAX_BYTES
    const limitLabel = isVideo ? '100 МБ' : '8 МБ'
    if (!isVideo && !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      toast.error(t('settingsPage.entry.mediaUploadType', {
        defaultValue: 'Нужен PNG, JPEG, WebP, MP4 или WebM',
      }))
      return
    }
    if (file.size > limit) {
      toast.error(t('settingsPage.entry.mediaUploadTooBig', {
        defaultValue: 'Файл больше {{limit}}',
        limit: limitLabel,
      }))
      return
    }
    setIsEntryMediaUploading(true)
    try {
      const form = new FormData()
      form.append('file', file)
      const { data } = await api.post<{ url: string }>(
        '/admin/settings/branding/auth-background-upload',
        form,
        // The server allows a 100 MB clip 300 s; axios must not give up first.
        { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 300_000 },
      )
      setEntryMediaUrl(data.url)
      toast.success(t('settingsPage.entry.mediaUploaded', { defaultValue: 'Файл загружен' }))
    } catch {
      toast.error(t('settingsPage.entry.mediaUploadFailed', {
        defaultValue: 'Не удалось загрузить файл',
      }))
    } finally {
      setIsEntryMediaUploading(false)
    }
  }

  const handleSave = () => {
    mutation.mutate({
      projectName,
      webTitle,
      channelUsername,
      channelRecheck,
      requireTelegramWebCredentials,
      subscriptionLinkRecovery,
      emailRegistration,
      // The whole section on every save: the server merges key by key, and an
      // empty text means «как в кабинете» (`null`), not an empty heading.
      entry: {
        showLogo: entryShowLogo,
        showSubtitle: entryShowSubtitle,
        title: entryTitle.trim() === '' ? null : entryTitle.trim(),
        subtitle: entrySubtitle.trim() === '' ? null : entrySubtitle.trim(),
        showCreateAccount: entryShowCreateAccount,
        showProviders: entryShowProviders,
        showSupport: entryShowSupport,
        showTariffs: entryShowTariffs,
        sheet: entrySheet,
        width: entryWidth,
        density: entryDensity,
        format: entryFormat,
        side: entrySide,
        visual: entryFormat === 'split' ? entryVisual : 'none',
        mediaUrl: entryMediaUrl.trim() === '' ? null : entryMediaUrl.trim(),
        mediaScrim: entryMediaScrim,
        showMarkers: entryShowMarkers,
        planetSize: entryPlanetSize,
        placeStrip: entryPlaceStrip,
        showRoutes: entryShowRoutes,
        labelColor: entryLabelColor === '' ? null : entryLabelColor,
        routeColor: entryRouteColor === '' ? null : entryRouteColor,
        places: entryPlaces
          .filter((place) => /^[A-Z]{2}$/.test(place.code))
          .map((place) => ({
            code: place.code,
            city: place.city === null || place.city.trim() === '' ? null : place.city.trim(),
            pingMs: place.pingMs,
          })),
        routeSpeed: entryRouteSpeed,
      },
      // «Цены в кабинете»: the whole object on every save, merged key by key on
      // the server like the rest of the column.
      pricingDisplay: {
        emr: pricingEmr,
        showPeriodTotal: pricingShowPeriodTotal,
      },
    })
  }

  const project = (
    <section className="min-w-0 space-y-4">
      <h3 className="font-semibold">{t('settingsPage.branding.project', { defaultValue: 'Проект и канал' })}</h3>
      <div className="grid gap-4">
        <div className="space-y-2">
          <Label htmlFor="settings-branding-project-name">{t('settingsPage.branding.projectName')}</Label>
          <Input
            id="settings-branding-project-name"
            disabled={!canEdit}
            value={projectName}
            onChange={(e) => setProjectName(e.target.value)}
            placeholder={t('settingsPage.branding.projectNamePlaceholder')}
          />
          <p className="text-xs text-muted-foreground">{t('settingsPage.branding.projectNameHint')}</p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="settings-branding-web-title">{t('settingsPage.branding.webTitle')}</Label>
          <Input
            id="settings-branding-web-title"
            disabled={!canEdit}
            value={webTitle}
            onChange={(e) => setWebTitle(e.target.value)}
            placeholder={t('settingsPage.branding.webTitlePlaceholder')}
          />
          <p className="text-xs text-muted-foreground">{t('settingsPage.branding.webTitleHint')}</p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="settings-branding-channel-username">{t('settingsPage.branding.channelUsername')}</Label>
          <Input
            id="settings-branding-channel-username"
            disabled={!canEdit}
            value={channelUsername}
            onChange={(e) => setChannelUsername(e.target.value)}
            placeholder={t('settingsPage.branding.channelUsernamePlaceholder')}
          />
        </div>
      </div>

      <div className="flex items-center justify-between rounded-lg border p-3">
        <div className="pr-3">
          <Label>{t('settingsPage.branding.channelRecheck')}</Label>
          <p className="text-xs text-muted-foreground">{t('settingsPage.branding.channelRecheckHint')}</p>
        </div>
        <Switch
          checked={channelRecheck}
          disabled={!canEdit}
          onCheckedChange={setChannelRecheck}
          aria-label={t('settingsPage.branding.channelRecheck')}
        />
      </div>
    </section>
  )

  const access = (
    <section className="min-w-0 space-y-4">
      <h3 className="font-semibold">{t('settingsPage.branding.access', { defaultValue: 'Вход и регистрация' })}</h3>
      <div className="flex items-center justify-between rounded-lg border p-3">
        <div className="pr-3">
          <Label>{t('settingsPage.branding.requireTgWebCreds')}</Label>
          <p className="text-xs text-muted-foreground">{t('settingsPage.branding.requireTgWebCredsHint')}</p>
        </div>
        <Switch
          checked={requireTelegramWebCredentials}
          disabled={!canEdit}
          onCheckedChange={setRequireTelegramWebCredentials}
          aria-label={t('settingsPage.branding.requireTgWebCreds')}
        />
      </div>

      <div className="flex items-center justify-between rounded-lg border p-3">
        <div className="pr-3">
          <Label>{t('settingsPage.branding.emailRegistration', { defaultValue: 'Регистрация и вход по e-mail' })}</Label>
          <p className="text-xs text-muted-foreground">
            {t('settingsPage.branding.emailRegistrationHint', {
              defaultValue:
                'Если включено — при регистрации обязательна почта (логин, почта и пароль), а на входе вместо логина можно ввести почту. Вход по логину работает всегда. Адрес не подтверждается, поэтому это только идентификатор для входа.',
            })}
          </p>
        </div>
        <Switch
          checked={emailRegistration}
          onCheckedChange={setEmailRegistration}
          disabled={!canEdit}
          aria-label={t('settingsPage.branding.emailRegistration', { defaultValue: 'Регистрация и вход по e-mail' })}
        />
      </div>

      <div className="flex items-center justify-between rounded-lg border p-3">
        <div className="pr-3">
          <div className="flex items-center gap-1.5">
            <Label>{t('settingsPage.branding.subscriptionLinkRecovery')}</Label>
            <InfoTip label={t('settingsPage.branding.subscriptionLinkRecoveryInfoLabel')}>
              {t('settingsPage.branding.subscriptionLinkRecoveryInfo', { count: RECOVERY_WITHDRAWAL_HOLD_HOURS })}
            </InfoTip>
          </div>
          <p className="text-xs text-muted-foreground">{t('settingsPage.branding.subscriptionLinkRecoveryHint')}</p>
        </div>
        <Switch
          checked={subscriptionLinkRecovery}
          onCheckedChange={setSubscriptionLinkRecovery}
          disabled={!canEdit}
          aria-label={t('settingsPage.branding.subscriptionLinkRecovery')}
        />
      </div>
    </section>
  )

  const entryForm = (
    <section className="@container min-w-0 space-y-4">
      <div>
        <h3 className="font-semibold">{t('settingsPage.entry.form', { defaultValue: 'Содержимое формы' })}</h3>
        <p className="mt-1 text-sm text-muted-foreground">
          {t('settingsPage.entry.hint', {
            defaultValue:
              'Что показывать на входе и регистрации в кабинете: блоки, тексты и форма плитки. Пустое поле — кабинет покажет свой текст на языке клиента.',
          })}
        </p>
      </div>

      <div className="grid gap-3 @md:grid-cols-2">
        <div className="flex items-center justify-between rounded-lg border p-3">
          <Label htmlFor="settings-entry-logo">{t('settingsPage.entry.showLogo', { defaultValue: 'Логотип над формой' })}</Label>
          <Switch
            id="settings-entry-logo"
            checked={entryShowLogo}
            onCheckedChange={setEntryShowLogo}
            disabled={!canEdit}
            aria-label={t('settingsPage.entry.showLogo', { defaultValue: 'Логотип над формой' })}
          />
        </div>
        <div className="flex items-center justify-between rounded-lg border p-3">
          <Label htmlFor="settings-entry-subtitle">
            {t('settingsPage.entry.showSubtitle', { defaultValue: 'Подпись под заголовком' })}
          </Label>
          <Switch
            id="settings-entry-subtitle"
            checked={entryShowSubtitle}
            onCheckedChange={setEntryShowSubtitle}
            disabled={!canEdit}
            aria-label={t('settingsPage.entry.showSubtitle', { defaultValue: 'Подпись под заголовком' })}
          />
        </div>
        <div className="flex items-center justify-between rounded-lg border p-3 @md:col-span-2">
          <div className="pr-3">
            <Label htmlFor="settings-entry-create">
              {t('settingsPage.entry.showCreateAccount', { defaultValue: 'Кнопка «Создать аккаунт»' })}
            </Label>
            <p className="text-xs text-muted-foreground">
              {t('settingsPage.entry.showCreateAccountHint', {
                defaultValue: 'Скрывается и без этой настройки, если регистрация закрыта.',
              })}
            </p>
          </div>
          <Switch
            id="settings-entry-create"
            checked={entryShowCreateAccount}
            onCheckedChange={setEntryShowCreateAccount}
            disabled={!canEdit}
            aria-label={t('settingsPage.entry.showCreateAccount', { defaultValue: 'Кнопка «Создать аккаунт»' })}
          />
        </div>
        <div className="flex items-center justify-between rounded-lg border p-3">
          <Label htmlFor="settings-entry-providers">
            {t('settingsPage.entry.showProviders', { defaultValue: 'Провайдеры входа' })}
          </Label>
          <Switch
            id="settings-entry-providers"
            checked={entryShowProviders}
            onCheckedChange={setEntryShowProviders}
            disabled={!canEdit}
            aria-label={t('settingsPage.entry.showProviders', { defaultValue: 'Провайдеры входа' })}
          />
        </div>
        <div className="flex items-center justify-between rounded-lg border p-3">
          <Label htmlFor="settings-entry-support">
            {t('settingsPage.entry.showSupport', { defaultValue: 'Капсула поддержки' })}
          </Label>
          <Switch
            id="settings-entry-support"
            checked={entryShowSupport}
            onCheckedChange={setEntryShowSupport}
            disabled={!canEdit}
            aria-label={t('settingsPage.entry.showSupport', { defaultValue: 'Капсула поддержки' })}
          />
        </div>
        <div className="flex items-center justify-between gap-3 rounded-lg border p-3 @md:col-span-2">
          <div className="space-y-0.5">
            <Label htmlFor="settings-entry-tariffs">
              {t('settingsPage.entry.showTariffs', { defaultValue: 'Показывать тарифы гостям' })}
            </Label>
            <p className="text-xs text-muted-foreground">
              {t('settingsPage.entry.showTariffsHint', {
                defaultValue:
                  'Страница /tariffs в кабинете и ссылка «Тарифы» на экранах входа: каталог с общими ценами, без личных скидок. Кнопка на карточке ведёт в регистрацию, а после входа — к покупке этого тарифа. Выключено — /tariffs ведёт на вход.',
              })}
            </p>
          </div>
          <Switch
            id="settings-entry-tariffs"
            checked={entryShowTariffs}
            onCheckedChange={setEntryShowTariffs}
            disabled={!canEdit}
            aria-label={t('settingsPage.entry.showTariffs', { defaultValue: 'Показывать тарифы гостям' })}
          />
        </div>
      </div>

      <div className="grid gap-4 @sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="settings-entry-title">{t('settingsPage.entry.titleText', { defaultValue: 'Заголовок' })}</Label>
          <Input
            id="settings-entry-title"
            value={entryTitle}
            maxLength={120}
            onChange={(e) => setEntryTitle(e.target.value)}
            placeholder={t('settingsPage.entry.textPlaceholder', { defaultValue: 'Как в кабинете' })}
            disabled={!canEdit}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="settings-entry-subtitle-text">
            {t('settingsPage.entry.subtitleText', { defaultValue: 'Подпись' })}
          </Label>
          <Input
            id="settings-entry-subtitle-text"
            value={entrySubtitle}
            maxLength={200}
            onChange={(e) => setEntrySubtitle(e.target.value)}
            placeholder={t('settingsPage.entry.textPlaceholder', { defaultValue: 'Как в кабинете' })}
            disabled={!canEdit}
          />
        </div>
      </div>
    </section>
  )

  const desktop = (
    <div className="grid gap-4 @sm:grid-cols-2">
      <div className="flex items-center justify-between gap-2 rounded-lg border p-3 @sm:col-span-2">
        <Label htmlFor="settings-entry-sheet">{t('settingsPage.entry.sheet', { defaultValue: 'Плитка' })}</Label>
        <Select value={entrySheet} onValueChange={(v) => setEntrySheet(v === 'none' ? 'none' : 'glass')} disabled={!canEdit}>
          <SelectTrigger
            id="settings-entry-sheet"
            className="w-40"
            aria-label={t('settingsPage.entry.sheet', { defaultValue: 'Плитка' })}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="glass">{t('settingsPage.entry.sheetGlass', { defaultValue: 'Стеклянная' })}</SelectItem>
            <SelectItem value="none">{t('settingsPage.entry.sheetNone', { defaultValue: 'Без плитки' })}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-2">
        <Label htmlFor="settings-entry-width">{t('settingsPage.entry.width', { defaultValue: 'Ширина' })}</Label>
        <Select
          value={entryWidth}
          onValueChange={(v) => setEntryWidth(v === 'narrow' || v === 'wide' ? v : 'medium')}
          disabled={!canEdit}
        >
          <SelectTrigger
            id="settings-entry-width"
            className="w-full"
            aria-label={t('settingsPage.entry.width', { defaultValue: 'Ширина' })}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="narrow">{t('settingsPage.entry.widthNarrow', { defaultValue: 'Узкая' })}</SelectItem>
            <SelectItem value="medium">{t('settingsPage.entry.widthMedium', { defaultValue: 'Средняя' })}</SelectItem>
            <SelectItem value="wide">{t('settingsPage.entry.widthWide', { defaultValue: 'Широкая' })}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-2">
        <Label htmlFor="settings-entry-density">{t('settingsPage.entry.density', { defaultValue: 'Плотность' })}</Label>
        <Select
          value={entryDensity}
          onValueChange={(v) => setEntryDensity(v === 'compact' ? 'compact' : 'regular')}
          disabled={!canEdit}
        >
          <SelectTrigger
            id="settings-entry-density"
            className="w-full"
            aria-label={t('settingsPage.entry.density', { defaultValue: 'Плотность' })}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="compact">{t('settingsPage.entry.densityCompact', { defaultValue: 'Компактно' })}</SelectItem>
            <SelectItem value="regular">{t('settingsPage.entry.densityRegular', { defaultValue: 'Обычная' })}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-2 @sm:col-span-2">
        <Label htmlFor="settings-entry-format">{t('settingsPage.entry.format', { defaultValue: 'Формат на ПК' })}</Label>
        <Select
          value={entryFormat}
          onValueChange={(v) => setEntryFormat(v === 'split' ? 'split' : 'classic')}
          disabled={!canEdit}
        >
          <SelectTrigger
            id="settings-entry-format"
            className="w-full"
            aria-label={t('settingsPage.entry.format', { defaultValue: 'Формат на ПК' })}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="classic">
              {t('settingsPage.entry.formatClassic', { defaultValue: 'Классический — плитка по центру' })}
            </SelectItem>
            <SelectItem value="split">
              {t('settingsPage.entry.formatSplit', { defaultValue: 'Две панели — форма и витрина' })}
            </SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-2">
        <Label htmlFor="settings-entry-side">{t('settingsPage.entry.side', { defaultValue: 'Сторона формы' })}</Label>
        <Select
          value={entrySide}
          onValueChange={(v) => setEntrySide(v === 'right' ? 'right' : 'left')}
          disabled={!canEdit || entryFormat !== 'split'}
        >
          <SelectTrigger
            id="settings-entry-side"
            className="w-full"
            aria-label={t('settingsPage.entry.side', { defaultValue: 'Сторона формы' })}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="left">{t('settingsPage.entry.sideLeft', { defaultValue: 'Слева' })}</SelectItem>
            <SelectItem value="right">{t('settingsPage.entry.sideRight', { defaultValue: 'Справа' })}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-2">
        <Label htmlFor="settings-entry-visual">{t('settingsPage.entry.visual', { defaultValue: 'Вторая сторона' })}</Label>
        <Select
          value={entryVisual}
          onValueChange={(v) => setEntryVisual(v as EntryVisual)}
          disabled={!canEdit || entryFormat !== 'split'}
        >
          <SelectTrigger
            id="settings-entry-visual"
            className="w-full"
            aria-label={t('settingsPage.entry.visual', { defaultValue: 'Вторая сторона' })}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">{t('settingsPage.entry.visualNone', { defaultValue: 'Ничего — только фон' })}</SelectItem>
            <SelectItem value="globe">{t('settingsPage.entry.visualGlobe', { defaultValue: 'Планета (география)' })}</SelectItem>
            <SelectItem value="globe-mesh">
              {t('settingsPage.entry.visualGlobeMesh', { defaultValue: 'Планета-сетка' })}
            </SelectItem>
            <SelectItem value="dither">{t('settingsPage.entry.visualDither', { defaultValue: 'Планета (дизеринг)' })}</SelectItem>
            <SelectItem value="media">{t('settingsPage.entry.visualMedia', { defaultValue: 'Своё фото или клип' })}</SelectItem>
            <SelectItem value="brand">{t('settingsPage.entry.visualBrand', { defaultValue: 'Знак и слоган' })}</SelectItem>
            <SelectItem value="effect">
              {t('settingsPage.entry.visualEffect', { defaultValue: 'Эффект из брендинга' })}
            </SelectItem>
          </SelectContent>
        </Select>
      </div>
    </div>
  )

  const planet = (
    <div className="grid gap-3 @3xl:grid-cols-2">
      <div className="flex items-center justify-between rounded-lg border p-3">
        <div className="pr-3">
          <Label htmlFor="settings-entry-markers">{t('settingsPage.entry.showMarkers', { defaultValue: 'Маркеры стран' })}</Label>
          <p className="text-xs text-muted-foreground">
            {t('settingsPage.entry.showMarkersHint', {
              defaultValue: 'Выключено — планета без отметок: до входа не видно, в каких странах серверы.',
            })}
          </p>
        </div>
        <Switch
          id="settings-entry-markers"
          checked={entryShowMarkers}
          onCheckedChange={setEntryShowMarkers}
          disabled={!canEdit || entryFormat !== 'split'}
          aria-label={t('settingsPage.entry.showMarkers', { defaultValue: 'Маркеры стран' })}
        />
      </div>
      <div className="space-y-2 rounded-lg border p-3">
        <div className="flex items-center justify-between">
          <Label htmlFor="settings-entry-planet-size">
            {t('settingsPage.entry.planetSize', { defaultValue: 'Размер планеты' })}
          </Label>
          <span className="font-mono text-xs text-muted-foreground">{entryPlanetSize}%</span>
        </div>
        <Slider
          id="settings-entry-planet-size"
          value={[entryPlanetSize]}
          min={60}
          max={140}
          step={1}
          onValueChange={(next: number[]) => setEntryPlanetSize(next[0] ?? 100)}
          disabled={!canEdit || entryFormat !== 'split'}
          aria-label={t('settingsPage.entry.planetSize', { defaultValue: 'Размер планеты' })}
        />
        <p className="text-xs text-muted-foreground">
          {t('settingsPage.entry.planetSizeHint', {
            defaultValue: '100% — как сейчас. Планета не выходит за свою половину экрана, даже при 140%.',
          })}
        </p>
      </div>
      <div className="flex items-center justify-between rounded-lg border p-3">
        <div className="pr-3">
          <Label htmlFor="settings-entry-place-strip">
            {t('settingsPage.entry.placeStrip', { defaultValue: 'Плашки стран под планетой' })}
          </Label>
          <p className="text-xs text-muted-foreground">
            {t('settingsPage.entry.placeStripHint', {
              defaultValue: 'Выключено — флаги остаются только на самой планете.',
            })}
          </p>
        </div>
        <Switch
          id="settings-entry-place-strip"
          checked={entryPlaceStrip}
          onCheckedChange={setEntryPlaceStrip}
          disabled={!canEdit || entryFormat !== 'split'}
          aria-label={t('settingsPage.entry.placeStrip', { defaultValue: 'Плашки стран под планетой' })}
        />
      </div>
      <div className="flex items-center justify-between rounded-lg border p-3">
        <div className="pr-3">
          <Label htmlFor="settings-entry-routes">
            {t('settingsPage.entry.showRoutes', { defaultValue: 'Названия стран и маршруты' })}
          </Label>
          <p className="text-xs text-muted-foreground">
            {t('settingsPage.entry.showRoutesHint', {
              defaultValue: 'Над каждой отметкой — название страны, между ними идут светящиеся пути. Нужны маркеры.',
            })}
          </p>
        </div>
        <Switch
          id="settings-entry-routes"
          checked={entryShowRoutes}
          onCheckedChange={setEntryShowRoutes}
          disabled={!canEdit || entryFormat !== 'split' || !entryShowMarkers}
          aria-label={t('settingsPage.entry.showRoutes', { defaultValue: 'Названия стран и маршруты' })}
        />
      </div>
      <div className="flex items-center justify-between rounded-lg border p-3">
        <div className="pr-3">
          <Label htmlFor="settings-entry-label-color">
            {t('settingsPage.entry.labelColor', { defaultValue: 'Цвет названий' })}
          </Label>
          <p className="text-xs text-muted-foreground">
            {t('settingsPage.entry.labelColorHint', {
              defaultValue: 'Пусто — как у маркеров планеты.',
            })}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <input
            id="settings-entry-label-color"
            type="color"
            value={/^#[0-9a-fA-F]{6}$/.test(entryLabelColor) ? entryLabelColor : '#ffffff'}
            onChange={(e) => setEntryLabelColor(e.target.value)}
            className="h-8 w-12 cursor-pointer rounded border bg-transparent"
            disabled={!canEdit || entryFormat !== 'split' || !entryShowRoutes}
            aria-label={t('settingsPage.entry.labelColor', { defaultValue: 'Цвет названий' })}
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setEntryLabelColor('')}
            disabled={!canEdit || entryLabelColor === ''}
          >
            {t('settingsPage.entry.colorAuto', { defaultValue: 'Авто' })}
          </Button>
        </div>
      </div>
      <div className="flex items-center justify-between rounded-lg border p-3">
        <div className="pr-3">
          <Label htmlFor="settings-entry-route-color">
            {t('settingsPage.entry.routeColor', { defaultValue: 'Цвет маршрутов' })}
          </Label>
          <p className="text-xs text-muted-foreground">
            {t('settingsPage.entry.routeColorHint', {
              defaultValue: 'Пусто — как у маркеров планеты.',
            })}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <input
            id="settings-entry-route-color"
            type="color"
            value={/^#[0-9a-fA-F]{6}$/.test(entryRouteColor) ? entryRouteColor : '#ffffff'}
            onChange={(e) => setEntryRouteColor(e.target.value)}
            className="h-8 w-12 cursor-pointer rounded border bg-transparent"
            disabled={!canEdit || entryFormat !== 'split' || !entryShowRoutes}
            aria-label={t('settingsPage.entry.routeColor', { defaultValue: 'Цвет маршрутов' })}
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setEntryRouteColor('')}
            disabled={!canEdit || entryRouteColor === ''}
          >
            {t('settingsPage.entry.colorAuto', { defaultValue: 'Авто' })}
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 @3xl:col-span-2">
        <div className="pr-3">
          <Label htmlFor="settings-entry-route-speed">
            {t('settingsPage.entry.routeSpeed', { defaultValue: 'Скорость маршрутов' })}
          </Label>
          <p className="text-xs text-muted-foreground">
            {t('settingsPage.entry.routeSpeedHint', {
              defaultValue: 'Как быстро бегут светящиеся головы по путям.',
            })}
          </p>
        </div>
        <Select
          value={entryRouteSpeed}
          onValueChange={(v) => setEntryRouteSpeed(v === 'slow' || v === 'fast' ? v : 'normal')}
          disabled={!canEdit || entryFormat !== 'split' || !entryShowRoutes}
        >
          <SelectTrigger
            id="settings-entry-route-speed"
            className="w-40"
            aria-label={t('settingsPage.entry.routeSpeed', { defaultValue: 'Скорость маршрутов' })}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="slow">{t('settingsPage.entry.routeSpeedSlow', { defaultValue: 'Медленно' })}</SelectItem>
            <SelectItem value="normal">{t('settingsPage.entry.routeSpeedNormal', { defaultValue: 'Обычно' })}</SelectItem>
            <SelectItem value="fast">{t('settingsPage.entry.routeSpeedFast', { defaultValue: 'Быстро' })}</SelectItem>
          </SelectContent>
        </Select>
      </div>
    </div>
  )

  const places = (
    <section className="min-w-0 space-y-3">
      <h3 className="font-semibold">{t('settingsPage.entry.places', { defaultValue: 'Точки на планете' })}</h3>
      <p className="text-xs text-muted-foreground">
        {t('settingsPage.entry.placesHint', {
          defaultValue:
            'Страна, город и пинг для входного экрана: чип на планете и карточка под ней. Пусто — набор по умолчанию. Пинг — ваши цифры, не замер: экран открыт до входа.',
        })}
      </p>
      <div className="space-y-1.5">
        {entryPlaces.map((place, index) => (
          <div key={place.code} className="flex flex-wrap items-center gap-1.5">
            <Input
              value={place.code}
              onChange={(e) =>
                setEntryPlaces((prev) =>
                  prev.map((one, i) => (i === index ? { ...one, code: e.target.value.toUpperCase().slice(0, 2) } : one)),
                )
              }
              className="w-16"
              maxLength={2}
              disabled={!canEdit}
              aria-label={t('settingsPage.entry.countryCode', { defaultValue: 'Код страны' })}
            />
            <Input
              value={place.city ?? ''}
              onChange={(e) =>
                setEntryPlaces((prev) => prev.map((one, i) => (i === index ? { ...one, city: e.target.value } : one)))
              }
              placeholder={t('settingsPage.entry.cityPlaceholder', { defaultValue: 'Город' })}
              className="w-40"
              maxLength={40}
              disabled={!canEdit}
              aria-label={t('settingsPage.entry.city', { defaultValue: 'Город' })}
            />
            <Input
              value={place.pingMs === null ? '' : String(place.pingMs)}
              onChange={(e) => {
                const digits = e.target.value.replace(/[^\d]/g, '').slice(0, 4)
                setEntryPlaces((prev) =>
                  prev.map((one, i) =>
                    i === index ? { ...one, pingMs: digits === '' ? null : Number.parseInt(digits, 10) } : one,
                  ),
                )
              }}
              placeholder={t('settingsPage.entry.pingPlaceholder', { defaultValue: 'мс' })}
              className="w-20"
              inputMode="numeric"
              disabled={!canEdit}
              aria-label={t('settingsPage.entry.ping', { defaultValue: 'Пинг, мс' })}
            />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setEntryPlaces((prev) => prev.filter((_one, i) => i !== index))}
              disabled={!canEdit}
              aria-label={t('settingsPage.entry.removePlace', { defaultValue: 'Убрать точку' })}
            >
              ×
            </Button>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setEntryPlaces((prev) => [...prev, { code: '', city: '', pingMs: null }].slice(0, 12))}
          disabled={!canEdit || entryPlaces.length >= 12}
        >
          {t('settingsPage.entry.addPlace', { defaultValue: 'Добавить точку' })}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            void api
              .get<{ countryCode?: string; name?: string }[]>('/admin/remnawave/nodes')
              .then((res) => {
                const seen = new Set<string>()
                const next: EntryPlaceForm[] = []
                for (const node of res.data ?? []) {
                  const code = (node.countryCode ?? '').trim().toUpperCase()
                  if (!/^[A-Z]{2}$/.test(code) || seen.has(code)) continue
                  seen.add(code)
                  next.push({ code, city: null, pingMs: null })
                  if (next.length >= 12) break
                }
                if (next.length > 0) setEntryPlaces(next)
              })
              .catch(() => undefined)
          }}
          disabled={!canEdit}
        >
          {t('settingsPage.entry.countriesFromRemnawave', { defaultValue: 'Из Remnawave' })}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => setEntryPlaces([])}
          disabled={!canEdit || entryPlaces.length === 0}
        >
          {t('settingsPage.entry.countriesReset', { defaultValue: 'По умолчанию' })}
        </Button>
      </div>
    </section>
  )

  const media = entryFormat === 'split' && entryVisual === 'media' && (
    <div className="grid gap-4 @md:grid-cols-[minmax(0,1fr)_140px]">
      <div className="space-y-2">
        <Label htmlFor="settings-entry-media">
          {t('settingsPage.entry.mediaUrl', { defaultValue: 'Ссылка на фото или клип' })}
        </Label>
        <Input
          id="settings-entry-media"
          value={entryMediaUrl}
          onChange={(e) => setEntryMediaUrl(e.target.value)}
          placeholder="https://…"
          disabled={!canEdit}
        />
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={entryMediaInputRef}
            type="file"
            accept={ENTRY_MEDIA_ACCEPT}
            className="hidden"
            data-entry-media-input=""
            onChange={(event) => {
              const file = event.target.files?.[0]
              // Same field, same file: picking it twice must upload twice.
              event.target.value = ''
              if (file) void uploadEntryMedia(file)
            }}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => entryMediaInputRef.current?.click()}
            disabled={!canEdit || isEntryMediaUploading}
          >
            {isEntryMediaUploading ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />
            ) : (
              <Upload className="mr-2 h-4 w-4" aria-hidden />
            )}
            {t('settingsPage.entry.mediaUpload', { defaultValue: 'Загрузить файл' })}
          </Button>
          {entryMediaUrl.trim() !== '' && (
            <Button type="button" variant="ghost" size="sm" onClick={() => setEntryMediaUrl('')} disabled={!canEdit}>
              {t('settingsPage.entry.mediaClear', { defaultValue: 'Убрать' })}
            </Button>
          )}
          <span className="text-xs text-muted-foreground">
            {t('settingsPage.entry.mediaUploadLimit', {
              defaultValue: 'Фото до 8 МБ, MP4/WebM до 100 МБ',
            })}
          </span>
        </div>
        <p className="text-xs text-muted-foreground">
          {t('settingsPage.entry.mediaUrlHint', {
            defaultValue:
              'https-ссылка или загруженный файл: картинка либо mp4/webm. Клип играет без звука и замирает при «уменьшить движение».',
          })}
        </p>
      </div>
      <div className="space-y-2">
        <Label htmlFor="settings-entry-scrim">{t('settingsPage.entry.mediaScrim', { defaultValue: 'Затемнение, %' })}</Label>
        <Input
          id="settings-entry-scrim"
          type="number"
          min={0}
          max={80}
          value={entryMediaScrim}
          onChange={(e) => {
            const next = Number.parseInt(e.target.value, 10)
            setEntryMediaScrim(Number.isFinite(next) ? Math.min(80, Math.max(0, next)) : 0)
          }}
          disabled={!canEdit}
        />
      </div>
    </div>
  )

  const pricing = (
    <section className="min-w-0 space-y-4 @3xl:col-span-2 @5xl:col-span-1">
      <div>
        <h3 className="font-semibold">{t('settingsPage.pricing.title', { defaultValue: 'Цены в кабинете' })}</h3>
        <p className="mt-1 text-sm text-muted-foreground">
          {t('settingsPage.pricing.hint', {
            defaultValue: 'Как кабинет печатает цену тарифа: сумма за период или цена в месяц (EMR — effective monthly rate).',
          })}
        </p>
      </div>
      <div className="flex items-center justify-between rounded-lg border p-3">
        <div className="pr-3">
          <Label htmlFor="settings-pricing-emr">
            {t('settingsPage.pricing.emr', { defaultValue: 'Показывать цену в месяц (EMR)' })}
          </Label>
          <p className="text-xs text-muted-foreground">
            {t('settingsPage.pricing.emrHint', {
              defaultValue: 'Цена периода делится на число месяцев: 3 месяца за 2 970 — это 990 в месяц.',
            })}
          </p>
        </div>
        <Switch
          id="settings-pricing-emr"
          checked={pricingEmr}
          onCheckedChange={setPricingEmr}
          disabled={!canEdit}
          aria-label={t('settingsPage.pricing.emr', { defaultValue: 'Показывать цену в месяц (EMR)' })}
        />
      </div>
      <div className="flex items-center justify-between rounded-lg border p-3">
        <div className="pr-3">
          <Label htmlFor="settings-pricing-total">
            {t('settingsPage.pricing.showPeriodTotal', { defaultValue: 'Оставлять сумму за период' })}
          </Label>
          <p className="text-xs text-muted-foreground">
            {t('settingsPage.pricing.showPeriodTotalHint', {
              defaultValue:
                'Рядом с ценой в месяц — сумма, которую спишут за весь период. Выключено — остаётся только цена в месяц.',
            })}
          </p>
        </div>
        <Switch
          id="settings-pricing-total"
          checked={pricingShowPeriodTotal}
          onCheckedChange={setPricingShowPeriodTotal}
          disabled={!canEdit || !pricingEmr}
          aria-label={t('settingsPage.pricing.showPeriodTotal', { defaultValue: 'Оставлять сумму за период' })}
        />
      </div>
    </section>
  )

  return (
    <Card id="platform-branding" className="scroll-mt-4">
      <CardHeader>
        <h2 className="text-lg font-semibold">{t('settingsPage.branding.title', { defaultValue: 'Брендинг' })}</h2>
        <CardDescription>
          {t('settingsPage.branding.description', { defaultValue: 'Изменения на всех трёх вкладках сохраняются вместе.' })}
        </CardDescription>
      </CardHeader>
      <CardContent className="@container">
        <Tabs defaultValue="project">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <TabsList
              className="h-auto w-full flex-col items-stretch @lg:w-auto @lg:flex-row"
              aria-label={t('settingsPage.branding.title', { defaultValue: 'Брендинг' })}
            >
              <TabsTrigger value="project" className="gap-1.5">
                <SlidersHorizontal className="size-3.5" aria-hidden />
                {t('settingsPage.branding.general', { defaultValue: 'Проект и доступ' })}
              </TabsTrigger>
              <TabsTrigger value="entry" className="gap-1.5">
                <PanelsTopLeft className="size-3.5" aria-hidden />
                {t('settingsPage.entry.title', { defaultValue: 'Экран входа' })}
              </TabsTrigger>
              <TabsTrigger value="planet" className="gap-1.5">
                <Globe2 className="size-3.5" aria-hidden />
                {t('settingsPage.entry.planet', { defaultValue: 'Планета и маршруты' })}
              </TabsTrigger>
            </TabsList>
            <Button
              className="w-full @lg:w-auto"
              onClick={handleSave}
              disabled={mutation.isPending || isEntryMediaUploading || !canEdit}
            >
              {mutation.isPending ? <Loader2 className="mr-2 size-4 animate-spin" /> : <Save className="mr-2 size-4" />}
              {t('settingsPage.branding.saveButton', { defaultValue: 'Сохранить брендинг' })}
            </Button>
          </div>
          <Separator className="my-5" />
          <TabsContent value="project" className="grid gap-6 @3xl:grid-cols-2 @5xl:grid-cols-3">
            {project}
            {access}
            {pricing}
          </TabsContent>
          <TabsContent value="entry" className="grid gap-6 @4xl:grid-cols-2">
            {entryForm}
            <section className="@container min-w-0 space-y-4">
              <h3 className="font-semibold">{t('settingsPage.entry.layout', { defaultValue: 'Макет и предпросмотр' })}</h3>
              {desktop}
              {media}
              <EntryScreenPreview
                caption={t('settingsPage.entry.previewLabel', { defaultValue: 'Так это выглядит' })}
                format={entryFormat}
                side={entrySide}
                visual={entryVisual}
                showLogo={entryShowLogo}
                showSubtitle={entryShowSubtitle}
                showCreateAccount={entryShowCreateAccount}
                showProviders={entryShowProviders}
                showSupport={entryShowSupport}
                sheet={entrySheet}
                width={entryWidth}
                density={entryDensity}
              />
            </section>
          </TabsContent>
          <TabsContent value="planet" className="grid gap-6 @4xl:grid-cols-[3fr_2fr]">
            <section className="@container min-w-0 space-y-4">
              <h3 className="font-semibold">{t('settingsPage.entry.planet', { defaultValue: 'Планета и маршруты' })}</h3>
              {entryFormat !== 'split' || !['globe', 'globe-mesh', 'dither'].includes(entryVisual) ? (
                <p className="text-sm text-muted-foreground">
                  {t('settingsPage.entry.planetHint', {
                    defaultValue: 'На вкладке «Экран входа» выберите формат «Две панели» и планету на второй стороне.',
                  })}
                </p>
              ) : null}
              {planet}
            </section>
            {places}
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  )
}

// ── Multi-Subscription Tab ────────────────────────────────────────────────────

/**
 * A miniature of the cabinet's sign-in screen, drawn from the same switches that
 * are being edited — the point is that a switch is never saved blind.
 *
 * It is a sketch, not a replica: bars stand where the cabinet prints the
 * operator's own words and the customer's fields, because the panel cannot run
 * the cabinet's code and a pixel copy would drift the first time either side
 * changed. What it does show faithfully is the COMPOSITION: what is present,
 * what is gone, how wide the sheet is, and how tight its rhythm is.
 */
function EntryScreenPreview({
  caption,
  format = 'classic',
  side = 'left',
  visual = 'none',
  showLogo,
  showSubtitle,
  showCreateAccount,
  showProviders,
  showSupport,
  sheet,
  width,
  density,
}: {
  readonly caption: string
  readonly format?: 'classic' | 'split'
  readonly side?: 'left' | 'right'
  readonly visual?: EntryVisual
  readonly showLogo: boolean
  readonly showSubtitle: boolean
  readonly showCreateAccount: boolean
  readonly showProviders: boolean
  readonly showSupport: boolean
  readonly sheet: 'glass' | 'none'
  readonly width: 'narrow' | 'medium' | 'wide'
  readonly density: 'compact' | 'regular'
}) {
  const { t } = useTranslation()
  const column = width === 'narrow' ? 'w-[190px]' : width === 'wide' ? 'w-[290px]' : 'w-[240px]'
  const rhythm = density === 'compact' ? 'space-y-1.5 p-3' : 'space-y-2 p-4'
  const sheetSketch = (
    <div className={`flex min-w-0 max-w-full flex-col items-center gap-2 ${column}`}>
      {showLogo && <div className="h-6 w-6 rounded-md bg-primary/70" aria-hidden />}
      <div
        className={`w-full ${rhythm} ${sheet === 'glass' ? 'rounded-xl border bg-card/80 shadow-sm' : ''}`}
        data-testid="entry-screen-preview-sheet"
        data-sheet={sheet}
      >
        <div className="mx-auto h-2 w-2/3 rounded bg-foreground/70" aria-hidden />
        {showSubtitle && <div className="mx-auto h-1.5 w-3/4 rounded bg-foreground/30" aria-hidden />}
        <div className="h-5 rounded-md border bg-muted" aria-hidden />
        <div className="h-5 rounded-md border bg-muted" aria-hidden />
        <div className="h-6 rounded-full bg-primary" aria-hidden />
        <div className="flex gap-1.5">
          <div className="h-4 flex-1 rounded-full border bg-muted" aria-hidden />
          {showCreateAccount && <div className="h-4 flex-1 rounded-full border bg-muted" aria-hidden />}
        </div>
        {showProviders && (
          <div className="space-y-1.5">
            <div className="mx-auto h-1.5 w-2/3 rounded bg-foreground/20" aria-hidden />
            <div className="flex justify-center gap-1.5">
              <div className="h-5 w-5 rounded-full border bg-muted" aria-hidden />
              <div className="h-5 w-5 rounded-full border bg-muted" aria-hidden />
            </div>
          </div>
        )}
        {showSupport && <div className="mx-auto h-4 w-2/3 rounded-full border" aria-hidden />}
      </div>
    </div>
  )

  // The desktop pair: the same sheet sketch on one side, a stand-in for the
  // chosen visual on the other. The stand-in says WHICH visual it is, because
  // the panel cannot render the cabinet's WebGL planet or play the operator's
  // clip — and a silent grey box would read as "nothing was chosen".
  if (format === 'split') {
    const visualLabel =
      visual === 'media'
        ? t('settingsPage.entry.visualMedia', { defaultValue: 'Своё фото или клип' })
        : visual === 'brand'
          ? t('settingsPage.entry.visualBrand', { defaultValue: 'Знак и слоган' })
          : visual === 'effect'
            ? t('settingsPage.entry.visualEffect', { defaultValue: 'Эффект брендинга' })
            : t('settingsPage.entry.visualNone', { defaultValue: 'Ничего — только фон' })
    return (
      <div className="rounded-lg border bg-muted/40 p-4">
        <p className="mb-3 text-xs font-medium text-muted-foreground">{caption}</p>
        <div
          className={`flex items-center gap-4 ${side === 'right' ? 'flex-row-reverse' : ''}`}
          data-testid="entry-screen-preview-split"
          data-side={side}
          data-visual={visual}
        >
          <div className="flex min-w-0 max-w-[55%] justify-center">{sheetSketch}</div>
          <div
            className={`flex h-[200px] min-w-0 flex-1 items-center justify-center rounded-xl border p-2 text-center [overflow-wrap:anywhere] ${
              visual === 'none' ? 'border-dashed' : 'bg-card/60'
            }`}
            aria-hidden
          >
            {visual === 'globe' || visual === 'globe-mesh' || visual === 'dither' ? (
              <div
                className="aspect-square w-24 max-w-full rounded-full border border-primary/50"
                // The token is a WHOLE colour here, so it is mixed, never wrapped
                // in `hsl()` — the rule `theme-tokens.test.ts` enforces.
                style={{
                  background:
                    'radial-gradient(circle at 30% 30%, color-mix(in oklab, var(--primary) 22%, transparent), transparent 70%)',
                }}
              />
            ) : (
              <span className="text-xs text-muted-foreground">{visualLabel}</span>
            )}
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="rounded-lg border bg-muted/40 p-4">
      <p className="mb-3 text-xs font-medium text-muted-foreground">{caption}</p>
      <div className="flex justify-center">{sheetSketch}</div>
    </div>
  )
}

export function MultiSubTab({ settings }: { settings: AdminSettings | undefined }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const multiSub = settings?.multiSubscriptionSettings ?? {}

  const [enabled, setEnabled] = useState(multiSub.enabled ?? false)
  const [defaultMax, setDefaultMax] = useState(String(multiSub.defaultMaxSubscriptions ?? '1'))

  const mutation = useMutation({
    mutationFn: (data: MultiSubscriptionSettings) => api.patch('/admin/settings/platform', { multiSubscriptionSettings: data }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['admin', 'settings'] }); toast.success(t('settingsPage.multiSub.saved')) },
    onError: () => toast.error(t('settingsPage.multiSub.saveFailed')),
  })

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settingsPage.multiSub.title')}</CardTitle>
        <CardDescription>{t('settingsPage.multiSub.description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <Label>{t('settingsPage.multiSub.enable')}</Label>
            <p className="text-xs text-muted-foreground">{t('settingsPage.multiSub.enableHint')}</p>
          </div>
          <Switch
            checked={enabled}
            onCheckedChange={setEnabled}
            aria-label={t('settingsPage.multiSub.enable')}
          />
        </div>

        {enabled && (
          <div className="space-y-2 pl-4 border-l-2">
            <Label htmlFor="multi-sub-default-max">{t('settingsPage.multiSub.defaultMax')}</Label>
            <Input
              id="multi-sub-default-max"
              type="number" min="1" max="100"
              value={defaultMax}
              onChange={(e) => setDefaultMax(e.target.value)}
              className="w-32"
            />
            <p className="text-xs text-muted-foreground">{t('settingsPage.multiSub.defaultMaxHint')}</p>
          </div>
        )}

        <Button className="h-auto min-h-9 max-w-full whitespace-normal" onClick={() => mutation.mutate({ enabled, defaultMaxSubscriptions: parseInt(defaultMax) || 1 })} disabled={mutation.isPending}>
          {mutation.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Save className="h-4 w-4 mr-2" />}
          {t('settingsPage.multiSub.saveButton')}
        </Button>
      </CardContent>
    </Card>
  )
}
