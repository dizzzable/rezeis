import { useState, type ReactElement } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'

import { api } from '@/lib/api'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { activeLocale } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

/**
 * «Получатели» of one broadcast (completeness D4): who it reached, who it did
 * not, and the reason the delivery path wrote down. That reason existed only
 * in `broadcast_messages.error_message`, and no screen read it — "who did not
 * get it and why" meant digging through the event log with no broadcast filter.
 */

export type RecipientStatusFilter = 'ALL' | 'PENDING' | 'SENT' | 'FAILED' | 'CANCELED'

interface RecipientRow {
  readonly id: string
  readonly userId: string
  readonly name: string | null
  readonly username: string | null
  readonly telegramId: string | null
  readonly status: 'PENDING' | 'SENT' | 'FAILED' | 'CANCELED'
  readonly errorMessage: string | null
  readonly sentAt: string | null
  readonly inTelegram: boolean
}

interface RecipientPage {
  readonly items: readonly RecipientRow[]
  readonly total: number
  readonly page: number
  readonly limit: number
}

const PAGE_SIZE = 25

const STATUS_VARIANT: Record<RecipientRow['status'], 'default' | 'secondary' | 'destructive' | 'outline'> = {
  SENT: 'default',
  PENDING: 'secondary',
  FAILED: 'destructive',
  CANCELED: 'outline',
}

/**
 * The recorded reason in words, for the ones the delivery path writes on
 * purpose; anything else (a Telegram error, a relay detail) is shown as it is.
 */
function reasonText(t: TFunction, reason: string | null): string {
  if (reason === null || reason.length === 0) return '—'
  switch (reason) {
    case 'telegram_blocked_by_user':
      return t('broadcastPage.recipients.reasons.blocked', { defaultValue: 'Заблокировал бота' })
    case 'skipped_no_telegram':
    case 'no Telegram account: media cannot be delivered':
      return t('broadcastPage.recipients.reasons.noTelegram', {
        defaultValue: 'Нет Telegram — медиа доступно только там, пропущен',
      })
    case 'telegram_skipped_no_account':
      return t('broadcastPage.recipients.reasons.feedOnly', {
        defaultValue: 'Нет Telegram — доставлено в ленту кабинета',
      })
    case 'broadcasts_opted_out':
      return t('broadcastPage.recipients.reasons.optedOut', {
        defaultValue: 'Отключил рассылки — только лента кабинета',
      })
    default:
      if (reason.startsWith('telegram_skipped_')) {
        return t('broadcastPage.recipients.reasons.telegramSkipped', {
          defaultValue: 'Telegram не отправлен ({{detail}}), доставлено в ленту кабинета',
          detail: reason.slice('telegram_skipped_'.length),
        })
      }
      return reason
  }
}

function recipientLabel(row: RecipientRow): string {
  if (row.name) return row.username ? `${row.name} (@${row.username})` : row.name
  if (row.username) return `@${row.username}`
  if (row.telegramId) return `tg ${row.telegramId}`
  return row.userId
}

export function BroadcastRecipientsDialog({
  broadcastId,
  onClose,
}: {
  readonly broadcastId: string | null
  readonly onClose: () => void
}): ReactElement {
  const { t } = useTranslation()
  const [status, setStatus] = useState<RecipientStatusFilter>('ALL')
  const [page, setPage] = useState(1)

  const { data, isLoading, isError } = useQuery<RecipientPage>({
    queryKey: adminQueryKeys.broadcast.recipients(broadcastId ?? '', status, page),
    queryFn: async ({ signal }) =>
      (
        await api.get<RecipientPage>(`/admin/broadcast/${broadcastId}/recipients`, {
          params: { page, limit: PAGE_SIZE, ...(status === 'ALL' ? {} : { status }) },
          signal,
        })
      ).data,
    enabled: broadcastId !== null,
    placeholderData: keepPreviousData,
  })

  const pages = data === undefined ? 1 : Math.max(1, Math.ceil(data.total / data.limit))

  return (
    <Dialog
      open={broadcastId !== null}
      onOpenChange={(open) => {
        if (!open) {
          setStatus('ALL')
          setPage(1)
          onClose()
        }
      }}
    >
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('broadcastPage.recipients.title', { defaultValue: 'Получатели рассылки' })}</DialogTitle>
          <DialogDescription>
            {t('broadcastPage.recipients.description', {
              defaultValue: 'Кому рассылка дошла, кому нет и почему — по каждому получателю.',
            })}
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-center justify-between gap-3">
          <Select
            value={status}
            onValueChange={(value) => {
              setStatus(value as RecipientStatusFilter)
              setPage(1)
            }}
          >
            <SelectTrigger
              className="w-56"
              aria-label={t('broadcastPage.recipients.filter', { defaultValue: 'Статус' })}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">{t('broadcastPage.recipients.statuses.ALL', { defaultValue: 'Все' })}</SelectItem>
              <SelectItem value="SENT">{t('broadcastPage.recipients.statuses.SENT', { defaultValue: 'Доставлено' })}</SelectItem>
              <SelectItem value="FAILED">{t('broadcastPage.recipients.statuses.FAILED', { defaultValue: 'Не доставлено' })}</SelectItem>
              <SelectItem value="PENDING">{t('broadcastPage.recipients.statuses.PENDING', { defaultValue: 'Ожидает' })}</SelectItem>
              <SelectItem value="CANCELED">{t('broadcastPage.recipients.statuses.CANCELED', { defaultValue: 'Отменено / отозвано' })}</SelectItem>
            </SelectContent>
          </Select>
          {data !== undefined && (
            <span className="text-xs text-muted-foreground tabular-nums">
              {t('broadcastPage.recipients.total', { defaultValue: 'Всего: {{count}}', count: data.total })}
            </span>
          )}
        </div>

        {isLoading ? (
          <div className="space-y-2">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-9 w-full" />)}</div>
        ) : isError ? (
          <p className="py-8 text-center text-sm text-destructive">
            {t('broadcastPage.recipients.loadFailed', { defaultValue: 'Не удалось загрузить получателей' })}
          </p>
        ) : !data?.items.length ? (
          <p className="py-8 text-center text-sm text-muted-foreground">
            {t('broadcastPage.recipients.empty', { defaultValue: 'Нет получателей с таким статусом' })}
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('broadcastPage.recipients.columns.recipient', { defaultValue: 'Получатель' })}</TableHead>
                <TableHead>{t('broadcastPage.recipients.columns.status', { defaultValue: 'Статус' })}</TableHead>
                <TableHead>{t('broadcastPage.recipients.columns.reason', { defaultValue: 'Причина' })}</TableHead>
                <TableHead>{t('broadcastPage.recipients.columns.sentAt', { defaultValue: 'Когда' })}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.items.map((row) => (
                <TableRow key={row.id} data-testid="broadcast-recipient-row">
                  <TableCell className="text-sm">{recipientLabel(row)}</TableCell>
                  <TableCell>
                    <Badge variant={STATUS_VARIANT[row.status]}>
                      {t(`broadcastPage.recipients.statuses.${row.status}`, { defaultValue: row.status })}
                    </Badge>
                  </TableCell>
                  <TableCell className="max-w-xs break-words text-xs text-muted-foreground">
                    {reasonText(t, row.errorMessage)}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground tabular-nums">
                    {row.sentAt ? new Date(row.sentAt).toLocaleString(activeLocale()) : '—'}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}

        {pages > 1 && (
          <div className="flex items-center justify-end gap-2">
            <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
              {t('broadcastPage.recipients.prev', { defaultValue: 'Назад' })}
            </Button>
            <span className="text-xs text-muted-foreground tabular-nums">
              {t('broadcastPage.recipients.pageOf', { defaultValue: '{{page}} из {{pages}}', page, pages })}
            </span>
            <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
              {t('broadcastPage.recipients.next', { defaultValue: 'Дальше' })}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
