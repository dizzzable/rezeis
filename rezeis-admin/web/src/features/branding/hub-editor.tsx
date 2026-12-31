import { useQuery } from '@tanstack/react-query'
import { arrayMove } from '@dnd-kit/sortable'
import { ArrowDown, ArrowUp, Blocks, CircleDot, Sparkles, TicketPercent, Trophy } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { usePermissionStore } from '@/features/rbac'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { useReadAccess } from '@/lib/use-read-access'
import { DEFAULT_HUB, HEADER_ACTIONS, type ActivityHub, type HeaderAction } from './branding-form-schema'
import { hubIcons, hubTitle, orderedActions, type HubItem } from './hub'

const native = { quests: Sparkles, wheel: CircleDot, contests: Trophy, promo: TicketPercent }
const choice = 'min-h-10 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm'

export function HubEditor({ actions, onActions, value = DEFAULT_HUB, onChange }: {
  actions: readonly HeaderAction[]
  onActions: (next: HeaderAction[]) => void
  value?: ActivityHub
  onChange?: (next: ActivityHub) => void
}) {
  const { t, i18n } = useTranslation()
  const ru = i18n.language.startsWith('ru')
  const allowed = usePermissionStore(s => s.loaded && s.extensionsPreview)
  const access = useReadAccess(adminQueryKeys.extensions.all, { denyMissing: true })
  const tabs = useQuery({
    queryKey: adminQueryKeys.extensions.list,
    queryFn: async ({ signal }) => {
      const { extensionsApi } = await import('../extensions/extensions-api')
      return access.read(extensionsApi.list(), signal)
    },
    enabled: allowed && !access.denied, retry: false,
  })
  const available = allowed && !access.denied && !tabs.isError
    ? tabs.data?.filter(row => row.enabled && !row.removed && !row.incompatible &&
      ((row.slots.includes('cabinet.tabs') && row.grants.includes('ui.cabinet.tabs')) ||
        (row.slots.includes('cabinet.profile') && (row.grants.includes('catalog.launch')
          ? row.grants.includes('runtime.bonuses') : row.grants.includes('game.state'))))) ?? [] : []
  const labels = {
    promo: t('brandingPage.sections.nav.dest.promo', { defaultValue: 'Промокоды' }),
    quests: t('brandingPage.sections.nav.quests', { defaultValue: 'Задания' }),
    wheel: t('brandingPage.sections.nav.wheel', { defaultValue: 'Колесо фортуны' }),
    contests: t('brandingPage.sections.nav.contests', { defaultValue: 'Конкурсы' }),
    headerHint: t('brandingPage.sections.nav.headerHint', { defaultValue: 'Выберите действия и их порядок. Кабинет скроет недоступные функции. Покупка и уведомления остаются в шапке.' }),
    hubName: t('brandingPage.sections.nav.hubName', { defaultValue: 'Бонусы' }),
    hubTitleRu: t('brandingPage.sections.nav.hubTitleRu', { defaultValue: 'Название на русском' }),
    hubTitleEn: t('brandingPage.sections.nav.hubTitleEn', { defaultValue: 'Название на английском' }),
    hubIcon: t('brandingPage.sections.nav.hubIcon', { defaultValue: 'Значок раздела' }),
    hubMode: t('brandingPage.sections.nav.hubMode', { defaultValue: 'Группировка кнопок' }),
    hubLayout: t('brandingPage.sections.nav.hubLayout', { defaultValue: 'Вид раздела' }),
    separate: t('brandingPage.sections.nav.separate', { defaultValue: 'Отдельно' }),
    auto: t('brandingPage.sections.nav.auto', { defaultValue: 'Авто' }),
    grouped: t('brandingPage.sections.nav.grouped', { defaultValue: 'Вместе' }),
    cards: t('brandingPage.sections.nav.cards', { defaultValue: 'Карточки' }),
    list: t('brandingPage.sections.nav.list', { defaultValue: 'Список' }),
    separateInfo: t('brandingPage.sections.nav.separateInfo', { defaultValue: 'Каждое действие открывается напрямую. Если места мало, кнопки переносятся на следующую строку.' }),
    autoInfo: t('brandingPage.sections.nav.autoInfo', { defaultValue: 'При ширине шапки до 440 пикселей несколько доступных действий объединяются. Одна кнопка открывается напрямую.' }),
    groupedInfo: t('brandingPage.sections.nav.groupedInfo', { defaultValue: 'Одна кнопка открывает раздел даже с одним действием. Пустой раздел скрыт.' }),
    pluginsInfo: t('brandingPage.sections.nav.pluginsInfo', { defaultValue: 'До 4 вкладок и 4 игр в пределах лимита профиля. У каждого пользователя видны только доступные ему действия.' }),
    missingTab: t('brandingPage.sections.nav.missingTab', { defaultValue: 'Недоступная вкладка' }),
    loadTabsFailed: t('brandingPage.sections.nav.loadTabsFailed', { defaultValue: 'Не удалось проверить вкладки. Сохранённый выбор остаётся в списке.' }),
    hubEmpty: t('brandingPage.sections.nav.hubEmpty', { defaultValue: 'Раздел скрыт, пока нет доступных действий.' }),
    giftIcon: t('brandingPage.sections.nav.giftIcon', { defaultValue: 'Подарок' }),
    sparklesIcon: t('brandingPage.sections.nav.sparklesIcon', { defaultValue: 'Искры' }),
    gameIcon: t('brandingPage.sections.nav.gameIcon', { defaultValue: 'Геймпад' }),
    trophyIcon: t('brandingPage.sections.nav.trophyIcon', { defaultValue: 'Кубок' }),
    starIcon: t('brandingPage.sections.nav.starIcon', { defaultValue: 'Звезда' }),
    ticketIcon: t('brandingPage.sections.nav.ticketIcon', { defaultValue: 'Билет' }),
  }
  const enabled = orderedActions(actions, value)
  const all = [...enabled, ...HEADER_ACTIONS.filter(key => !actions.includes(key)),
    ...available.filter(row => !value.plugins.some(plugin => plugin.id === row.id))
      .map(row => ({ id: row.id, ...((row.grants.includes('game.state') || row.grants.includes('app.runtime')) && { game: true as const }) }))]
  function save(next: HubItem[]) {
    const plugins = next.flatMap((item, position) => typeof item === 'string' ? [] : [{ id: item.id, position, ...(item.game && { game: true as const }) }])
    const keys = next.filter((item): item is HeaderAction => typeof item === 'string')
    if (keys.join() !== actions.join()) onActions(keys)
    if (JSON.stringify(value.plugins) !== JSON.stringify(plugins)) onChange?.({ ...value, plugins })
  }
  const Badge = hubIcons[value.icon]
  return <fieldset className="mb-5 min-w-0 space-y-4 rounded-xl border p-3 sm:p-4">
    <legend className="px-1 text-sm font-medium">{t('brandingPage.sections.nav.headerActions', { defaultValue: 'Кнопки в шапке' })}</legend>
    <div className="flex items-center gap-3">
      <span className="rounded-xl bg-primary/10 p-3 text-primary"><Badge className="size-5" aria-hidden /></span>
      <span className="min-w-0 font-semibold [overflow-wrap:anywhere]">{hubTitle(value, i18n.language, labels.hubName)}</span>
    </div>
    <div role="group" aria-label={labels.hubMode} className="grid grid-cols-3 gap-1 rounded-lg bg-muted p-1">
      {(['separate','auto','grouped'] as const).map(mode =>
        <button type="button" className={choice} key={mode} aria-pressed={value.mode === mode}
          onClick={() => onChange?.({ ...value, mode })}>{labels[mode]}</button>)}
    </div>
    <p className="text-xs text-muted-foreground">{labels[(value.mode + 'Info') as 'autoInfo' | 'separateInfo' | 'groupedInfo']}</p>
    <div className="grid gap-3 sm:grid-cols-2">
      {(['titleRu','titleEn'] as const).map(key => <label key={key} className="min-w-0 space-y-1 text-xs">
        <span>{key === 'titleRu' ? labels.hubTitleRu : labels.hubTitleEn}</span>
        <Input maxLength={32} placeholder={key === 'titleRu' ? 'Бонусы' : 'Rewards'} value={value[key]}
          onChange={event => onChange?.({ ...value, [key]: event.target.value })} />
      </label>)}
    </div>
    <div className="flex flex-wrap items-end gap-3">
      <div className="min-w-0 grow basis-[16.25rem] space-y-1">
        <span className="text-xs">{labels.hubIcon}</span>
        <div className="grid grid-cols-6 gap-1" role="group" aria-label={labels.hubIcon}>
          {(Object.keys(hubIcons) as ActivityHub['icon'][]).map(icon => {
            const Glyph = hubIcons[icon]
            const name = labels[`${icon}Icon` as const]
            return <button key={icon} type="button" aria-label={name} title={name} aria-pressed={value.icon === icon}
              className="grid h-10 w-full max-w-12 place-items-center rounded-lg border text-muted-foreground transition-colors hover:bg-muted aria-pressed:border-primary aria-pressed:bg-primary/10 aria-pressed:text-primary"
              onClick={() => onChange?.({ ...value, icon })}><Glyph className="size-4" aria-hidden /></button>
          })}
        </div>
      </div>
      <div className="space-y-1">
        <span className="text-xs">{labels.hubLayout}</span>
        <div role="group" aria-label={labels.hubLayout} className="grid grid-cols-2 rounded-lg bg-muted p-1">
          {(['cards','list'] as const).map(layout => <button key={layout} type="button" className={choice}
            aria-pressed={value.layout === layout} onClick={() => onChange?.({ ...value, layout })}>{labels[layout]}</button>)}
        </div>
      </div>
    </div>
    <div className="space-y-2 border-t pt-3">
      <p className="text-xs text-muted-foreground">{labels.headerHint}</p>
      {(available.length > 0 || value.plugins.length > 0) && <p className="text-xs text-muted-foreground">{labels.pluginsInfo}</p>}
      {allowed && tabs.isError && <p role="status" className="text-xs">{labels.loadTabsFailed}</p>}
      {!enabled.length && <p role="status" className="text-sm">{labels.hubEmpty}</p>}
      {all.map((item, index) => {
        const active = index < enabled.length
        const Icon = typeof item === 'string' ? native[item] : Blocks
        const row = typeof item === 'string' ? undefined : available.find(tab => tab.id === item.id)
        const label = typeof item === 'string' ? labels[item] : row?.name?.[ru ? 'ru' : 'en'] ?? labels.missingTab
        return <div key={typeof item === 'string' ? item : item.id} className="flex min-h-12 items-center gap-2 rounded-lg border px-2">
          <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">{label}
            {row && <small className="block text-muted-foreground">{row.extensionId}</small>}
          </span>
          {active && ([-1, 1] as const).map(offset => {
            const Move = offset === -1 ? ArrowUp : ArrowDown
            const name = offset === -1
              ? t('brandingPage.sections.nav.moveUp', { defaultValue: 'Выше' })
              : t('brandingPage.sections.nav.moveDown', { defaultValue: 'Ниже' })
            return <button type="button" key={offset} aria-label={name + ' · ' + label}
              className="grid size-9 place-items-center rounded-md text-muted-foreground hover:bg-muted disabled:opacity-30"
              disabled={index + offset < 0 || index + offset >= enabled.length}
              onClick={() => save(arrayMove(enabled, index, index + offset))}><Move className="size-4" aria-hidden /></button>
          })}
          <Switch aria-label={label} checked={active} disabled={!active && typeof item !== 'string' && value.plugins.length >= 8}
            onCheckedChange={checked => save(checked ? [...enabled, item] : enabled.filter((_, n) => n !== index))} />
        </div>
      })}
    </div>
  </fieldset>
}
