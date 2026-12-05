/**
 * «Показать тело» — the raw payload of one received payment webhook.
 * ─────────────────────────────────────────────────────────────────
 * The endpoint has been there all along: `GET admin/payments/webhooks/events/:id`
 * with `includeRaw=true`, gated on `payment_webhooks:resolve`, and it WRITES AN
 * AUDIT ENTRY (`auditPayloadReveal`) because the body is the provider's own
 * message and may carry the payer's data. The panel had no caller at all: an
 * operator could see that an event failed and could replay it, but not read
 * what arrived.
 *
 * Reading is audited, so it is behind a confirmation that says so rather than
 * fetched on render. `redactedPayload` is what the panel normally stores;
 * `rawPayload` is the untouched body and is what the operator needs when a
 * signature or a field name is in question.
 */
import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { FileJson } from 'lucide-react'

import { api } from '@/lib/api'
import { getErrorMessage } from '@/lib/http-errors'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { useHasPermission } from '@/features/rbac'

/** What `GET …/events/:id` answers (`AdminPaymentWebhookEventDetailInterface`). */
export interface WebhookEventDetail {
  readonly id: string
  readonly providerEventId: string | null
  readonly eventStatus: string | null
  readonly status: string
  readonly payloadHash: string | null
  readonly redactedPayload: unknown
  readonly rawPayload: unknown | null
}

/** The event this button reads; anything with an id will do. */
export interface RevealableWebhookEvent {
  readonly id: string
  readonly providerEventId: string | null
  readonly gatewayType: string
}

export function WebhookPayloadButton({ event }: { readonly event: RevealableWebhookEvent }) {
  const { t } = useTranslation()
  const canResolve = useHasPermission('payment_webhooks', 'resolve')
  const [open, setOpen] = useState(false)
  const [detail, setDetail] = useState<WebhookEventDetail | null>(null)

  const reveal = useMutation({
    mutationFn: async () =>
      (
        await api.get(
          `/admin/payments/webhooks/events/${encodeURIComponent(event.id)}?includeRaw=true`,
        )
      ).data as WebhookEventDetail,
    onSuccess: (body) => setDetail(body),
  })

  if (!canResolve) return null

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        // The payload is read once per opening, and the audit entry with it:
        // reopening asks again rather than silently reusing a body the operator
        // may have read already.
        if (!next) {
          setDetail(null)
          reveal.reset()
        }
      }}
    >
      <AlertDialogTrigger asChild>
        <Button variant="outline" size="sm" className="h-7 text-xs">
          <FileJson className="mr-1 h-3 w-3" aria-hidden="true" />
          {t('paymentsPage.webhooks.payloadAction')}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent className="max-w-3xl">
        <AlertDialogHeader>
          <AlertDialogTitle>{t('paymentsPage.webhooks.payloadTitle')}</AlertDialogTitle>
          <AlertDialogDescription>{t('paymentsPage.webhooks.payloadAuditNotice')}</AlertDialogDescription>
        </AlertDialogHeader>
        <p className="font-mono text-xs text-muted-foreground">
          {t('paymentsPage.webhooks.payloadEvent', {
            gateway: event.gatewayType,
            providerEventId: event.providerEventId ?? '-',
          })}
        </p>
        {detail !== null ? (
          <div className="space-y-2">
            <p className="text-xs text-muted-foreground">
              {t('paymentsPage.webhooks.payloadHash', { hash: detail.payloadHash ?? '-' })}
            </p>
            <pre
              data-webhook-payload=""
              className="max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-md border bg-muted/40 p-2 font-mono text-[11px]"
            >
              {JSON.stringify(detail.rawPayload ?? detail.redactedPayload, null, 2)}
            </pre>
            <p className="text-xs text-muted-foreground">
              {detail.rawPayload === null
                ? t('paymentsPage.webhooks.payloadRedactedOnly')
                : t('paymentsPage.webhooks.payloadRawShown')}
            </p>
          </div>
        ) : reveal.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {getErrorMessage(reveal.error, t('paymentsPage.webhooks.payloadFailed'))}
          </p>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel>{t('common.close', { defaultValue: 'Закрыть' })}</AlertDialogCancel>
          {detail === null ? (
            <AlertDialogAction
              disabled={reveal.isPending}
              onClick={(clickEvent) => {
                clickEvent.preventDefault()
                reveal.mutate()
              }}
            >
              {t('paymentsPage.webhooks.payloadConfirm')}
            </AlertDialogAction>
          ) : null}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
