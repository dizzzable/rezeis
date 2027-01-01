import { ChevronDown, PanelsTopLeft } from 'lucide-react'
import { SlotPreview90 } from './slot-preview90'
import { Amount } from './game-fields'
import type { Section } from './fullstack-policy60'
import { useOperationsWords } from './use-extensions'

export function SectionLayout60({ installationId, layout, allowReplace, otherLaunch, update }: {
  installationId?: string;
  layout: Section[]; allowReplace: boolean; otherLaunch: boolean; update: (layout: Section[]) => void
}) {
  const t = useOperationsWords()
  const labels = {
    home: t('anchorHome60', 'Главная', 'Home'),
    subscriptions: t('anchorSubs60', 'Подписки', 'Subscriptions'),
    plans: t('anchorPlans60', 'Тарифы', 'Plans'),
    support: t('anchorHelp60', 'Поддержка', 'Support'),
    referrals: t('anchorRefs60', 'Приглашения', 'Invitations'),
    transactions: t('anchorHistory60', 'Транзакции', 'Transactions'),
    notifications: t('anchorInbox60', 'Уведомления', 'Notifications'),
    faq: t('anchorFaq60', 'Вопросы и ответы', 'FAQ'),
    promo: t('anchorPromo60', 'Промокоды', 'Promo codes'),
    events: t('anchorEvents60', 'События', 'Events'),
  }
  return <section className="space-y-3 border-t pt-3">
    <h5 className="flex items-center gap-2 font-semibold"><PanelsTopLeft className="size-4" aria-hidden />
      {t('anchors60', 'Размещение в кабинете', 'Cabinet placement')}</h5>
    <p className="text-muted-foreground">{t('anchorHint60',
      'Чем меньше номер, тем выше кнопка в группе. Если скрыть её, API и обработчики продолжат работать.',
      'Lower numbers appear first in each group. Hiding a button leaves APIs and handlers enabled.')}</p>
    <div className="grid gap-3 md:grid-cols-2">
      {layout.map(item => {
        const change = (patch: Partial<Section>) => update(layout.map(row => row.place === item.place ? { ...row, ...patch } : row))
        const name = labels[item.place]
        return <fieldset key={item.place} className="min-w-0 space-y-3 rounded-xl border p-3">
          <legend className="px-1 font-medium">{name}</legend>
          <div className="grid grid-cols-[minmax(0,1fr)_5.5rem] items-start gap-2">
            <label className={item.position === 'hidden' ? 'col-span-2 grid min-w-0 gap-1' : 'grid min-w-0 gap-1'}>
              {t('anchorPosition60', 'Кнопка запуска', 'Launch button')}
              <span className="relative min-w-0">
                <select className="h-9 w-full min-w-0 appearance-none rounded-md border bg-background pl-2 pr-7 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                  value={item.position} onChange={event => {
                    const value = event.target.value
                    if (value === 'before' || value === 'after' || value === 'hidden') {
                      change({ position: value, ...(value === 'hidden' && { replace: false, order: 90 }) })
                    }
                  }}>
                  <option value="before">{t('anchorAbove60', 'Сверху', 'Above content')}</option>
                  <option value="after">{t('anchorBelow60', 'Снизу', 'Below content')}</option>
                  <option value="hidden">{t('anchorOff60', 'Скрыть', 'Hidden')}</option>
                </select>
                <ChevronDown className="pointer-events-none absolute top-1/2 right-2 size-4 -translate-y-1/2 text-foreground" aria-hidden />
              </span>
            </label>
            {item.position !== 'hidden' && <Amount label={t('anchorOrder60', 'Порядок', 'Order')}
              min={0} max={99} value={item.order} set={order => change({ order })} />}
          </div>
          {allowReplace && item.position !== 'hidden' && <label className="flex items-start gap-2">
            <input type="checkbox" checked={item.replace} onChange={e => change({ replace: e.target.checked })} />
            {t('anchorReplace60', 'Предлагать замену раздела', 'Offer section replacement')}
          </label>}
          {installationId && <SlotPreview90 own={installationId} current={item}/>}
        </fieldset>
      })}
    </div>
    {!otherLaunch && layout.every(item => item.position === 'hidden') &&
      <p role="alert">{t('anchorRequired60', 'Оставьте хотя бы одну кнопку для участника.', 'Keep at least one member launch button.')}</p>}
  </section>
}
