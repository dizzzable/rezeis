import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeftRight, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import { usePlans } from '@/features/plans/plans-api'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { assignShader, previewFor, type Assignment, type Styles } from './shader-settings'
import type { BrandingFormDraft } from './branding-form-schema'
import { BrandingPreview } from './branding-preview'
import { CardEffectPicker } from './card-effect-section'
import { CARD_EFFECT_REGISTRY, getCardEffectDefaults, getCardEffectDef } from './card-effect-registry'

export function ShaderStudio({ values, active, planId, selectPlan, update, readStyles, saveStyles }: {
  values: BrandingFormDraft
  active: boolean
  planId: string
  selectPlan: (id: string) => void
  update: (patch: Partial<Assignment>) => void
  readStyles: () => Styles
  saveStyles: (styles: Styles) => void
}) {
  const { t, i18n } = useTranslation()
  const words = (key: string, ru: string, en: string) => t('brandingPage.shaderStudio.' + key, {
    defaultValue: i18n.language.startsWith('ru') ? ru : en,
  })
  const { data: plans } = usePlans()
  const [reference, compare] = useState<Assignment | null>(null)
  const styles = values.planCardStyles ?? {}
  const rule = planId ? styles[planId]?.subscriptionEffect : undefined
  const current: Assignment = rule ?? {
    cardEffect: values.cardEffect, cardEffectProps: values.cardEffectProps ?? {},
    cardEffectOpacity: values.cardEffectOpacity ?? 1,
  }
  const name = (id: string) => t('brandingPage.cardEffects.' + id, {
    defaultValue: getCardEffectDef(id)?.name ?? id,
  })
  const write = (value?: Assignment) => saveStyles(assignShader(readStyles(), planId, value))
  function patch(data: Partial<Assignment>) {
    if (!planId) { update(data); return }
    // Read through the form on every callback. The picker sends id and defaults
    // in the same event, before React has rendered the new id.
    const latest = readStyles()[planId]?.subscriptionEffect ?? current
    write({ ...latest, ...data })
  }
  function step(delta: number) {
    const n = CARD_EFFECT_REGISTRY.length
    const index = CARD_EFFECT_REGISTRY.findIndex(e => e.id === current.cardEffect)
    const entry = CARD_EFFECT_REGISTRY[((index < 0 && delta < 0 ? 0 : index) + n + delta) % n]!
    patch({ cardEffect: entry.id, cardEffectProps: getCardEffectDefaults(entry.id) })
  }
  const standalone = (value: Assignment) => (
    <div className="min-w-0 flex-1 space-y-1">
      <p className="truncate text-xs font-medium">{name(value.cardEffect)}</p>
      <BrandingPreview values={previewFor(values, value)} focus="motion-only" />
    </div>
  )
  const target = words('target', 'Фон подписки после покупки', 'Subscription background after purchase')
  const ids = new Set((plans ?? []).map(plan => plan.id))
  const inherits = !!planId && !rule
  return (
    <Card data-shader-studio="">
      <CardHeader>
        <CardTitle>Reiwa Shader Studio</CardTitle>
        <p className="text-sm text-muted-foreground">{words('priority', 'Сначала применяется фон тарифа, затем фон по позиции, затем общий. Градиент остаётся на своей позиции.', 'A plan assignment takes priority over a position, then the global effect. Gradients stay with their positions.')}</p>
      </CardHeader>
      <CardContent className="space-y-4">
        <label className="block space-y-2 text-sm font-medium">
          <span>{target}</span>
          <span className="relative block">
          <select value={planId} aria-label={target} data-shader-target=""
            className="block h-10 w-full min-w-0 appearance-none truncate rounded-md border bg-background pl-3 pr-9 text-foreground"
            onChange={e => { selectPlan(e.target.value); compare(null) }}>
            <option value="">{words('global', 'Общий фон подписок', 'Default subscription background')}</option>
            {(plans ?? []).map(plan => <option key={plan.id} value={plan.id}>
              {plan.name}{plan.isArchived ? words('archived', ' · архив', ' · archived') : ''}
              {styles[plan.id]?.subscriptionEffect ? ' · ' + name(styles[plan.id]!.subscriptionEffect!.cardEffect) : ''}
            </option>)}
            {Object.keys(styles).filter(id => !ids.has(id) && styles[id]?.subscriptionEffect).map(id =>
              <option value={id} key={id}>{id} · {name(styles[id]!.subscriptionEffect!.cardEffect)}</option>)}
          </select>
          <ChevronDown className="pointer-events-none absolute top-3 right-3 size-4" />
          </span>
        </label>
        {planId && <div className="space-y-2 rounded-lg border p-3">
          <p className="text-xs text-muted-foreground">{inherits
            ? words('inherited', 'Пока действуют настройки позиции и общий фон. Выберите отдельный эффект или отключите анимацию для этого тарифа.', 'Position and global settings apply. Choose an effect or disable animation for this plan.')
            : words('customized', 'Фон закреплён за тарифом при любом порядке подписок. «Без эффекта» оставляет только оформление карточки.', 'This background follows the plan in any order. No effect keeps the static card design.')}</p>
          <div className="flex flex-wrap gap-2">
            {inherits
              ? <Button type="button" size="sm" onClick={() => write(current)}>{words('custom', 'Настроить отдельно', 'Customize plan')}</Button>
              : <Button type="button" size="sm" variant="outline" onClick={() => {write();compare(null)}}>{words('inherit', 'Вернуть наследование', 'Inherit again')}</Button>}
            {styles[planId]?.cardEffect && <Button type="button" size="sm" variant="outline" onClick={() => {
              const style = styles[planId]!
              write({ cardEffect: style.cardEffect!, cardEffectProps: style.cardEffectProps ?? {}, cardEffectOpacity: style.cardEffectOpacity ?? 1 })
            }}>{words('fromShop', 'Взять с витрины', 'Copy from store')}</Button>}
            {rule && <Button type="button" size="sm" variant="outline" onClick={() => {
              const latest = readStyles()
              saveStyles({ ...latest, [planId]: { ...latest[planId], ...rule } })
            }}>{words('copy', 'Скопировать на витрину', 'Copy to store')}</Button>}
          </div>
          {styles[planId]?.textureUrl && <p className="text-xs text-muted-foreground">{words('texture', 'На витрине загруженная текстура имеет приоритет над анимацией.', 'An uploaded store texture takes priority over the animation.')}</p>}
        </div>}
        {!inherits && <>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="icon" variant="outline" aria-label={words('prev', 'Предыдущий фон', 'Previous background')} onClick={() => step(-1)}><ChevronLeft /></Button>
            <Button type="button" size="icon" variant="outline" aria-label={words('next', 'Следующий фон', 'Next background')} onClick={() => step(1)}><ChevronRight /></Button>
            <Button type="button" variant="outline" size="sm" aria-pressed={!!reference} onClick={() => compare(reference ? null : current)}>
              <ArrowLeftRight />{reference ? words('end', 'Закрыть сравнение', 'End comparison') : words('compare', 'Сравнить', 'Compare')}
            </Button>
            {reference && <Button type="button" size="sm" variant="outline" onClick={() => {patch(reference);compare(null)}}>{words('restore', 'Вернуть первый', 'Restore first')}</Button>}
          </div>
          {active && reference && <div data-shader-comparison="" className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(240px,100%),1fr))]">{standalone(reference)}{standalone(current)}</div>}
          <CardEffectPicker effect={current.cardEffect} props={current.cardEffectProps} opacity={current.cardEffectOpacity}
            livePreview={active && !reference}
            renderSample={(cardEffect, cardEffectProps, cardEffectOpacity) =>
              <BrandingPreview values={previewFor(values, {cardEffect, cardEffectProps, cardEffectOpacity})} focus="motion-only" />
            }
            onEffectChange={cardEffect => patch({cardEffect})}
            onPropsChange={cardEffectProps => patch({cardEffectProps})}
            onOpacityChange={cardEffectOpacity => patch({cardEffectOpacity})} />
        </>}
      </CardContent>
    </Card>
  )
}
