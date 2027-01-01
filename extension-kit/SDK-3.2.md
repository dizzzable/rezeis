# Plugin SDK 3.2 · профили возможностей / capability profiles

> Этот формат относится к прежнему профилю NEIX 2.2.0. Для Rezeis 0.9.7.95 и Reiwa 0.9.7.77 используйте [подписанный пакет 2.3.1 и инструкцию по переходу](https://rezeiwa.rest/docs/modules/how-to/neix-connect/).
>
> This format describes the previous NEIX 2.2.0 profile. For Rezeis 0.9.7.95 and Reiwa 0.9.7.77 use the [signed 2.3.1 module and migration guide](https://rezeiwa.rest/en/docs/modules/how-to/neix-connect/).

Нативные точки подключения могут быть поставлены один раз вместе с проверяемым адаптером. Обычная установка без соответствующего адаптера отвергает такой .rzx. Код в реестре не загружается. Обновление профиля в пределах возможностей этой версии адаптера не требует пересборки либо перезапуска.

| Формат | Где работает | Что обновляется |
| --- | --- | --- |
| [3.0](SDK-3.md) | Доверенный сборщик | Нативная реализация, требует пересборки |
| [3.1](SDK-3.1.md) | Изолированный процесс | Подписанные числовые вычисления, без привилегий адаптера |
| 3.2 | Заранее установленный адаптер | Декларативный профиль, каталог и порядок действий по закрытой схеме |

Утилита src/profile.mjs экспортирует buildProfile(manifest, ui, privateKey) и readProfile(bytes, publicKey). Последняя проверяет контейнер и подпись. Перед активацией хост отдельно проверяет совместимость, точную схему, идентификатор, издателя, версию, разрешения и доступность обработчиков. Старый файл с новым содержимым под тем же номером версии не принимается.

Контейнер до 18 КиБ. Первые байты — ASCII RZX/PROFILE/3.2 с LF. Затем канонический JSON.stringify({manifest,ui}) в UTF-8 и подпись Ed25519 из 64 байт по префиксу и JSON. Метаданные manifestVersion 1, apiVersion 3.2, type integration. В ui разрешены component integration, пустые slots, defaults и каталог заранее известных возможностей. Идентификаторы хоста не являются командами. Произвольные поля и программные модули должны отклоняться даже при верной подписи.

Установка и активация независимы. Обновление, откат, отключение и восстановление меняют поколение. Обработчики подтверждают владельца, сверяют активный профиль до и после сетевого запроса и передают внешней системе её же идентификатор допуска. Для чувствительных действий используется повторная проверка владельца. Подпись профиля не заменяет авторизацию на стороне провайдера.

## English

Install an audited compatible adapter once. The normal registry accepts signed data profiles on a compatible build. No source code or installation scripts run on upload. Version changes within the supported catalog do not require a restart. SDK 3.0 still handles native code delivery. SDK 3.1 remains a separate numeric sandbox.

The envelope is capped at 18 KiB. Sign the ASCII prefix RZX/PROFILE/3.2 plus LF and the UTF-8 JSON.stringify({manifest,ui}) bytes with Ed25519. Append the 64-byte signature. Use buildProfile and readProfile in src/profile.mjs. Verifying the envelope alone does not grant permissions. Each adapter must enforce its own closed schema, version and publisher pin, require informed activation, invalidate old generations and check provider-side access independently.

## NEIX Premium и Connect

Штатные образы Rezeis 0.9.7.94 и Reiwa 0.9.7.76 содержат совместимый адаптер. [Установка и возврат версии](https://rezeiwa.rest/docs/modules/how-to/neix-connect/). В панели доступен профиль 2.2.0. Для обновления предыдущей установки используйте только подписанный файл из официального выпуска. Другие примеры из Extension Kit устанавливаются отдельно. Доступ к функциям зависит от активного Premium и подтверждения владельца.

The official Rezeis 0.9.7.94 and Reiwa 0.9.7.76 images include the adapter. See [installation and rollback](https://rezeiwa.rest/en/docs/modules/how-to/neix-connect/). Use the built-in 2.2.0 profile or the signed update from the official release. Other examples use a separate installation flow. Premium must be active and the owner must approve access.
