import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'

type Props =
  | { denied: true }
  | { denied?: false; stale?: boolean; busy: boolean; retry: () => void }

export function ReadProblem(props: Props) {
  const { t } = useTranslation()
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-4 text-sm">
      <span>
        {props.denied
          ? t('common.readDenied', { defaultValue: 'Доступ к данным закрыт.' })
          : props.stale
            ? t('common.readStale', { defaultValue: 'Не удалось обновить данные. Показаны предыдущие значения.' })
            : t('common.readFailed', { defaultValue: 'Не удалось загрузить данные.' })}
      </span>
      {!props.denied && (
        <Button type="button" size="sm" variant="outline" disabled={props.busy} onClick={props.retry}>
          {t('common.retry', { defaultValue: 'Повторить' })}
        </Button>
      )}
    </div>
  )
}
