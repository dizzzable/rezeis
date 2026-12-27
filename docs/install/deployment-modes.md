# Режимы развертывания

**Переход с PostgreSQL 17 требует отдельного окна обслуживания.** До замены Compose выполните [перенос в новый том и проверку](postgresql-18.md). Если старый том подключить напрямую к 18, запуск остановится.

Пара — это два репозитория и два набора контейнеров: панель `rezeis` (этот репозиторий) и кабинет [`reiwa`](https://github.com/dizzzable/reiwa). Пошаговая установка — в [Quick Start](../reference.md#-quick-start); здесь только карта compose-файлов и сервисов. Переменные окружения — в [environment-variables.md](environment-variables.md).

## Панель: `rezeis-admin/docker-compose.yml` (production)

Готовый образ `ghcr.io/dizzzable/rezeis:${REZEIS_IMAGE_TAG:-latest}`, исходники на сервере не нужны. Запуск из каталога `rezeis-admin`: `docker compose pull && docker compose up -d`. Переменные читаются из `rezeis-admin/.env` (шаблон — `rezeis-admin/.env.example`).

| Сервис | Что это |
|---|---|
| `rezeis` | API и SPA панели (`RUID_PROCESS_ROLE=api`), порт `8000` только внутри docker-сети (`expose`), наружу публикует reverse proxy |
| `rezeis-worker` | тот же образ, `node dist/worker.js` (`RUID_PROCESS_ROLE=worker`): очереди BullMQ, cron, бэкапы |
| `rezeis-db` | `postgres:18-alpine` |
| `rezeis-redis` | `valkey/valkey:9-alpine` (переменные сохраняют префикс `REDIS_*`) |

Сети: `rezeis-private` (внутренняя, база и Redis видны только панели) и внешняя `remnawave-network` — общая с кабинетом и, если он на том же сервере, с Remnawave. Её должен создать Remnawave или оператор (`docker network create remnawave-network`).

Сборка образа из исходников вместо готового — оверлей `rezeis-admin/docker-compose.build.yml`:

```bash
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

Reverse proxy (caddy / nginx / angie / traefik, только `:443`) — стеки в `deploy/proxies/`, см. [`deploy/proxies/README.md`](../../deploy/proxies/README.md).

## Кабинет: `docker-compose.yml` в репозитории reiwa

| Сервис | Что это |
|---|---|
| `reiwa` | Express BFF + собранная SPA/PWA, `127.0.0.1:${REIWA_PORT:-5000}` |
| `reiwa-bot` | тот же образ, `node dist/bot/main.js` — Telegram-бот |
| `reiwa-redis` | `valkey/valkey:9-alpine`: веб-сессии, rate limit, копии настроек панели |
| `telegram-bot-api` | необязательный локальный Bot API (профиль `bigfiles`) для отправки больших файлов |

Кабинет ходит в панель по `remnawave-network` (`rezeis:8000`, `REZEIS_HOST`/`REZEIS_PORT`), панель шлёт кабинету вебхуки на `REIWA_URL` (по умолчанию `http://reiwa:5000`). Если половинки на разных серверах, оба адреса — публичные https-домены. Оверлеи кабинета: `docker-compose.build.yml` (сборка из исходников) и `docker-compose.dev.yml` (bind mount исходников и watch-режим).

## Прочие compose-файлы панели (не для production)

| Файл | Назначение |
|---|---|
| `demo/docker-compose.demo.yml` | самодостаточный демо-стек без Remnawave и бота: панель, worker, отдельный web, кабинетный BFF, свои Postgres и Redis; демо-секреты внутри файла |
| `e2e/docker-compose.e2e.yml` | стенд сквозных тестов пары; поднимается только через `node run-e2e.mts` из каталога `e2e/` (CI-workflow `e2e.yml`) |

Разработка без docker (панель через `npm run start:dev`, SPA через `npm run dev`) — в разделе README «Локальная разработка / сборка из исходников».
