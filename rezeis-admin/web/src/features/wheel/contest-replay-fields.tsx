import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { newReplay, type ReplayOptions } from './contests-api'

export function ReplayFields({
  value,
  change,
}: {
  value: ReplayOptions | null
  change: (options: ReplayOptions | null) => void
}) {
  const { t } = useTranslation()
  const labels = {
    autoplay: t('contestsPage.replay.auto', { defaultValue: 'Запускать при первом открытии конкурсов' }),
    repeat: t('contestsPage.replay.repeat', { defaultValue: 'Разрешить повторный просмотр' }),
    showTickets: t('contestsPage.replay.showTickets', { defaultValue: 'Номера выигравших билетов' }),
    showChances: t('contestsPage.replay.showChances', { defaultValue: 'Шансы победителей' }),
  }
  return (
    <div className="space-y-3 border-t pt-3">
      <Label className="flex items-center gap-2">
        <Checkbox checked={value !== null} onCheckedChange={(v) => change(v === true ? newReplay() : null)} />
        {t('contestsPage.replay.enable', { defaultValue: 'Показывать жеребьёвку в кабинете' })}
      </Label>
      {value ? (
        <>
          <fieldset className="space-y-2">
            <legend className="text-sm">
              {t('contestsPage.replay.audience', { defaultValue: 'Кому видны итоги и анимация' })}
            </legend>
            <div className="flex flex-wrap gap-2">
              {(['ENTRANTS', 'ALL'] as const).map((a) => (
                <Button
                  type="button"
                  size="sm"
                  key={a}
                  aria-pressed={a === value.audience}
                  variant={a === value.audience ? 'default' : 'outline'}
                  onClick={() => change({ ...value, audience: a })}
                >
                  {a === 'ALL'
                    ? t('contestsPage.replay.ALL', { defaultValue: 'Всем пользователям' })
                    : t('contestsPage.replay.ENTRANTS', { defaultValue: 'Только участникам' })}
                </Button>
              ))}
            </div>
          </fieldset>
          <div className="grid gap-3 sm:grid-cols-2">
            {(Object.keys(labels) as Array<keyof typeof labels>).map((key) => (
              <Label key={key} className="flex items-center gap-2">
                <Checkbox checked={value[key]} onCheckedChange={(v) => change({ ...value, [key]: v === true })} />
                {labels[key]}
              </Label>
            ))}
          </div>
          {!value.repeat && (
            <p className="text-xs font-medium">
              {t('contestsPage.replay.once', {
                defaultValue: 'Один просмотр на аккаунт. Закрытие или пропуск анимации тоже считается просмотром.',
              })}
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            {t('contestsPage.replay.hint', {
              defaultValue:
                'Показываем сохранённые результаты. Имена скрыты частично. Для зрителей без заявки показ доступен 30 дней.',
            })}
          </p>
        </>
      ) : (
        <p className="text-xs text-muted-foreground">
          {t('contestsPage.replay.disabled', { defaultValue: 'Останется обычный список победителей без анимации.' })}
        </p>
      )}
    </div>
  )
}
