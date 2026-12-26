# Plugin SDK 3.1 · горячая установка / hot installation

## Установка на стенде

Один раз нужна версия Rezeis и Reiwa с поддержкой этого формата. После этого установка, замена версии, включение, отключение, откат и удаление происходят через реестр без запуска сборщика и перезапуска сервера. Новых миграций по сравнению с 3.0 нет. Пакеты 3.0 с нативным кодом устанавливаются по [прежней инструкции](SDK-3.md).

1. Установите Node 26 и убедитесь, что рядом с собранным extension-compute.js есть compute-worker.cjs. Включите REZEIS_EXTENSIONS_PREVIEW для API панели. Укажите REZEIS_HOT_PUBLISHERS в окружении каждого экземпляра API. Это JSON-массив записей, полученных по доверенному каналу, по одной на издателя и конкретный идентификатор. Не принимайте ключ из загружаемого архива. Изменение серверного окружения требует применения новой конфигурации.
2. В каждой записи укажите publisher, extensionId, publicKey (открытый Ed25519 SPKI DER в base64url без заполнения) и operations. Пустой массив операций разрешает только локальные расчёты. Доступные операции чтения перечислены ниже. Право издателя на действие не означает согласие владельца на конкретную версию.
3. Под активным DEV с правом settings:edit откройте «Расширения» → «Изолированные плагины» → «Проверить .rzx». Сверьте номер версии, идентификатор, SHA-256 и запрошенные права. Подтвердите установку паролем или TOTP. Плагин по умолчанию выключен. Для включения отдельно подтвердите полный перечень прав.
4. Включённый пакет с операциями чтения показывает кнопку «Скопировать профиль». В ней только идентификаторы владельца и установки, поколение, версия, контрольная сумма и операции. Передайте этот JSON доверенной службе, которая связывает его с одной разрешённой парой проекта и домена. Ключи и идентификаторы внешней системы в пакет не помещают.
5. Обновление новым файлом меняет поколение, снимает права и закрывает доступ по старому профилю. Откат восстанавливает предыдущий файл в отключённом состоянии. После активации повторно привяжите новый профиль. Обновление не переносит доступ автоматически. Смена статуса администратора и отзыв доверия издателю также закрывают доступ.
6. «Удалить с сохранением» оставляет архивы. Возврат требует предъявления того же файла. «Удалить навсегда» после отключения стирает установку и её файлы. Журнал остаётся. Повторная установка получает новый installationId. Проверьте и удалите внешнюю политику отдельно.

Связь с доверенной службой необязательна для локального расчёта. Если нужна, REZEIS_HOT_BROKER_URL имеет вид http://127.0.0.1:PORT/v1/read. REZEIS_HOT_BROKER_TOKEN содержит отдельные случайные 32 байта в base64url (43 символа). Это внутренний канал в одном сетевом пространстве, не публикуйте его наружу. Исключите адрес из прокси. Запрос отправляется POST с Bearer и application/json. Выбирает операцию оператор, все остальные поля формирует сервер по текущей записи. Срок ответа 6 секунд, до 1024 байт, переходы запрещены.

| Операция | Ответ только для доверенного интерфейса |
| --- | --- |
| premium.status | active равен true и целое число daysLeft |
| native.summary | целые devices, online и push для одной разрешённой пары |

Любое дополнительное поле, отрицательное количество, несовпадение или неактивная подписка провайдера приводят к отказу. Данные не передаются в WebAssembly и клиентский кабинет. Для выключенного пакета новые обращения отклоняются сразу. Уже отображённые карточки исчезают при обновлении интерфейса. Открытая вкладка вычисления в Reiwa опрашивает сервер каждые 5 секунд, список в управлении — 10, главная и обычный профиль — 30. При скрытии окна или потере связи опрос может приостанавливаться.

## Автору

Используйте buildHot(meta, source, privateKey) из src/hot.mjs. Файл до 18 КиБ состоит из заголовка RZX/HOT/3.1 с LF, JSON.stringify метаданных с полем compute.wasm в base64 и подписи Ed25519 из 64 байт по заголовку и телу. Никаких путей извлечения, импорта кода или запуска скриптов установки. Обязательные поля метаданных — sdk (3.1), publisher, extensionId, version (три числа), slots, operations, title, message, compute. Подписи интерфейса двуязычные с ru и en. Места — admin.dashboard и cabinet.profile. До четырёх карточек на место вместе с предыдущими форматами. Старые форматы имеют приоритет при заполнении. Общий предел реестра 50 установок, до 32 версий для каждого горячего пакета.

В compute задаются action, от одного до четырёх inputs с label, min, initial и max в пределах ±1 000 000, от одного до четырёх outputs с label. Единственная функция compute принимает 9 значений i32 (номер результата с нуля, до четырёх входов и оставшиеся нули) и возвращает i32. Поддерживаются только тип, функция, экспорт и код в каноническом формате compute-v1. Нет импортов, WASI, памяти, таблиц, файловых дескрипторов или сетевых функций гостя. Сервер не компилирует гостевой код в своём процессе. Родитель проверяет схему и подпись и передаёт ограниченное задание отдельному процессу с пустым окружением. Чтение разрешено обёртке только для файла исполнителя.

Предел WebAssembly 4096 байт. Предел stdin 8192 байт, вывод до 1024 байт. До трёх одновременно работающих процессов и 20 запусков в секунду на процесс API, без очереди. У дочернего процесса лимит старого поколения V8 32 МиБ и таймаут 1,5 секунды с принудительной остановкой. Это не лимит суммарного RSS и не контейнер ОС. Сетевой адаптер работает отдельно от гостевой логики. Не поддерживаются пользовательский JS, произвольные страницы, доверенная авторизация, совершение платежей и отправка сообщений из гостя.

## English

Install the supporting host once. Signed 3.1 packages then update in place without rebuilding or restarting it. Native 3.0 builds have a separate trust model. Configure REZEIS_EXTENSIONS_PREVIEW and a JSON array in REZEIS_HOT_PUBLISHERS on all API replicas. Pin publisher, extensionId, publicKey (Ed25519 SPKI DER base64url) and operations independently of the artifact. Changes to server configuration may need a restart. In Extensions → Sandboxed plugins, review the digest and permissions, install and explicitly enable. The owner must be an active DEV with settings:edit and step-up authentication. Updates and rollback clear permissions. Removal retains the exact archive for restoration. Permanent erasure requires a disabled installation and keeps audit records.

Use buildHot from src/hot.mjs. The package carries bilingual text, numeric input and output definitions and a single compute-v1 WebAssembly export. Only admin.dashboard and cabinet.profile are available. No JS, WASI, imports, linear memory or native privileges. Each computation runs in a disposable process with an empty environment, a 1.5 s deadline, a 32 MiB V8 old-space cap and bounded input/output. This is not a system-wide RSS limit or a container.

Optional broker reads are initiated by the owner from trusted UI. Configure REZEIS_HOT_BROKER_URL as a literal IPv4 loopback endpoint ending in /v1/read and REZEIS_HOT_BROKER_TOKEN as a dedicated 43-character base64url token. Copy the public profile and approve a single provider scope on the broker after each activation. The host checks current authorization before and after each read. Neither the guest nor the subscriber receives broker data. Only premium.status and native.summary are supported. Credentials, sending messages, billing, authentication and changes to subscriptions stay outside this sandbox.

## Пример расчёта стоимости устройств / Device quote

В [исходнике карточки](recipes/device-quote.mjs) есть одно поле количества от 0 до 20. При цене 75 ₽ за устройство три устройства дадут 225 ₽. Цена задаётся при сборке, с тарифом автоматически не синхронизируется. Карточка не выполняет запросы и ничего не списывает.

После `npm ci` запустите `node --test test/hot.test.mjs`. Тест использует временную пару ключей в памяти. Для своего пакета передайте в функцию ключ издателя Ed25519 как объект Node.js KeyObject из вашего доверенного сборщика. Укажите собственные идентификаторы и повышайте версию при смене цены. Храните закрытый ключ вне проекта. В настройках доверия панели укажите только соответствующий открытый ключ и пустой список операций.

```js
import { writeFileSync } from 'node:fs';
import { buildDeviceQuote } from './recipes/device-quote.mjs';

// publisherKey comes from your offline signer.
const bytes = buildDeviceQuote(publisherKey, {
  publisher: 'example', extensionId: 'org.example.devices', version: '1.0.0', priceRub: 75,
});
writeFileSync('devices.rzx', bytes, { flag: 'wx' });
```

The [example](recipes/device-quote.mjs) accepts 0–20 devices. Three devices at 75 RUB cost 225 RUB. The unit price is fixed at build time. The card does not read live pricing or make payments. Run `npm ci` and `node --test test/hot.test.mjs` to try it with an ephemeral key in memory. For your own build, supply an Ed25519 private KeyObject from your offline signer, set your own identifiers and increment the version whenever the price changes. Keep private keys outside the project. Configure the panel with the matching public key and an empty operations list.
