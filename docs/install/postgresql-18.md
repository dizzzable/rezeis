# PostgreSQL 18 для Rezeis

[English](#english)

Новый Compose запускает PostgreSQL 18. Кабинет Reiwa работает через API панели и не требует отдельной базы. Если панель остаётся на PostgreSQL 17, сохраните прежний файл Compose для базы. Обновление приложения и перенос кластера можно разделить.

## Чистая установка

Используйте новый шаблон в `rezeis-admin`. В нём том базы монтируется в `/var/lib/postgresql`, а сервер создаёт данные в `18/docker`. При обнаружении старого `PG_VERSION` или маркера прерванного восстановления контейнер откажется запускаться. Не удаляйте эти файлы и не меняйте версию в них.

## Перенос штатной установки с 17

Сценарий [migrate-pg18.sh](../../scripts/migrate-pg18.sh) рассчитан на Linux, Bash 4+, Docker, один именованный том, одну прикладную БД Rezeis и штатную роль. Если есть дополнительные базы, роли, расширения, данные в базе postgres, нестандартные схемы, отдельные табличные пространства, свои настройки аутентификации или репликация, запланируйте отдельную миграцию с администратором PostgreSQL. Для внешней базы используйте процедуру провайдера.

1. До окна обслуживания сохраните полный бэкап панели вне VPS и проверьте восстановление. Сохраните старые версии Compose, образов, защищённых настроек, каталогов загрузок и ключей. Подготовьте место под копию тома 17, дамп, восстановленный том 18 и временные файлы. Убедитесь, что используете правильный Docker context, каталог и имя проекта.

2. Загрузите оба образа. Узнайте **точное имя** существующего тома. Если команда не вернула ровно один именованный том, остановитесь. Выполняйте дальнейшие команды в каталоге старого Compose. В примерах роль и БД называются rezeis. Замените их на фактические значения.

```bash
docker pull postgres:17-alpine
docker pull postgres:18-alpine
docker inspect rezeis-db --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Type}} {{.Name}}{{end}}{{end}}'
```

3. Закройте внешнюю запись, приостановите автоматические обновления, интеграции и доставку заданий. Дождитесь окончания операций. Остановите кабинет, бота и остальные клиенты базы. Остановите API, worker и PostgreSQL. Не удаляйте тома. Время остановки увеличьте для большой БД.

```bash
docker compose stop -t 120 rezeis rezeis-worker
docker compose stop -t 120 rezeis-db
bash /path/to/rezeis/scripts/migrate-pg18.sh OLD_VOLUME NEW_VOLUME rezeis rezeis
```

Введите текущий пароль БД по запросу. Он задаётся для нового сервера. Не передавайте его в командной строке. Исходный том подключается только для чтения. Сценарий проверяет остановку, запускает копию 17 без внешней сети, сохраняет логический дамп и контрольную сумму в закрытом каталоге `rezeis-upgrade.*`. Затем восстанавливает его в новом томе, сравнивает количество строк по таблицам, последовательности и историю Prisma, запускает ANALYZE. Это не побайтовая сверка содержимого каждой строки. Если процесс прерван, проверьте журнал и выберите новое уникальное имя целевого тома для следующей попытки. Автоматического удаления целевого тома нет.

4. После сообщения об успешной сверке сохраните резервную копию и `pg18.override.yml`. В новый Compose добавьте содержимое этого файла в стандартный `docker-compose.override.yml` без замены других настроек. При явном указании `-f` перечисляйте все файлы при каждом запуске. Убедитесь, что итоговый раздел `volumes.rezeis-db-data` ссылается на **новый** внешний том. Не меняйте имя проекта. Проверьте конфигурацию без вывода секретов.

```bash
docker compose config -q
docker compose up -d --no-deps rezeis-db
docker inspect rezeis-db --format '{{range .Mounts}}{{.Name}} {{.Destination}}{{println}}{{end}}'
docker compose exec -T rezeis-db psql -U rezeis -d rezeis -Atc 'SHOW server_version'
docker compose exec -T rezeis-db psql -U rezeis -d rezeis -Atc 'SELECT count(*) FROM "_prisma_migrations"'
```

5. Сверьте версию сервера, историю миграций и известные записи. Сначала запустите совместимую панель с клиентом PostgreSQL 18 и дождитесь завершения миграций, затем worker. Проверьте здоровье, пользователей, подписки, историю оплаты, бэкап и восстановление на отдельной БД. Верните Reiwa и остальные подключения только после проверки. Сверьте платежи и очередь за время работ.

## Возврат

До возобновления записи остановите новый стек, верните старые Compose и приложения без нового переопределения тома, запустите прежнюю БД 17 и проверьте её до старта клиентов. Если в 18 уже появились новые данные или внешние действия, сначала закройте запись и сверяйте расхождения, включая платежи и фоновые задания. Простой возврат на старый том потеряет эти изменения. Сохраняйте оба тома и резервные копии до завершения сверки.

## English

The new Compose template starts PostgreSQL 18 with the volume mounted at `/var/lib/postgresql`. Reiwa uses the panel API. Existing installations may keep the old PG17 database service definition until a planned maintenance window. Never attach a 17 cluster directly to 18. The template stops on a legacy PG_VERSION or incomplete restore marker.

The commands above apply to a standard Linux installation with Bash 4+, Docker, a single named volume, one Rezeis database and one application role. Use your DBA or provider procedure for external databases, custom roles, other databases, data in the postgres database, extensions, replication, custom authentication or tablespaces.

1. Verify an off-host backup, keep old Compose files, images, uploads, credentials and keys, and reserve space for a 17 clone, dump, target and temporary data. Pull both images. Inspect the old volume name and confirm the Docker context and project.
2. Pause updates and writes. Drain jobs, stop the cabinet, bot, API, worker and any other database clients. Stop the old database cleanly. Never remove the old volume.
3. Run the helper above with the exact source volume, a fresh target name, user and database. Enter the existing database password at the prompt. The helper uses a read-only source and disposable offline clone. It validates a logical restore, table counts, sequence values and migration history. It preserves the target on failure. Retry with a fresh name.
4. Save the private backup folder off-host. Merge the generated pg18.override.yml into the new Compose override, preserving any other settings. Use the same Compose project and include all overrides every time. Check the mounted external volume, server version, migration history and known records before starting the API and worker with PG18 tools. Verify health, subscriptions, payments and a fresh restore on a separate database. Then reconnect Reiwa and reconcile delayed events.
5. Before reopening writes, rollback means stopping the new stack and restoring the previous Compose configuration and images with the original 17 volume. After writes resume, freeze writes and reconcile all differences before any rollback.

[PostgreSQL upgrade guide](https://www.postgresql.org/docs/18/upgrading.html) · [Docker image storage layout](https://github.com/docker-library/docs/blob/master/postgres/README.md#pgdata)
