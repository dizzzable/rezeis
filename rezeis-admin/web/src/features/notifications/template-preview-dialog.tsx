import { useState, type ReactElement } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Loader2, Send } from 'lucide-react'
import { toast } from 'sonner'

import { useHasPermission } from '@/features/rbac'
import { api } from '@/lib/api'
import { getErrorMessage } from '@/lib/http-errors'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'

/**
 * Preview of a notification template with sample values, and «Отправить себе»
 * (completeness D2).
 *
 * The server renders it through the renderer delivery uses, so `{{traffic}}`
 * and the dates come out as a customer would read them; a placeholder it has
 * no sample for shows as `‹name›`. The text is shown as the cabinet feed shows
 * it — plain, never as HTML injected into the panel. «Отправить себе» sends
 * the Telegram version to the id given here: the panel keeps no Telegram id
 * for an admin, so the field remembers the last one on this device.
 */

export interface TemplatePreviewDraft {
  readonly title?: string
  readonly body?: string
  readonly titleEn?: string | null
  readonly bodyEn?: string | null
}

interface PreviewResponse {
  readonly type: string
  readonly locale: 'ru' | 'en'
  readonly title: string
  readonly body: string
  readonly html: string
  readonly buttons: ReadonlyArray<{
    readonly text: string
    readonly url?: string
    readonly webAppPath?: string
    readonly callbackData?: string
  }>
}

/** Where the operator's own Telegram id is remembered between tests, on this device only. */
export const OWN_TELEGRAM_ID_STORAGE_KEY = 'rezeis.admin.ownTelegramId'

function readOwnTelegramId(): string {
  try {
    return window.localStorage.getItem(OWN_TELEGRAM_ID_STORAGE_KEY) ?? ''
  } catch {
    return ''
  }
}

function rememberOwnTelegramId(value: string): void {
  try {
    window.localStorage.setItem(OWN_TELEGRAM_ID_STORAGE_KEY, value)
  } catch {
    // Private mode or a full quota: the field just starts empty next time.
  }
}

export function TemplatePreviewDialog({
  template,
  draft,
  onClose,
}: {
  readonly template: { readonly id: string; readonly type: string } | null
  readonly draft?: TemplatePreviewDraft
  readonly onClose: () => void
}): ReactElement {
  const { t } = useTranslation()
  const canSend = useHasPermission('notifications', 'edit')
  const [locale, setLocale] = useState<'ru' | 'en'>('ru')
  const [telegramId, setTelegramId] = useState(readOwnTelegramId)
  const draftBody = draft ?? {}

  const { data, isLoading, isError } = useQuery<PreviewResponse>({
    queryKey: ['admin', 'notification-template-preview', template?.id ?? '', locale, JSON.stringify(draftBody)],
    queryFn: async () =>
      (await api.post<PreviewResponse>(`/admin/notifications/templates/${template?.id}/preview`, { locale, ...draftBody }))
        .data,
    enabled: template !== null,
    staleTime: 0,
  })

  const sendMutation = useMutation({
    mutationFn: async () =>
      (
        await api.post<{ ok: boolean; reason?: string; addressed: boolean }>(
          `/admin/notifications/templates/${template?.id}/send-test`,
          { locale, ...draftBody, ...(telegramId.trim() ? { telegramId: telegramId.trim() } : {}) },
        )
      ).data,
    onSuccess: (result) => {
      if (telegramId.trim()) rememberOwnTelegramId(telegramId.trim())
      if (result.ok) {
        toast.success(
          result.addressed
            ? t('notificationsPage.templates.preview.sent', { defaultValue: 'Отправлено в Telegram' })
            : t('notificationsPage.templates.preview.sentDev', { defaultValue: 'Отправлено разработчику бота' }),
        )
      } else {
        toast.error(
          t('notificationsPage.templates.preview.notSent', {
            defaultValue: 'Бот не подтвердил доставку ({{reason}})',
            reason: result.reason ?? '—',
          }),
        )
      }
    },
    onError: (err) =>
      toast.error(getErrorMessage(err, t('notificationsPage.templates.preview.sendFailed', { defaultValue: 'Не удалось отправить' }))),
  })

  return (
    <Dialog open={template !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {t('notificationsPage.templates.preview.title', {
              defaultValue: 'Предпросмотр: {{type}}',
              type: template?.type ?? '',
            })}
          </DialogTitle>
          <DialogDescription>
            {t('notificationsPage.templates.preview.description', {
              defaultValue:
                'Шаблон с примерными значениями — так его увидит клиент. Переменная без примера показана как ‹имя›.',
            })}
          </DialogDescription>
        </DialogHeader>

        <Tabs value={locale} onValueChange={(value) => setLocale(value === 'en' ? 'en' : 'ru')}>
          <TabsList>
            <TabsTrigger value="ru">RU</TabsTrigger>
            <TabsTrigger value="en">EN</TabsTrigger>
          </TabsList>
        </Tabs>

        {isLoading ? (
          <div className="flex justify-center py-8">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : isError || data === undefined ? (
          <p className="py-6 text-center text-sm text-destructive">
            {t('notificationsPage.templates.preview.loadFailed', { defaultValue: 'Не удалось построить предпросмотр' })}
          </p>
        ) : (
          <div className="space-y-3 rounded-md border p-4" data-testid="template-preview">
            <p className="text-sm font-semibold">{data.title}</p>
            <p className="whitespace-pre-wrap break-words text-sm">{data.body}</p>
            {data.buttons.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {data.buttons.map((button, index) => (
                  <Badge key={`${button.text}-${index}`} variant="secondary">
                    {button.text}
                  </Badge>
                ))}
              </div>
            )}
          </div>
        )}

        {canSend && (
          <div className="space-y-1.5">
            <Label htmlFor="template-test-telegram" className="text-xs font-medium text-muted-foreground">
              {t('notificationsPage.templates.preview.telegramLabel', { defaultValue: 'Ваш Telegram ID' })}
            </Label>
            <div className="flex gap-2">
              <Input
                id="template-test-telegram"
                value={telegramId}
                onChange={(e) => setTelegramId(e.target.value)}
                placeholder={t('notificationsPage.templates.preview.telegramPlaceholder', {
                  defaultValue: 'напр. 123456789',
                })}
                className="font-mono text-xs"
                inputMode="numeric"
              />
              <Button onClick={() => sendMutation.mutate()} disabled={sendMutation.isPending || template === null}>
                {sendMutation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}
                {t('notificationsPage.templates.preview.send', { defaultValue: 'Отправить себе' })}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              {t('notificationsPage.templates.preview.telegramHint', {
                defaultValue:
                  'Сообщение уйдёт через бота на этот Telegram ID, с кнопками шаблона. Пустое поле — разработчику бота, как тест рассылки. ID запоминается на этом устройстве.',
              })}
            </p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
