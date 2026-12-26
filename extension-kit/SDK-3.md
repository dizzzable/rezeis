# Plugin SDK 3.0 · доверенная сборка / trusted build

## Русский

Это экспериментальная поставка для изолированного стенда. Прежний SDK 2.0 остаётся доступен в обычной панели. Архив с исполняемым серверным кодом нельзя включить через браузер на чистой установке.

1. Вне сервера проверьте весь исходный код дополнения и карту совместимости, включая изменения авторизации, задач и интерфейсов. Независимо от архива фиксируются ключ Ed25519, издатель, идентификатор, версия, разрешения и SHA-256 конкретной сборки. Новая подпись тем же ключом сама по себе недостаточна.
2. В Node 26 вызовите `inspectNative(archive, abi, approval)` из `src/native.mjs` в отдельном тестовом процессе. В этом прототипе разрешены только `NODE_ENV=test` и `testOnly: true`. Не используйте тестовый режим в работающем сервисе. Файл допуска из пакета не является независимым источником доверия.
3. `compileNative(root, archive, abi, approval, history)` возвращает Map исходников. `stageNative(root, target, files, archive, abi, approval, history)` создаёт новое дерево, где files — список файлов хоста, составленный сборочной системой. Никаких команд из архива, перезаписи рабочей копии или изменения зависимостей. Проверяйте целевое дерево как самостоятельную сборку. Не используйте его после прерывания установки.
4. Соберите обе части и проверьте миграции на копии тестовой базы. Сначала запускается совместимая панель с worker, затем кабинет. В реестре повторно предъявляется тот же файл, после просмотра требуется отдельное подтверждение прав. Приложение сверяет отпечаток с включённым при сборке допуском и не выполняет код из HTTP.
5. Если требуется совместное чтение прошлого реестра, history может включать один дополнительно проверенный файл `{archive, approval}` с совпадающими идентификатором, издателем, ABI и правами. Предварительно отключите старую версию. Обновление кода требует новой сборки и перезапуска. Для полного отката верните прежнюю запись в отключённом состоянии и запустите соответствующий старый комплект. После удаления уберите нативный код возвратом к чистым сборкам.

### Границы доверия

Архив содержит префикс RZX/SOURCE/3.0 и LF, сжатый gzip JSON и подпись Ed25519 по префиксу и сжатому телу. Верхний предел 1 МиБ, после распаковки 6 МиБ. Проверка допуска и подписи выполняется перед распаковкой. Входные файлы сверяются по SHA-256 текста с LF. В карте зафиксированы пути модулей, позиции фрагментов и число заменяемых строк в точной версии файлов. Обновление хоста с изменением этих мест останавливает сборку до повторной проверки. Для исполняемого кода это контроль поставки, **процессной песочницы нет**. После сборки доверенные модули исполняются с правами соответствующего приложения. Требуются изолированная сборочная машина без рабочих секретов и независимый аудит. Механизм для недоверенных издателей не предназначен.

Сборщик может передать последним аргументом compileNative или stageNative отдельную проверенную карту зависимостей. Она содержит SHA-256 исходного ABI и полный набор хешей для каждого package.json хоста и соответствующего package-lock.json. Карта поступает от сборщика независимо от архива. Замена схемы, изменение места встраивания или частичный набор файлов отклоняются. Без карты действует исходная проверка ABI.

## English

The optional final argument to compileNative and stageNative is a separately reviewed host dependency map. It pins the original ABI hash and every manifest and corresponding lock file. The build operator supplies this map independently. It cannot change schemas or ports. Omitting it preserves the original exact input checks.

Offline test kit for audited native components. SDK 2.0 still works independently. Base applications have no runtime loader for third-party code. Pin a reviewed Ed25519 public key, artifact hash, identity, version and ordered grants outside the package. Test receipts are examples only. Never run a live service in test mode.

Use Node 26 with NODE_ENV=test in a disposable build environment. inspectNative verifies the exact signed envelope before bounded decompression. compileNative validates the host contract, module paths, insertion ranges and normalized source hashes. stageNative creates a fresh output directory from a host-owned list. The archive cannot select commands or dependencies. The emitted code runs with application privileges after compilation. There is no process sandbox. Review every source contribution, use isolated builders and do not accept untrusted authors.

Build both services and web clients, validate migrations, then present the same artifact to the compiled registry and grant permissions explicitly. Standard uploads remain limited to 18 KiB. Native envelopes are capped at 1 MiB, decompressed data at 6 MiB. A single independently approved predecessor with matching identity, ABI and permissions may be retained. Disable before upgrading. Roll back the registry while disabled, then restore the matching binaries. Removing the registry entry alone does not remove compiled code. Deploy clean builds for physical removal. No production trust anchors are provided.
