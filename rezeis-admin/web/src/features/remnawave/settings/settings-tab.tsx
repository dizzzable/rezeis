/**
 * Settings tab — Remnawave-related operator settings.
 *
 * Cards:
 *   1. "Expired profile cleanup" — EDITABLE panel-managed policy: whether (and
 *      how many days after expiry) the panel deletes the upstream Remnawave
 *      profile. Stored in the panel's own Settings, not in Remnawave. Safe for
 *      multi-project panels (can be turned off entirely).
 *   2. "Subscription delivery" — read-only mirror of Remnawave's own config.
 *   3. "Node plugins" — installed plugins per node (read-only inventory).
 *
 * The delivery + plugins cards are read-only mirrors of Remnawave; only the
 * cleanup policy writes (and it writes to OUR Settings, never to Remnawave).
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Loader2, Plug, Trash2, Webhook } from 'lucide-react'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { CopyableId } from '@/components/ui/copyable-id'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

import { remnawaveApi, type RemnawaveCleanupSettings } from '../remnawave-api'
import { api } from '@/lib/api'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { winbackCleanupConflict } from '@/lib/winback-cleanup'
import { KEYS } from '../remnawave-query-keys'
import { TabHeader } from '../shared/tab-header'
import { getCleanupSettingsFormKey } from './cleanup-settings-form-key'
import { activeLocale, truncate } from '@/lib/utils'

export function SettingsTab() {
  const { t } = useTranslation()
  const { data: settings, isLoading: loadingSettings } = useQuery({
    queryKey: KEYS.subscriptionSettings,
    queryFn: remnawaveApi.getSubscriptionSettings,
  })
  const { data: plugins, isLoading: loadingPlugins } = useQuery({
    queryKey: KEYS.nodePlugins,
    queryFn: remnawaveApi.getNodePlugins,
  })

  return (
    <div className="space-y-4">
      <TabHeader
        title={t('remnaWavePage.tabs.settings')}
        subtitle={t('remnaWavePage.settings.subtitle')}
      />

      <CleanupCard />

      <WebhookHealthCard />

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-medium">{t('remnaWavePage.settings.delivery.title')}</CardTitle>
          <CardDescription className="text-xs">
            {settings?.profileTitle ?? t('remnaWavePage.catalog.settings.untitled')}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {loadingSettings ? (
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-hidden />
          ) : !settings ? (
            <p className="text-sm text-muted-foreground">{t('remnaWavePage.catalog.settings.empty')}</p>
          ) : (
            <div className="grid gap-2 text-sm sm:grid-cols-2">
              <Row label={t('remnaWavePage.settings.delivery.uuid')} value={<span className="font-mono text-[11px]">{settings.uuid}</span>} />
              <Row label={t('remnaWavePage.settings.delivery.supportLink')} value={settings.supportLink ?? '—'} />
              <Row label={t('remnaWavePage.settings.delivery.profileUpdate')} value={t('remnaWavePage.settings.delivery.everyHours', { hours: settings.profileUpdateInterval })} />
              <Row label={t('remnaWavePage.settings.delivery.serveJson')} value={settings.serveJsonAtBaseSubscription ? t('remnaWavePage.settings.delivery.on') : t('remnaWavePage.settings.delivery.off')} />
              <Row label={t('remnaWavePage.settings.delivery.profileWebpage')} value={settings.isProfileWebpageUrlEnabled ? t('remnaWavePage.settings.delivery.on') : t('remnaWavePage.settings.delivery.off')} />
              <Row label={t('remnaWavePage.settings.delivery.randomizeHosts')} value={settings.randomizeHosts ? t('remnaWavePage.settings.delivery.on') : t('remnaWavePage.settings.delivery.off')} />
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-sm font-medium">
            <Plug className="h-4 w-4 text-muted-foreground" aria-hidden />
            {t('remnaWavePage.settings.plugins.title')}
          </CardTitle>
          <CardDescription className="text-xs">
            {t('remnaWavePage.settings.plugins.description', { count: plugins?.length ?? 0 })}
          </CardDescription>
        </CardHeader>
        <CardContent className="px-0 pb-0">
          {loadingPlugins ? (
            <div className="flex h-24 items-center justify-center">
              <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-hidden />
            </div>
          ) : !plugins || plugins.length === 0 ? (
            <p className="px-6 pb-4 text-sm text-muted-foreground">{t('remnaWavePage.settings.plugins.empty')}</p>
          ) : (
            /* Plugin rows are `{ uuid, viewPosition, name, pluginConfig }` on
               both 2.7.4 and 2.8.0. The Version and Node columns read fields
               neither sends, and the Enabled badge read `enabled` — also not
               sent — so `Boolean(undefined)` rendered EVERY plugin as
               disabled. There is no enablement flag upstream to replace it
               with; what the panel does report is the plugin's position and
               whether it carries a config blob. */
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10 text-right">{t('remnaWavePage.settings.plugins.position')}</TableHead>
                  <TableHead>{t('remnaWavePage.settings.plugins.name')}</TableHead>
                  <TableHead className="text-right">{t('remnaWavePage.settings.plugins.config')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {plugins.map((p) => (
                  <TableRow key={p.uuid}>
                    <TableCell className="text-right tabular-nums text-xs text-muted-foreground">
                      {p.viewPosition}
                    </TableCell>
                    <TableCell>
                      <p className="font-medium">{p.name}</p>
                      <p className="font-mono text-[10px] text-muted-foreground/70">{truncate(p.uuid, 8)}</p>
                    </TableCell>
                    <TableCell className="text-right">
                      <Badge variant={p.hasConfig ? 'success' : 'outline'} className="px-2 text-[10px]">
                        {p.hasConfig
                          ? t('remnaWavePage.settings.plugins.configured')
                          : t('remnaWavePage.settings.plugins.configEmpty')}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

/**
 * Webhook health — the receiver address, whether a signing secret is set, and
 * whether anything has ever been delivered.
 *
 * These four facts used to live in `.env.example`, the README and the log
 * only, so an empty event feed could not be told apart from a panel that was
 * never configured or from payloads being refused for a wrong secret. The
 * refused counter is per-process (a refusal is a transport fact, not an
 * event), and says so where it is printed.
 */
function WebhookHealthCard() {
  const { t } = useTranslation()
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: KEYS.webhookHealth,
    queryFn: remnawaveApi.getWebhookHealth,
  })

  // The operator's own origin is the public base of this panel: the route is
  // served from it behind whatever proxy terminates TLS.
  const receiverUrl =
    data === undefined ? null : `${window.location.origin}${data.receiverPath}`

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm font-medium">
          <Webhook className="h-4 w-4 text-muted-foreground" aria-hidden />
          {t('remnaWavePage.settings.webhook.title')}
        </CardTitle>
        <CardDescription className="text-xs">
          {t('remnaWavePage.settings.webhook.subtitle')}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {isLoading ? (
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-hidden />
        ) : isError || data === undefined ? (
          <p className="text-sm text-muted-foreground">
            {t('remnaWavePage.settings.webhook.unavailable')}
            <Button variant="ghost" size="sm" className="ml-2 h-6 px-2 text-xs" onClick={() => void refetch()}>
              {t('remnaWavePage.settings.webhook.retry')}
            </Button>
          </p>
        ) : (
          <>
            <div className="space-y-1">
              <p className="text-xs uppercase tracking-wide text-muted-foreground">
                {t('remnaWavePage.settings.webhook.receiver')}
              </p>
              <CopyableId
                value={receiverUrl}
                label={t('remnaWavePage.settings.webhook.receiver')}
                maxLength={64}
                ellipsis="middle"
              />
              <p className="text-[11px] text-muted-foreground">
                {t('remnaWavePage.settings.webhook.receiverHint')}
              </p>
            </div>

            <div className="grid gap-2 text-sm sm:grid-cols-2">
              <Row
                label={t('remnaWavePage.settings.webhook.secret')}
                value={
                  <Badge variant={data.secretConfigured ? 'success' : 'outline'} className="px-2 text-[10px]">
                    {data.secretConfigured
                      ? t('remnaWavePage.settings.webhook.secretSet')
                      : t('remnaWavePage.settings.webhook.secretMissing')}
                  </Badge>
                }
              />
              <Row
                label={t('remnaWavePage.settings.webhook.lastEvent')}
                value={
                  data.lastEventAt !== null
                    ? `${new Date(data.lastEventAt).toLocaleString(activeLocale())}${
                        data.lastEventType !== null ? ` · ${data.lastEventType}` : ''
                      }`
                    : t('remnaWavePage.settings.webhook.never')
                }
              />
              <Row
                label={t('remnaWavePage.settings.webhook.eventsLastDay')}
                value={String(data.eventsLastDay)}
              />
              <Row
                label={t('remnaWavePage.settings.webhook.rejected')}
                value={
                  data.rejectedSinceStart === 0
                    ? t('remnaWavePage.settings.webhook.rejectedNone')
                    : t('remnaWavePage.settings.webhook.rejectedCount', {
                        count: data.rejectedSinceStart,
                        at: data.lastRejectedAt !== null
                          ? new Date(data.lastRejectedAt).toLocaleString(activeLocale())
                          : '—',
                      })
                }
              />
            </div>

            {data.failClosed ? (
              <p role="alert" className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                {t('remnaWavePage.settings.webhook.failClosed')}
              </p>
            ) : null}

            {data.rejectedSinceStart > 0 ? (
              <p role="alert" className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/5 p-2 text-xs text-amber-700 dark:text-amber-500">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                {t('remnaWavePage.settings.webhook.rejectedHint')}
              </p>
            ) : null}

            <p className="text-[11px] text-muted-foreground">
              {t('remnaWavePage.settings.webhook.deliveryHint')}
            </p>
          </>
        )}
      </CardContent>
    </Card>
  )
}

/**
 * Editable Remnawave expired-profile cleanup policy. Persisted in the panel's
 * Settings (NOT in Remnawave) — controls whether and how long after expiry the
 * panel deletes the upstream Remnawave profile. Important for multi-project
 * panels where deleting a profile could wipe another project's user.
 */
function CleanupCard() {
  const { data, isLoading } = useQuery({
    queryKey: KEYS.cleanupSettings,
    queryFn: remnawaveApi.getCleanupSettings,
  })

  return (
    <CleanupCardForm
      key={getCleanupSettingsFormKey(data)}
      initialSettings={data}
      isLoading={isLoading}
    />
  )
}

function CleanupCardForm({
  initialSettings,
  isLoading,
}: {
  initialSettings: RemnawaveCleanupSettings | undefined
  isLoading: boolean
}) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [deleteEnabled, setDeleteEnabled] = useState(initialSettings?.deleteEnabled ?? true)
  const [graceDays, setGraceDays] = useState(() => String(initialSettings?.graceDays ?? 3))
  // «Отсрочка отключения при автоплатеже»: the panel's own switch, ON unless
  // an operator switched it off (`autopay-grace.util.ts`).
  const [autopayGrace, setAutopayGrace] = useState(initialSettings?.autopayGrace ?? true)
  const autopayGraceMinutes = initialSettings?.autopayGraceMinutes ?? 120
  // «Возврат покупателя»: the reminders switched on that these values would
  // cut short — read as typed, before saving. The notifications page's own
  // query; an operator who cannot read it gets no warning.
  const { data: platformSettings } = useQuery({
    queryKey: adminQueryKeys.settings.all,
    queryFn: async () => (await api.get('/admin/settings')).data as { userNotifications?: Record<string, unknown> | null },
    retry: false,
  })
  const winbackConflict = winbackCleanupConflict(platformSettings?.userNotifications ?? {}, {
    deleteEnabled,
    graceDays: Math.max(0, Math.min(365, Math.trunc(Number(graceDays) || 0))),
  })

  const mutation = useMutation({
    mutationFn: () =>
      remnawaveApi.updateCleanupSettings({
        deleteEnabled,
        graceDays: Math.max(0, Math.min(365, Math.trunc(Number(graceDays) || 0))),
        autopayGrace,
      }),
    onSuccess: (next) => {
      queryClient.setQueryData(KEYS.cleanupSettings, next)
      toast.success(t('remnaWavePage.settings.cleanup.saved'))
    },
    onError: () => toast.error(t('remnaWavePage.settings.cleanup.error')),
  })

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm font-medium">
          <Trash2 className="h-4 w-4 text-muted-foreground" aria-hidden />
          {t('remnaWavePage.settings.cleanup.title')}
        </CardTitle>
        <CardDescription className="text-xs">
          {t('remnaWavePage.settings.cleanup.subtitle')}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {isLoading ? (
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-hidden />
        ) : (
          <>
            <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
              <div className="space-y-0.5">
                <Label className="text-sm font-medium">
                  {t('remnaWavePage.settings.cleanup.deleteLabel')}
                </Label>
                <p className="text-xs text-muted-foreground">
                  {t('remnaWavePage.settings.cleanup.deleteHint')}
                </p>
              </div>
              <Switch
                checked={deleteEnabled}
                onCheckedChange={setDeleteEnabled}
                aria-label={t('remnaWavePage.settings.cleanup.deleteLabel')}
              />
            </div>

            <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
              <div className="space-y-0.5">
                <Label htmlFor="cleanup-grace-days" className="text-sm font-medium">
                  {t('remnaWavePage.settings.cleanup.graceLabel')}
                </Label>
                <p className="text-xs text-muted-foreground">
                  {deleteEnabled
                    ? t('remnaWavePage.settings.cleanup.graceHint')
                    : t('remnaWavePage.settings.cleanup.disabledNote')}
                </p>
              </div>
              <Input
                id="cleanup-grace-days"
                type="number"
                min={0}
                max={365}
                value={graceDays}
                disabled={!deleteEnabled}
                onChange={(e) => setGraceDays(e.target.value)}
                className="w-24"
              />
            </div>

            <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
              <div className="space-y-0.5">
                <Label className="text-sm font-medium">
                  {t('remnaWavePage.settings.cleanup.autopayGraceLabel', {
                    defaultValue: 'Отсрочка отключения при автоплатеже',
                  })}
                </Label>
                <p className="text-xs text-muted-foreground">
                  {t('remnaWavePage.settings.cleanup.autopayGraceHint', {
                    minutes: autopayGraceMinutes,
                    defaultValue:
                      'Пока платёж автоплатежа в пути, профиль в Remnawave отключается на {{minutes}} мин позже оплаченного срока. Срок подписки, уведомления и истечение не меняются.',
                  })}
                </p>
              </div>
              <Switch
                checked={autopayGrace}
                onCheckedChange={setAutopayGrace}
                aria-label={t('remnaWavePage.settings.cleanup.autopayGraceLabel', {
                  defaultValue: 'Отсрочка отключения при автоплатеже',
                })}
              />
            </div>

            {winbackConflict !== null && (
              <p role="alert" className="text-xs text-amber-600 dark:text-amber-500">
                {t('remnaWavePage.settings.cleanup.winbackConflict', {
                  reminders: winbackConflict.cutShort
                    .map((key) => t(`remnaWavePage.settings.cleanup.winbackShort.${key}`))
                    .join(', '),
                  needed: winbackConflict.needed,
                })}
              </p>
            )}

            <div className="flex justify-end">
              <Button
                onClick={() => mutation.mutate()}
                disabled={mutation.isPending}
              >
                {mutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
                {t('remnaWavePage.settings.cleanup.save')}
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  )
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-xs uppercase tracking-wide text-muted-foreground">{label}</span>
      <span className="font-medium">{value}</span>
    </div>
  )
}
