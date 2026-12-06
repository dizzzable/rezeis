import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Gift, Loader2 } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { api } from '@/lib/api'
import { getErrorMessage } from '@/lib/http-errors'

/**
 * ── «ВЫДАТЬ ДОП. УСЛУГУ» ─────────────────────────────────────────────────────
 *
 * The operator gives a subscriber an add-on for free (completeness C3). The
 * user card used to QUOTE add-ons only; giving one meant editing the raw limit,
 * which leaves no entitlement, no end and nothing the ledger can take back.
 *
 * The list is the cabinet's own offer for this subscription
 * (`…/add-on-grants/offer`): only what the subscriber could buy, with the
 * lifetime it would be sold for. On a subscription of two parts an add-on that
 * either part can take asks which one — the server refuses to guess, exactly
 * as the cabinet's checkout does (`ADDON_TARGET_PART_REQUIRED`).
 *
 * One idempotency key per opening of the dialog, kept across retries: a lost
 * answer or a double click grants once. A fresh key only after a grant that
 * is known not to have happened (`OPERATOR_GRANT_FAILED`).
 */

export type AddOnTargetPart = 'primary' | 'secondary'

interface OfferedAddOn {
  readonly id: string
  readonly name: string
  readonly type: 'EXTRA_TRAFFIC' | 'EXTRA_DEVICES' | 'RESET_TRAFFIC'
  readonly value: number
  readonly lifetime: 'UNTIL_NEXT_RESET' | 'UNTIL_SUBSCRIPTION_END'
  readonly targetParts?: readonly AddOnTargetPart[]
}

export interface AddOnGrantOffer {
  readonly availability: 'AVAILABLE' | 'EMPTY'
  readonly addOns: readonly OfferedAddOn[]
  readonly parts?: {
    readonly primary: { readonly label: string }
    readonly secondary: { readonly label: string }
  }
}

function newGrantKey(): string {
  const source = globalThis.crypto
  if (source !== undefined && typeof source.randomUUID === 'function') return source.randomUUID()
  return `grant-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function errorCode(error: unknown): string | null {
  const code = (error as { response?: { data?: { code?: unknown } } } | null)?.response?.data?.code
  return typeof code === 'string' ? code : null
}

/** Whether the part has to be named: the server refuses to guess when both parts can take it. */
function grantNeedsPart(addOn: OfferedAddOn | undefined): boolean {
  return (addOn?.targetParts?.length ?? 0) > 1
}

export function SubscriptionAddOnGrant({ subscriptionId }: { readonly subscriptionId: string }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        className="h-6 px-2 text-[10px]"
        onClick={() => setOpen(true)}
      >
        <Gift className="mr-1 h-3 w-3" />
        {t('userDetailPanel.addOnGrant.button', { defaultValue: 'Выдать доп. услугу' })}
      </Button>
      {open ? <GrantDialog subscriptionId={subscriptionId} onClose={() => setOpen(false)} /> : null}
    </>
  )
}

function GrantDialog({ subscriptionId, onClose }: { readonly subscriptionId: string; readonly onClose: () => void }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [addOnId, setAddOnId] = useState('')
  const [part, setPart] = useState<AddOnTargetPart | ''>('')
  // Minted with the dialog, so every retry from it is the same grant.
  const [idempotencyKey, setIdempotencyKey] = useState(newGrantKey)

  const offer = useQuery({
    queryKey: ['admin', 'subscriptions', subscriptionId, 'add-on-grant-offer'],
    queryFn: async () =>
      (await api.get<AddOnGrantOffer>(`/admin/users/subscriptions/${subscriptionId}/add-on-grants/offer`)).data,
  })
  const addOns = offer.data?.addOns ?? []
  const selected = addOns.find((addOn) => addOn.id === addOnId)
  const needsPart = grantNeedsPart(selected)
  const partLabel = (value: AddOnTargetPart): string =>
    offer.data?.parts?.[value].label ??
    (value === 'primary'
      ? t('userDetailPanel.addOnGrant.primaryPart', { defaultValue: 'Первая часть' })
      : t('userDetailPanel.addOnGrant.secondaryPart', { defaultValue: 'Вторая часть' }))

  const refusal = (error: unknown): string => {
    switch (errorCode(error)) {
      case 'ADDON_TARGET_PART_REQUIRED':
        return t('userDetailPanel.addOnGrant.errors.partRequired', {
          defaultValue: 'Обе части подписки могут принять эту услугу — выберите, для какой она.',
        })
      case 'ADDON_TARGET_PART_UNAVAILABLE':
        return t('userDetailPanel.addOnGrant.errors.partUnavailable', {
          defaultValue: 'Эту услугу нельзя выдать на выбранную часть подписки.',
        })
      case 'ADDON_LIFETIME_UNAVAILABLE':
        return t('userDetailPanel.addOnGrant.errors.lifetimeUnavailable', {
          defaultValue: 'Эту услугу нельзя выдать на её срок для этой подписки.',
        })
      case 'USER_BLOCKED':
        return t('userDetailPanel.addOnGrant.errors.blocked', {
          defaultValue: 'Пользователь заблокирован: сначала разблокируйте его.',
        })
      case 'OPERATOR_GRANT_FAILED':
        return t('userDetailPanel.addOnGrant.errors.failed', {
          defaultValue: 'Услуга не была выдана. Попробуйте ещё раз.',
        })
      case 'IDEMPOTENCY_KEY_CONFLICT':
        return t('userDetailPanel.addOnGrant.errors.conflict', {
          defaultValue: 'Эта выдача уже выполнена с другими параметрами. Откройте окно заново.',
        })
      default:
        return getErrorMessage(
          error,
          t('userDetailPanel.addOnGrant.errors.generic', { defaultValue: 'Не удалось выдать доп. услугу' }),
        )
    }
  }

  const grant = useMutation({
    mutationFn: async () =>
      (
        await api.post<{ replayed: boolean }>(`/admin/users/subscriptions/${subscriptionId}/add-on-grants`, {
          addOnId,
          idempotencyKey,
          ...(needsPart && part !== '' ? { targetPart: part } : {}),
        })
      ).data,
    onSuccess: (data) => {
      void queryClient.invalidateQueries({ queryKey: ['admin', 'users'] })
      toast.success(
        data.replayed
          ? t('userDetailPanel.addOnGrant.alreadyGranted', { defaultValue: 'Эта услуга уже была выдана' })
          : t('userDetailPanel.addOnGrant.granted', { defaultValue: 'Доп. услуга выдана' }),
      )
      onClose()
    },
    onError: (error) => {
      // Known not to have happened: the next press is a new grant.
      if (errorCode(error) === 'OPERATOR_GRANT_FAILED') setIdempotencyKey(newGrantKey())
      toast.error(refusal(error))
    },
  })

  const canGrant = selected !== undefined && (!needsPart || part !== '') && !grant.isPending

  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('userDetailPanel.addOnGrant.title', { defaultValue: 'Выдать доп. услугу' })}</DialogTitle>
          <DialogDescription>
            {t('userDetailPanel.addOnGrant.description', {
              defaultValue:
                'Бесплатно, тем же путём, что и покупка: лимиты поднимутся, профиль Remnawave обновится, а в истории платежей появится запись «Выдано оператором» на 0.',
            })}
          </DialogDescription>
        </DialogHeader>

        {offer.isLoading ? (
          <div className="flex justify-center py-6">
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          </div>
        ) : offer.isError ? (
          <p className="text-sm text-destructive">
            {getErrorMessage(
              offer.error,
              t('userDetailPanel.addOnGrant.offerFailed', { defaultValue: 'Не удалось загрузить доп. услуги' }),
            )}
          </p>
        ) : addOns.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="add-on-grant-empty">
            {t('userDetailPanel.addOnGrant.empty', {
              defaultValue: 'Этой подписке сейчас нельзя выдать ни одной доп. услуги.',
            })}
          </p>
        ) : (
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="add-on-grant-addon">
                {t('userDetailPanel.addOnGrant.addOnLabel', { defaultValue: 'Доп. услуга' })}
              </Label>
              <Select
                value={addOnId}
                onValueChange={(value) => {
                  setAddOnId(value)
                  setPart('')
                }}
              >
                <SelectTrigger id="add-on-grant-addon" className="h-8 text-xs">
                  <SelectValue
                    placeholder={t('userDetailPanel.addOnGrant.addOnPlaceholder', { defaultValue: 'Выберите услугу' })}
                  />
                </SelectTrigger>
                <SelectContent>
                  {addOns.map((addOn) => (
                    <SelectItem key={addOn.id} value={addOn.id}>
                      {addOn.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {selected?.lifetime === 'UNTIL_NEXT_RESET' ? (
                <p className="text-[11px] text-muted-foreground">
                  {t('userDetailPanel.addOnGrant.untilReset', { defaultValue: 'Действует до следующего сброса трафика.' })}
                </p>
              ) : null}
            </div>
            {needsPart ? (
              <div className="space-y-1.5">
                <Label htmlFor="add-on-grant-part">
                  {t('userDetailPanel.addOnGrant.partLabel', { defaultValue: 'Для какой части подписки' })}
                </Label>
                <Select value={part} onValueChange={(value) => setPart(value as AddOnTargetPart)}>
                  <SelectTrigger id="add-on-grant-part" className="h-8 text-xs">
                    <SelectValue
                      placeholder={t('userDetailPanel.addOnGrant.partPlaceholder', { defaultValue: 'Выберите часть' })}
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {(selected?.targetParts ?? []).map((value) => (
                      <SelectItem key={value} value={value}>
                        {partLabel(value)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : null}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('userDetailPanel.addOnGrant.cancel', { defaultValue: 'Отмена' })}
          </Button>
          <Button onClick={() => grant.mutate()} disabled={!canGrant}>
            {grant.isPending ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : null}
            {t('userDetailPanel.addOnGrant.submit', { defaultValue: 'Выдать' })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
