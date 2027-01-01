import { Boxes, CodeXml, MonitorPlay, Users } from 'lucide-react'
import type { Business35, Runtime40 } from './business35'
import { describeOperations90 } from './route-description90'
import { useLabels } from './use-extensions'

export function RuntimeReview({ app, platform, rewards, sdk70, sdkVersion, simple, inspect = false }: { sdk70?: boolean; sdkVersion?: string; simple?: boolean; app: Runtime40;
  platform?: Business35['platform']; rewards?: Business35['rewards']; inspect?: boolean }) {
  const { locale } = useLabels()
  const ru = locale === 'ru'
  const fieldTypes = ru
    ? { text: 'Текст', integer: 'Целое число', select: 'Выбор', checkbox: 'Флажок', image: 'Изображение' }
    : { text: 'Text', integer: 'Integer', select: 'Choice', checkbox: 'Checkbox', image: 'Image' }
  const locations = ru
    ? { profile: 'Профиль', home: 'Главная', subscriptions: 'Подписка', bonuses: 'Бонусы', admin: 'Стенд панели',
        plans: 'Тарифы', support: 'Поддержка', referrals: 'Приглашения', transactions: 'Транзакции',
        notifications: 'Уведомления', faq: 'Вопросы', promo: 'Промокод', events: 'События' }
    : { profile: 'Profile', home: 'Home', subscriptions: 'Subscription', bonuses: 'Rewards', admin: 'Admin test bench',
        plans: 'Plans', support: 'Support', referrals: 'Referrals', transactions: 'Transactions',
        notifications: 'Notifications', faq: 'FAQ', promo: 'Promo', events: 'Events' }
  const metrics = [
    [MonitorPlay, platform?.ui === 'dom' ? 'DOM' : app.surface === '2d' ? 'Canvas 2D' : 'WebGL 2', app.width + ' × ' + app.height],
    [Boxes, ru ? 'Ячеек инвентаря' : 'Inventory slots', app.inventory],
    [Users, ru ? 'Общие комнаты' : 'Shared rooms', app.rooms || (ru ? 'Нет' : 'Off')],
  ] as const
  return <section className="min-w-0 space-y-3 rounded-xl border bg-card p-4 text-sm">
    <h4 className="flex items-center gap-2 font-semibold"><CodeXml className="size-4" aria-hidden />Plugin SDK {sdk70 ? sdkVersion ?? '7.0' : platform?.fullstack ? '6.0' : platform ? '5.0' : '4.0'}</h4>
    {platform && <div className="space-y-2 text-muted-foreground">
      <p>PostgreSQL · {platform.storage.tables.length} {ru ? 'табл.' : 'tables'} · {platform.storage.maxRows.toLocaleString(locale)}
        {ru ? ' строк' : ' rows'} · {Math.ceil(platform.storage.maxBytes / 1024)} KiB</p>
      <details>
        <summary className="cursor-pointer font-medium">{ru ? 'Проверить методы и события' : 'Review methods and events'} · {platform.routes.length}</summary>
        {platform.routes.map(route => <div key={route.name} className="mt-2 border-t pt-2 [overflow-wrap:anywhere]">
          <strong>{route.name}</strong> · {route.trigger} · {route.scope === 'shared' ? (ru ? 'Общие' : 'Shared') : (ru ? 'Личные' : 'Private')}
          <p>{describeOperations90(route,ru)}</p>
          {route.webhook && <span> · Webhook ({route.webhook})</span>}
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-lg bg-muted p-2 text-xs">
            {JSON.stringify(route.operations, null, 2)}
          </pre>
        </div>)}
      </details>
      <p>{ru ? 'Для включения подтвердите доступ к данным отдельно. Разрешение на метод не даёт прав на начисления.'
        : 'Approve data access separately before activation. Method access grants no permission to issue rewards.'}</p>
    </div>}
    <ul className="flex flex-wrap gap-1.5">
      {app.placements.map(key => <li key={key} className="rounded-full bg-muted px-2.5 py-1 text-xs">{locations[key]}</li>)}
    </ul>
    <dl className="grid gap-2 sm:grid-cols-3">
      {metrics.slice(0, simple ? 1 : undefined).map(([Icon, name, value]) => <div key={name} className="space-y-1 rounded-lg border p-3">
        <dt className="flex items-center gap-2 text-xs text-muted-foreground"><Icon className="size-4 shrink-0" aria-hidden />{name}</dt>
        <dd className="font-medium tabular-nums">{value}</dd>
      </div>)}
    </dl>
    {platform?.fullstack?.forms && <details className="rounded-lg border p-3 [overflow-wrap:anywhere]">
      <summary className="cursor-pointer font-medium">
        {ru ? 'Проверить формы и получателей' : 'Review forms and recipients'} · {platform.fullstack.forms.length}
      </summary>
      {platform.fullstack.receipts && <p className="mt-2">{ru ? 'По нажатию участника приложение получит тип формы и итог. Номер, поля и файлы остаются у оператора.' : 'At the member’s request, the app receives the form type and decision. The ID, fields and files stay with the operator.'}</p>}
      {platform.fullstack.forms.map(form => <section key={form.id} className="mt-3 space-y-2 border-t pt-3">
        <h5 className="font-semibold"><bdi>{form.title[locale]}</bdi> · <code>{form.id}</code></h5>
        <p>{form.route
          ? <>{ru ? 'Внешний сервис после согласия участника' : 'External service with member consent'} · <code>{form.route}</code></>
          : ru ? 'Только в панели' : 'Panel only'}</p>
        <ul className="space-y-2">
          {form.fields.map(field => <li key={field.name}>
            <bdi>{field.label[locale]}</bdi> · <code>{field.name}</code>
            <p className="text-xs text-muted-foreground">
              {fieldTypes[field.type]} · {field.required ? ru ? 'Обязательно' : 'Required' : ru ? 'Необязательно' : 'Optional'}
              {field.options && <> · <bdi>{field.options.join(' / ')}</bdi></>}
            </p>
          </li>)}
        </ul>
      </section>)}
    </details>}
    {platform?.fullstack?.integrations?.map(i => <p key={i.route} className="break-all">
      HTTPS · {i.route} ({i.fields.join(', ')}) → {i.result.join(', ')}
    </p>)}
    {simple ? <p>{ru ? 'Приложение выполняется в изолированном окне. На сервере доступны только разрешённые методы.'
      : 'The app runs in a sandbox and can only call approved server methods.'}</p> : <>
    <p>{ru ? 'Авторский JavaScript работает в изолированном окне. На сервере модуль WASM проверяет ход и запрашивает награду в пределах утверждённого бюджета.'
      : 'Custom JavaScript runs in a sandbox. The server runs the WASM move logic and enforces your reward budget.'}</p>
    <p className="text-muted-foreground">{ru
      ? 'Проверьте правила расчёта перед выдачей прав. Игрок может отправить любые значения из допустимого диапазона без прохождения игры.'
      : 'Review the scoring logic before granting access. A player can submit any allowed input without playing.'}</p></>}
    {app.rooms > 0 && <p>{ru ? 'Игроки одной комнаты видят общий результат. После смены поколения комнаты начинаются заново.'
      : 'Players in a room can see its shared results. Rooms reset with each generation.'}</p>}
    {app.tournament && <section className="space-y-2 border-t pt-3">
      <h5 className="font-medium">{ru ? 'Турнир' : 'Tournament'} · {app.tournament.days} {ru ? 'дн.' : 'days'} · UTC</h5>
      <p>{app.tournament.scoring === 'sum'
        ? ru ? 'Сумма прибавок к первому счётчику' : 'Sum of first counter increases'
        : ru ? 'Лучшая прибавка к первому счётчику' : 'Best first counter increase'}</p>
      <p className="text-muted-foreground">{ru ? 'Отсчёт сезонов' : 'Season anchor'} · {app.tournament.startsOn ?? '1970-01-01'}</p>
      <ol className="grid gap-1">
        {app.tournament.prizes.map((item, i) => {
          const reward = rewards?.[item - 1]
          return reward && <li key={i}>#{i + 1} · <bdi>{reward.label[locale]}</bdi> · {reward.amount} {ru ? 'дн.' : 'days'}</li>
        })}
      </ol>
      <p className="text-xs text-muted-foreground">{ru
        ? 'Личный код можно забрать в течение следующего сезона. Проверьте лимиты на крупнейший приз и на все места вместе.'
        : 'Winners can claim their personal code during the next season. Allow for the largest prize and the total prize budget.'}</p>
    </section>}
    {inspect && <details>
      <summary className="cursor-pointer font-medium">{ru ? 'Посмотреть код интерфейса' : 'Inspect interface code'}</summary>
      {(['js','html','css'] as const).map(key => app[key] && <div key={key} className="mt-3 min-w-0">
        <p className="mb-1 font-mono text-xs">{key.toUpperCase()} · {new TextEncoder().encode(app[key]).length.toLocaleString(locale)} B</p>
        <pre className="max-h-60 overflow-auto whitespace-pre-wrap rounded-lg bg-muted p-3 text-xs [overflow-wrap:anywhere]">{app[key]}</pre>
      </div>)}
    </details>}
  </section>
}
