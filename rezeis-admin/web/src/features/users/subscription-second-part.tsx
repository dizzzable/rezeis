/**
 * «ВТОРАЯ ЧАСТЬ» — the second part of a subscription of two parts, in the
 * subscription card's quick edits.
 *
 * A plan of two parts gives a subscription two Remnawave profiles: the first
 * with the subscription's own limit, the second with its own squads and its
 * own traffic limit. The card showed and edited only the first. This block is
 * the second: its limit — the EFFECTIVE one, what its profile is given, which a
 * traffic add-on bought for the second part raises — with the same two controls
 * the first part's limit has (a number from 1, or the «без лимита» switch), the
 * add-ons inside it, and a reset of its counter alone.
 *
 * It saves by itself. The card's «Сохранить» sends only what the operator moved
 * among the first part's fields and reconciles those inputs with the answer;
 * folding a second limit into that would make one press change two profiles'
 * limits when the operator meant one.
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Infinity as InfinityIcon, RefreshCw, Wifi } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'

import { secondPartLimitPatch } from './second-part-limit-patch'
import type { UserSubscriptionSecondPart } from './user-detail-shape'

export function SubscriptionSecondPart({
  info,
  addOnLine,
  onSaveLimit,
  onResetTraffic,
}: {
  info: UserSubscriptionSecondPart
  /** «из них докупки: …» for the add-ons inside THIS limit; `null` when there are none. */
  addOnLine: string | null
  /** PATCHes `secondTrafficLimit`; rejects when the server refused. */
  onSaveLimit: (limit: number | null) => Promise<unknown>
  onResetTraffic: () => void
}) {
  const { t } = useTranslation()
  const [limit, setLimit] = useState(info.trafficLimit === null ? '' : String(info.trafficLimit))
  const [unlimited, setUnlimited] = useState(info.trafficLimit === null)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)

  const save = () => {
    const patch = secondPartLimitPatch({ stored: info.trafficLimit, typed: limit, unlimited })
    if (patch.kind === 'NEEDS_VALUE') {
      toast.info(
        t('userDetailPanel.subscriptions.secondPart.needsValue', {
          defaultValue: 'Укажите лимит второй части в GB (от 1) или включите «Вторая часть без лимита»',
        }),
      )
      return
    }
    if (patch.kind === 'UNCHANGED') {
      toast.info(t('userDetailPanel.subscriptions.noChanges'))
      setDirty(false)
      return
    }
    setSaving(true)
    onSaveLimit(patch.limit)
      .then(() => setDirty(false))
      // The mutation has already said why; the inputs keep what was typed.
      .catch(() => undefined)
      .finally(() => setSaving(false))
  }

  return (
    <div className="space-y-1.5 rounded-md border border-dashed px-2 py-1.5" data-testid="second-part">
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="font-medium">
          {t('userDetailPanel.subscriptions.secondPart.title', { defaultValue: 'Вторая часть' })}
          {' · '}
          {info.serverLabel}
        </span>
        <span className="text-[10px] text-muted-foreground">
          {info.remnawaveId === null
            ? t('userDetailPanel.subscriptions.secondPart.noProfile', { defaultValue: 'профиль ещё не создан' })
            : t('userDetailPanel.subscriptions.secondPart.profile', {
                defaultValue: 'профиль Remnawave #{{id}}',
                id: info.remnawaveId,
              })}
        </span>
      </div>
      <p className="text-[10px] text-muted-foreground">
        {info.issuedTrafficLimit === null
          ? t('userDetailPanel.subscriptions.secondPart.issuedUnlimited', {
              defaultValue: 'По тарифу: без лимита',
            })
          : t('userDetailPanel.subscriptions.secondPart.issued', {
              defaultValue: 'По тарифу: {{gb}} GB',
              gb: info.issuedTrafficLimit,
            })}
      </p>
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <Wifi className="h-3 w-3 text-muted-foreground/60" />
          {t('userDetailPanel.subscriptions.secondPart.limitLabel', {
            defaultValue: 'Лимит трафика второй части (GB)',
          })}
        </span>
        {/* `min="1"` for the first part's reason: Remnawave spells unlimited as 0 bytes. */}
        <Input
          type="number"
          min="1"
          className="h-7 w-40 text-xs text-right px-1.5"
          aria-label={t('userDetailPanel.subscriptions.secondPart.limitLabel', {
            defaultValue: 'Лимит трафика второй части (GB)',
          })}
          value={unlimited ? '' : limit}
          placeholder={unlimited ? '∞' : undefined}
          disabled={unlimited}
          onChange={(event) => {
            setLimit(event.target.value)
            setDirty(true)
          }}
        />
      </div>
      {addOnLine === null ? null : (
        <p className="text-right text-[10px] text-muted-foreground" data-testid="second-part-add-ons">
          {addOnLine}
        </p>
      )}
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <InfinityIcon className="h-3 w-3 text-muted-foreground/60" />
          {t('userDetailPanel.subscriptions.secondPart.unlimitedLabel', {
            defaultValue: 'Вторая часть без лимита',
          })}
        </span>
        <Switch
          checked={unlimited}
          onCheckedChange={(checked) => {
            setUnlimited(checked)
            setDirty(true)
          }}
          aria-label={t('userDetailPanel.subscriptions.secondPart.unlimitedLabel', {
            defaultValue: 'Вторая часть без лимита',
          })}
        />
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <RefreshCw className="h-3 w-3 text-muted-foreground/60" />
          {t('userDetailPanel.subscriptions.secondPart.resetTraffic', {
            defaultValue: 'Сбросить трафик второй части',
          })}
        </span>
        <Button
          size="sm"
          variant="outline"
          className="h-6 px-2 text-[10px]"
          // No profile, no counter: the server would answer that it reset nothing.
          disabled={info.remnawaveId === null}
          onClick={onResetTraffic}
          aria-label={t('userDetailPanel.subscriptions.secondPart.resetTraffic', {
            defaultValue: 'Сбросить трафик второй части',
          })}
        >
          {t('userDetailPanel.subscriptions.resetBtn')}
        </Button>
      </div>
      <div className="flex justify-end">
        <Button size="sm" className="h-6 px-2 text-[10px]" disabled={!dirty || saving} onClick={save}>
          {t('userDetailPanel.subscriptions.secondPart.saveBtn', { defaultValue: 'Сохранить лимит второй части' })}
        </Button>
      </div>
    </div>
  )
}
