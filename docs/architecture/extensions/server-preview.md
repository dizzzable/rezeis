# Extensions: закрытый серверный контракт / Private server preview

## Plugin SDK 2.0

[Инструкция](../../../extension-kit/SDK-2.md) · [English](../../../extension-kit/SDK-2.en.md). Сохраняется чтение 1-preview.1. Вкладка Reiwa передаёт событие через POST /api/v1/me/extension-tabs и POST /api/internal/extensions/tabs. В панели POST /api/admin/extensions/installations/:id/events использует текущего администратора. Хост заново разбирает пакет, проверяет выданные права, ревизию и sequence. В PostgreSQL запись сериализуется по установке и аккаунту. Вкладки используют отдельную таблицу extension_states с каскадным удалением при физическом удалении владельца.

Новое объявление Reiwa — web.extension-studio-v2. Обновляйте контракт в extension-kit/src/studio.ts, рендерер в rezeis-admin/web/src/features/extensions/studio-view.tsx и studio.css. В рабочей папке с обоими репозиториями запустите из extension-kit команду `node scripts/sync-studio.mjs`, затем проверку с --check. Файлы копируются для независимых сборок. Приложения не загружают исходники друг у друга.


Это API панели для локального пилота, не API разработчика плагинов. По умолчанию
`REZEIS_EXTENSIONS_PREVIEW=false`. После штатной миграции БД для проверки на
изолированном стенде задать `REZEIS_EXTENSIONS_PREVIEW=true` процессу API и
перезапустить его. Доступ только с обычной авторизацией активного `DEV` с правом
`settings:edit` без обязательной смены пароля. Не давать токен панели автору пакета.
Выключение флага скрывает раздел, закрывает управление и прекращает выдачу карточек, но не меняет БД.

**English.** Private operator API, off by default. On an isolated, migrated test
instance set `REZEIS_EXTENSIONS_PREVIEW=true` and restart the API. Requires an
active `DEV` with `settings:edit` and no pending password reset. Never share
panel credentials with extension authors. Turning the flag off hides management
and stops delivery without changing persisted state.

## Разделы и вход / Sections and entry

Список мест, типов и прав доступен в Extension Kit через `node src/cli.mjs slots`.
Новые блоки кабинета требуют `panel.extension-placements` и явного объявления
`web.extension-placements` всеми активными API Reiwa. Для авторизации действует
отдельное подтверждение и одно активное оформление на экран. Пересечение проверяется
под блокировкой реестра. Данные оператора и страницы расширений не попадают в ответ гостю.

- `GET /api/admin/extensions/placements/:slot` — блоки Rezeis для DEV / DEV-only panel blocks.
- `GET /api/internal/extensions/placements/:slot` — только для API Reiwa / Reiwa API only.
- `GET /api/v1/me/extension-placements/:slot` — авторизованный кабинет / signed-in cabinet.
- `GET /api/v1/extension-entry/:slot` — гость, только `cabinet.login` или `cabinet.register`.
  Общий слот `cabinet.auth` разрешается внутри панели. Guest response contains only localized
  copy and layout. The panel resolves a shared layout internally.

The kit catalogue lists the new slots and grants. Reiwa placements require a panel announcing
`panel.extension-placements` and every live Reiwa API announcing `web.extension-placements`.
Explicit public layout approval and exclusivity are enforced during activation. Open entry forms
keep their current presentation until reopened. A disabled or incompatible extension falls back
to the built-in layout on the next visit.

## Проверка в панели / Panel walkthrough

После изменения флага обновите вкладку панели. В разделе **Система → Расширения**
(`/extensions`) выберите «Установить из файла». Соберите [памятку оператора](../../../extension-kit/README.md)
и выберите `.rzx`. Проверьте автора, права, контрольную сумму и оба текста.
Установите без включения. Измените текст, сохраните черновик и отдельно
нажмите «Разрешить и включить». Проверьте дашборд. Чтобы отредактировать
текст, сначала отключите карточку. Обновление, откат и удаление — на вкладке «Версии».

After changing the flag, reload the panel. In **System → Extensions** (`/extensions`)
choose “Install from file”. Build [Operator notes](../../../extension-kit/README.en.md)
and select its `.rzx`. Check the publisher, grants, digest and both messages.
Install disabled, edit the draft, save and explicitly grant access. Check the
dashboard. Disable before editing again. Use Versions for updates, rollback and removal.

`GET /api/admin/auth/permissions` returns `extensionsPreview: true` only for an
eligible operator. A missing flag hides navigation, search results and cards.
The existing server guards still decide access on every operation.

## `/api/admin/extensions`

| Метод / Method | Назначение / Purpose |
|---|---|
| `POST /inspect` | `multipart/form-data`, `file` (до 18 КиБ / up to 18 KiB). Проверка без записи / read-only inspection. |
| `POST /installations` | Multipart: тот же `file`, `review` из проверки, `requestId` (UUID). Install disabled, update or restore the exact retained version. |
| `GET /installations` | Реестр с названиями и местами показа, включая снятые с установки / names and placements, including removed entries. |
| `GET /installations/:id` | Текущие права, состояние, манифест и фактический текст / grants, state, parsed current version, effective settings. |
| `POST /installations/:id/commands` | JSON: `requestId` (UUID), `generation` (integer), `action` и поля из таблицы ниже / action fields below. |
| `GET /dashboard` | Только активные карточки для оператора, без архива / active operator notices, no archives. |

Каждая запись возвращает `{id, generation}`. При потере ответа повторить **тот же**
запрос с тем же UUID. Для новой операции взять новый UUID и актуальное поколение
из `GET`. Проверка действует 10 минут для конкретного оператора, байтов и поколения.
Значение `publisher` не подтверждено. `unsupported` показывает отсутствующие
возможности. Для проверки без Reiwa используйте `examples/operator-notes`.
Для показа в профиле проверьте совместимость пары по инструкции ниже.

Writes return `{id, generation}`. Retry exactly the same request with the same
UUID if the response is lost. Use a fresh UUID and current generation for each
new operation. Reviews expire in ten minutes and bind the actor, bytes and
installation state. Publisher names are unverified. Use `examples/operator-notes`
without Reiwa, or follow the compatibility checks below for profile delivery.

| `action` | Дополнительные поля и ограничения / Extra fields and limits |
|---|---|
| `configure` | `settings: {tone, message: {ru, en}}`, для игры нужен `passPercent` (1–100). Только выключенное, кроме hotfix. / Disabled only, pass mark required for games, unavailable for fixes. |
| `activate` | `sha256` из `current`, `grants` точно как `current.manifest.permissions` / exact current digest and grants. |
| `disable` | Отозвать все права, оставить настройки / revoke all grants, retain settings. |
| `rollback` | Вернуть предыдущий пакет, не восстанавливая старые права / previous package, no grant restoration. |
| `uninstall` | Отключить и сохранить историю / deactivate and retain history. |

`403` — нет права / forbidden; `404` — выключено или нет записи / disabled or
missing; `409` — перечитать состояние и проверить `code` / refresh and inspect
the code; `413` — размер / too large; `422` — ошибка пакета или команды /
invalid package or command, see `issues[].path` and `issues[].message`.

## Профиль Reiwa / Reiwa profile

1. В `extension-kit` соберите `node src/cli.mjs build examples/service-status`.
   Этот пример запрашивает дашборд и профиль. Для одного профиля используйте `examples/support-hours`.
2. Загрузите файл из `dist/` выбранного примера. Если статус «Ожидает Reiwa»,
   проверьте связь с панелью и поддержку `web.extension-cards` у **всех** работающих
   экземпляров API кабинета. Один старый экземпляр приостановит выдачу в профиль.
3. Проверьте оба языка перед выдачей прав. Текст общий для всех вошедших
   подписчиков. Не публикуйте внутренние заметки. При смене аудитории сначала
   отключите карточку. Для отката публичной версии отключение тоже обязательно.
4. Откройте «Профиль» (`/settings`). Сообщение появится под именем. Отключите
   расширение: при нормальной связи открытый профиль уберёт его при следующем
   опросе (интервал 30 секунд). После потери сети старая копия не показывается.

Build `examples/service-status` for both placements or `examples/support-hours`
for the profile only. Upload the archive from the example's `dist/` directory.
Check both languages before granting access: every signed-in subscriber can see
the same text under their name in Profile (`/settings`). Disable first to change
the audience or roll back a public version. An open, visible profile refreshes
every 30 seconds and hides offline or failed results. If waiting for Reiwa,
check panel connectivity and **every** running cabinet API instance.

The settings poll exchanges `panel.extension-cards` (only when enabled) and
`web.extension-cards` (API, not bot). A live, compatible API fleet and a matching
caller declaration are required for `GET /api/internal/extensions/profile`.
Reiwa exposes `GET /api/v1/me/extension-cards` only after sign-in. No subscriber
identifier is sent for this read. Both responses use `Cache-Control: no-store`.
The BFF projects `id`, `component`, `title`, `tone`, `message` and optional `blocks`, `page`, `pointsGoal` and `actions`. It never
persists card content. Compatibility is not a delivery receipt.

## Блоки карточки / Card blocks

[Программа лояльности](../../../extension-kit/examples/loyalty-demo/ui.json)
показывает четыре блока. Владелец проверяет и раскрытые пояснения на двух
языках. Пакет задаёт блоки, а оператор может изменить основной текст и тон.
При смене аудитории панель раздельно показывает содержимое старой и новой
версий. Показатели одинаковы для всех. Для проверки используйте тестовые данные.

The [SDK](../../../extension-kit/README.en.md#card-blocks) describes the four
block types. A basic notice client can show the required message alone.
During a rolling API update the panel withholds all profile cards if any live
API lacks `web.extension-cards`. Check the dashboard and profile after every
update or rollback. The loyalty example uses fixed numbers and grants no rewards.

## Страницы / Pages

Соберите [Клуб путешественников](../../../extension-kit/README.md#страница-расширения).
Перед включением проверьте обложку, все тексты и видимый код. Кнопка копирования
в предпросмотре отключена. Страница использует право той же карточки. Она
откроется по кнопке на дашборде или в профиле. В этом примере все видят одинаковые данные.
При обновлении панели обновите вкладку управления перед проверкой нового пакета.

Build [Explorers Club](../../../extension-kit/README.en.md#extension-page).
Refresh the operator UI after a panel upgrade and review the cover, copyable
code and both translations. The preview disables copying. The app opens
`/?extensionPage=<installation-id>` or `/settings?extensionPage=<installation-id>`
using only the current authorized card list. No custom routes or additional
API grants. A revoked page displays a return link on the next poll.

## Личная цель / Personal goal

Проверьте [пример](../../../extension-kit/examples/personal-goal/ui.json) в двух
тестовых профилях с балансом ниже и выше цели. Во вкладке управления обновите
панель, отключите старый пакет перед изменением прав и подтвердите показ
баллов при включении. У всех активных API Reiwa должны быть `web.extension-cards`
и `web.extension-points`. При исчезновении второй возможности скрываются только
карточки с целью. Отключите расширение и проверьте обе вкладки через 30 секунд.
Фоновая или отключённая от сети вкладка скрывает карточки до обновления.
Баллы и сообщения не определяют право на награду.

The shared read contains only the goal and its two public messages. The signed-in
client requests `GET /api/v1/me/extension-points` separately. Reiwa derives identity
from the current session and sends `POST /api/internal/extensions/profile/points`.
The panel rechecks active grants and compatibility, excludes blocked and anonymized
users, and returns the canonical account ID, current points and authorized installation
IDs. The client matches both IDs before rendering. No shared promise, persistent
storage or subscriber history is used for this read. Test the added per-profile load
separately from the shared card query. No publisher callback or financial operation.

## Переходы в кабинете / Cabinet actions

Соберите [пример с кнопками](../../../extension-kit/examples/club-actions/ui.json).
Проверьте порядок и оба языка в предпросмотре, затем выдайте права при активации.
При смене прав сначала отключите старую версию. Все экземпляры API Reiwa и
текущий клиент должны объявить `web.extension-actions` вместе с базовыми
возможностями карточки. Если поддержка исчезнет, скрывается вся карточка с
кнопками. Пакеты без действий продолжают работать.

Reiwa renders the reviewed actions in order on the profile card and its page.
Labels, paths and availability come from the host. A missing account ID, blocked
account, unknown access policy or restricted mode hides all three controls.

- `open.quests` reuses the built-in quest dialog without the dashboard balance
  and exchange shortcut. Claiming a reward requires a separate user action.
- `open.exchange` opens `/referrals/exchange` only when exchange is enabled and
  an enabled option is available. The destination handles eligibility and confirmation.
- `open.plans` opens `/plans` without a preselected plan. Purchase blocking
  hides the link. A subscription limit still allows browsing the catalogue.

Check the account on the signed-in cabinet. The profile fetches quest and exchange
availability only for the corresponding buttons, with per-account query keys and
60-second polling. The shared card response carries only action names. A revoked
card disappears on the usual 30-second poll. Existing cabinet pages remain
governed by their own access checks.

## Исправление поиска и вкладка игры / Search fix and game tab

Установка требует новой сборки с загрузчиком. В опубликованном образе с номером
из примера загрузчика нет. Используйте [комплект разработчика](../../../extension-kit/README.md).
Тип пакета закреплён за его ID. Для другого типа нужен новый ID.

**Временное исправление.** Загрузите `examples/search-fix`, проверьте точную версию
панели, поля и примеры поиска. После установки отдельно подтвердите `fix.users.search`.
На тестовом пользователе сравните `https://t.me/Example/` в списке и CSV. Остальные
фильтры продолжают действовать. Пакет служит всем операторам и не зависит от Reiwa.
Без совпадения, с выключенным флагом или при смене версии Rezeis штатный поиск
продолжает работать. Переключение образа не меняет запись в БД. Отключите исправление
после штатного патча, чтобы исключить повторное применение при откате образа.
Для обновления или отката самого пакета сначала отключите его.

**Модуль.** Загрузите `examples/signal-station`, задайте вступление и проходной процент.
Проверьте шаги RU/EN, выдайте `ui.cabinet.profile` и `run.cabinet.flow`.
Всем активным экземплярам API Reiwa и самому вызывающему нужны
`web.extension-cards` и `web.extension-flows`. В профиле откройте «Станция „Полюс“».
Выбор «16 импульсов», «90 минут», «00:20» даёт 3/3. При отключении модуль исчезает
на следующем опросе, дальнейшие ходы панель отклоняет сразу.

**English.** Use a build with the installer. The released image with the sample
version lacks it. Package types cannot change under an existing ID.
Inspect [search-fix](../../../extension-kit/examples/search-fix/) and explicitly
grant `fix.users.search` on the exact panel version. Test the list and CSV with a
known username and normal filters. At most one fix can apply to this target on
this version. Other builds use native search. Disable the installation to prevent
reactivation after a panel downgrade and before changing package revisions.
No package edits application files.

For [signal-station](../../../extension-kit/examples/signal-station/), inspect both
languages and set the introduction and pass mark before activation. Require profile
and flow grants and support for both capabilities across the live API fleet and
caller. Signed-in Reiwa clients post `{id, revision, path}` to
`/api/v1/me/extension-flow`. The BFF calls `/api/internal/extensions/profile/flow`
without account information. Each call checks the active configuration and replays
the zero-based choices. A valid response contains one question and labels or the
final score, total and verdict. Invalid paths and stale revisions return no step.
Progress is temporary, with no history, prizes or writes to user accounts.

## Поля формы и две независимые функции / Fields and independent fixes

Выберите пример на вкладке «Разработчикам». В [station-modes](../../../extension-kit/examples/station-modes/)
заданы два маршрута. Отключите пакет, выберите «Ледовая переправа», задайте название
вкладки и нажмите «Пробная игра». Проверьте ответы «6 саней» и «3 часа». После
сохранения и повторной активации откройте профиль. В кабинет передаётся только
выбранное название и текущий вопрос. Проверку каждого ответа выполняет панель.
[club-settings](../../../extension-kit/examples/club-settings/) позволяет менять цель,
название клуба, заголовок, текст и общий код встречи. Полный список полей
есть в [описании SDK](../../../extension-kit/README.md).

Значения полей задаются через `configure.settings.values`. Сохранённое значение
должно соответствовать полю из `ui.fields`. Перед удалением поля или выбранного
маршрута сбросьте значения в настройках и сохраните черновик. Несовместимое
обновление и откат отклоняются с `EXTENSION_SETTINGS`.

Пакет [csv-header](../../../extension-kit/examples/csv-header/) с правом `fix.users.csv`
может работать вместе с `fix.users.search`. В обычном экспорте пользователей первой
строкой станут названия колонок. Параметр `bom` определяет, оставить ли метку UTF-8.
Для каждой функции нужно отдельное подтверждение. Отдельная регистрационная
выгрузка сохраняет штатный формат. В журнале экспорта записывается `headerFirst`.

**English.** Use the Developers tab to choose a template. Disable station-modes,
select Ice crossing, try the two answers (6 sleds and 3 hours), save and enable.
Only the effective title and current step reach the cabinet. The panel replays
the selected scenario. Club settings override the title, target, page and public code.
Submit only declared controls via `configure.settings.values`. Reset the custom values
and save before removing a referenced field or route. An incompatible update or
rollback returns `EXTENSION_SETTINGS`.

Search and CSV fixes have independent grants, consent and conflict checks. A fix
keeps its target across revisions. Header-first CSV omits the Excel separator hint
and optionally the UTF-8 BOM. Column selection, quoting, filtering and the separate
registration export stay unchanged. Applied overrides are recorded as `headerFirst`
in the export audit entry.

## Вычисления и фильтры / Calculations and filters

В [наборе автора](../../../extension-kit/README.md) есть примеры `data-planner`
для двух экранов и `capacity-planner` для дашборда. Для первого нужны обе
возможности `web.extension-cards` и `web.extension-compute` у каждого активного
API Reiwa и у вызывающего экземпляра. При несовместимости кабинет не показывает
инструмент. Второй пример работает без Reiwa.

Параметры оператора хранятся в `configure.settings.parameters` как массив
`[{"key":"rate","value":1000}]`. Для отсутствующего ключа берётся `initial`.
После сохранения проверьте на вводе `[60,30,2]`, что результат равен `[60,1]`.
Включение требует `run.module.compute` и прав каждого места показа. Отключите
модуль перед настройкой, заменой или откатом. При конфликте ключей и диапазонов
сбросьте параметры и сохраните настройки до перехода на другую версию.
Модуль сохраняет вид `compute` или `flow` при обновлении.

| POST | Вызов / Caller |
|---|---|
| `/api/admin/extensions/installations/:id/try` | Сохранённая отключённая версия / Saved disabled version |
| `/api/admin/extensions/dashboard/:id/compute` | Активная карточка / Active dashboard |
| `/api/v1/me/extension-compute` → `/api/internal/extensions/profile/compute` | Из профиля с сессией / Signed-in profile |

Тело `{"revision":3,"inputs":[60,30,2]}`, в кабинете дополнительно `id` установки.
Ответ `{"revision":3,"results":[60,1]}`. Устаревший результат не показывается.
Reiwa получает только поля ввода и вывода, подписи и ревизию. Код, параметры
и данные аккаунта в запрос расчёта из браузера не включаются. Не храните в
параметрах секреты, формула может отобразить любое переданное число.

**Plugin SDK 3.4 · compute-v2** · [Руководство](../../../extension-kit/SDK-3.4.md) · [English](../../../extension-kit/SDK-3.4.en.md)

Для 3.4 требуется `web.extension-packages-v33` вместе с уже описанными возможностями кабинета. Интерфейс расчёта в Reiwa остался прежним. Бюджет ожидания BFF составляет 9 секунд, клиента 12 секунд. Срок самого вычисления задаётся в «Расширения → Ресурсы». При сборке проверьте наличие обоих файлов `dist/modules/extensions/compute-worker.cjs` и `dist/modules/extensions/compute34-worker.cjs`.

SDK 3.4 also requires `web.extension-packages-v33` on the cabinet. The Reiwa wire format is unchanged. The BFF and browser wait up to 9 and 12 seconds respectively. The worker deadline is set in Extensions → Resources. Include both worker files in the server build.

Формат `compute-v1` ограничивает интерфейс WebAssembly целыми числами.
На каждый запуск API создаёт отдельный процесс Node 26 с пустым окружением,
без импортов WebAssembly и линейной памяти. Лимит времени 1500 мс, до трёх
процессов одновременно и 20 запусков в секунду на экземпляр API, включая
проверки пакетов. При перегрузке возможен HTTP 503. Ограничение старого
поколения V8 в 32 МиБ не ограничивает память всего процесса. Перед развёртыванием
проверьте доступность `dist/modules/extensions/compute-worker.cjs` и запуск
дочернего процесса в целевом образе. Это отдельный процесс на том же хосте.
Проверяйте происхождение пакетов и не принимайте расчёт за подтверждение оплаты.

Два дополнительных исправления используют `fix.partners.search` и
`fix.withdrawals.search`. Проверьте ссылку `https://t.me/Example/` в обоих
списках. При отключении одного пакета другой сохраняет точный поиск.
Меняется только условие по имени пользователя. Суммы, статусы и доступ к
заявкам определяет панель. Смена версии возвращает штатный поиск. Отключите
устаревшие пакеты до отката образа.

**English.** Install data-planner for both surfaces or capacity-planner for the
dashboard only. For the profile require both capabilities listed above from all
live API peers and the caller. Save operator parameters while disabled, try the
sample input, then approve the placement grants and `run.module.compute`.
Disable before editing, updating or rolling back. Reset incompatible overrides
before switching versions. Use the request and response above, adding installation
`id` for the profile. Stale results are discarded. The profile receives public
labels and field definitions. Parameters must never contain secrets.

Each invocation uses a fresh Node 26 child on the same host, with an empty
environment, no WebAssembly imports or linear memory, and a 1500 ms timeout.
Per API process, up to three children and 20 launches per second including package
checks. Excess load may return HTTP 503. A 32 MiB V8 old space setting is not a
process memory limit. Verify the built helper and child process support in the
target image. Only install packages from sources you trust.

Partner and withdrawal search fixes accept only username rules. Test both lists
with the same link, then disable one. The other list should retain exact matching.
Payout amounts, statuses and permissions are unchanged.

## Ограничения / Limitations

- Пилот: 50 ID, включая сохранённые, до четырёх активных карточек на размещение.
  Архивы версий и квитанции сохраняются, автоматической очистки нет.
  / 50 retained IDs, four active notices per placement. Archives and receipts have no automatic expiry.
- Перед заменой исправления или формулы отключите пакет. Для остальных включённых пакетов нужны те же права.
  Настройки оператора сохраняются, при отсутствии переопределения используется
  текст выбранной версии. / Disable fixes and calculations first. Other active updates require the same grants. Overrides
  survive rollback; otherwise the selected package defaults apply.
- В аудите успешные изменения, без текста и файлов. Нет отдельных прав для
  сотрудников, необратимой очистки, подписей издателя, каталога, автоматического
  восстановления или подтверждения прочтения. / Successful writes are audited without
  content. No delegated roles, purge, publisher signatures, catalog, automatic
  recovery or read receipts. Not ready for production.

## Вкладки и настройки главной / Tabs and home controls

[Руководство](../../../extension-kit/README.md) · [Guide](../../../extension-kit/README.en.md)

- Вкладки Reiwa требуют web.extension-tabs. GET и POST /api/v1/me/extension-tabs используют сессию. Reiwa передаёт в POST /api/internal/extensions/tabs подтверждённую личность и при записи ID установки, ревизию, ID текущего аккаунта, номер шага и выбор. В общий кеш этот ответ не попадает. Правильный вариант и аудитория остаются в панели.
- Миграция 20261224180000_extension_progress добавляет ответы по установке, версии и пользователю. Запись берёт блокировку установки и сериализует шаги участника. Для агрегатов предусмотрен GET /api/admin/extensions/installations/:id/report. Повтор той же команды возвращает текущее состояние, конфликт вызывает перечитывание.
- The authenticated cabinet routes project only eligible tabs and one current prompt. The panel locks the installation and serializes answers per account. A retry of the same step returns current progress. Conflicting answers cause a refresh. The admin report returns aggregate totals for the current version. Never expose the internal endpoint to the browser. The layout grants are exclusive per dashboard.
