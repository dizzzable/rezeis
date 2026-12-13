<p align="center">
  <a href="README.en.md">English</a> · <strong>Русский</strong>
</p>

<h1 align="center"><img src="docs/readme/cover.webp" width="100%" alt="Rezeis" /></h1>

<p align="center">
  <strong>Панель управления VPN-подписками. Интеграция с панелью Remnawave.</strong><br>
  Создавайте тарифы, принимайте платежи и выдавайте доступ подписчикам.
</p>

<p align="center">
  <a href="https://github.com/dizzzable/rezeis">☆ Поставить звезду</a> ·
  <a href="https://github.com/dizzzable/rezeis/releases/latest">Релизы</a> ·
  <a href="#-готовые-docker-образы">Docker</a> ·
  <a href="LICENSE">MIT</a>
</p>

<p align="center">
  <strong><a href="https://rezeiwa.rest/docs/getting-started/installation/">Быстрый старт →</a></strong><br><br>
  <a href="https://rezeiwa.rest/docs/">Документация</a> ·
  <a href="https://rezeiwa.rest/docs/modules/">Справочник модулей</a> ·
  <a href="https://github.com/dizzzable/reiwa">Кабинет Reiwa</a>
</p>

---

## Rezeis на компьютере и телефоне

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/ru-dark.webp">
  <img src="docs/readme/ru-light.webp" width="100%" alt="Rezeis: сводка подписок и платежей на компьютере и в мобильном приложении" />
</picture>

**Установить панель как приложение.** Откройте по HTTPS адрес **панели**, а не кабинета. В Chrome на Android выберите в меню установку приложения. В Safari на iPhone нажмите «Поделиться» → «На экран „Домой“» → «Добавить». Если есть переключатель «Открыть как веб-приложение», включите его. Для работы нужен доступ к серверу.

## С чего начать

[Варианты установки](docs/install/deployment-modes.md) · [Команды для VPS](#-quick-start) · [Возможности](#-возможности)

1. **Выберите размещение.** На одном VPS панель и кабинет используют общую сеть и [один прокси на два домена](rezeis-admin/deploy/proxies/README.md). На [двух VPS](https://github.com/dizzzable/reiwa/blob/main/docs/split-vps-deployment.md) у каждого сервиса свой прокси. В обоих случаях Remnawave устанавливается отдельно.
2. **Запустите [Rezeis](#-quick-start).** Подключите панель Remnawave. Убедитесь, что видны нужные группы. Создайте тариф и задайте срок, трафик и число устройств.
3. **Подключите [Reiwa](https://github.com/dizzzable/reiwa#-quick-start).** Выпустите для кабинета API-токен в Rezeis. Откройте кабинет как подписчик и проверьте тестовую подписку без реального платежа.

**Уже пользуетесь панелью?** [Окружение](rezeis-admin/docs/environment.md) · [Брендинг кабинета](#-брендинг-web-reiwa) · [Восстановление](#восстановление-из-бэкапа) · [Изменения](RELEASE_NOTES.md)

## 🎯 О проекте

Rezeis — продвинутая админ-панель для управления VPN-инфраструктурой с интеграцией [Remnawave Panel](https://github.com/remnawave/panel). Один интерфейс закрывает все операционные задачи: пользователи, подписки, платежи, ноды, мониторинг, антифрод, реферальная и партнёрская программы.

**Что выделяет Rezeis:**

- 🏗 **Монорепо** — backend, worker, и SPA в одном проекте, единый Docker-образ
- 🔗 **Remnawave 3.2–3.4** — собственная таблица команд панели, в тестах сверяется с официальным контрактом каждой версии 3.x; вендорных пакетов в рантайме нет. Панели 2.x не поддерживаются: любой запрос к такой панели, кроме чтения её версии, отклоняется с кодом `REZEIS_PANEL_TOO_OLD`, пока панель не обновлена до 3.x
- 📊 **Real-time everything** — WebSocket-инвалидация кеша, live-метрики, optimistic UI
- 🛡 **Anti-Abuse** с 8 детекторами и lifecycle сигналов
- 💰 **18 платёжных шлюзов** с аналитикой по провайдерам
- 🤝 **Партнёрская программа** с многоуровневыми комиссиями (L1/L2/L3) и cohort-аналитикой
- 🔐 **Passkey / WebAuthn** + 2FA TOTP + 6 OAuth-провайдеров
- 🤖 Telegram-бот интеграция через сервис Reiwa
- 🚀 Docker-образ с автомиграциями Prisma при старте

---

## 📦 Готовые Docker-образы

GitHub Container Registry публикует образ при каждом push'е в `main` и при каждом теге `v*`, но `latest` двигает только тег.

```bash
# Latest release (moves only when a v* tag is pushed)
docker pull ghcr.io/dizzzable/rezeis:latest

# Pin to a specific release
docker pull ghcr.io/dizzzable/rezeis:v0.9.7.86
```

Доступные теги: `latest` (последний выпуск — двигается только push'ем тега `v*`), `v0.9.7.86` (текущий тег релиза), `main` (текущая ветка `main`, ещё не выпуск), плюс `sha-<short>` для каждого собранного коммита. Для воспроизводимого развёртывания указывайте версию релиза, а не `latest`.

---

## 🚀 Quick Start

### Установка на VPS (production, готовый образ)

Образ тянется из GHCR — **исходники на сервере не нужны**, только два файла.

```bash
# 1. Каталог установки
mkdir -p /opt/rezeis && cd /opt/rezeis

# 2. Скачать compose и шаблон окружения
curl -fsSL -o docker-compose.yml https://raw.githubusercontent.com/dizzzable/rezeis/main/rezeis-admin/docker-compose.yml
curl -fsSL -o .env               https://raw.githubusercontent.com/dizzzable/rezeis/main/rezeis-admin/.env.example

# 3. Общая docker-сеть.
#    Если Remnawave на ЭТОМ же VPS — сеть уже создана им, шаг можно пропустить.
#    Если Remnawave отдельно — создаём один раз (нужна для связи rezeis ↔ reiwa):
docker network create remnawave-network 2>/dev/null || true

# 4. Сгенерировать обязательные секреты прямо в .env (значения создаются на месте):
sed -i "s|^REZEIS_CRYPT_KEY=.*|REZEIS_CRYPT_KEY=$(openssl rand -hex 24)|" .env   # >=32 симв.
sed -i "s|^DATABASE_PASSWORD=.*|DATABASE_PASSWORD=$(openssl rand -hex 16)|" .env
sed -i "s|^REDIS_PASSWORD=.*|REDIS_PASSWORD=$(openssl rand -hex 16)|" .env

# 5. Дозаполнить вручную остальное:
#      REMNAWAVE_HOST / REMNAWAVE_TOKEN   — из панели Remnawave
#      REZEIS_DOMAIN=panel.example.com и ADMIN_CORS_ORIGINS=https://panel.example.com
#      REZEIS_INTERNAL_SHARED_SECRET — сгенерируйте один раз для пары и укажите то же значение в Reiwa
#    (WEBHOOK_ENABLED оставьте false, WEBHOOK_SECRET_HEADER пустым — заполните,
#     когда будете подключать reiwa/бота; см. docs/environment.md.)
nano .env

# 6. Запуск (контейнер сам прогонит миграции Prisma на старте)
docker compose up -d
```

Панель слушает `:8000` внутри docker-сети; наружу её публикует reverse proxy.
Полный разбор каждой переменной — **[docs/environment.md](rezeis-admin/docs/environment.md)**.

**Обновление:**

> Для [v0.9.7.86](https://github.com/dizzzable/rezeis/releases/tag/v0.9.7.86) сначала обновите панель и `rezeis-worker`. Проверьте миграцию `20261213010000_user_avatars` и готовность обоих сервисов, затем обновите [Reiwa](https://github.com/dizzzable/reiwa/releases/tag/v0.9.7.68). Загруженные фото увеличивают размер резервной копии PostgreSQL.

1. Сделайте свежий бэкап: панель → «Бэкапы» → «Создать бэкап» (объём
   «Только БД» или «Полный»), дождитесь статуса «Готово».
   При старте контейнер API сам пишет дамп `pre-migration.sql.gz` перед
   миграциями — это последняя линия защиты, если миграция упадёт на середине,
   а не замена обычному бэкапу.
2. Обновите образ и поднимите стек:

```bash
cd /opt/rezeis && docker compose pull && docker compose up -d
```

3. Проверьте, что API поднялся и миграции применились:

```bash
docker compose ps
docker compose exec -T rezeis wget -qO- http://127.0.0.1:8000/api/health/ready
docker compose logs --tail=100 rezeis | grep -i "migrat"
```

Если миграция упала (в логах `P3009` и `manual recovery required`), API не
поднимется, пока миграция не будет разобрана: см. «Восстановление из бэкапа»
ниже. Состояние миграций видно и в панели (см. «Откат на прошлую версию»).

### Откат на прошлую версию

Штатная операция после неудачного обновления. **Сначала данные, потом образ:**
миграции Prisma необратимы, и версия кода, более старая, чем схема базы, просто
не запустится (или запустится против чужих колонок).

1. **Закрепите версию.** Тег образа в `docker-compose.yml` вынесен в
   переменную `REZEIS_IMAGE_TAG` и по умолчанию равен `latest`. Впишите в
   `.env` версию, на которую откатываетесь (значение из
   [релизов](https://github.com/dizzzable/rezeis/releases), например
   `0.9.7.84`):

```bash
cd /opt/rezeis
sed -i "s|^REZEIS_IMAGE_TAG=.*|REZEIS_IMAGE_TAG=0.9.7.84|" .env
# если строки ещё нет — добавьте её: REZEIS_IMAGE_TAG=0.9.7.84
```

2. **Сделайте бэкап.** Панель → «Бэкапы» → «Создать бэкап» (объём «Полный»),
   дождитесь статуса «Готово». Версия кода откатывается, данные — нет: без
   бэкапа откат вернёт старый код к новой схеме.

3. **Поднимите стек на закреплённой версии:**

```bash
docker compose pull && docker compose up -d
docker compose ps
curl -fsS http://127.0.0.1:8000/api/health/ready || echo "не готов"
```

4. **Проверьте миграции.** В панели → «Аудит» → «Системные логи» есть блок
   «Состояние миграций»: он показывает незавершённые миграции из
   `_prisma_migrations`. Если строка `started` без `finished` — миграция
   упала, API не поднимется, пока её не разберут вручную; порядок разбора — в
   «Восстановление из бэкапа» ниже и в логах контейнера (`docker compose logs
   rezeis | grep -i migrat`).

5. **Верните `latest`,** когда откат больше не нужен: `REZEIS_IMAGE_TAG=latest`
   в `.env` и `docker compose pull && docker compose up -d`. Без этого
   следующее обновление не произойдёт вовсе — закреплённый тег не двигается.

Баннер обновления в панели показывает ту же последовательность: «Как обновить»
→ шаг «сделайте бэкап» → команда → проверка `/api/health/ready`.

### Reverse proxy

Готовые конфиги — в `rezeis-admin/deploy/proxies/`. Если **rezeis и reiwa
стоят на ОДНОМ VPS**, используйте combined-стек (один прокси на оба домена,
**443-only**, один SAN-сертификат на оба домена). Доступны под любой вкус:
`caddy-combined`, `nginx-combined`, `angie-combined`, `traefik-combined`.

Пример для nginx (остальные — аналогично, см. README внутри каждого каталога):

```bash
docker network create remnawave-network 2>/dev/null || true
mkdir -p /opt/rezeis/nginx && cd /opt/rezeis/nginx
base=https://raw.githubusercontent.com/dizzzable/rezeis/main/rezeis-admin/deploy/proxies/nginx-combined
curl -fsSL -o docker-compose.yml "$base/docker-compose.yml"
curl -fsSL -o nginx.conf         "$base/nginx.conf.example"

# Один SAN-сертификат на ОБА домена (80 нужен только сейчас, прокси ещё не запущен)
apt update && apt install -y socat && curl https://get.acme.sh | sh
~/.acme.sh/acme.sh --issue --standalone -d PANEL_DOMAIN -d APP_DOMAIN \
    --key-file /opt/rezeis/nginx/privkey.key --fullchain-file /opt/rezeis/nginx/fullchain.pem

sed -i 's/PANEL_DOMAIN/panel.example.com/g; s/APP_DOMAIN/app.example.com/g' nginx.conf
docker compose up -d
```

`PANEL_DOMAIN → rezeis:8000` (админка), `APP_DOMAIN → reiwa:5000` (кабинет).
Для развёртывания **только панели** (без reiwa) — стеки `caddy/`, `caddy-auto/`,
`nginx/`, `traefik/` и сводная таблица в
[`deploy/proxies/README.md`](rezeis-admin/deploy/proxies/README.md).

### Восстановление из бэкапа

Аварийное восстановление на новом VPS. Порядок важен: сначала база, потом
файлы, и только потом проверка. Не запускайте миграции на пустой базе — они
применятся сами после восстановления.

1. **Поднимите стек без миграций.** Перенесите `.env` (секреты, домены) и
   `docker-compose.yml` на новый сервер, затем:

```bash
docker compose up -d rezeis-db rezeis-redis
RUID_SKIP_MIGRATIONS=true docker compose up -d
```

2. **Восстановите базу из файла.** Войдите в панель → «Бэкапы» →
   «Восстановить из файла», выберите `rezeis-db-*.sql.gz` (или DB-часть
   «Полного» бэкапа). Если панель отвечает, что архив создан не этой
   установкой (переезд на новый сервер), подтвердите восстановление — для
   этого у учётной записи должно быть право `admins:edit`.

   Альтернатива без панели — штатный `psql` из контейнера:

```bash
gunzip -c rezeis-db-*.sql.gz | docker compose exec -T rezeis-db \
  psql -U rezeis -d rezeis --single-transaction -v ON_ERROR_STOP=1
```

3. **Файлы (картинки, вложения поддержки).** Для «Полного» бэкапа загрузите
   парный `rezeis-full-*.assets.tar.gz` через ту же кнопку «Восстановить из
   файла» — панель распознаёт архив файлов по содержимому и восстанавливает
   только каталоги `uploads/` и `support-attachments/`, не трогая базу. Для
   «Полного» бэкапа, уже лежащего на сервере, парный архив подхватывается
   автоматически вместе с дампом. Отдельный `rezeis-assets-*.tar.gz`
   восстанавливается из списка «Бэкапы» кнопкой «Восстановить».

   Если файлов нет или они битые, панель после восстановления покажет в
   событии «База восстановлена из копии» число ссылок в базе, для которых
   файла не нашлось (`missingAssetReferences`).

4. **Миграции.** После восстановления API применяет недостающие миграции сам
   (шаг «migrating» в задании). Если в событии написано, что миграции не
   применены, перезапустите контейнер API: `docker compose up -d rezeis`.

5. **Проверка.**

```bash
curl -fsS http://127.0.0.1:8000/api/health | head -c 400
docker compose logs --tail=100 rezeis rezeis-worker
```

   В панели проверьте: вход администратора, «Пользователи» (данные на месте),
   «Бэкапы» (последний бэкап и его размер), «Дашборд» → «Мониторинг системы»
   (воркер: «жив, тик N с назад»). После проверки верните обычный запуск:
   `docker compose up -d` без `RUID_SKIP_MIGRATIONS`.

### Локальная разработка / сборка из исходников

Прод-`docker-compose.yml` ссылается только на готовый образ. Чтобы собрать
образ из исходников локально, добавьте build-оверлей:

```bash
git clone https://github.com/dizzzable/rezeis.git && cd rezeis/rezeis-admin
cp .env.example .env   # заполнить секреты
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

Чистая фронт/бэк разработка без docker:

```bash
# Backend
cd rezeis-admin && npm install && npx prisma generate && npx prisma migrate deploy && npm run start:dev
# Frontend (отдельный терминал)
cd rezeis-admin/web && npm install && npm run dev
```

**Системные требования:** Node.js 26, PostgreSQL 17, Redis/Valkey 8.

---

## ✨ Возможности

### 📊 Dashboard

- KPI-карточки с trend-индикаторами и анимированными счётчиками
- График онлайн-пользователей за 24ч (real-time)
- Donut chart распределения подписок
- Мониторинг VPS: CPU, RAM, Disk, Load Average, Network
- Мониторинг процесса: RSS, Heap, Event Loop Lag
- Activity Feed — лента событий от Remnawave
- Quick Actions — навигация в 1 клик
- Cmd+K глобальный поиск по всем сущностям

### 👥 Пользователи

- Полный CRUD с поиском, фильтрами, пагинацией
- Детальная карточка пользователя (подписки, платежи, устройства, рефералы, партнёрский статус)
- Массовые операции (блокировка, удаление, экспорт)
- HWID-устройства — просмотр и управление
- Audit log на каждое мутирующее действие

### 🤝 Партнёрская программа

Полноценная многоуровневая партнёрская программа с переключателем «обычный реферал ↔ партнёр» по флагу `isActive`.

**Лидерборд и таблица партнёров:**
- Поиск по имени / username / Telegram ID
- Сортировки: balance / earned / withdrawn / created / updated
- Бейджи Global / Individual в зависимости от настроек начислений
- Quick-action menu: открыть в Users, скопировать любой ID

**Детальный drawer с 6 табами:**
1. **Overview** — балансы, 7d/30d earnings, рефералы по уровням, источник настроек
2. **Earnings** — леджер `PartnerTransaction` с CSV-экспортом
3. **Referrals** — граф `PartnerReferral` (L1/L2/L3) с пагинацией
4. **Withdrawals** — заявки этого партнёра
5. **Settings** — корректировка баланса, индивидуальные ставки %, фиксированные суммы, accrual strategy, reward type
6. **Audit** — отфильтрованные строки админ-аудита по `partnerId`

**Аналитика партнёрки:**
- Воронка партнёров: новые → активные → с начислениями → с выплатами
- Time-series earnings/withdrawals/new partners (AreaChart)
- Распределение по уровням L1/L2/L3 (BarChart)
- Распределение по платёжным шлюзам (PieChart)
- Топ-10 партнёров за период
- Cohort retention heatmap (8 недель после регистрации)
- Withdrawal throughput с медианой и p95 времени принятия решения
- KPIs: AOV (средний платёж), EPAP (доход на партнёра), activation rate, repeat-purchase share

**Выплаты:**
- 4 stat-карточки (pending/completed/rejected/total paid)
- Поиск, фильтр по статусу, чекбоксы для bulk approve
- Reject с диалогом причины
- Optimistic UI — статус меняется мгновенно с rollback при ошибке

**CSV-экспорт** через streaming `StreamableFile`:
- Каталог партнёров
- Leaderboard (top partners за период)
- Withdrawals (с фильтром по периоду)
- Earnings конкретного партнёра

### 🔗 Реферальная программа

- Ребро `Referral` с уровнем и `inviteSource`
- Инвайты с TTL и слот-капасити (per-user override)
- Reward types: POINTS / EXTRA_DAYS
- Manual attach с replay исторических платежей
- Points exchange: дни подписки / подарок-промокод / скидка / трафик
- Полный таб «Аналитика»: funnel, timeseries, top referrers, reward distribution, source breakdown

### 💳 Платежи (18 шлюзов)

| Категория | Провайдеры |
|---|---|
| **RUB по умолчанию** | YooKassa, Antilopay, Overpay, Paypalych, RioPay, MulenPay, Valutix, Cashera, WATA, AuraPay, RollyPay, Lava |
| **USD по умолчанию** | Platega, SeverPay |
| **Криптовалюты** | Cryptomus, Heleket, CryptoPay |
| **Telegram** | Telegram Stars (XTR) |

Для каждого шлюза:
- Конфигурация через UI (Client ID/Secret, webhook secret, allowed emails и т.д.)
- Полная webhook-верификация (HMAC, RSA, IP allowlist по требованиям провайдера)
- Per-gateway аналитика: GMV, conversion, time-to-pay percentiles, top failures
- Reconciliation между transactions и webhook events

Дополнительно:
- Мультивалютность: USD, RUB, USDT, XTR, TON, BTC, ETH
- Промокоды с 6 типами наград
- Hooks на `transaction.completed` запускают partner accrual + referral qualification

### 🔐 Безопасность

- **Passkey / WebAuthn** через `@simplewebauthn/server` (биометрия + аппаратные ключи)
- **2FA TOTP** с recovery codes и зашифрованными секретами (AES-256-GCM)
- **6 OAuth-провайдеров**: GitHub, Yandex, Keycloak, PocketID, Telegram, Generic OAuth2 (с PKCE)
- JWT-авторизация с token versioning
- RBAC — гранулярные роли и права
- IP Allowlist / Blocklist
- Login Guard (brute-force protection с экспоненциальным backoff)
- Audit Log — полная история действий
- CSV exports защищены от Excel-formula injection

### 🛰 Remnawave интеграция

- Управление нодами: enable/disable/restart/reset traffic
- Управление хостами и конфиг-профилями
- Squads (internal/external)
- Гео-распределение пользователей по странам
- Метрики: онлайн-тренды, bandwidth, system stats
- Webhook-приёмник с HMAC-SHA256 валидацией
- Автоматическая синхронизация профилей через BullMQ

### 🛡 Anti-Abuse

- 8 детекторов: failed payments, referral velocity, promo abuse, rapid churn, HWID anomalies, node traffic, geo concentration, offline nodes
- Автоматические действия по severity (notify / block / freeze)
- Persistent fraud signals с lifecycle (OPEN → ACKNOWLEDGED → RESOLVED)
- Cron-цикл каждые 5 минут

### 📢 Рассылки (Broadcast)

- Создание рассылок по аудиториям (ALL, ACTIVE, EXPIRED, TRIAL)
- Очередь отправки через BullMQ
- Шаблонные плейсхолдеры (`{{name}}`, `{{plan}}`, ...)
- Статистика доставки и retry на ошибки

### 🔔 Уведомления

- Notification templates с per-event настройкой через UI
- Email-bridge: автоматическая отправка по `SystemEvent.type` (если шаблон активен)
- Telegram delivery через бот Reiwa
- 25+ предзаготовленных шаблонов: subscription expiry, partner accruals, withdrawal status, referral rewards и т.д.

### ⚙️ Дополнительно

- **Bot Studio** — визуальный конструктор Telegram-бота на `@xyflow/react`: экраны, ветвления, кнопки, действия, баннеры и операторские тексты
- **Custom Emoji** — импорт и каталог паков Telegram Custom Emoji для бота, рассылок и интерфейса
- **Контентные поверхности** — FAQ с медиа и конфигурация подключаемой subpage
- **Поддержка** — тикеты, запрос документов и управляемый AI-помощник; ключ провайдера остаётся в Rezeis
- **Growth-инструменты** — задания, рекламный кабинет и заявки партнёров наряду с промокодами, рефералами и партнёркой
- **Backup/Restore и импорты** — ручные и плановые бэкапы, восстановление, перенос конфигурации и импорт поддерживаемых внешних систем
- **Доступы и интеграции** — RBAC, API-токены, 2FA, OAuth/внешняя авторизация, IP allow/block-листы, webhooks и журнал аудита
- **Theme Studio** — Liquid Glass, custom CSS, тёмная/светлая темы, восемь стандартных и 104 концептуальных пресета
- **WebSocket real-time** обновления (Socket.IO)
- **Swagger API** документация на `/api/docs`
- Полная **i18n** (ru/en) с lazy-loading feature-bundles

### 🎨 Брендинг WEB Reiwa

Страница **WEB Reiwa** — источник истины для внешнего вида пользовательского кабинета. После сохранения Rezeis хранит не только id пресета, но и его разрешённые визуальные токены, поэтому Reiwa может стабильно отрисовать выбранную тему независимо от доступности каталога пресетов в панели.

- **9 стандартных тем и 104 концепта.** Новый кабинет без настроенного оформления получает светлый и тёмный варианты Reiwa. Обновление не заменяет ранее настроенную тему.
- **Навигация → Аватары профиля.** Разрешите фото из Mini App, загрузку своего изображения или оба варианта. Своё фото имеет приоритет. Если фотографии нет, видны инициалы или логотип проекта. Здесь же выбирают классическую или динамическую навигацию.
- **Режим яркости:** оператор фиксирует светлый или тёмный вариант либо разрешает пользователю выбирать только яркость выбранного концепта; сам концепт остаётся операторским решением.
- **Карточки подписок:** глобальный эффект, градиент, паттерн, текст и стекло задаются для всех карт. До 20 позиций могут наследовать глобальный эффект или получить явный `override`; статический градиент позиции остаётся отдельной настройкой.
- **Предсказуемый приоритет:** прямое изменение оператором глобального градиента, эффекта, паттерна или текста синхронизируется с вариантами яркости и не должно быть скрыто старыми настройками слотов.
- **Живой предпросмотр:** применяет тот же безопасный runtime, что и Reiwa. При отсутствии нужного Canvas/WebGL вместо пустой карты показывается CSS-представление выбранного эффекта с операторскими цветами и прозрачностью.

Как эти настройки выглядят у подписчика — в [README Reiwa](https://github.com/dizzzable/reiwa#-контракт-брендинга-web-reiwa).

### 📱 Клиентский контур Reiwa

Rezeis остаётся источником бизнес-правил, а Reiwa реализует клиентский кабинет, Mini App и бот. Из панели управляются тарифы, пробные условия, продления, доп-услуги, способы оплаты, тексты, FAQ, уведомления, партнёрские и рекламные сценарии; пользователь получает только разрешённые ему действия и контент.

- **Подписки и ограничения:** создание тарифов, пробные правила, лимиты активаций, устройства, трафик, автообновление и безопасные операции жизненного цикла
- **Платёжный путь:** каталог доступных шлюзов, сохранённые методы, покупка, продление, улучшение и доп-услуги проходят через единую серверную логику и webhook/reconciliation-контур
- **Единый вход:** Rezeis связывает Telegram-идентичность, web-учётную запись и внешнюю авторизацию; Reiwa использует это для бесшовного входа из Mini App и безопасной browser-сессии
- **События пользователю:** Rezeis генерирует шаблоны и события, Reiwa доставляет их в кабинет, PWA и Telegram в соответствии с настройками оператора

---

## 🏗 Архитектура

```
rezeis/
├── rezeis-admin/                    # Основной проект
│   ├── src/                         # NestJS backend (API + Worker)
│   │   ├── common/                  # Shared: config, prisma, guards, filters, cache
│   │   └── modules/                 # 40+ feature modules
│   │       ├── auth/                # JWT + 2FA + Login Guard
│   │       ├── two-factor/          # TOTP enrollment + recovery
│   │       ├── oauth/               # 6 OAuth providers + Passkey
│   │       ├── dashboard/           # KPI summary + System Health
│   │       ├── remnawave/           # Panel integration + Metrics + Webhooks
│   │       ├── anti-fraud/          # 8 detectors + signal lifecycle
│   │       ├── payments/            # 15 gateways + webhook processing
│   │       ├── payment-analytics/   # Per-gateway insights + webhook health
│   │       ├── partners/            # 3-level affiliate program + analytics
│   │       ├── referrals/           # Referral graph + qualification + rewards
│   │       ├── business-analytics/  # KPI / cohorts / LTV / top payers
│   │       ├── subscriptions/       # Lifecycle + auto-renew
│   │       ├── profile-sync/        # BullMQ → Remnawave provisioning
│   │       ├── broadcast/           # Mass messaging
│   │       ├── notifications/       # Templates + delivery bridges
│   │       ├── bot-flow/            # Visual bot editor
│   │       ├── rbac/                # Roles & permissions
│   │       └── ...                  # ещё 30+ модулей
│   ├── prisma/                      # Schema + migrations (PostgreSQL)
│   ├── web/                         # React SPA
│   │   └── src/
│   │       ├── features/            # Page-per-folder (lazy-loaded)
│   │       ├── components/          # Shared UI (shadcn/ui + reactbits)
│   │       ├── assets/payments/     # Brand SVG icons (15 providers)
│   │       ├── i18n/                # ru.ts + en.ts + lazy feature bundles
│   │       └── lib/                 # API client, realtime, utils, stores
│   ├── docker-entrypoint.sh         # Автомиграции Prisma
│   ├── Dockerfile                   # Multi-stage unified image
│   └── docker-compose.yml           # Production stack
├── reiwa/                           # Telegram bot (separate service)
├── docs/                            # Documentation & assets
├── e2e/                             # End-to-end tests
└── .github/workflows/docker-publish.yml  # CI: build + push to GHCR
```

---

## 🛠 Технологический стек

### Backend

| Технология | Версия | Назначение |
|-----------|--------|-----------|
| NestJS | 12 | Application framework |
| Prisma | 7 | ORM + migrations |
| PostgreSQL | 17 | Primary database |
| Valkey (Redis) | 9 | Cache + BullMQ broker |
| BullMQ | 5 | Job queues (profile sync, broadcast, email) |
| Passport + JWT | — | Authentication |
| `@simplewebauthn/server` | 13 | Passkey / WebAuthn |
| Swagger | 12 | API documentation |
| Socket.IO | 4 | Real-time WebSocket |
| Helmet | 8 | Security headers |
| `@remnawave/backend-contract` | 3.2–3.4, dev | Contract oracles (tests only): the panel command table is checked against every 3.x contract; 2.x panels are refused at runtime |
| fast-check | 4 | Property-based testing |

### Frontend

| Технология | Версия | Назначение |
|-----------|--------|-----------|
| React | 19 | UI framework |
| TypeScript | 6 | Type safety |
| Vite | 8 | Build tool |
| TanStack Query | 5 | Server state management |
| Zustand | 5 | Client state |
| shadcn/ui (Radix) | — | Component library |
| Tailwind CSS | 4 | Styling |
| Recharts | 3 | Charts & graphs |
| react-i18next | — | Internationalization (ru/en) |
| react-hook-form + Zod | — | Forms & validation |
| Motion (Framer) | — | Animations |
| `@xyflow/react` | 12 | Bot Flow Editor |

### Infrastructure

| Технология | Назначение |
|-----------|-----------|
| Docker + Compose | Containerization |
| Traefik / Caddy | Reverse proxy |
| GitHub Actions | CI/CD |
| GHCR | Container registry |

---

## 📋 Переменные окружения

| Переменная | Обязательная | Описание |
|-----------|:---:|-----------|
| `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_USER`, `DATABASE_PASSWORD` | ✅ | PostgreSQL connection settings; production compose requires a generated `DATABASE_PASSWORD` |
| `REDIS_HOST`, `REDIS_PORT`, `REDIS_NAME`, `REDIS_PASSWORD` | ✅ | Redis connection settings; production compose requires a generated `REDIS_PASSWORD` |
| `REZEIS_CRYPT_KEY` | ✅ | Мастер-ключ (не короче 32 символов): AES-256 шифрование TOTP / OAuth secrets; из него же через SHA-256 выводится секрет подписи JWT администратора (`src/common/config/auth.config.ts`), отдельной переменной `JWT_SECRET` нет |
| `REMNAWAVE_HOST` | — | Хост панели Remnawave |
| `REMNAWAVE_PORT` | — | Порт панели Remnawave |
| `REMNAWAVE_TOKEN` | — | API токен Remnawave |
| `REMNAWAVE_WEBHOOK_SECRET` | — | HMAC ключ для webhook |
| `RUID_PROCESS_ROLE` | — | `all` (default), `api`, `worker` |
| `RUID_SKIP_MIGRATIONS` | — | `true` чтобы пропустить `migrate deploy` при старте |

Полный список — в `rezeis-admin/.env.example`. `DATABASE_URL` и `REDIS_URL` остаются только для legacy/manual запусков, где конкретный компонент явно ожидает URL.

---

## 🔌 API

Swagger UI доступен по адресу `/api/docs`, когда оператор явно задаёт
`API_DOCS_ENABLED=true`. Флаг работает во всех окружениях, включая production;
по умолчанию документация выключена. Swagger UI и raw-схемы
`/api/docs-json`/`/api/docs-yaml` не защищены JWT/RBAC приложения: в production
их следует открывать только за VPN, reverse-proxy authentication или IP allowlist.

Основные группы эндпоинтов:

- `/api/admin/auth/*` — авторизация (login + 2FA)
- `/api/admin/passkey/*` — WebAuthn регистрация и аутентификация
- `/api/admin/oauth/*` — OAuth providers + linked accounts
- `/api/admin/dashboard/*` — дашборд и мониторинг
- `/api/admin/remnawave/*` — Remnawave proxy
- `/api/admin/users/*` — пользователи
- `/api/admin/subscriptions/*` — подписки
- `/api/admin/payments/*` — платежи (gateways + transactions + webhooks)
- `/api/admin/partners/*` — партнёрская программа + analytics + CSV exports
- `/api/admin/referrals/*` — реферальная программа + analytics
- `/api/admin/analytics/payments/*` — per-gateway аналитика
- `/api/admin/analytics/overview` — KPI / churn / cohorts
- `/api/admin/fraud/*` — anti-fraud signals
- `/api/webhook/remnawave` — webhook receiver
- `/api/v1/payments/webhooks/<GATEWAY_TYPE>` — payment webhook receivers

---

## 🧪 Quality Gates

```bash
# Backend (rezeis-admin) — тот же порядок, что в CI
npm run prisma:generate
npm run typecheck                     # tsc по tsconfig.json
npm run typecheck:test                # tsc по tsconfig.test.json (вся папка test/)
npm run lint                          # eslint . && tsc --noEmit
npm run build
npm run smoke:boot
npm test                              # все test/**/*.spec.ts через ts-node (transpile-only)

# Одна спека — только с загрузчиком ts-node:
node --require ts-node/register/transpile-only --test test/x.spec.ts

# Frontend (rezeis-admin/web)
cd web
npm run typecheck                     # tsconfig.app.json
npm run typecheck:test                # tsconfig.test.json
npm test                              # vitest run
npm run lint
npm run build                         # tsc -b && vite build
npm run check:build-graph             # проверка собранного dist/
```

Спеки `test/*-postgres*.spec.ts` без `TEST_DATABASE_URL` пропускаются; в CI их
гоняет отдельная работа «PostgreSQL concurrency» на живом PostgreSQL 17 (список
спек — в `.github/workflows/ci.yml`).

---

## 🐳 Docker Build

Единый Dockerfile собирает:

- `dist/main.js` — API сервер
- `dist/worker.js` — Background worker (BullMQ processors, cron jobs)
- `web/dist/` — SPA (раздаётся через ServeStatic)

Роль процесса определяется через `RUID_PROCESS_ROLE`:

- `all` (default) — API + Worker в одном процессе
- `api` — только HTTP, без cron
- `worker` — только фоновые задачи (миграции пропускает)

Образы публикуются автоматически в GHCR через `.github/workflows/docker-publish.yml`: push в `main` даёт теги `main` и `sha-<short>`, push тега `v*` — тег версии, `latest` и `sha-<short>`.

---

## 🌍 Интернационализация

Полная поддержка русского и английского языков. Все тексты проходят через `react-i18next` с ключами в `web/src/i18n/ru.ts` и `en.ts`. Тяжёлые feature-bundles (Dashboard, Payments, Remnawave, ...) разделены по языку и грузятся лениво — только активная локаль попадает в браузер.

---

## 📜 История изменений

Полные release notes по всем версиям — в [`RELEASE_NOTES.md`](RELEASE_NOTES.md). Каждый релиз также продублирован на странице [GitHub Releases](https://github.com/dizzzable/rezeis/releases) с детальным changelog.

---

## 📄 Лицензия

[MIT License](LICENSE) — свободное использование, модификация и распространение.

---

## 🤝 Contributing

1. Fork репозитория
2. Создайте feature-ветку: `git checkout -b feature/your-feature`
3. Commit по [Conventional Commits](https://www.conventionalcommits.org/): `feat(scope): description`
4. Push и откройте Pull Request с описанием изменений

Перед PR должны проходить проверки из раздела «Quality Gates» выше (бэкенд и frontend).
