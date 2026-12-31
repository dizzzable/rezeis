# Plugin SDK 7.0 · Apps and services

[Русский](SDK-7.0.md) · [Manifest](schemas/manifest70.schema.json) · [App](schemas/ui70-app.schema.json) · [Game](schemas/ui70.schema.json) · [Platform](schemas/platform70.schema.json) · [Types](src/sdk70.d.ts) · [Tests](test/package70.test.mjs)

## Build an app without WASM

Choose [app-guide](examples/app-guide/) for a guide with personal preferences. [app-service](examples/app-service/) demonstrates an external API, schedules and service events. [game-diary](examples/game-diary/) demonstrates the alternative game format with server-side WASM.

Use Node 26. For apps alone run `npm ci --omit=optional --ignore-scripts`. To compile WAT games or run all tests use `npm ci --ignore-scripts`, then `npm test`. A prebuilt game can be inspected without the compiler.

```sh
node src/cli.mjs templates
node src/cli.mjs create guide app-guide
node src/cli.mjs validate guide
node src/cli.mjs doctor guide "@guide/scenario.json"
node src/cli.mjs preview guide
node src/cli.mjs build guide
node src/cli.mjs inspect guide/dist/org.example.app-guide-1.0.0.rzx
node src/cli.mjs dev guide
```

The `dev` command rebuilds a local `preview.rzx` without installing it. Opening it in Developer workspace sends the selected builds to your panel server for inspection. Live preview needs browser support for persistent file selection. Otherwise pick the new file manually. Keep private builds on your own test panel.

### Source and wire format

Set your own ID, publisher and version in `manifest.json`. Use `apiVersion: "7.0"`, `type: "module"`, `kind: "app"`. Set `component: "app"` and `slots: ["cabinet.profile"]` in `ui.json`. Provide localized descriptions, `business.runtime.placements` and `business.platform` with storage, routes and trust. The [example source](examples/app-guide/ui.json) is shorter than the final wire schema.

- Write `runtime/main.js`, `runtime/view.html` and `runtime/style.css`. The Kit checks syntax without executing client JavaScript and packs exactly two files. It supplies the `sdk70` and `app` markers, empty compatibility fields and default dimensions.
- Apps have no moves, rooms, tournaments, reward authority or access to account facts. The `modules` directory, `logic.wat` and `compute` are prohibited. Local app routes use `trigger: "api"`. UI gestures are never evidence of a purchase.
- Games retain the [SDK 6.0](SDK-6.0.en.md) ABI and restrictions. Use `kind: "game"`, `component: "compute"`, WASM and game permissions. The [additional types](src/sdk70-game.d.ts) expose `sdk.move` only for games.
- Each 7.0 package requests `catalog.launch`. Apps use `app.runtime` and optional `app.audio`. Include appropriate platform permissions, `fullstack.ui`, `ui.cabinet.profile` and precise placement permissions. Surplus grants cause rejection.
- [SDK 6.0 isolation, theming, markup, media and limits](SDK-6.0.en.md) apply. The operator's module upload ceiling applies to apps. The total JSON budget is 2 MiB, script budget 1 MiB and HTML and CSS budgets 16 KiB each. Apps cannot use arbitrary host code, direct networking or raw SQL on the main DB.

## Configure Rezeis and launch in Reiwa

1. Use compatible hosts with `web.extension-catalog-v70` and a test database. Verify the publisher separately and review permissions. Demos are unsigned. Configure game budgets and reward policies separately.
2. While disabled open Data and API, then select routes, quotas and trust. Cabinet placement supports ordering from 0 to 99 and visibility in ten declared sections. Hiding a button leaves API access unchanged. A `trusted` package with `fullstack.replace` may offer replacement per section. The user decides whether to switch.
3. Enable only necessary integrations. Leave all endpoints and secrets empty for local testing. Approve events and schedules separately after activation. New installation generations require fresh approval.
4. Open Apps in the Reiwa profile and select an app. The catalog pages through four descriptions at a time. Code loads on demand. Up to 24 active SDK 7.0 packages are counted separately from legacy placements. Each request still requires consent and authorization. One document can run two Workers and three SSE streams. Each BFF process also limits SSE to three streams per account and 96 in total.

### App links

For an app with the `profile` placement, use its installation UUID and current generation from your panel. The command produces a relative path locally.

```sh
node src/cli.mjs link c375fea5-052f-45e0-8efb-a2f018f5b2ce 2 /help/ios
```

Example output — `/settings?app=c375fea5-052f-45e0-8efb-a2f018f5b2ce.2&route=/help/ios`. Use it on your own cabinet domain. For a Telegram button set the app path in the panel. Local paths start with a single slash, up to 96 ASCII letters, numbers, slashes, dashes or underscores. Double slashes, external URLs, queries and fragments are forbidden. The link still requires login, consent and user launch. Read `sdk.router.path` on startup. The guide supports `/help/ios`, `/help/android` and `/help/desktop`. Regenerate links after updating the installation.

## External API

[app-service](examples/app-service/ui.json) declares approved calls under `business.platform.fullstack.integrations`. Use trust `extended`, `server` or `trusted` and the `fullstack.integrations` and `platform.api` permissions. A separate managed service is optional. Define 1–8 methods with unique route names. Local and external routes share a limit of 96. Use 0–8 input and 1–8 output field names. Each name starts with a lowercase ASCII letter and contains up to 31 lowercase ASCII letters, digits or underscores.

```json
{"route":"lookup","fields":["topic"],"result":["status","message"]}
```

Call `await sdk.api("lookup", ["device"])` from a user gesture. Arguments map to declared fields in order. Values are strings up to 256 characters without control characters. Under Connect external API the operator sets an HTTPS destination and a unique secret per method. Do not reuse management or webhook credentials. Without an endpoint the request is unavailable. Never package credentials, account data or subscription URLs.

The server sends a signed POST containing `{id,route,fields}`. Here `fields` is `{"topic":"device"}`. The receiver verifies the timestamp, raw body signature and idempotency key using the [event protocol](SDK-5.0.en.md). The external request ID contains 64 hexadecimal characters. Return HTTP 200 and a JSON object up to 16 KiB. Only declared string fields reach `rows[0][0]`. A result named `id` must contain 1–96 ASCII letters, digits, hyphens or underscores. Use a different name for arbitrary text. Missing or invalid fields reject the response. Do not retry a side effect after an ambiguous failure without reconciling with the receiver. Use `sdk.watch` only for local reads.

For the [optional operator server](sidecar60/README.en.md) select `events+lookup`, a separate `SDK60_LOOKUP` credential and path `/v1/lookup`. The demo accepts `billing` or `device` and never changes payments. Image provisioning and review require operator action.

## Events and schedules

Declare an approved `fullstack.service` version. Use `server` or `trusted` with `fullstack.service`, `platform.webhook` and a separate grant for each block.

| Block | Grant | Fields |
|---|---|---|
| `fullstack.events` | `fullstack.events` | `alias`, list of `kinds` |
| `fullstack.calendar` | `fullstack.calendar` | `alias`, up to eight `schedules` |

Open Events and schedules on an active installation. Approve selected event types and rules, then provide an operator-owned HTTPS URL and separate secret per alias. Use `offers` and `/v1/hooks/rezeis` in the example. Keep this channel separate from `/v1/control`. Changing approval cancels pending deliveries from the previous configuration.

Supported kinds are `purchaseConfirmed`, `planChanged`, `supportReply` and `paymentReversed`. Purchases and reversals must be selected together. Plan changes require both. The `{id,event,route,at}` message uses a stable event UUID. Reversals include `reverses` with the original purchase UUID and `reversal` set to `partial`, `full` or `chargeback`. Delivery can be out of order. Remember early reversals and never apply late confirmations blindly. Deduplicate by event ID. Confirm actual amounts with the authoritative system. The event excludes financial details and personal data.

Example schedule — `{"id":"weekdays","time":"10:00","timeZone":"Europe/Moscow","days":[1,2,3,4,5],"ttlMinutes":30}`. Choose UTC or a named IANA zone. Days run from Monday 1 through Sunday 7. TTL accepts 5–1440 minutes. A repeated hour runs once per local date. A missing minute is skipped. For `event:"calendar"`, `route` is the schedule ID and `at` is the planned UTC timestamp. Other events use the alias as `route`.

## Verify before enabling

```sh
node src/cli.mjs create service app-service
node src/cli.mjs debug service "@service/scenario.json"
node src/cli.mjs doctor service "@service/scenario.json"
```

Use synthetic data only. Give `lookup` a `mockResult` or `unavailable:true`. Specify `serviceEvent` and UUID `id`, plus `reverses` and `reversal` for reversals. To test a single calendar minute use `calendar` with a schedule ID and `now` in Unix milliseconds. Network retries are outside the simulator. Review `untestedRoutes`, `untestedEvents`, `untestedSchedules` and `unmatchedOffers` in the `doctor` report. Empty lists do not establish live compatibility.

In the panel test new, regular and veteran members. Try a missing, active, last-day or expired subscription. Compare widths of 320, 768 and 1280 pixels. Test API error and Access revoked. The test log shows up to 20 actions without form contents. Changing the scenario resets synthetic records.

## Backup and rollback

Stop the connected external service and disable the app. In Data and API select Download encrypted backup. The `.rzx70` file of up to 300 MiB covers the installation's tables within a logical limit of 256 MiB. Restoration requires the original host key. Legacy `.rzxdata` files up to 16 MiB remain supported and unencrypted. Store backups separately from source code and keys.

The panel uploads `.rzx70` in 512 KiB chunks. Route the entire upload to a single API process and reserve free space for temporary files and PostgreSQL. The host checks a staging schema before switching. Restoring replaces app tables. The rewards ledger and independent operator service database are outside this backup. Back up the independent service separately.

Before upgrading run `node src/cli.mjs compare old.rzx new.rzx`. Earlier packages retain their original permissions. Review `catalog.launch` and all additional grants before migrating a game to 7.0. Use different IDs for games and apps. Changing the game ABI to an app does not automatically migrate data.
