import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { spendValid, type SpendDraft } from './contest-spend-draft'

export function SpendFields({
  value,
  change,
  cap,
  bonus,
}: {
  value: SpendDraft
  change: (draft: SpendDraft) => void
  cap: string
  bonus: string
}) {
  const { t } = useTranslation()
  const { tiers } = value
  const last = tiers[tiers.length - 1]!
  const changeRow = (i: number, patch: Partial<typeof last>) =>
    change({ ...value, tiers: tiers.map((r, j) => (i === j ? { ...r, ...patch } : r)) })
  return (
    <div className="space-y-3 rounded-lg bg-muted/40 p-3">
      <div className="flex flex-wrap gap-2">
        {(['TOTAL', 'PAYMENT'] as const).map((mode) => (
          <Button
            type="button"
            key={mode}
            size="sm"
            variant={value.mode === mode ? 'default' : 'outline'}
            aria-pressed={value.mode === mode}
            onClick={() => change({ ...value, mode })}
          >
            {mode === 'TOTAL'
              ? t('contestsPage.spend.total', { defaultValue: 'За весь период' })
              : t('contestsPage.spend.each', { defaultValue: 'За каждый платёж' })}
          </Button>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        {value.mode === 'TOTAL'
          ? t('contestsPage.spend.totalHint', { defaultValue: 'Остаток переносится на следующую оплату.' })
          : t('contestsPage.spend.eachHint', {
              defaultValue: 'Остаток сгорает после каждой оплаты. Номер ступени сохраняется.',
            })}
      </p>
      <fieldset className="grid gap-2 sm:grid-cols-2">
        <legend className="mb-2 text-sm font-medium">
          {t('contestsPage.spend.eligible', { defaultValue: 'Какие покупки учитываются' })}
        </legend>
        {(['NEW', 'RENEW', 'UPGRADE', 'ADDITIONAL'] as const).map((kind) => (
          <div key={kind} className="flex items-center justify-between gap-2">
            <Label className="flex items-center gap-2">
              <Checkbox
                checked={value.purchases.includes(kind)}
                disabled={value.purchases.length === 1 && value.purchases[0] === kind}
                onCheckedChange={(v) =>
                  change({
                    ...value,
                    purchases:
                      v === true ? [...value.purchases, kind] : value.purchases.filter((item) => item !== kind),
                  })
                }
              />
              {t(`contestsPage.spend.${kind}`, {
                defaultValue: {
                  NEW: 'Новые подписки',
                  RENEW: 'Продления',
                  UPGRADE: 'Смена тарифа',
                  ADDITIONAL: 'Дополнительные услуги',
                }[kind],
              })}
            </Label>
            <div className="flex shrink-0 items-center gap-1">
              <span aria-hidden>×</span>
              <Input
                className="w-20"
                inputMode="decimal"
                disabled={!value.purchases.includes(kind)}
                aria-label={
                  t('contestsPage.stage.weight', { defaultValue: 'Коэффициент' }) +
                  ' · ' +
                  t(`contestsPage.spend.${kind}`, { defaultValue: kind })
                }
                value={value.factors[kind] ?? '1'}
                onChange={(event) => change({ ...value, factors: { ...value.factors, [kind]: event.target.value } })}
              />
            </div>
          </div>
        ))}
      </fieldset>
      <p className="text-xs text-muted-foreground">
        {t('contestsPage.stage.weightHint', { defaultValue: 'Коэффициент от 0,01 до 100 умножает зачтённую сумму.' })}
      </p>
      <Label className="flex gap-2">
        <Checkbox checked={value.entry} onCheckedChange={(v) => change({ ...value, entry: v === true })} />
        {t('contestsPage.spend.entry', { defaultValue: 'Дать один билет за вступление' })}
      </Label>
      <p className="text-xs text-muted-foreground">
        {t('contestsPage.spend.tiers', {
          defaultValue:
            'Одна строка — фиксированная цена. Добавьте ступени для прогрессивной шкалы. Указывайте суммы в базовой валюте панели.',
        })}
      </p>
      {tiers.map((row, i) => (
        <div key={i} className="flex items-end gap-2">
          <Label className="grid min-w-0 flex-1 gap-1">
            {t('contestsPage.spend.from', { defaultValue: 'С билета №' })}
            <Input
              disabled={i === 0}
              inputMode="numeric"
              value={row.from}
              onChange={(e) => changeRow(i, { from: e.target.value })}
            />
          </Label>
          <Label className="grid min-w-0 flex-1 gap-1">
            {t('contestsPage.spend.price', { defaultValue: 'Сумма за билет' })}
            <Input inputMode="decimal" value={row.price} onChange={(e) => changeRow(i, { price: e.target.value })} />
          </Label>
          {i > 0 && (
            <Button
              type="button"
              variant="outline"
              aria-label={t('contestsPage.spend.remove', { defaultValue: 'Удалить ступень' })}
              onClick={() => change({ ...value, tiers: tiers.filter((_, j) => i !== j) })}
            >
              ×
            </Button>
          )}
        </div>
      ))}
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={tiers.length >= 10}
        onClick={() =>
          change({
            ...value,
            tiers: [
              ...tiers,
              {
                from: String(Number(last.from) + 10),
                price: String(Math.round(Number(last.price.replace(',', '.')) * 200) / 100),
              },
            ],
          })
        }
      >
        {t('contestsPage.spend.add', { defaultValue: '+ Добавить ступень' })}
      </Button>
      <p className="text-xs text-muted-foreground">
        {t('contestsPage.spend.hint', {
          defaultValue:
            'Только исполненные оплаты за период. Возвраты вычитаются. Курс фиксируется при публикации. Без курса оплата не учитывается.',
        })}
      </p>
      <p className="text-xs text-muted-foreground">
        {t('contestsPage.spend.review', {
          defaultValue:
            'Рекомендуем выдачу после проверки. При потере билетов до выдачи приз блокируется. Уже выданные призы автоматически не отзываются.',
        })}
      </p>
      {!spendValid(value, cap, bonus) && (
        <p role="alert" className="text-sm text-destructive">
          {t('contestsPage.spend.invalid', {
            defaultValue:
              'Проверьте лимит, бонусы и шкалу. Номера и суммы должны расти, суммы — до двух знаков после запятой.',
          })}
        </p>
      )}
    </div>
  )
}
