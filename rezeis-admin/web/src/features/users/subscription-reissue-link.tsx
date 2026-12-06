import { useTranslation } from 'react-i18next'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { KeyRound, Loader2 } from 'lucide-react'
import { toast } from 'sonner'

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
import { api } from '@/lib/api'
import { getErrorMessage } from '@/lib/http-errors'

/**
 * ── «ПЕРЕВЫПУСТИТЬ ССЫЛКУ» ──────────────────────────────────────────────────
 *
 * The operator rotates the subscription's link (completeness Remnawave C1):
 * `POST /admin/users/subscriptions/:id/reissue-link`, the subscription's own
 * rotation — the one the cabinet's «Сбросить ссылку» runs — so the stored link
 * is the live one afterwards and, on a subscription of two parts, both
 * profiles and the merged link are rotated. Irreversible, so it asks first and
 * says exactly what stops working.
 */

interface ReissueAnswer {
  readonly reissued: true
  readonly secondPartLinkRotated?: boolean
  readonly secondPartNote?: string
}

export function SubscriptionReissueLink({
  subscriptionId,
  twoParts,
}: {
  readonly subscriptionId: string
  /** A subscription of two parts: the dialog says that both links change. */
  readonly twoParts: boolean
}) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()

  const reissue = useMutation({
    mutationFn: async () =>
      (await api.post<ReissueAnswer>(`/admin/users/subscriptions/${subscriptionId}/reissue-link`)).data,
    onSuccess: (answer) => {
      void queryClient.invalidateQueries({ queryKey: ['admin', 'users'] })
      if (answer.secondPartLinkRotated === false) {
        // The first link is new and the old one is dead; the second part's is
        // not rotated — the server's note says what that means and what to do.
        toast.warning(
          t('userDetailPanel.reissueLink.secondPartNotRotated', {
            defaultValue: 'Ссылка перевыпущена, но ссылку второй части сбросить не удалось',
          }),
          answer.secondPartNote === undefined ? undefined : { description: answer.secondPartNote },
        )
        return
      }
      toast.success(t('userDetailPanel.reissueLink.done', { defaultValue: 'Ссылка перевыпущена' }))
    },
    onError: (error) =>
      toast.error(
        getErrorMessage(
          error,
          t('userDetailPanel.reissueLink.failed', { defaultValue: 'Не удалось перевыпустить ссылку' }),
        ),
      ),
  })

  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button size="sm" variant="outline" className="h-6 px-2 text-[10px]" disabled={reissue.isPending}>
          {reissue.isPending ? (
            <Loader2 className="mr-1 h-3 w-3 animate-spin" />
          ) : (
            <KeyRound className="mr-1 h-3 w-3" />
          )}
          {t('userDetailPanel.reissueLink.button', { defaultValue: 'Перевыпустить ссылку' })}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t('userDetailPanel.reissueLink.title', { defaultValue: 'Перевыпустить ссылку подписки?' })}
          </AlertDialogTitle>
          <AlertDialogDescription className="space-y-2">
            <span className="block">
              {t('userDetailPanel.reissueLink.explain', {
                defaultValue:
                  'Старая ссылка перестанет работать сразу во всех приложениях, куда она добавлена. Подписчику нужно будет заново добавить новую ссылку из кабинета или бота. Отменить это нельзя.',
              })}
            </span>
            {twoParts ? (
              <span className="block" data-testid="reissue-link-two-parts">
                {t('userDetailPanel.reissueLink.twoParts', {
                  defaultValue:
                    'У подписки две части: перевыпускаются ссылки обоих профилей и общая ссылка, которую видит подписчик.',
                })}
              </span>
            ) : null}
            <span className="block">
              {t('userDetailPanel.reissueLink.devicesKept', {
                defaultValue: 'Устройства не удаляются: их можно удалить по одному в списке устройств.',
              })}
            </span>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('userDetailPanel.reissueLink.cancel', { defaultValue: 'Отмена' })}</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => reissue.mutate()}
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
          >
            {t('userDetailPanel.reissueLink.confirm', { defaultValue: 'Перевыпустить' })}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
