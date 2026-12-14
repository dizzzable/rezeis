# Extensions: закрытый серверный контракт / Private server preview

Это API панели для локального пилота, не API разработчика плагинов. По умолчанию
`REZEIS_EXTENSIONS_PREVIEW=false`. После штатной миграции БД для проверки на
изолированном стенде задать `REZEIS_EXTENSIONS_PREVIEW=true` процессу API и
перезапустить его. Доступ только с обычной авторизацией активного `DEV` с правом
`settings:edit` без обязательной смены пароля. Не давать токен панели автору пакета.
Выключение флага закрывает все маршруты, включая выдачу карточек, но не меняет БД.

**English.** Private operator API, off by default. On an isolated, migrated test
instance set `REZEIS_EXTENSIONS_PREVIEW=true` and restart the API. Requires an
active `DEV` with `settings:edit` and no pending password reset. Never share
panel credentials with extension authors. Turning the flag off hides every
route without changing persisted state. Only the panel dashboard renders notices.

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
возможности. Чтобы проверить включение, в копии примера SDK оставить только
`admin.dashboard` и `ui.admin.dashboard`. Исходный двусторонний пример пока
можно только установить, проверить и настроить.

Writes return `{id, generation}`. Retry exactly the same request with the same
UUID if the response is lost. Use a fresh UUID and current generation for each
new operation. Reviews expire in ten minutes and bind the actor, bytes and
installation state. Publisher names are unverified. For activation use only
`admin.dashboard` with `ui.admin.dashboard`. The two-slot kit example can be
inspected, installed and configured but cannot be enabled until Reiwa supports it.

| `action` | Дополнительные поля и ограничения / Extra fields and limits |
|---|---|
| `configure` | `settings: {tone, message: {ru, en}}`, только выключенное / disabled only. |
| `activate` | `sha256` из `current`, `grants` точно как `current.manifest.permissions` / exact current digest and grants. |
| `disable` | Отозвать все права, оставить настройки / revoke all grants, retain settings. |
| `rollback` | Вернуть предыдущий пакет, не восстанавливая старые права / previous package, no grant restoration. |
| `uninstall` | Отключить и сохранить историю / deactivate and retain history. |

`403` — нет права / forbidden; `404` — выключено или нет записи / disabled or
missing; `409` — перечитать состояние и проверить `code` / refresh and inspect
the code; `413` — размер / too large; `422` — ошибка пакета или команды /
invalid package or command, see `issues[].path` and `issues[].message`.

## Ограничения / Limitations

- Пилот: 50 ID, включая сохранённые, до четырёх активных карточек дашборда.
  Архивы версий и квитанции сохраняются, автоматической очистки нет.
  / 50 retained IDs, four active notices. Archives and receipts have no automatic expiry.
- Обновление включённого пакета допускается только с теми же правами.
  Настройки оператора сохраняются, при отсутствии переопределения используется
  текст выбранной версии. / Active updates require the same grants. Overrides
  survive rollback; otherwise the selected package defaults apply.
- В аудите успешные изменения, без текста и файлов. Нет отдельных прав для
  сотрудников, необратимой очистки, подписей издателя, каталога, автоматического
  восстановления или выдачи в кабинет. / Successful writes are audited without
  content. No delegated roles, purge, publisher signatures, catalog, automatic
  recovery or subscriber delivery. Not ready for production.
