---
name: rezeis-extension-development
description: Create and check bilingual notices, game modules and version-specific fixes for Rezeis Extensions preview. Создание и проверка карточек, игр и временных исправлений Rezeis на двух языках.
---

## SDK 9.0

See FIRST-PLUGIN.en.md and SDK-9.0.en.md. Generate client and types, then check both with --check. Run doctor with an offline --hosts snapshot. Use app-data to handle revision conflicts and connector expiry, app-workflow for decisions and game-league for shared statistics. Event receipts belong to the server.

Смотрите FIRST-PLUGIN.md и SDK-9.0.md. Сгенерируйте клиент и типы, проверьте оба файла через --check. Запустите doctor с локальным снимком --hosts. В app-data проверьте конфликт ревизии и срок доступа, в app-workflow — решения по заявке, в game-league — общую статистику. Серверные квитанции остаются на сервере.

## SDK 8.0

See SDK-8.0.en.md. Use app-support for local forms and app-tournament for a form with confirmed external delivery. Use `types <project>` to generate project declarations, `types <project> --check` to verify them. Never invoke a form destination in guest code. Use synthetic fixtures only.

Смотрите SDK-8.0.md. Выберите app-support для локальной формы, app-tournament для формы с подтверждаемой внешней передачей. Команда `types <проект>` генерирует декларации, `types <проект> --check` проверяет их. Методы формы принадлежат хосту. Используйте синтетические данные.

## SDK 7.0

Start with SDK-7.0.en.md. Use app-guide for an app without WASM or game permissions, app-service for optional integrations and events, game-diary for the game ABI. Inspect operator-approved fields and keep keys and URLs outside the archive. Check early reversals, duplicate UUIDs, unavailable integrations and expired grants. Use synthetic data only.

Начните с SDK-7.0.md. Для приложения без WASM и игровых прав выберите app-guide, для интеграций и событий app-service, для игры game-diary. Проверьте согласованные оператором поля. Ключи и URL остаются вне архива. Проверьте опережающие отмены, повторы UUID, недоступность интеграций и отзыв доступа на синтетических данных.

## SDK 6.0

See SDK-6.0.en.md. Start with fullstack-guide for a virtual DOM app. Use fullstack-offers only for isolated tests of approved pricing and optional service management. Declare the minimum trust level and exact grants. Run `node src/cli.mjs templates` to list starters and `node src/cli.mjs doctor demo "@demo/scenario.json"` for a strict offline gate on your sample. Compare revisions with the CLI. Keep operator secrets and images outside the archive. Watch changes sends previews to the selected panel.

Изучите SDK-6.0.md. Начните с fullstack-guide. Используйте fullstack-offers только для изолированных проверок скидок и управления отдельным сервисом. Запрашивайте минимальный профиль доверия и точный набор прав. Команда `node src/cli.mjs templates` показывает шаблоны, `node src/cli.mjs doctor demo "@demo/scenario.json"` проверяет пакет и сценарий с ненулевым кодом при ошибке. Сравните версии через CLI. Секреты и образы оператора храните вне архива. При отслеживании изменений сборки передаются выбранной панели.

## SDK 5.0

See SDK-5.0.en.md. Use platform-tasks for private rows or platform-diary for shared scores. Compile SQL locally. Declare routes and request exact grants. No raw SQL, secrets, payment actions or host DOM in a guest. Test with the provided scenario before requesting activation.

Смотрите SDK-5.0.md. Выберите platform-tasks для личных данных или platform-diary для общей таблицы. Компилируйте SQL локально. Перечислите маршруты и точные разрешения. Не передавайте гостевому коду SQL, секреты, платёжные команды и DOM хоста. До включения проверьте сценарий из примера.

## SDK 4.0

See SDK-4.0.en.md. Use runtime-pulse for isolated JS, Canvas and a shared WASM game, runtime-cup for seasonal codes, runtime-referral for a personal reward and runtime-portal for declarative multi-page host actions. Never send secrets to a game. Validate requested permissions, preview, debug, simulate, build and inspect the archive offline. No executable page plugins or trusted host access.

Смотрите SDK-4.0.md. Выберите runtime-pulse для Canvas и общей комнаты, runtime-cup для сезонного турнира, runtime-referral для личной награды и runtime-portal для страниц и действий панели и кабинета. Не передавайте игре секреты. Проверьте права, сценарий и готовый архив локально. Пакеты страниц остаются декларативными, гостевой код не получает полномочий хоста.

## SDK 3.5

Read SDK-3.5.en.md. Start with treasure-island. Include the exact slot, compute and business grants. Simulate paid turns, refunds and rejected rewards offline. Only the trusted host may select the recipient, account facts, roll and final budget.
Изучите SDK-3.5.md и пример treasure-island. Запрашивайте только необходимые права. Проверьте стоимость ходов, возвраты и отказы через симуляцию. Получателя, данные аккаунта, бросок и бюджет определяет сервер.

## SDK 3.4

For compute-v2, read SDK-3.4.en.md and start with `node src/cli.mjs create my-chain compute-chain`. Supply one .wat or .wasm file per step. List the .wasm paths in execution order in ui.compute.modules. Inspect memoryPages, module sizes and requested permissions before installation. Test the final archive with simulate. Keep existing compute-v1 packages on their original API.

Для compute-v2 прочитайте SDK-3.4.md и выполните `node src/cli.mjs create my-chain compute-chain`. На каждый шаг нужен один файл .wat или .wasm. В ui.compute.modules перечислите пути .wasm в порядке выполнения. Проверьте memoryPages, размеры и запрошенные права через inspect. Запустите simulate для готового архива. Сохраняйте версию контракта у существующих пакетов compute-v1.

## SDK 3.3

Before authoring a multi-file package, read SDK-3.3.en.md or SDK-3.3.md. Use studio-gallery for reusable pages, trail-game for events, entry-theme for the public form and compute-example for isolated arithmetic. Select the matching manifest kind and check the operator's byte limit in Extensions → Resources. Build with the CLI, then inspect the finished .rzx. Review what each surface can read. A hash identifies bytes and does not prove who published them.

Перед сборкой многофайлового пакета изучите SDK-3.3.md. Для страниц используйте studio-gallery, для игровых событий — trail-game, для оформления входа — entry-theme, для изолированных вычислений — compute-example. Укажите подходящий kind, сверьтесь с лимитами в «Расширения → Ресурсы» и проверьте готовый .rzx командой inspect. Убедитесь, что каждому экрану доступны только его ресурсы. SHA-256 позволяет сравнить файлы и не подтверждает личность издателя.

## SDK 2.0

Start with SDK-2.en.md or SDK-2.md for interactive screens, themes and host facts. Use examples/studio-club, studio-entry, studio-calculator and studio-home. Keep v1 packages on their declared API. For SDK 2.0 insert only the exact permissions required by the CLI. Never include user credentials, arbitrary scripts or external URLs.
Для SDK 2.0 сначала прочитайте SDK-2.md. Проверьте согласование возможностей и отключение пакета. Для прежних пакетов сохраните версию контракта.

## Контракт / Contract

Use the standalone `extension-kit` directory as your working directory. The kit
is sufficient; do not request access to panel sources, production data or tokens.
Читайте `README.md` или `README.en.md`, `schemas/*.schema.json` и пример
`examples/service-status`. Поля и места показа вне схем не поддерживаются.

Run `node src/cli.mjs slots` to discover placements, components and exact grants.
Use `entry-layout` for one public layout (cabinet.auth for both, cabinet.login or
cabinet.register for just one). Never collect credentials or define redirects.
Use `renewal-guide` for before/after notices in one to five sections.
Уточните место показа командой `node src/cli.mjs slots`. Для экранов входа и
регистрации берите `entry-layout`, для блоков в разделах — `renewal-guide`.
Проверьте совместимость в панели. Тексты экрана входа видны без авторизации.

Start a project with `node src/cli.mjs create <folder> <example>`.
Use station-modes for game routes and club-settings for operator fields.
For each game check the paths and wins in preview and simulate every route.
For pure calculations start with data-planner or capacity-planner. Read the compute-v1
contract in the README. Edit logic.wat, test all ranges and outputs with simulate,
then build. Allow only run.module.compute plus grants for the selected UI slots.
Для расчёта меняйте logic.wat и описания полей. Код и параметры остаются в панели.
Use partner-links and withdrawal-links for username filters in their respective lists.
Фильтры партнёров и заявок требуют отдельных прав и не меняют выплаты.
Use csv-header for a header-first user CSV and request only fix.users.csv.
For a temporary users.search fix use examples/search-fix and confirm the exact panel version.
Test both matching and unmatched inputs with the simulate command. Use the README for grants.
Для игры или временного исправления начните с соответствующего примера и проверьте
обе ветви. Исправления поиска и формата CSV требуют разных ID и разрешений.

1. Identify the intended audience. Ask for missing factual content; never invent
   maintenance times, payment promises or working service integrations.
2. Run `npm ci --ignore-scripts` in the **kit**, not an extension. For notices use
   `node src/cli.mjs create <new-directory>` once. Edit only the two JSON files
   there. For an existing project preserve ID and publisher and bump the version.
3. Localize the name and message into Russian and English. Select only the slots
   requested by the owner. Each requires exactly `ui.` plus its slot name.
   Optional blocks follow `examples/loyalty-demo`. Keep the main message useful
   on its own and label sample values. Static blocks are common to everyone.
   Блоки общие для всех подписчиков. Пометьте демонстрационные значения.
   For an account's own points follow `examples/personal-goal`. The only allowed
   audience is `cabinet.profile`, with both `ui.cabinet.profile` and `display.self.points`.
   Both outcomes are public. The host displays progress and owns all user data.
   Личная цель доступна только в профиле. Оба текста открыты, награды не начисляются.
   For navigation see `examples/club-actions`. Use the profile slot alone. Supply
   only the required action names in order and the matching open.quests,
   open.plans or open.exchange permissions. Reiwa provides labels and targets.
   Для каждой кнопки нужно отдельное разрешение. Адреса и подписи задаёт Reiwa.
   For an optional page use `examples/summit-club`. The app handles opening and
   copying the visible code. Check static PNGs with `node src/cli.mjs image <file>`.
   Для страницы проверьте подпись кнопки, обложку и её описание на обоих языках.
   Код общий для всех. Не добавляйте внешние ссылки или персональные значения.
4. Run `node src/cli.mjs validate <directory>` and `node src/cli.mjs preview <directory>`.
   Inspect both locales and slot counts. Fix `error.path` at the source. Never
   edit the validator or silently expand permissions to make a check pass.
5. Run `node src/cli.mjs build <directory>`, then `node src/cli.mjs validate <file>`
   on the resulting `.rzx`. Report the artifact, version, SHA-256, permissions,
   checks and limitations in the owner's language.

Уточните версию панели и доступность режима предпросмотра. Если задача требует
недоступных данных, событий, API или кода вне compute-v1, прямо назовите недостающую
возможность. Не имитируйте автоматическую проверку состояния статическим текстом.

Use split-entry for a two-pane desktop layout, provider shape and translated registration title. For the visual choose only a built-in effect. Never send media URLs. Check the same tab after disable and reactivation.
Для двух панелей на компьютере, формы кнопок и отдельного заголовка регистрации используйте split-entry. Визуальный эффект только встроенный. Проверьте отключение и повторное включение на открытой вкладке.

Use adaptive-entry for provider collapse, home-layout for built-in control order, club-tab for private saved steps and transaction-links for exact ID filtering. See README.en.md. Для входа используйте adaptive-entry, для сортировки главной home-layout, для опросов club-tab и для фильтра по ID transaction-links. См. README.md.
