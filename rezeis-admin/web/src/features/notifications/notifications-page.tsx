import { Fragment, useRef, useState } from 'react'
import { Link } from 'react-router'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useForm, type Resolver } from 'react-hook-form'
import type { TFunction } from 'i18next'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import {
  AlertTriangle,
  Bell,
  Edit2,
  Eye,
  FileText,
  Filter,
  Hash,
  Info,
  Loader2,
  Mail,
  Power,
  RotateCcw,
  Save,
  Send,
  Settings2,
  Shield,
  Smartphone,
  Sparkles,
  Users,
} from 'lucide-react'
import { toast } from 'sonner'

import { api } from '@/lib/api'
import { expectArray } from '@/lib/api-utils'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { EmojiPicker } from '@/features/broadcast/emoji-picker'
import { EmojiFieldOverlay } from '@/features/custom-emoji/emoji-field-overlay'
import { FadeIn } from '@/lib/motion'
import { PermissionGate } from '@/features/rbac'
import {
  reportTelegramTest,
  type TelegramTestResult,
} from './telegram-test-toast'
import { ConnectHelpCard } from './connect-help-card'
import { WinbackCleanupWarning } from './winback-cleanup-warning'
import { isUserNotificationOn, WINBACK_NOTIFICATION_KEYS } from '@/lib/winback-cleanup'
import { NOTIFICATION_TEMPLATES_ANCHOR } from './connect-help-view'
import { TemplatePreviewDialog, type TemplatePreviewDraft } from './template-preview-dialog'

// ── Types ────────────────────────────────────────────────────────────────────

interface NotificationTemplate {
  id: string
  type: string
  title: string
  body: string
  /**
   * The English copy the template has always carried and this dialog could not
   * edit — it sent `{ title, body }` and nothing else, so an English customer
   * got the Russian text and only the bot-map editor could change it.
   */
  titleEn?: string | null
  bodyEn?: string | null
  isActive: boolean
  /** No code path sends this type (B4). Absent from an older panel. */
  neverSent?: boolean
  /** Also mailed to customers with a verified address (B35). Absent from an older panel. */
  mailable?: boolean
}

// ── Label keys ───────────────────────────────────────────────────────────────

const USER_NOTIFICATION_KEYS = [
  'expires_in_3_days',
  'expires_in_2_days',
  'expires_in_1_days',
  // The last hours (the owner, 17.10.2026): 3 hours and 1 hour before the
  // end. OFF until switched on (`isUserNotificationOn`).
  'expires_in_3_hours',
  'expires_in_1_hour',
  'expired',
  'limited',
  // «Трафик второй части закончился» (the owner, 29.11): a subscription of two
  // parts spent the traffic of its second one — only the servers of that part
  // stopped, the subscription itself is running. Its own switch, because the
  // parts run out at different times and the one still working is what the
  // customer paid for.
  'second_part_limited',
  'expired_1_day_ago',
  // «Возврат покупателя» (the owner, 15.10.2026): a customer who paid and has
  // not come back, 3, 7 and 14 days after the end. OFF until switched on
  // (`isUserNotificationOn`), and only arriving while the Remnawave clean-up
  // has not deleted the subscription — `WinbackCleanupWarning` says when it
  // would.
  'expired_3_days_ago',
  'expired_7_days_ago',
  'expired_14_days_ago',
  // A dated add-on three days before its end and at it: traffic, traffic that
  // ends with the traffic reset, then devices with ADDON_DEVICE_CLEANUP_AUTO
  // off and on — the sender picks by the add-on and the flag.
  'addon_ends_in_3_days',
  'addon_ended',
  'addon_reset_ends_in_3_days',
  'addon_reset_ended',
  'addon_devices_ends_in_3_days',
  'addon_devices_ended',
  'addon_devices_auto_ends_in_3_days',
  'addon_devices_auto_ended',
  // A paid add-on that could not be applied: the subscription was no longer
  // active when the payment arrived. What happens to the money is decided by
  // the operator, never automatically.
  'addon_not_applied',
  // The same notice for any other reason: paid after the add-on end, no term,
  // no end, a catalogue value that adds nothing.
  'addon_not_applied_other',
  // The first automatic SBP charge (Antilopay) did not go through, so the plan
  // was not given: renewing a subscription the customer has («Продлить
  // подписку»), and making a new one («Оформить подписку»).
  'autopay_first_charge_failed',
  'autopay_first_charge_failed_new',
  'referral_attached',
  'referral_reward',
  'referral_qualified',
  'points_cashback_credited',
  // Contests (29.10.2026): the announcement when one opens, then each
  // result for every entrant — a prize credited, a prize an operator hands over, or
  // not this time. Sent by `ContestNoticeService`. Leaderboards (30.10.2026)
  // add their own announcement, a place without a prize, a prize waiting for an
  // operator check, and the word when that check pays it.
  'contest_started',
  'contest_leaderboard_started',
  'contest_won',
  'contest_won_manual',
  'contest_won_review',
  'contest_prize_issued',
  'contest_lost',
  'contest_rank',
  // One reminder a day before the end, when the operator ticks it.
  'contest_reminder',
  'contest_reminder_holding',
  'contest_reminder_chasing',
  'partner_referral_registered',
  'partner_earning',
  'partner_withdrawal_request_created',
  'partner_withdrawal_under_review',
  'partner_withdrawal_completed',
  'partner_withdrawal_rejected',
  // Advertising decisions the partner is told about. Listed here so the
  // operator can EDIT them: this array is the tick-box list, and a type
  // missing from it is a template nobody can find.
  'advertising.request_countered',
  'advertising.request_rejected',
  'advertising.request_activated',
] as const

function noticeGroup(key: typeof USER_NOTIFICATION_KEYS[number]): 'addons' | 'payments' | 'rewards' | 'contests' | 'partners' | 'advertising' | 'subscriptions' {
  if (key.startsWith('addon_')) return 'addons'
  if (key.startsWith('autopay_')) return 'payments'
  if (key.startsWith('referral_') || key.startsWith('points_')) return 'rewards'
  if (key.startsWith('contest_')) return 'contests'
  if (key.startsWith('partner_')) return 'partners'
  if (key.startsWith('advertising.')) return 'advertising'
  return 'subscriptions'
}

const EVENT_CATEGORIES = ['USER', 'AUTH', 'SUBSCRIPTION', 'DEVICE', 'PAYMENT', 'REFERRAL', 'PARTNER', 'PROMOCODE', 'SUPPORT', 'FRAUD', 'NODE', 'REMNAWAVE', 'SYSTEM'] as const

/**
 * Catalog of deliverable event types grouped by category. Mirrors the backend
 * `EVENT_TYPES` map — used by the per-event delivery selection UI. Event types
 * are stable machine identifiers, shown verbatim (as <code>) alongside the
 * translated category headers.
 */
const EVENT_TYPE_CATALOG: Readonly<Record<string, readonly string[]>> = {
  USER: [
    'user.registered', 'user.web_registered', 'user.blocked', 'user.unblocked',
    'user.deleted', 'user.telegram_linked', 'user.email_linked',
    'user.first_traffic', 'user.accounts_merged', 'user.points_adjusted',
    'user.pwa_installed',
    // Points cashback for a paid purchase: credited, taken back on a refund,
    // or skipped for a reason the operator can fix (no price in the default
    // currency, a catalogue row that is gone).
    'points.cashback_credited', 'points.cashback_reversed', 'points.cashback_skipped',
  ],
  // `user.role_changed` is grouped HERE, not under its `user.` namespace: it is
  // about the authority of an ADMIN, and the panel emits it with category AUTH
  // — which is the topic the card is delivered to. Listing it beside the
  // subscriber events would send an operator looking for it in the wrong
  // place. The tick-box itself is keyed by the type string, so a selection
  // made before this move is unaffected.
  //
  // NO SINGLE QUOTES IN THIS LITERAL, not even in a comment and not even as an
  // apostrophe. `system-event-registry.spec.ts` reads the catalogue by matching
  // every single-quoted string between these braces, so one stray quote pairs
  // with the next real entry and swallows everything in between. The spec does
  // catch it — as a short parse, several tests away from the comment that
  // caused it.
  AUTH: [
    'auth.web_login', 'auth.password_changed', 'auth.password_recovery',
    'user.role_changed',
  ],
  SUBSCRIPTION: [
    'subscription.created', 'subscription.renewed', 'subscription.upgraded',
    'subscription.expired', 'subscription.deleted', 'subscription.synced',
    'subscription.trial_granted',
    // Помощь с подключением decided about a customer whose VPN never connected.
    // One card per such subscription, and only while the automatic help is on.
    'subscription.not_connected',
  ],
  DEVICE: [
    'user_hwid_revoked',
    // Forwarded from the panel: a hardware device was attached to / detached
    // from a profile (D6). Delivered to whoever ticks them.
    'user_hwid_devices.added', 'user_hwid_devices.deleted',
  ],
  PAYMENT: [
    'payment.checkout_created', 'payment.completed', 'payment.failed',
    'payment.expired', 'payment.webhook_received',
    // Money that came back, came short, or is stuck. Every one of these was
    // registered on the backend by the feature that emits it and never
    // reached this list, so in `selected` mode none of them was deliverable.
    'payment.refunded', 'payment.refund_partial', 'payment.amount_mismatch',
    'payment.notified_amount_short', 'payment.fulfillment_recovered',
    // A trial conversion paid after another payment converted the trial:
    // received, not applied, to be refunded. Also delivered to whoever ticked
    // payment.completed, which it used to be raised as. Its refund comes as
    // payment.withheld_refunded, also delivered to whoever ticked
    // payment.refunded, payment.refund_partial or payment.withheld.
    'payment.withheld', 'payment.withheld_refunded',
    // A chargeback on an autopay charged several times, which names no payment
    // of ours: the autopay ended, the charge to find by hand. Also delivered to
    // whoever ticked payment.refunded or payment.refund_partial.
    'payment.chargeback_unmatched',
    // A refund the provider declined: no money went back. Operator-only;
    // also delivered to whoever ticked payment.refunded or payment.refund_partial.
    'payment.refund_declined',
    'payment.method_saved', 'payment.method_unbound', 'payment.method_autopay_updated',
    // An operator ended a customer autopay from the user card, without a
    // refund. Operator-only; also delivered to whoever ticked
    // payment.method_autopay_updated.
    'payment.autopay_stopped_by_operator',
    // Antilopay refused repeat charges (errors 29, 30), or took a charge of a
    // subscription the panel cannot place. Operator-only; also delivered to
    // whoever ticked payment.failed or payment.amount_mismatch.
    'payment.autopay_attention', 'payment.late_success',
    'payment.autopay_confirmation_required',
    // The shop is behind on its tax paperwork: the last attempt to file a
    // receipt failed, so a paid order is undeclared. Operator-only.
    'payment.receipt_failed',
    // The panel's per-node billing reminders (D6): upcoming, due, overdue.
    'crm.infra_billing_node_payment_in_7_days', 'crm.infra_billing_node_payment_in_48hrs',
    'crm.infra_billing_node_payment_in_24hrs', 'crm.infra_billing_node_payment_due_today',
    'crm.infra_billing_node_payment_overdue_24hrs', 'crm.infra_billing_node_payment_overdue_48hrs',
    'crm.infra_billing_node_payment_overdue_7_days',
    // Grouped here, not under SUBSCRIPTION, because its emit site passes
    // category PAYMENT — which is what picks the Telegram topic it lands in.
    'trial.claim_late_success_over_cap',
  ],
  REFERRAL: ['referral.attached', 'referral.qualified', 'referral.reward_issued', 'referral.manual_attached'],
  PARTNER: [
    'partner.created', 'partner.activated', 'partner.deactivated', 'partner.earning',
    'partner.withdrawal_requested', 'partner.withdrawal_approved',
    'partner.withdrawal_rejected', 'partner.balance_adjusted',
    // Emitted with category PARTNER by PartnerBalancePaymentService when a
    // debit could not be refunded — the partner is short until someone acts.
    'partner.balance_refund_failed',
  ],
  PROMOCODE: ['promocode.activated', 'promocode.created', 'promocode.depleted', 'promocode.archived'],
  SUPPORT: [
    'support.ticket_created', 'support.ticket_user_reply',
    // The AI assistant handed a ticket to a person — the one moment the
    // operators hear about a thread it led. Also delivered to whoever ticked
    // support.ticket_created or support.ticket_user_reply.
    'support.ticket_handed_off',
    // A contest ended with prizes an operator has to hand over or check.
    'contest.prizes_pending',
  ],
  FRAUD: [
    'fraud.signal_opened', 'fraud.connections_dropped',
    // The suppression side of anti-fraud. `candidate_exempted` is the one that
    // matters most here: it is the only notice an operator gets that a detector
    // has stopped reporting somebody, and it fires once per exemption, not per run.
    'fraud.candidate_exempted', 'fraud.exemption_granted', 'fraud.exemption_revoked',
    // The lifecycle of a signal after it opens — including the status changes
    // an operator makes by hand. `fraud.signal_transitioned` used to be ticked
    // from the System group because its emit site passed category SYSTEM; both
    // sides now say FRAUD, so the card and its tick-box live together.
    'fraud.signal_escalated', 'fraud.signal_severity_receded', 'fraud.signals_auto_resolved',
    'fraud.signal_transitioned',
    // The panel's torrent blocker filed a report about a profile (D6).
    'torrent_blocker.report',
  ],
  NODE: [
    'node.connection_lost', 'node.connection_restored', 'node.created',
    'node.modified', 'node.enabled', 'node.disabled', 'node.traffic_notify',
    'node.geo_concentration',
    // A node that is GONE, not merely switched off (D6).
    'node.deleted',
  ],
  REMNAWAVE: [
    'remnawave.user.first_connected', 'remnawave.user.expired', 'remnawave.user.limited',
    'remnawave.user.expire_soon', 'remnawave.user.enabled', 'remnawave.user.disabled',
    'remnawave.user.traffic_reset', 'remnawave.user.bandwidth_threshold', 'remnawave.panel.started',
    // The second part of a subscription of two parts: its traffic ran out, or
    // crossed a threshold — types of their own, so a pop-up bound to the
    // subscription-wide «Трафик исчерпан» is not raised by one part (29.11).
    'remnawave.user.second_part_limited', 'remnawave.user.second_part_bandwidth_threshold',
    'remnawave.hwid_average_high',
    // The panel's own door and credentials, forwarded from its webhook (D6).
    'service.login_attempt_failed', 'service.login_attempt_success',
    'service.api_token_created', 'service.api_token_deleted',
    'service.subpage_config_changed',
  ],
  SYSTEM: [
    'system.startup', 'system.backup_completed',
    // The backup-staleness watchdog, not a backup run: raised hourly when no
    // successful backup exists inside the configured interval. Without this
    // tick-box the type was registered but undeliverable in `selected` mode.
    'system.backup_stale',
    // The backup volume is nearly full, and the hourly sweep that repaired
    // stuck records and orphaned archives.
    'system.disk_low', 'system.backup_reconciled',
    'system.broadcast_sent', 'system.error',
    'system.remnawave_sync', 'settings.email.updated', 'notification.template.created',
    'notification.template.updated', 'notification.template.deleted', 'notification.template.seeded',
    'system.restore_completed', 'system.bulk_users_executed', 'system.web_push_unconfigured',
    'broadcast.started', 'broadcast.batch_completed', 'broadcast.channel_post_undelivered',
    'import.completed', 'import.failed', 'import.plan_assigned', 'import.sync_enqueued',
    'plan.retired_removed',
    'automation.telegram_notify', 'automation.custom', 'client.error', 'reiwa.error',
    'reiwa.relay_undelivered', 'reiwa.cabinet_behind', 'telegram.direct_undelivered',
  ],
}

/** Flat list of every catalog event type. */
const ALL_EVENT_TYPES: readonly string[] = EVENT_CATEGORIES.flatMap((c) => EVENT_TYPE_CATALOG[c] ?? [])

/**
 * Catch-all tick-box: "and everything not in the list above".
 *
 * Deliberately NOT part of EVENT_TYPE_CATALOG — it is not an event type, so it
 * must not be swept up by "select all", by the default selection, or by the
 * registry spec that holds the catalogue equal to the backend's EVENT_TYPES.
 *
 * Mirrors `UNREGISTERED_EVENTS_SENTINEL` in
 * `src/common/services/telegram-delivery-target.util.ts`; the two are held
 * equal by `test/unregistered-event-delivery.spec.ts`. Covers the producers
 * that choose their type at runtime (the automations `system_event` action
 * with an explicit `type`, and the reiwa `/internal/events` ingest), which can
 * never appear as a tick-box of their own and were therefore undeliverable in
 * `selected` mode. Absent from a saved selection = off.
 */
const UNREGISTERED_EVENTS_SENTINEL = '*unregistered'

/**
 * Error-report generation modes, in the order the operator reads them.
 * Mirrors `ERROR_REPORT_MODES` in `update-telegram-delivery.dto.ts` — the
 * PATCH rejects anything else.
 */
const ERROR_REPORT_MODES = ['off', 'manual', 'auto'] as const

/**
 * One-line plain-text preview of a template body.
 *
 * The ellipsis is appended only when the cut actually removed something — it
 * used to be unconditional, and most bodies are shorter than the cut, so they
 * read as truncated when nothing had been dropped.
 */
function bodyPreview(body: string, max: number): string {
  const text = body.replace(/<[^>]+>/g, '')
  return text.length > max ? `${text.slice(0, max)}…` : text
}

// ── Main Page ────────────────────────────────────────────────────────────────

export default function NotificationsPage() {
  const { t } = useTranslation()

  return (
    <div className="space-y-6">
      <FadeIn>
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
            <Bell className="h-6 w-6" /> {t('notificationsPage.title')}
          </h1>
          <p className="text-muted-foreground">
            {t('notificationsPage.subtitle')}
          </p>
        </div>
      </FadeIn>

      {/* There was a «Системные» tab between these two: twelve switches saved
          into `systemNotifications` that nothing in the panel or the cabinet
          ever read, so turning one off changed nothing. What an operator
          actually chooses is which event types reach the Telegram group, and
          that is the event list inside «Доставка в Telegram» — the note below
          sends them there instead of leaving a dead control in its place. */}
      <Tabs defaultValue="user">
        <TabsList className="flex-wrap">
          <TabsTrigger value="user" className="gap-1.5">
            <Users className="h-3.5 w-3.5" />
            {t('notificationsPage.tabs.user')}
          </TabsTrigger>
          <TabsTrigger value="settings" className="gap-1.5">
            <Settings2 className="h-3.5 w-3.5" />
            {t('notificationsPage.tabs.settings')}
          </TabsTrigger>
        </TabsList>

        <p className="mt-2 flex items-start gap-1.5 text-xs text-muted-foreground">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {t('notificationsPage.operatorCardsHint')}
        </p>

        <TabsContent value="user" className="pt-4">
          <UserNotificationsTab />
        </TabsContent>

        <TabsContent value="settings" className="pt-4">
          <DeliverySettingsTab />
        </TabsContent>
      </Tabs>
    </div>
  )
}

// ── User Notifications Tab ───────────────────────────────────────────────────

function UserNotificationsTab() {
  const [search, setSearch] = useState('')
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [editTemplate, setEditTemplate] = useState<NotificationTemplate | null>(null)
  // D2: the preview dialog — of a stored template from the list, or of the
  // edit dialog's unsaved text (`previewDraft`).
  const [previewTarget, setPreviewTarget] = useState<NotificationTemplate | null>(null)
  const [previewDraft, setPreviewDraft] = useState<TemplatePreviewDraft | undefined>(undefined)
  const [editTitle, setEditTitle] = useState('')
  const [editBody, setEditBody] = useState('')
  // The same two fields in English and the active flag. The panel replaces the
  // bot-map-only editor; without them the operator could not fix an English
  // letter from this screen at all.
  const [editTitleEn, setEditTitleEn] = useState('')
  const [editBodyEn, setEditBodyEn] = useState('')
  const [editIsActive, setEditIsActive] = useState(true)
  const titleRef = useRef<HTMLInputElement>(null)
  const bodyRef = useRef<HTMLTextAreaElement>(null)

  function insertIntoTitle(emoji: string): void {
    const el = titleRef.current
    if (!el) {
      setEditTitle((prev) => prev + emoji)
      return
    }
    const start = el.selectionStart ?? editTitle.length
    const end = el.selectionEnd ?? editTitle.length
    const next = editTitle.slice(0, start) + emoji + editTitle.slice(end)
    setEditTitle(next)
    requestAnimationFrame(() => {
      el.focus()
      const caret = start + emoji.length
      el.setSelectionRange(caret, caret)
    })
  }

  function insertIntoBody(emoji: string): void {
    const el = bodyRef.current
    if (!el) {
      setEditBody((prev) => prev + emoji)
      return
    }
    const start = el.selectionStart ?? editBody.length
    const end = el.selectionEnd ?? editBody.length
    const next = editBody.slice(0, start) + emoji + editBody.slice(end)
    setEditBody(next)
    requestAnimationFrame(() => {
      el.focus()
      const caret = start + emoji.length
      el.setSelectionRange(caret, caret)
    })
  }

  const { data: settings, isLoading: settingsLoading } = useQuery({
    queryKey: adminQueryKeys.settings.all,
    queryFn: async () => (await api.get('/admin/settings')).data,
  })

  const { data: templates } = useQuery({
    queryKey: adminQueryKeys.notifications.templates,
    queryFn: async () =>
      expectArray<NotificationTemplate>((await api.get('/admin/notifications/templates')).data),
  })

  const notifSettings = (settings?.userNotifications ?? {}) as Record<string, boolean>

  const toggleMutation = useMutation({
    mutationFn: (data: { userNotifications: Record<string, boolean> }) =>
      api.patch('/admin/settings/notifications', data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: adminQueryKeys.settings.all })
      toast.success(t('notificationsPage.toasts.settingUpdated'))
    },
    onError: () => toast.error(t('notificationsPage.toasts.settingFailed')),
  })

  const updateTemplateMutation = useMutation({
    mutationFn: (data: {
      id: string
      title: string
      body: string
      titleEn: string
      bodyEn: string
      isActive: boolean
    }) =>
      api.patch(`/admin/notifications/templates/${data.id}`, {
        title: data.title,
        body: data.body,
        // Empty string clears the translation: the renderer falls back to the
        // Russian copy, which is what an operator means by "delete it".
        titleEn: data.titleEn,
        bodyEn: data.bodyEn,
        isActive: data.isActive,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: adminQueryKeys.notifications.templates })
      setEditTemplate(null)
      toast.success(t('notificationsPage.toasts.templateUpdated'))
    },
    onError: () => toast.error(t('notificationsPage.toasts.templateFailed')),
  })

  /**
   * Rewrites one template back to the shipped default.
   *
   * Seeding cannot do this: it inserts what is missing and never touches an
   * existing row, which is right for something that runs on every boot but
   * means a template whose DEFAULT changes reaches new installs only. Every
   * install that has ever booted keeps the old copy, with no way to see the
   * new one short of retyping it.
   *
   * Per template and confirmed, because it is the one action here that
   * discards authored copy.
   */
  const restoreDefaultMutation = useMutation({
    mutationFn: (id: string) =>
      api.post(`/admin/notifications/templates/${id}/restore-default`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'notification-templates'] })
      toast.success(t('notificationsPage.toasts.restoreSuccess'))
    },
    onError: () => toast.error(t('notificationsPage.toasts.restoreFailed')),
  })

  const seedMutation = useMutation({
    mutationFn: () => api.post('/admin/notifications/templates/seed'),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: adminQueryKeys.notifications.templates })
      toast.success(t('notificationsPage.toasts.seedSuccess'))
    },
    onError: () => toast.error(t('notificationsPage.toasts.seedFailed')),
  })

  // The flipped key alone: the server merges it into what is stored, and a
  // copy of the loaded map would write back switches changed since it loaded.
  function handleToggle(key: string, current: boolean) {
    toggleMutation.mutate({
      userNotifications: { [key]: !current },
    })
  }

  if (settingsLoading) return <Skeleton className="h-64 w-full" />

  const term = search.trim().toLowerCase()
  const rows = USER_NOTIFICATION_KEYS.map((key) => ({
    key,
    group: noticeGroup(key),
    label: t(String(`notificationsPage.userLabels.${key}`), { defaultValue: key }),
  })).filter(({ key, label }) => !term || key.includes(term) || label.toLowerCase().includes(term))
  const lastWinback = rows.filter(({ key }) => WINBACK_NOTIFICATION_KEYS.some((type) => type === key)).at(-1)
  const groupLabels = {
    subscriptions: t('notificationsPage.groups.subscriptions', { defaultValue: 'Срок и трафик подписки' }),
    addons: t('notificationsPage.groups.addons', { defaultValue: 'Дополнительные услуги' }),
    payments: t('notificationsPage.groups.payments', { defaultValue: 'Автоплатежи' }),
    rewards: t('notificationsPage.groups.rewards', { defaultValue: 'Приглашения и бонусы' }),
    contests: t('notificationsPage.groups.contests', { defaultValue: 'Конкурсы' }),
    partners: t('notificationsPage.groups.partners', { defaultValue: 'Партнёрская программа' }),
    advertising: t('notificationsPage.groups.advertising', { defaultValue: 'Реклама' }),
  }
  const searchLabel = t('notificationsPage.userNotifications.find', { defaultValue: 'Поиск по названию или коду' })

  return (
    <div className="space-y-6">
      {/* «Помощь с подключением»: its own switches, stored apart from the map
          below (that map reads an absent key as ON and keeps booleans only). */}
      <ConnectHelpCard />

      {/* Toggles */}
      <Card>
        <CardHeader>
          <CardTitle>{t('notificationsPage.userNotifications.title')}</CardTitle>
          <CardDescription>
            {t('notificationsPage.userNotifications.description')}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <Input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
            aria-label={searchLabel}
            placeholder={searchLabel}
          />
          {rows.length === 0 && (
            <p role="status" className="py-4 text-center text-sm text-muted-foreground">
              {t('notificationsPage.userNotifications.noResults', { defaultValue: 'Уведомления не найдены' })}
            </p>
          )}
          {rows.map(({ key, label, group }, index) => {
            // Absent is ON, but for the «Возврат покупателя» reminders: OFF
            // until switched on, exactly as the server reads it.
            const enabled = isUserNotificationOn(notifSettings, key)
            const example = term && templates?.find((template) => template.type === key)
            return (
              <Fragment key={key}>
                {rows[index - 1]?.group !== group && (
                  <h3 className="border-t pt-4 text-sm font-semibold">{groupLabels[group]}</h3>
                )}
                <div className="flex items-center justify-between gap-3 py-1">
                  <div className="min-w-0 [overflow-wrap:anywhere]">
                    <Label htmlFor={`notice-${key}`} className="cursor-pointer text-sm">{label}</Label>
                    <p className="text-[11px] text-muted-foreground font-mono">{key}</p>
                  </div>
                  {example && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="ml-auto shrink-0"
                      aria-label={t('notificationsPage.userNotifications.preview', { defaultValue: 'Предпросмотр «{{label}}»', label })}
                      onClick={() => {
                        setPreviewDraft(undefined)
                        setPreviewTarget(example)
                      }}
                    >
                      <Eye aria-hidden className="h-4 w-4" />
                    </Button>
                  )}
                  <Switch id={`notice-${key}`} checked={enabled} onCheckedChange={() => handleToggle(key, enabled)} />
                </div>
                {key === 'expires_in_1_hour' && (
                  <p className="text-xs text-muted-foreground">{t('notificationsPage.lastHours.hint')}</p>
                )}
                {/* Right under the last «Возврат» switch: who they reach, and
                    the reminders the Remnawave clean-up would cut short. */}
                {key === lastWinback?.key && (
                  <>
                    <p className="text-xs text-muted-foreground">{t('notificationsPage.winback.hint')}</p>
                    <WinbackCleanupWarning toggles={notifSettings} />
                  </>
                )}
              </Fragment>
            )
          })}
        </CardContent>
      </Card>

      {/* Templates */}
      <Card id={NOTIFICATION_TEMPLATES_ANCHOR}>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>{t('notificationsPage.templates.title')}</CardTitle>
              <CardDescription>
                {t('notificationsPage.templates.description')}
              </CardDescription>
            </div>
            <Button variant="outline" size="sm" onClick={() => seedMutation.mutate()} disabled={seedMutation.isPending}>
              <Sparkles className="h-4 w-4 mr-1" />
              {t('notificationsPage.templates.seedButton')}
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {!templates || templates.length === 0 ? (
            <div className="flex flex-col items-center gap-3 py-12 text-muted-foreground">
              <Bell className="h-10 w-10 opacity-30" />
              <p>{t('notificationsPage.templates.empty')}</p>
            </div>
          ) : (
            <div className="space-y-2">
              {templates.map((tpl) => (
                <div key={tpl.id} className="flex flex-col items-stretch justify-between gap-2 rounded-md border px-4 py-3 lg:flex-row lg:items-center">
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="outline" className="max-w-full whitespace-normal font-mono text-[10px] [overflow-wrap:anywhere]">{tpl.type}</Badge>
                      {/* B4: editing a type nothing sends changed nothing, and
                          the list did not say so. */}
                      {tpl.neverSent === true && (
                        <Badge
                          variant="secondary"
                          className="text-[10px]"
                          data-testid="template-never-sent"
                          title={t('notificationsPage.templates.neverSentHint', {
                            defaultValue: 'Ни один сценарий панели или бота не отправляет уведомление этого типа. Текст можно править, но клиент его не получит.',
                          })}
                        >
                          {t('notificationsPage.templates.neverSentBadge', { defaultValue: 'не отправляется' })}
                        </Badge>
                      )}
                      {/* B35: which types also reach the inbox — the closed list
                          the email leg reads. */}
                      {tpl.mailable === true && tpl.neverSent !== true && (
                        <Badge
                          variant="outline"
                          className="text-[10px]"
                          data-testid="template-mailable"
                          title={t('notificationsPage.templates.mailableHint', {
                            defaultValue: 'Когда включена отправка уведомлений клиентам на почту, это уведомление уходит и письмом — тем, у кого подтверждён адрес.',
                          })}
                        >
                          <Mail className="h-3 w-3 mr-1" />
                          {t('notificationsPage.templates.mailableBadge', { defaultValue: 'и на почту' })}
                        </Badge>
                      )}
                      <span className="text-sm font-medium truncate">{tpl.title}</span>
                    </div>
                    <p className="text-xs text-muted-foreground mt-0.5 truncate max-w-lg">
                      {bodyPreview(tpl.body, 80)}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setPreviewDraft(undefined)
                        setPreviewTarget(tpl)
                      }}
                    >
                      <Eye className="h-3.5 w-3.5 mr-1" />{' '}
                      {t('notificationsPage.templates.previewButton', { defaultValue: 'Предпросмотр' })}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={restoreDefaultMutation.isPending}
                      onClick={() => {
                        if (!window.confirm(t('notificationsPage.templates.restoreConfirm'))) return
                        restoreDefaultMutation.mutate(tpl.id)
                      }}
                    >
                      <RotateCcw className="h-3.5 w-3.5 mr-1" />{' '}
                      {t('notificationsPage.templates.restoreButton')}
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => {
                      setEditTemplate(tpl)
                      setEditTitle(tpl.title)
                      setEditBody(tpl.body)
                      setEditTitleEn(tpl.titleEn ?? '')
                      setEditBodyEn(tpl.bodyEn ?? '')
                      setEditIsActive(tpl.isActive)
                    }}>
                      <Edit2 className="h-3.5 w-3.5 mr-1" /> {t('notificationsPage.templates.editButton')}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <TemplatePreviewDialog
        template={previewTarget}
        draft={previewDraft}
        onClose={() => {
          setPreviewTarget(null)
          setPreviewDraft(undefined)
        }}
      />

      {/* Edit template dialog */}
      <Dialog open={!!editTemplate} onOpenChange={(v) => !v && setEditTemplate(null)}>
        <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t('notificationsPage.templates.editDialogTitle', { type: editTemplate?.type })}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            {/* Both fields hold `:slug:` shortcodes, and the operator has to be
                able to read what the notification will look like. The layer
                draws them and steps aside on focus; the value it renders is the
                one that goes to the server, untouched. The picker moves into
                `adornment` because it is positioned against the FIELD — left
                outside, it would sit against the wrapper instead. */}
            <div className="space-y-1.5">
              <Label>{t('notificationsPage.templates.titleLabel')}</Label>
              <EmojiFieldOverlay
                value={editTitle}
                overlayClassName="pr-9"
                adornment={
                  <div className="absolute right-1 top-1/2 -translate-y-1/2">
                    <EmojiPicker onSelect={insertIntoTitle} ariaLabel={t('notificationsPage.templates.titleLabel')} />
                  </div>
                }
              >
                <Input
                  ref={titleRef}
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="pr-9"
                />
              </EmojiFieldOverlay>
            </div>
            <div className="space-y-1.5">
              <Label>{t('notificationsPage.templates.bodyLabel')}</Label>
              <EmojiFieldOverlay
                value={editBody}
                multiline
                overlayClassName="font-mono text-xs pr-9"
                adornment={
                  <div className="absolute right-1.5 top-1.5">
                    <EmojiPicker onSelect={insertIntoBody} ariaLabel={t('notificationsPage.templates.bodyLabel')} />
                  </div>
                }
              >
                <Textarea
                  ref={bodyRef}
                  value={editBody}
                  onChange={(e) => setEditBody(e.target.value)}
                  className="font-mono text-xs min-h-32 pr-9"
                />
              </EmojiFieldOverlay>
              <p className="text-[10px] text-muted-foreground">
                {t('notificationsPage.templates.bodyHint')}
              </p>
            </div>

            {/* ── ENGLISH (optional) ─────────────────────────────────────
                The template has carried `titleEn`/`bodyEn` since it was
                seeded, and this dialog never sent them — so an English
                customer got the Russian copy and only the bot-map editor
                could change it. Empty means "fall back to Russian". */}
            <div className="space-y-1.5">
              <Label>{t('notificationsPage.templates.titleEnLabel')}</Label>
              <Input
                value={editTitleEn}
                onChange={(e) => setEditTitleEn(e.target.value)}
                placeholder={t('notificationsPage.templates.titleEnPlaceholder')}
              />
            </div>
            <div className="space-y-1.5">
              <Label>{t('notificationsPage.templates.bodyEnLabel')}</Label>
              <Textarea
                value={editBodyEn}
                onChange={(e) => setEditBodyEn(e.target.value)}
                placeholder={t('notificationsPage.templates.bodyEnPlaceholder')}
                className="font-mono text-xs min-h-24"
              />
            </div>
            <div className="flex items-center justify-between gap-3">
              <div>
                <Label htmlFor="template-active" className="text-sm font-normal">
                  {t('notificationsPage.templates.activeLabel')}
                </Label>
                <p className="text-xs text-muted-foreground">
                  {t('notificationsPage.templates.activeHint')}
                </p>
              </div>
              <Switch
                id="template-active"
                checked={editIsActive}
                onCheckedChange={setEditIsActive}
                aria-label={t('notificationsPage.templates.activeLabel')}
              />
            </div>
            {/* The buttons and the banner have their own editor, and this
                dialog can never show what they produce — the customer's
                Telegram message. Say so, and point at the place that can. */}
            <p className="text-xs text-muted-foreground">
              {t('notificationsPage.templates.buttonsAndBannerHint')}{' '}
              <Link to="/bot-map" className="underline underline-offset-2">
                {t('notificationsPage.templates.openBotMap')}
              </Link>
            </p>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                if (!editTemplate) return
                // The text being edited, saved or not: what the operator is
                // about to save is what they want to see.
                setPreviewDraft({ title: editTitle, body: editBody, titleEn: editTitleEn, bodyEn: editBodyEn })
                setPreviewTarget(editTemplate)
              }}
            >
              <Eye className="h-4 w-4 mr-2" />
              {t('notificationsPage.templates.previewButton', { defaultValue: 'Предпросмотр' })}
            </Button>
            <Button variant="outline" onClick={() => setEditTemplate(null)}>{t('notificationsPage.templates.cancel')}</Button>
            <Button
              onClick={() => editTemplate && updateTemplateMutation.mutate({
                id: editTemplate.id,
                title: editTitle,
                body: editBody,
                titleEn: editTitleEn,
                bodyEn: editBodyEn,
                isActive: editIsActive,
              })}
              disabled={updateTemplateMutation.isPending}
            >
              {updateTemplateMutation.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Save className="h-4 w-4 mr-2" />}
              {t('notificationsPage.templates.save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

// ── Delivery Settings Tab ────────────────────────────────────────────────────

function DeliverySettingsTab() {
  const { data: settings, isLoading } = useQuery({
    queryKey: adminQueryKeys.settings.all,
    queryFn: async () => (await api.get('/admin/settings')).data,
  })

  if (isLoading) return <Skeleton className="h-64 w-full" />

  return (
    <div className="space-y-6">
      <TelegramDeliveryForm settings={settings} />
      {/* Writing this config needs `settings:edit` on the backend
          (`settings.controller.ts` guards both the PATCH and the /test
          route), so an admin without it gets no half-usable form. */}
      <PermissionGate resource="settings" action="edit">
        <PaymentOpsAlertsSection />
      </PermissionGate>
      <EmailDeliverySettings />
    </div>
  )
}

interface TelegramDeliveryFormProps {
  readonly settings: unknown
}

/**
 * Telegram delivery form. The parent waits for the `useQuery` to resolve
 * before mounting this child, so we can safely derive default values from
 * `settings` synchronously — no set-state-during-render hack is needed.
 */
function TelegramDeliveryForm({ settings }: TelegramDeliveryFormProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()

  const tgConfig = (((settings as Record<string, unknown> | undefined)?.systemNotifications as Record<string, unknown> | undefined)?.telegram ?? {}) as Record<string, unknown>

  // `GET /admin/settings` hands back the RAW stored `telegram` object (only
  // the credential-bearing ROOT keys are masked), so `errorReports` is
  // whatever was written last — usually nothing at all. The two fallbacks
  // below are the backend's own normalisation (`settings.service.ts`
  // `readTelegramDeliveryConfig`): absent mode reads as `manual`, and
  // `telegramTxt` is on unless it was explicitly stored as `false`.
  const errorReportsConfig = (tgConfig.errorReports ?? {}) as Record<string, unknown>

  const initialTopics: Record<string, string> = {}
  const rawTopics = (tgConfig.topics ?? {}) as Record<string, unknown>
  for (const cat of EVENT_CATEGORIES) {
    const upper = cat.toUpperCase()
    const v = rawTopics[upper] ?? rawTopics[cat]
    initialTopics[cat] = typeof v === 'number' ? String(v) : ''
  }

  const topicIdRule = z
    .string()
    .trim()
    .refine((v) => v === '' || /^\d+$/.test(v), {
      message: t('notificationsPage.delivery.validation.topicInvalid'),
    })

  const schema = z
    .object({
      enabled: z.boolean(),
      mirrorUserNotifications: z.boolean(),
      chatId: z
        .string()
        .trim()
        .refine((v) => v === '' || /^-?\d+$/.test(v), {
          message: t('notificationsPage.delivery.validation.chatIdInvalid'),
        }),
      devChatId: z
        .string()
        .trim()
        .refine((v) => v === '' || /^-?\d+$/.test(v), {
          message: t('notificationsPage.delivery.validation.chatIdInvalid'),
        }),
      topicId: topicIdRule,
      errorTopicId: topicIdRule,
      topics: z.record(z.string(), topicIdRule),
      eventsMode: z.enum(['all', 'selected']),
      events: z.array(z.string()),
      errorReportMode: z.enum(ERROR_REPORT_MODES),
      errorReportTelegramTxt: z.boolean(),
    })
    .superRefine((data, ctx) => {
      if (data.enabled && !data.chatId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['chatId'],
          message: t('notificationsPage.delivery.validation.chatIdRequired'),
        })
      }
    })

  type FormValues = z.infer<typeof schema>

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      enabled: tgConfig.enabled === true,
      mirrorUserNotifications: tgConfig.mirrorUserNotifications === true,
      chatId: typeof tgConfig.chatId === 'string' ? tgConfig.chatId : '',
      devChatId: typeof tgConfig.devChatId === 'string' ? tgConfig.devChatId : '',
      topicId: typeof tgConfig.topicId === 'number' ? String(tgConfig.topicId) : '',
      errorTopicId: typeof tgConfig.errorTopicId === 'number' ? String(tgConfig.errorTopicId) : '',
      topics: initialTopics,
      eventsMode: tgConfig.eventsMode === 'selected' ? 'selected' : 'all',
      events: Array.isArray(tgConfig.events)
        ? (tgConfig.events as unknown[]).filter((e): e is string => typeof e === 'string')
        : [...ALL_EVENT_TYPES],
      errorReportMode:
        errorReportsConfig.mode === 'off' || errorReportsConfig.mode === 'auto'
          ? errorReportsConfig.mode
          : 'manual',
      errorReportTelegramTxt: errorReportsConfig.telegramTxt !== false,
    },
  })

  const saveMutation = useMutation({
    mutationFn: (values: FormValues) => {
      const topicsPayload: Record<string, number | null> = {}
      for (const cat of EVENT_CATEGORIES) {
        const val = values.topics[cat]?.trim() ?? ''
        topicsPayload[cat] = val && /^\d+$/.test(val) ? parseInt(val, 10) : null
      }
      return api.patch('/admin/settings/system-notifications/telegram', {
        enabled: values.enabled,
        mirrorUserNotifications: values.mirrorUserNotifications,
        chatId: values.chatId.trim() || null,
        devChatId: values.devChatId.trim() || null,
        topicId: values.topicId.trim() && /^\d+$/.test(values.topicId.trim())
          ? parseInt(values.topicId.trim(), 10)
          : null,
        errorTopicId: values.errorTopicId.trim() && /^\d+$/.test(values.errorTopicId.trim())
          ? parseInt(values.errorTopicId.trim(), 10)
          : null,
        topics: topicsPayload,
        eventsMode: values.eventsMode,
        events: values.eventsMode === 'selected' ? values.events : [],
        // Flat on the wire, nested in storage: the DTO takes
        // `errorReportMode` / `errorReportTelegramTxt` and the service folds
        // them into `telegram.errorReports.{mode,telegramTxt}`.
        errorReportMode: values.errorReportMode,
        errorReportTelegramTxt: values.errorReportTelegramTxt,
      })
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: adminQueryKeys.settings.all })
      toast.success(t('notificationsPage.toasts.deliverySaved'))
    },
    onError: () => toast.error(t('notificationsPage.toasts.deliveryFailed')),
  })

  /**
   * Report what the probe DID, not that a request completed.
   *
   * `onSuccess` used to toast "отправлено" for any 200, and the endpoint
   * answered 200 for a revoked token, a bot kicked from the group and a wrong
   * topic id alike — the send swallowed Telegram's refusal into a log line.
   * The one control whose entire job is to tell the truth about delivery was
   * the one control that could not report a failure.
   */
  const testMutation = useMutation({
    mutationFn: async () =>
      (
        await api.post<TelegramTestResult>('/admin/settings/system-notifications/telegram/test')
      ).data,
    onSuccess: (result) => reportTelegramTest(result, t),
    onError: () => toast.error(t('notificationsPage.toasts.testFailed')),
  })

  // Per-category test: sends a test card to that category's SAVED topic so the
  // operator can verify routing for a single category. Uses the stored config,
  // so save topic changes before testing them.
  const testCategoryMutation = useMutation({
    mutationFn: async (category: string) =>
      (
        await api.post<TelegramTestResult>('/admin/settings/system-notifications/telegram/test', {
          category,
        })
      ).data,
    onSuccess: (result) => reportTelegramTest(result, t),
    onError: () => toast.error(t('notificationsPage.toasts.testFailed')),
  })

  // react-hook-form's `form.watch()` is currently flagged by react-doctor as an
  // "incompatible library". This is the documented pattern for subscribing to a
  // single field's value; the React Compiler integration will improve later.
  // eslint-disable-next-line react-hooks/incompatible-library
  const enabled = form.watch('enabled')
  const chatId = form.watch('chatId')
  const eventsMode = form.watch('eventsMode')
  const selectedEvents = form.watch('events')
  const selectedSet = new Set(selectedEvents)
  // The "n of m" counter is about the tick-boxes in the grid below, so the
  // catch-all — which is not one of them and has no denominator — is excluded.
  const selectedCatalogCount = ALL_EVENT_TYPES.filter((type) => selectedSet.has(type)).length

  const toggleEvent = (type: string, checked: boolean) => {
    const next = new Set(form.getValues('events'))
    if (checked) next.add(type)
    else next.delete(type)
    form.setValue('events', Array.from(next), { shouldDirty: true })
  }
  const toggleCategoryEvents = (cat: string, checked: boolean) => {
    const next = new Set(form.getValues('events'))
    for (const type of EVENT_TYPE_CATALOG[cat] ?? []) {
      if (checked) next.add(type)
      else next.delete(type)
    }
    form.setValue('events', Array.from(next), { shouldDirty: true })
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Send className="h-4 w-4" />
          {t('notificationsPage.delivery.title')}
        </CardTitle>
        <CardDescription>
          {t('notificationsPage.delivery.description')}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Form {...form}>
          <form
            onSubmit={form.handleSubmit((values) => saveMutation.mutate(values))}
            className="space-y-5"
          >
            {/* Master toggle */}
            <FormField
              control={form.control}
              name="enabled"
              render={({ field }) => (
                <FormItem className="flex items-center justify-between rounded-lg border px-4 py-3 space-y-0">
                  <div className="flex items-center gap-2">
                    <Power className="h-4 w-4 text-muted-foreground" />
                    <div>
                      <FormLabel className="font-medium">
                        {t('notificationsPage.delivery.enableLabel')}
                      </FormLabel>
                      <FormDescription className="text-xs">
                        {t('notificationsPage.delivery.enableDescription')}
                      </FormDescription>
                    </div>
                  </div>
                  <FormControl>
                    <Switch checked={field.value} onCheckedChange={field.onChange} />
                  </FormControl>
                </FormItem>
              )}
            />

            {/* Chat ID + default topic */}
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField
                control={form.control}
                name="chatId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="flex items-center gap-1.5">
                      <Smartphone className="h-3.5 w-3.5 text-muted-foreground" />
                      {t('notificationsPage.delivery.chatIdLabel')}
                    </FormLabel>
                    <FormControl>
                      <Input
                        {...field}
                        placeholder={t('notificationsPage.delivery.chatIdPlaceholder')}
                      />
                    </FormControl>
                    <FormDescription className="text-[11px]">
                      {t('notificationsPage.delivery.chatIdHint')}
                    </FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="topicId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="flex items-center gap-1.5">
                      <Hash className="h-3.5 w-3.5 text-muted-foreground" />
                      {t('notificationsPage.delivery.topicLabel')}
                    </FormLabel>
                    <FormControl>
                      <Input
                        {...field}
                        placeholder={t('notificationsPage.delivery.topicPlaceholder')}
                      />
                    </FormControl>
                    <FormDescription className="text-[11px]">
                      {t('notificationsPage.delivery.topicHint')}
                    </FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            {/* Dev fallback chat id */}
            <FormField
              control={form.control}
              name="devChatId"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="flex items-center gap-1.5">
                    <Smartphone className="h-3.5 w-3.5 text-muted-foreground" />
                    {t('notificationsPage.delivery.devChatIdLabel')}
                  </FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      placeholder={t('notificationsPage.delivery.devChatIdPlaceholder')}
                    />
                  </FormControl>
                  <FormDescription className="text-[11px]">
                    {t('notificationsPage.delivery.devChatIdHint')}
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            <Separator />
            <div className="space-y-3">
              <div>
                <Label className="flex items-center gap-1.5 text-sm font-semibold">
                  <Settings2 className="h-3.5 w-3.5 text-muted-foreground" />
                  {t('notificationsPage.delivery.routingTitle')}
                </Label>
                <p className="text-xs text-muted-foreground">
                  {t('notificationsPage.delivery.routingDescription')}
                </p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {EVENT_CATEGORIES.map((cat) => (
                  <FormField
                    key={cat}
                    control={form.control}
                    name={`topics.${cat}` as const}
                    render={({ field }) => (
                      <FormItem className="space-y-1">
                        <div className="flex items-center justify-between gap-1">
                          <FormLabel className="text-xs">
                            {t(String(`notificationsPage.categoryLabels.${cat}`))}
                          </FormLabel>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-5 w-5 shrink-0 text-muted-foreground hover:text-foreground"
                            aria-label={t('notificationsPage.delivery.testCategoryAria', {
                              category: t(String(`notificationsPage.categoryLabels.${cat}`)),
                            })}
                            title={t('notificationsPage.delivery.testCategoryAria', {
                              category: t(String(`notificationsPage.categoryLabels.${cat}`)),
                            })}
                            disabled={!enabled || !chatId.trim() || testCategoryMutation.isPending}
                            onClick={() => testCategoryMutation.mutate(cat)}
                          >
                            {testCategoryMutation.isPending && testCategoryMutation.variables === cat ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Send className="h-3 w-3" />
                            )}
                          </Button>
                        </div>
                        <FormControl>
                          <Input
                            {...field}
                            placeholder="topic_id"
                            className="h-8 text-xs"
                          />
                        </FormControl>
                        <FormMessage className="text-[10px]" />
                      </FormItem>
                    )}
                  />
                ))}
              </div>
              <FormField
                control={form.control}
                name="errorTopicId"
                render={({ field }) => (
                  <FormItem className="space-y-1">
                    <FormLabel className="text-xs">
                      {t('notificationsPage.delivery.errorTopicLabel')}
                    </FormLabel>
                    <FormControl>
                      <Input {...field} placeholder="topic_id" className="h-8 text-xs sm:max-w-xs" />
                    </FormControl>
                    <FormDescription className="text-[11px]">
                      {t('notificationsPage.delivery.errorTopicHint')}
                    </FormDescription>
                    <FormMessage className="text-[10px]" />
                  </FormItem>
                )}
              />
              <p className="text-[11px] text-muted-foreground rounded-md bg-muted/50 px-3 py-2">
                {t('notificationsPage.delivery.topicHelp')}
              </p>
            </div>

            <Separator />

            {/* Error reports. The defaults are sane, so nothing is being
                dropped today — but without these two controls `auto` is
                unreachable (the on-disk archive is never written) and the
                Telegram attachment can never be turned off. */}
            <div className="space-y-3">
              <div>
                <Label className="flex items-center gap-1.5 text-sm font-semibold">
                  <FileText className="h-3.5 w-3.5 text-muted-foreground" />
                  {t('notificationsPage.delivery.errorReportsTitle')}
                </Label>
                <p className="text-xs text-muted-foreground">
                  {t('notificationsPage.delivery.errorReportsDescription')}
                </p>
              </div>
              <FormField
                control={form.control}
                name="errorReportMode"
                render={({ field }) => (
                  <FormItem className="space-y-1.5">
                    <FormLabel className="text-xs">
                      {t('notificationsPage.delivery.errorReportModeLabel')}
                    </FormLabel>
                    <div className="flex flex-wrap gap-2">
                      {ERROR_REPORT_MODES.map((mode) => (
                        <Button
                          key={mode}
                          type="button"
                          size="sm"
                          variant={field.value === mode ? 'default' : 'outline'}
                          aria-pressed={field.value === mode}
                          onClick={() => field.onChange(mode)}
                        >
                          {t(String(`notificationsPage.delivery.errorReportModes.${mode}`))}
                        </Button>
                      ))}
                    </div>
                    <FormDescription className="text-[11px]">
                      {t('notificationsPage.delivery.errorReportModeHint')}
                    </FormDescription>
                    <FormMessage className="text-[10px]" />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="errorReportTelegramTxt"
                render={({ field }) => (
                  <FormItem className="flex items-center justify-between rounded-lg border px-4 py-3 space-y-0">
                    <div>
                      <FormLabel className="font-medium">
                        {t('notificationsPage.delivery.errorReportTxtLabel')}
                      </FormLabel>
                      <FormDescription className="text-xs">
                        {t('notificationsPage.delivery.errorReportTxtDescription')}
                      </FormDescription>
                    </div>
                    <FormControl>
                      <Switch
                        checked={field.value}
                        onCheckedChange={field.onChange}
                        aria-label={t('notificationsPage.delivery.errorReportTxtLabel')}
                      />
                    </FormControl>
                  </FormItem>
                )}
              />
            </div>

            <Separator />

            {/* Event selection — which event types are delivered to Telegram */}
            <div className="space-y-3">
              <FormField
                control={form.control}
                name="eventsMode"
                render={({ field }) => (
                  <FormItem className="flex items-center justify-between rounded-lg border px-4 py-3 space-y-0">
                    <div className="flex items-center gap-2">
                      <Filter className="h-4 w-4 text-muted-foreground" />
                      <div>
                        <FormLabel className="font-medium">
                          {t('notificationsPage.delivery.eventsSelectLabel')}
                        </FormLabel>
                        <FormDescription className="text-xs">
                          {t('notificationsPage.delivery.eventsSelectDescription')}
                        </FormDescription>
                      </div>
                    </div>
                    <FormControl>
                      <Switch
                        checked={field.value === 'selected'}
                        onCheckedChange={(on) => field.onChange(on ? 'selected' : 'all')}
                        aria-label={t('notificationsPage.delivery.eventsSelectLabel')}
                      />
                    </FormControl>
                  </FormItem>
                )}
              />

              {eventsMode === 'selected' && (
                <div className="space-y-3 rounded-lg border p-3">
                  <p className="text-[11px] text-muted-foreground">
                    {t('notificationsPage.delivery.eventsSelectHint', { count: selectedCatalogCount, total: ALL_EVENT_TYPES.length })}
                  </p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {EVENT_CATEGORIES.map((cat) => {
                      const types = EVENT_TYPE_CATALOG[cat] ?? []
                      const allOn = types.every((tpe) => selectedSet.has(tpe))
                      return (
                        <div key={cat} className="rounded-md border bg-muted/30 p-2.5">
                          <div className="mb-1.5 flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold">
                              {t(String(`notificationsPage.categoryLabels.${cat}`))}
                            </span>
                            <button
                              type="button"
                              className="text-[10px] text-primary hover:underline"
                              onClick={() => toggleCategoryEvents(cat, !allOn)}
                            >
                              {allOn
                                ? t('notificationsPage.delivery.eventsDeselectAll')
                                : t('notificationsPage.delivery.eventsSelectAll')}
                            </button>
                          </div>
                          <div className="space-y-1.5">
                            {types.map((type) => (
                              <label
                                key={type}
                                className="flex items-center gap-2 text-[11px] cursor-pointer"
                              >
                                <Checkbox
                                  checked={selectedSet.has(type)}
                                  onCheckedChange={(c) => toggleEvent(type, c === true)}
                                  aria-label={type}
                                />
                                <code className="text-[10px] text-muted-foreground">{type}</code>
                              </label>
                            ))}
                          </div>
                        </div>
                      )
                    })}
                  </div>

                  {/* Catch-all. Off unless explicitly ticked: the types it
                      covers are chosen at runtime, so there is no tick-box for
                      any of them individually and no way to preview what it
                      admits. */}
                  <label className="flex cursor-pointer items-start gap-2 rounded-md border border-dashed bg-muted/20 p-2.5">
                    <Checkbox
                      className="mt-0.5"
                      checked={selectedSet.has(UNREGISTERED_EVENTS_SENTINEL)}
                      onCheckedChange={(c) => toggleEvent(UNREGISTERED_EVENTS_SENTINEL, c === true)}
                      aria-label={t('notificationsPage.delivery.eventsCatchAllLabel')}
                    />
                    <span className="space-y-0.5">
                      <span className="block text-[11px] font-medium">
                        {t('notificationsPage.delivery.eventsCatchAllLabel')}
                      </span>
                      <span className="block text-[10px] text-muted-foreground">
                        {t('notificationsPage.delivery.eventsCatchAllHint')}
                      </span>
                    </span>
                  </label>
                </div>
              )}
            </div>

            <Separator />

            {/* Mirror user notifications */}
            <FormField
              control={form.control}
              name="mirrorUserNotifications"
              render={({ field }) => (
                <FormItem className="flex items-center justify-between rounded-lg border px-4 py-3 space-y-0">
                  <div className="flex items-center gap-2">
                    <Bell className="h-4 w-4 text-muted-foreground" />
                    <div>
                      <FormLabel className="font-medium">
                        {t('notificationsPage.delivery.mirrorLabel')}
                      </FormLabel>
                      <FormDescription className="text-xs">
                        {t('notificationsPage.delivery.mirrorDescription')}
                      </FormDescription>
                    </div>
                  </div>
                  <FormControl>
                    <Switch checked={field.value} onCheckedChange={field.onChange} />
                  </FormControl>
                </FormItem>
              )}
            />

            <Separator />

            <div className="flex gap-3">
              <Button type="submit" disabled={saveMutation.isPending}>
                {saveMutation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
                {t('notificationsPage.delivery.save')}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => testMutation.mutate()}
                disabled={testMutation.isPending || !enabled || !chatId.trim()}
              >
                {testMutation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}
                {t('notificationsPage.delivery.testMessage')}
              </Button>
            </div>
          </form>
        </Form>
      </CardContent>
    </Card>
  )
}


// ── Payment webhook failure alerts ───────────────────────────────────────────

/**
 * Operator alerts for payment webhook failures and manual replays.
 *
 * `PaymentOpsAlertService.sendWebhookAlert` returns early while `enabled` is
 * false or no `chatId` is stored, and the stored default is `enabled: false`
 * with `chatId: null` — so `notifyWebhookFailed` / `notifyWebhookReplay` reach
 * nobody until this form is filled in. Its PATCH is the ONLY write path to
 * that config.
 *
 * The config lives in `Settings.systemNotifications.paymentOps` — the same
 * JSON the alert service reads. (There is also a `Settings.paymentOpsAlerts`
 * COLUMN, and nothing writes it; the identically-named key on
 * `GET /admin/settings` is this same `systemNotifications.paymentOps` data
 * under a different name. Do not wire anything to the column.)
 */
const PAYMENT_OPS_QUERY_KEY = [
  'admin',
  'settings',
  'system-notifications',
  'payment-ops',
] as const

interface PaymentOpsAlertSettings {
  enabled: boolean
  chatId: string | null
  threadId: string | null
  hashtag: string | null
}

/**
 * Copy for a rejected test alert.
 *
 * Both rejections the endpoint has are operator-fixable and need a
 * DIFFERENT remedy, so one generic "failed to send" toast names neither.
 * The codes come from `settings.service.ts`; `includes` rather than
 * equality because Nest wraps the message. Anything else falls back.
 */
function paymentOpsTestErrorMessage(error: unknown, t: TFunction): string {
  const message =
    typeof error === 'object' && error !== null
      ? String(
          (error as { response?: { data?: { message?: unknown } } }).response?.data
            ?.message ?? '',
        )
      : ''
  if (message.includes('PAYMENT_OPS_ALERT_CHAT_NOT_CONFIGURED')) {
    return t('notificationsPage.paymentOps.toasts.testChatMissing')
  }
  if (message.includes('PAYMENT_OPS_ALERT_BOT_TOKEN_NOT_CONFIGURED')) {
    return t('notificationsPage.paymentOps.toasts.testTokenMissing')
  }
  return t('notificationsPage.paymentOps.toasts.testFailed')
}

function PaymentOpsAlertsSection() {
  const { data, isLoading } = useQuery<PaymentOpsAlertSettings>({
    queryKey: PAYMENT_OPS_QUERY_KEY,
    queryFn: async () => (await api.get('/admin/settings/system-notifications/payment-ops')).data,
  })

  if (isLoading || !data) return <Skeleton className="h-64 w-full" />
  return <PaymentOpsAlertsForm initial={data} />
}

interface PaymentOpsAlertsFormProps {
  readonly initial: PaymentOpsAlertSettings
}

/**
 * Same shape as `TelegramDeliveryForm`: the parent resolves the query before
 * mounting this child, so the defaults come straight off `initial`.
 */
function PaymentOpsAlertsForm({ initial }: PaymentOpsAlertsFormProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()

  const schema = z
    .object({
      enabled: z.boolean(),
      chatId: z
        .string()
        .trim()
        .refine((v) => v === '' || /^-?\d+$/.test(v), {
          message: t('notificationsPage.paymentOps.validation.chatIdInvalid'),
        }),
      threadId: z
        .string()
        .trim()
        .refine((v) => v === '' || /^\d+$/.test(v), {
          message: t('notificationsPage.paymentOps.validation.threadIdInvalid'),
        }),
      hashtag: z
        .string()
        .trim()
        .max(64, t('notificationsPage.paymentOps.validation.hashtagTooLong')),
    })
    .superRefine((data, ctx) => {
      // The server rejects the same combination with
      // PAYMENT_OPS_ALERT_CHAT_REQUIRED; catching it here keeps the operator
      // from "enabling" alerts that would still go nowhere.
      if (data.enabled && !data.chatId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['chatId'],
          message: t('notificationsPage.paymentOps.validation.chatIdRequired'),
        })
      }
    })

  type FormValues = z.infer<typeof schema>

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      enabled: initial.enabled,
      chatId: initial.chatId ?? '',
      threadId: initial.threadId ?? '',
      hashtag: initial.hashtag ?? '',
    },
  })

  const saveMutation = useMutation({
    // Blanks go out as `null`, never `''`: the DTO validates chatId/threadId
    // with @Matches and only skips a value that is null or absent.
    mutationFn: (values: FormValues) =>
      api.patch('/admin/settings/system-notifications/payment-ops', {
        enabled: values.enabled,
        chatId: values.chatId.trim() || null,
        threadId: values.threadId.trim() || null,
        hashtag: values.hashtag.trim() || null,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: PAYMENT_OPS_QUERY_KEY })
      // `GET /admin/settings` embeds the same config as `paymentOpsAlerts`.
      queryClient.invalidateQueries({ queryKey: adminQueryKeys.settings.all })
      toast.success(t('notificationsPage.paymentOps.toasts.saved'))
    },
    onError: () => toast.error(t('notificationsPage.paymentOps.toasts.saveFailed')),
  })

  // Delivers through the SAVED config — the endpoint re-reads the stored chat
  // id and ignores the form. Save first, then test.
  const testMutation = useMutation({
    mutationFn: () => api.post('/admin/settings/system-notifications/payment-ops/test'),
    onSuccess: () => toast.success(t('notificationsPage.paymentOps.toasts.testSent')),
    // A test that cannot be sent is the operator's only warning that the
    // real alerts cannot be sent either, so it has to say which of the two
    // things is missing.
    onError: (error) => toast.error(paymentOpsTestErrorMessage(error, t)),
  })

  // Same react-doctor exemption as the Telegram form above.
  // eslint-disable-next-line react-hooks/incompatible-library
  const chatId = form.watch('chatId')

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <AlertTriangle className="h-4 w-4" />
          {t('notificationsPage.paymentOps.title')}
        </CardTitle>
        <CardDescription>
          {t('notificationsPage.paymentOps.description')}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Form {...form}>
          <form
            onSubmit={form.handleSubmit((values) => saveMutation.mutate(values))}
            className="space-y-5"
          >
            <FormField
              control={form.control}
              name="enabled"
              render={({ field }) => (
                <FormItem className="flex items-center justify-between rounded-lg border px-4 py-3 space-y-0">
                  <div className="flex items-center gap-2">
                    <Power className="h-4 w-4 text-muted-foreground" />
                    <div>
                      <FormLabel className="font-medium">
                        {t('notificationsPage.paymentOps.enableLabel')}
                      </FormLabel>
                      <FormDescription className="text-xs">
                        {t('notificationsPage.paymentOps.enableDescription')}
                      </FormDescription>
                    </div>
                  </div>
                  <FormControl>
                    <Switch
                      checked={field.value}
                      onCheckedChange={field.onChange}
                      aria-label={t('notificationsPage.paymentOps.enableLabel')}
                    />
                  </FormControl>
                </FormItem>
              )}
            />

            <div className="grid gap-4 sm:grid-cols-2">
              <FormField
                control={form.control}
                name="chatId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="flex items-center gap-1.5">
                      <Smartphone className="h-3.5 w-3.5 text-muted-foreground" />
                      {t('notificationsPage.paymentOps.chatIdLabel')}
                    </FormLabel>
                    <FormControl>
                      <Input
                        {...field}
                        placeholder={t('notificationsPage.paymentOps.chatIdPlaceholder')}
                      />
                    </FormControl>
                    <FormDescription className="text-[11px]">
                      {t('notificationsPage.paymentOps.chatIdHint')}
                    </FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="threadId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="flex items-center gap-1.5">
                      <Hash className="h-3.5 w-3.5 text-muted-foreground" />
                      {t('notificationsPage.paymentOps.threadIdLabel')}
                    </FormLabel>
                    <FormControl>
                      <Input
                        {...field}
                        placeholder={t('notificationsPage.paymentOps.threadIdPlaceholder')}
                      />
                    </FormControl>
                    <FormDescription className="text-[11px]">
                      {t('notificationsPage.paymentOps.threadIdHint')}
                    </FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            <FormField
              control={form.control}
              name="hashtag"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="flex items-center gap-1.5">
                    <Hash className="h-3.5 w-3.5 text-muted-foreground" />
                    {t('notificationsPage.paymentOps.hashtagLabel')}
                  </FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      placeholder={t('notificationsPage.paymentOps.hashtagPlaceholder')}
                    />
                  </FormControl>
                  <FormDescription className="text-[11px]">
                    {t('notificationsPage.paymentOps.hashtagHint')}
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            <Separator />

            <div className="flex gap-3">
              <Button type="submit" disabled={saveMutation.isPending}>
                {saveMutation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
                {t('notificationsPage.paymentOps.save')}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => testMutation.mutate()}
                disabled={testMutation.isPending || !chatId.trim()}
              >
                {testMutation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}
                {t('notificationsPage.paymentOps.sendTest')}
              </Button>
            </div>
            <p className="text-[11px] text-muted-foreground rounded-md bg-muted/50 px-3 py-2">
              {t('notificationsPage.paymentOps.testHint')}
            </p>
          </form>
        </Form>
      </CardContent>
    </Card>
  )
}


// ── Email SMTP Delivery Settings ─────────────────────────────────────────────

interface SmtpSettings {
  enabled: boolean
  notifyUsers: boolean
  host: string | null
  port: number
  username: string | null
  password: string | null
  fromAddress: string
  /** The name SAVED in the panel; `''` when none — never the effective one. */
  fromName: string
  /** Who the letters are from while `fromName` is empty. */
  fromNameFallback?: string | null
  /** `env` — `EMAIL_FROM_NAME`; `brand` — the brand name, followed on rename. */
  fromNameFallbackSource?: 'env' | 'brand' | null
  useTls: boolean
  useSsl: boolean
  passwordSet?: boolean
}

function EmailDeliverySettings() {
  const { data, isLoading } = useQuery<SmtpSettings>({
    queryKey: adminQueryKeys.email.settings,
    queryFn: async () => (await api.get('/admin/email/settings')).data,
  })

  if (isLoading || !data) return <Skeleton className="h-64 w-full" />
  return <EmailDeliveryForm initial={data} />
}

interface EmailDeliveryFormProps {
  readonly initial: SmtpSettings
}

function EmailDeliveryForm({ initial }: EmailDeliveryFormProps) {
  const { t } = useTranslation()

  const schema = z
    .object({
      enabled: z.boolean(),
      notifyUsers: z.boolean(),
      host: z.string().trim(),
      port: z.coerce
        .number({ error: t('notificationsPage.email.validation.portInvalid') })
        .int(t('notificationsPage.email.validation.portInvalid'))
        .min(1, t('notificationsPage.email.validation.portInvalid'))
        .max(65535, t('notificationsPage.email.validation.portInvalid')),
      username: z.string().trim(),
      password: z.string(),
      fromAddress: z
        .string()
        .trim()
        .min(1, t('notificationsPage.email.validation.fromAddressRequired'))
        .email(t('notificationsPage.email.validation.fromAddressInvalid')),
      // Optional: empty is "use the brand" (or EMAIL_FROM_NAME), and the server
      // stores it as not set. Required, the field froze its first value — the
      // effective name it was pre-filled with — into the database for good.
      fromName: z.string().trim(),
      useTls: z.boolean(),
      useSsl: z.boolean(),
    })
    .superRefine((data, ctx) => {
      if (data.enabled && !data.host) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['host'],
          message: t('notificationsPage.email.validation.hostRequired'),
        })
      }
    })

  type FormValues = z.infer<typeof schema>

  const form = useForm<FormValues, unknown, FormValues>({
    resolver: zodResolver(schema) as Resolver<FormValues, unknown, FormValues>,
    defaultValues: {
      enabled: initial.enabled,
      // An install upgrading into this feature has no stored value, and the
      // answer for a missing one is "no" — nobody's customers start receiving
      // mail because a column was absent.
      notifyUsers: initial.notifyUsers === true,
      host: initial.host ?? '',
      port: initial.port,
      username: initial.username ?? '',
      password: '', // never pre-fill password
      fromAddress: initial.fromAddress,
      fromName: initial.fromName ?? '',
      useTls: initial.useTls,
      useSsl: initial.useSsl,
    },
  })
  // What an empty «Имя отправителя» sends, shown as its placeholder and hint.
  const fromNameFallback = initial.fromNameFallback?.trim() ?? ''

  const testEmailSchema = z
    .string()
    .trim()
    .email(t('notificationsPage.email.validation.testEmailInvalid'))

  const testEmailForm = useForm<{ to: string }>({
    resolver: zodResolver(z.object({ to: testEmailSchema })),
    defaultValues: { to: '' },
  })

  const saveMutation = useMutation({
    mutationFn: (values: FormValues) => {
      const payload: Record<string, unknown> = { ...values }
      // Don't send empty password (keeps existing)
      if (!values.password) delete payload.password
      return api.post('/admin/email/settings', payload)
    },
    onSuccess: () => toast.success(t('notificationsPage.email.toasts.saved')),
    onError: () => toast.error(t('notificationsPage.email.toasts.saveFailed')),
  })

  const verifyMutation = useMutation({
    mutationFn: async () => (await api.post('/admin/email/verify')).data as { success: boolean; error?: string },
    onSuccess: (res) => {
      if (res.success) toast.success(t('notificationsPage.email.toasts.verifyOk'))
      else toast.error(res.error ?? t('notificationsPage.email.toasts.verifyFailed'))
    },
    onError: () => toast.error(t('notificationsPage.email.toasts.verifyFailed')),
  })

  const testMutation = useMutation({
    mutationFn: async (values: { to: string }) =>
      (await api.post('/admin/email/test', { to: values.to })).data as { success: boolean; error?: string },
    onSuccess: (res) => {
      if (res.success) toast.success(t('notificationsPage.email.toasts.testSent'))
      else toast.error(res.error ?? t('notificationsPage.email.toasts.testFailed'))
    },
    onError: () => toast.error(t('notificationsPage.email.toasts.testFailed')),
  })

  // See note above on `form.watch()` and the React Compiler integration.
  // eslint-disable-next-line react-hooks/incompatible-library
  const enabled = form.watch('enabled')
  const host = form.watch('host')

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Mail className="h-4 w-4" />
          {t('notificationsPage.email.title')}
        </CardTitle>
        <CardDescription>
          {t('notificationsPage.email.description')}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {/* How-it-works + deliverability hints */}
        <div className="mb-5 rounded-lg border border-blue-500/20 bg-blue-500/5 p-3">
          <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-blue-700 dark:text-blue-300">
            <Info className="h-3.5 w-3.5" aria-hidden />
            {t('notificationsPage.email.hints.title')}
          </div>
          <ul className="space-y-1 text-[11px] leading-snug text-muted-foreground">
            <li>• {t('notificationsPage.email.hints.recovery')}</li>
            <li>• {t('notificationsPage.email.hints.events')}</li>
            <li>• {t('notificationsPage.email.hints.branding')}</li>
            <li>• {t('notificationsPage.email.hints.ports')}</li>
            <li>• {t('notificationsPage.email.hints.deliverability')}</li>
            <li>• {t('notificationsPage.email.hints.alignment')}</li>
            <li>• {t('notificationsPage.email.hints.verify')}</li>
          </ul>
        </div>
        <Form {...form}>
          <form
            onSubmit={form.handleSubmit((values) => saveMutation.mutate(values))}
            className="space-y-5"
          >
            {/* Master toggle */}
            <FormField
              control={form.control}
              name="enabled"
              render={({ field }) => (
                <FormItem className="flex items-center justify-between rounded-lg border px-4 py-3 space-y-0">
                  <div className="flex items-center gap-2">
                    <Power className="h-4 w-4 text-muted-foreground" />
                    <div>
                      <FormLabel className="font-medium">
                        {t('notificationsPage.email.enableLabel')}
                      </FormLabel>
                      <FormDescription className="text-xs">
                        {t('notificationsPage.email.enableDescription')}
                      </FormDescription>
                    </div>
                  </div>
                  <FormControl>
                    <Switch checked={field.value} onCheckedChange={field.onChange} />
                  </FormControl>
                </FormItem>
              )}
            />

            {/* SMTP config */}
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField
                control={form.control}
                name="host"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-xs">{t('notificationsPage.email.host')}</FormLabel>
                    <FormControl>
                      <Input
                        {...field}
                        placeholder="smtp.example.com"
                        className="h-8 text-xs font-mono"
                      />
                    </FormControl>
                    <FormMessage className="text-[10px]" />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="port"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-xs">{t('notificationsPage.email.port')}</FormLabel>
                    <FormControl>
                      <Input
                        type="number"
                        {...field}
                        onChange={(e) => field.onChange(e.target.value === '' ? '' : Number(e.target.value))}
                        className="h-8 text-xs font-mono"
                      />
                    </FormControl>
                    <FormMessage className="text-[10px]" />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="username"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-xs">{t('notificationsPage.email.username')}</FormLabel>
                    <FormControl>
                      <Input
                        {...field}
                        placeholder="user@example.com"
                        className="h-8 text-xs font-mono"
                      />
                    </FormControl>
                    <FormMessage className="text-[10px]" />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="password"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-xs">{t('notificationsPage.email.password')}</FormLabel>
                    <FormControl>
                      <Input
                        type="password"
                        {...field}
                        placeholder={initial.passwordSet ? '••••••••' : ''}
                        className="h-8 text-xs font-mono"
                      />
                    </FormControl>
                    <FormMessage className="text-[10px]" />
                  </FormItem>
                )}
              />
            </div>

            <Separator />

            {/* From address */}
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField
                control={form.control}
                name="fromAddress"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-xs">{t('notificationsPage.email.fromAddress')}</FormLabel>
                    <FormControl>
                      <Input
                        {...field}
                        placeholder="no-reply@yourdomain.com"
                        className="h-8 text-xs font-mono"
                      />
                    </FormControl>
                    <FormMessage className="text-[10px]" />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="fromName"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="text-xs">{t('notificationsPage.email.fromName')}</FormLabel>
                    <FormControl>
                      <Input
                        {...field}
                        placeholder={fromNameFallback}
                        className="h-8 text-xs"
                      />
                    </FormControl>
                    {fromNameFallback.length > 0 && (
                      <FormDescription className="text-[10px]">
                        {initial.fromNameFallbackSource === 'env'
                          ? t('notificationsPage.email.fromNameEmptyEnv', { name: fromNameFallback })
                          : t('notificationsPage.email.fromNameEmptyBrand', { name: fromNameFallback })}
                      </FormDescription>
                    )}
                    <FormMessage className="text-[10px]" />
                  </FormItem>
                )}
              />
            </div>

            {/* TLS/SSL */}
            <div className="flex items-center gap-6">
              <FormField
                control={form.control}
                name="useTls"
                render={({ field }) => (
                  <FormItem className="flex items-center gap-2 space-y-0">
                    <FormControl>
                      <Switch checked={field.value} onCheckedChange={field.onChange} />
                    </FormControl>
                    <FormLabel className="text-xs">
                      <Shield className="inline h-3 w-3 mr-1" />
                      STARTTLS
                    </FormLabel>
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="useSsl"
                render={({ field }) => (
                  <FormItem className="flex items-center gap-2 space-y-0">
                    <FormControl>
                      <Switch checked={field.value} onCheckedChange={field.onChange} />
                    </FormControl>
                    <FormLabel className="text-xs">
                      <Shield className="inline h-3 w-3 mr-1" />
                      SSL/TLS
                    </FormLabel>
                  </FormItem>
                )}
              />
            </div>

            <Separator />

            {/*
              Sending subscriber notifications by email is a separate decision
              from "SMTP works". Most addresses on file were given for signing
              in, and their owners never asked to hear from the product in
              their inbox — so this is off until an operator says otherwise,
              and the description says out loud who would start receiving mail.
            */}
            <FormField
              control={form.control}
              name="notifyUsers"
              render={({ field }) => (
                <FormItem className="flex items-center justify-between rounded-lg border px-4 py-3 space-y-0">
                  <div className="flex items-center gap-2">
                    <Bell className="h-4 w-4 text-muted-foreground" />
                    <div>
                      <FormLabel className="font-medium">
                        {t('notificationsPage.email.notifyUsersLabel')}
                      </FormLabel>
                      <FormDescription className="text-xs">
                        {t('notificationsPage.email.notifyUsersDescription')}
                      </FormDescription>
                    </div>
                  </div>
                  <FormControl>
                    <Switch
                      checked={field.value}
                      onCheckedChange={field.onChange}
                      // `enabled` is already watched once for this form; a
                      // second `watch()` inside the render is what the React
                      // Compiler refuses to touch.
                      disabled={!enabled}
                    />
                  </FormControl>
                </FormItem>
              )}
            />

            <Separator />

            {/* Actions */}
            <div className="flex flex-wrap gap-3">
              <Button type="submit" disabled={saveMutation.isPending}>
                {saveMutation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
                {t('notificationsPage.email.save')}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => verifyMutation.mutate()}
                disabled={verifyMutation.isPending || !host}
              >
                {verifyMutation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Shield className="mr-2 h-4 w-4" />}
                {t('notificationsPage.email.verify')}
              </Button>
            </div>
          </form>
        </Form>

        {/* Test email — separate sub-form so save validation does not block test */}
        <Form {...testEmailForm}>
          <form
            onSubmit={testEmailForm.handleSubmit((values) => testMutation.mutate(values))}
            className="flex items-start gap-2 pt-4 mt-4 border-t"
          >
            <FormField
              control={testEmailForm.control}
              name="to"
              render={({ field }) => (
                <FormItem className="flex-1 max-w-64 space-y-1">
                  <FormControl>
                    <Input
                      type="email"
                      {...field}
                      placeholder={t('notificationsPage.email.testPlaceholder')}
                      className="h-8 text-xs"
                    />
                  </FormControl>
                  <FormMessage className="text-[10px]" />
                </FormItem>
              )}
            />
            <Button
              type="submit"
              variant="outline"
              size="sm"
              disabled={testMutation.isPending || !enabled}
            >
              {testMutation.isPending ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> : <Send className="mr-2 h-3.5 w-3.5" />}
              {t('notificationsPage.email.sendTest')}
            </Button>
          </form>
        </Form>
      </CardContent>
    </Card>
  )
}
