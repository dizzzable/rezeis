# Переменные окружения

Здесь только имена и смысл. Значения, примеры и комментарии к каждой переменной — в шаблонах: панель `rezeis-admin/.env.example`, кабинет `.env.example` в репозитории reiwa. Шаблон копируется в `.env` рядом с compose-файлом (см. [Quick Start](../../README.md#-quick-start) и [deployment-modes.md](deployment-modes.md)). Источник истины по именам — схемы валидации: `rezeis-admin/src/common/config/env.schema.ts` у панели и `src/core/config/app.config.ts` у кабинета.

Операторские настройки (шлюзы, бот, тексты, тарифы, оформление) в `.env` не живут — их хранит панель и правит через свой интерфейс.

## Панель (`rezeis-admin`)

| Переменные | Смысл |
|---|---|
| `REZEIS_CRYPT_KEY` | **Обязательна**, не короче 32 символов. Мастер-ключ: шифрует секреты в базе (TOTP, OAuth, ключи шлюзов); из него через SHA-256 выводится секрет подписи JWT администратора. Отдельного `JWT_SECRET` нет |
| `PAYMENT_GATEWAY_CRYPT_KEY` | Необязательный отдельный ключ для учётных данных платёжных шлюзов (для своей ротации); без него используется `REZEIS_CRYPT_KEY` |
| `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_USER`, `DATABASE_PASSWORD` | PostgreSQL; пароль обязателен. `DATABASE_POOL_SIZE`, `DATABASE_MAX_OVERFLOW`, `DATABASE_POOL_TIMEOUT`, `DATABASE_POOL_RECYCLE` — пул. `DATABASE_URL` — только старый ручной override, production compose его обнуляет |
| `REDIS_HOST`, `REDIS_PORT`, `REDIS_NAME`, `REDIS_PASSWORD` | Valkey/Redis (`REDIS_NAME` — номер базы). `REDIS_MAXMEMORY` читает только compose для `valkey-server` |
| `NODE_ENV`, `REZEIS_DOMAIN`, `REZEIS_HOST`, `REZEIS_PORT` | Режим, публичный домен панели, адрес и порт HTTP (по умолчанию `8000`) |
| `ADMIN_CORS_ORIGINS` | Список разрешённых origin браузера; в `production` обязателен, `*` отклоняется |
| `ADMIN_TRUST_PROXY` | Каким прокси верить при определении IP клиента: `disabled`, `loopback`, `linklocal`, `uniquelocal` (по умолчанию) |
| `API_DOCS_ENABLED` | Включает Swagger на `/api/docs` (по умолчанию выключен) |
| `REZEIS_LOCALES`, `REZEIS_DEFAULT_LOCALE` | Языки панели (по умолчанию `ru,en` и `ru`) |
| `REZEIS_ADMIN_SESSION_TTL` | Срок сессии администратора (`<число><s\|m\|h\|d>`, 5 минут…30 дней, по умолчанию `24h`) |
| `RUID_PROCESS_ROLE` | Роль процесса: `all` (по умолчанию), `api`, `worker`; compose задаёт её сам |
| `REIWA_URL` | Адрес кабинета для вебхуков панели (по умолчанию `http://reiwa:5000`) |
| `WEBHOOK_SECRET_HEADER` | Секрет подписи вебхуков панели → кабинет; должен совпадать с `REZEIS_WEBHOOK_SECRET` кабинета. `WEBHOOK_ENABLED`, `WEBHOOK_URL` — исходящие вебхуки |
| `REZEIS_INTERNAL_SHARED_SECRET`, `REZEIS_INTERNAL_SIGNATURE_MODE` | Общий с кабинетом HMAC-секрет подписи запросов к `/api/internal/*` (байт в байт как у кабинета) и строгость проверки: `off`, `log` (по умолчанию), `require` |
| `REMNAWAVE_HOST`, `REMNAWAVE_PORT`, `REMNAWAVE_TOKEN`, `REMNAWAVE_WEBHOOK_SECRET` | Подключение к Remnawave и секрет его вебхуков; без секрета в `production` все вебхуки Remnawave отклоняются |
| `BACKUP_AUTO_ENABLED`, `BACKUP_INTERVAL_HOURS`, `BACKUP_MAX_KEEP`, `BACKUP_LOCATION`, `BACKUP_SEND_ENABLED`, `BACKUP_SEND_CHAT_ID`, `BACKUP_SEND_TOPIC_ID` | Автобэкапы базы и их отправка в Telegram |
| `EMAIL_ENABLED`, `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_USERNAME`, `EMAIL_PASSWORD`, `EMAIL_FROM_ADDRESS`, `EMAIL_FROM_NAME`, `EMAIL_USE_TLS`, `EMAIL_USE_SSL` | SMTP |
| `REZEIS_SUBPAGE_URL`, `REZEIS_SUBPAGE_WEBHOOK_SECRET` | Сброс кэша страницы подписки (`rezeis-subpage`) после сохранения её настроек |
| `QUEST_PARTNER_SECRETS` | JSON `{"<slug партнёра>":"<секрет>"}` для подписи колбэков партнёрских заданий |
| `REZEIS_UPDATE_REPO`, `REZEIS_REIWA_UPDATE_REPO` | Свой GitHub-репозиторий для проверки обновлений (только для форков) |

Ещё несколько тонких настроек (каталоги загрузок, лимиты вложений поддержки, антифрод, параллельность фоновых задач) код читает напрямую из окружения; они перечислены с пояснениями в `rezeis-admin/.env.example`. `OPENAI_*` остались в схеме, но кодом не читаются: ключи AI-чата хранятся в панели в зашифрованном виде.

## Кабинет (`reiwa`)

| Переменные | Смысл |
|---|---|
| `NODE_ENV`, `REIWA_HOST`, `REIWA_PORT` | Режим, адрес и порт API (по умолчанию `0.0.0.0:5000`; `PORT` — запасное имя) |
| `REIWA_DOMAIN` | Публичный адрес кабинета: кнопки бота, реферальные ссылки, возврат из оплаты, CORS/CSRF. `REIWA_PUBLIC_WEB_URL` — устаревшее имя |
| `REIWA_CORS_ORIGIN` | Явный origin для CORS; в `production` нужен он или `REIWA_DOMAIN` |
| `REIWA_COOKIE_SECURE`, `REIWA_ALLOW_INSECURE_COOKIES` | Флаг `Secure` у cookie сессии и аварийный выход для сред без TLS |
| `REIWA_ALLOW_DEGRADED` | Разрешить старт без Redis в `production` (по умолчанию API отказывается стартовать) |
| `REDIS_HOST`, `REDIS_PORT`, `REDIS_NAME`, `REDIS_PASSWORD` | Valkey/Redis кабинета; `REDIS_URL` — явный override |
| `REZEIS_HOST`, `REZEIS_PORT` | Адрес панели (по умолчанию порт `8000`) |
| `REZEIS_TOKEN` | API-токен, выпущенный панелью (Settings → API tokens); придуманная строка не пройдёт |
| `REZEIS_INTERNAL_SHARED_SECRET` | Тот же HMAC-секрет, что у панели; в `production` обязателен |
| `REZEIS_WEBHOOK_SECRET` | Проверка вебхуков от панели; равен `WEBHOOK_SECRET_HEADER` панели. Без него приёмник отклоняет всё |
| `BOT_TOKEN`, `BOT_USERNAME`, `BOT_SUPPORT_USERNAME`, `BOT_DEV_ID` | Telegram-бот: токен, имя для deep link, запасной контакт поддержки, id для служебных оповещений |
| `TELEGRAM_BOT_API_ROOT` | Адрес Bot API (например локальный `telegram-bot-api` для файлов до 2 ГБ) |
| `BOT_INVALIDATE_PORT`, `REIWA_BOT_INTERNAL_URL` | Внутренний слушатель бота (по умолчанию `5100`) и адрес, по которому API передаёт ему вебхуки панели |
| `SUPPORT_TURNSTILE_SECRET`, `SUPPORT_TURNSTILE_SITE_KEY` | Cloudflare Turnstile для гостевой поддержки |
| `BRANDING_CACHE_DIR` | Каталог дискового кэша оформления (совпадает с томом `reiwa-branding-cache`) |

`OPENAI_*` в схеме кабинета устарели и игнорируются (ключи AI хранит панель). `REMNAWAVE_BASE_URL` и `REMNAWAVE_TOKEN` объявлены в схеме, но кодом кабинета не читаются.
