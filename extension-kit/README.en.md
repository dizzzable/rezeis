# Rezeis Extension Kit · SDK 9.0 + 8.0 + 7.0 + 6.0 + 5.0 + 4.0 + 3.7 + 3.6 + 3.5 + 3.4 + 3.3 + 3.2 + 3.1 + 3.0 (local) + 2.0 + 1-preview.1

[First app](FIRST-PLUGIN.en.md) · [SDK 9.0](SDK-9.0.en.md) · [Data](examples/app-data/) · [Requests](examples/app-workflow/) · [League](examples/game-league/)

[SDK 8.0](SDK-8.0.en.md) · [App types](src/sdk80.d.ts) · [Support request](examples/app-support/) · [Tournament entry](examples/app-tournament/)

[SDK 7.0](SDK-7.0.en.md) · [App without WASM](examples/app-guide/) · [Events and integrations](examples/app-service/) · [Game](examples/game-diary/)

[SDK 6.0 FullStack](SDK-6.0.en.md) · [My guide](examples/fullstack-guide/) · [Test discounts](examples/fullstack-offers/) · [Operator server](sidecar60/)

[SDK 5.0](SDK-5.0.en.md) · [Setup checklist](examples/platform-tasks/) · [Orbit journal](examples/platform-diary/)

[SDK 4.0](SDK-4.0.en.md) · [Shared game](examples/runtime-pulse/) · [Orbit Cup](examples/runtime-cup/) · [Personal code](examples/runtime-referral/) · [Panel and cabinet pages](examples/runtime-portal/)

[Game Studio 3.7](SDK-3.7.en.md) · [Beacon Arcade, four scenes](examples/studio-arcade/ui.json) · [Editor schema](schemas/studio37.schema.json)

[SDK 3.6](SDK-3.6.en.md) · local preview of independently updated official modules. Third-party developers can continue using declarative packages and WASM.

[Canvas games](SDK-3.5.en.md#canvas) · [10 houses and 20 throws](examples/snow-delivery/ui.json) · [200 taps and custom graphics](examples/tap-star/ui.json)

[SDK 3.5](SDK-3.5.en.md) · games with server-owned state, events and rewards. Run `node src/cli.mjs simulate examples/treasure-island 1 77` to preview a request for three days without changing any subscription.

[SDK 3.4](SDK-3.4.en.md) · chain up to 16 WASM modules. Run the [bonus days example](examples/compute-chain/ui.json) with `node src/cli.mjs simulate examples/compute-chain 5`. The result is 37 days. Use `node src/cli.mjs inspect examples/compute-chain` to check module order and the sum of declared memory maxima in 64 KiB pages.

[SDK 3.3](SDK-3.3.en.md) · pages, reusable components and local assets in one `.rzx`. Start with `node src/cli.mjs create my-guide studio-gallery`.

Try the [three-turn game](examples/trail-game/ui.json), [sign-in theme](examples/entry-theme/ui.json), [gallery](examples/studio-gallery/ui.json) or [calculator](examples/compute-example/ui.json). Check Extensions → Resources before installing.

[SDK 3.2](SDK-3.2.md) · signed capability profiles for previously installed adapters.

[SDK 3.1 · hot installation](SDK-3.1.md) — signed, out-of-process computation and lifecycle management.

[SDK 3.0 for trusted builds](SDK-3.md). Offline, test-only and pinned to a reviewed build.

[Interactive screens, themes, animations and storage](SDK-2.en.md). The following legacy examples use 1-preview.1.

[Русский](README.md) · [Example](examples/service-status/) · [AI author guide](skills/rezeis-extension-development/SKILL.md)

Build a `.rzx` package for Rezeis Admin and Reiwa,
inspect both languages and simulate an update. The CLI runs locally and sends
nothing to the panel. [Operator guide](https://rezeiwa.rest/en/docs/modules/how-to/extensions/).

## Building in Rezeis

Open System → Extensions → Builder on a migrated compatible pair with preview enabled, active DEV and settings edit permission. Use a unique three-part ID, publisher, version and both translations. Reorder questions using drag or arrow buttons. Download your draft before leaving. Review and install separately. Installation starts disabled. Check permissions, copy and recipients before enabling. Disable before replacing a tab or layout. Keep the ID and publisher, increment the version, review permissions and enable. To roll back, disable first and review settings before reactivation. For emergency shutdown turn off the preview flag and restart the API.

- [Two desktop panes](examples/split-entry/ui.json). Start with `node src/cli.mjs create ./my-entry split-entry`. Optional `ui.auth` fields include `format` (`classic`, `split`), form `side` (`left`, `right`), `visual` (`brand`, `effect`, `globe`, `globe-mesh`, `dither`, `none`), `providerShape` (`soft` for the theme's card radius or `pill`) and `registerTitle` with ru and en up to 64 characters each. Omit overrides to follow the operator theme. The second pane loads only at 1024 px and above. Older cabinets receive the legacy layout. Packages cannot override authentication URLs, enable providers or read form fields.
- [Adaptive entry](examples/adaptive-entry/ui.json) uses `auth.buttons: "adaptive"` to collapse labels when the native form opens. Alternatives are `rows` and `icons`. Set `accountButton: "accent"` for a dedicated registration button and `registerMessage` for separate bilingual registration copy. All copy is public. Do not include sensitive information. Use either one shared layout or two disjoint layouts.
- [Home layout](examples/home-layout/ui.json) reorders six panel groups and four built-in subscription actions. Choose two or four columns. Duplicates, missing items and overlapping layouts are rejected. The same text is shown on both surfaces. A focused row keeps its order until the screen is reopened.
- [Club](examples/club-tab/ui.json) adds home tabs and dedicated pages. Reiwa requires `web.extension-tabs` and a session with a canonical account ID. For polls and quizzes request `store.self.answers`, add 1–12 questions with 2–4 choices each, optionally supply a zero-based `correct` answer. Omit it for an unscored poll. Results do not change balances. Participants submit once per step. Operators see per-choice totals. Use `node src/cli.mjs simulate examples/club-tab 1,0` for an offline simulation.
- While disabled, filter a cabinet tab by account language, active subscription, active plan snapshot ID and up to 50 user IDs. Conditions are combined. An empty list accepts any account matching the other conditions. Review recipients before enabling. Audience stays on the server. Optional destinations `plans`, `quests` and `exchange` require explicit `open.*` grants and cabinet eligibility.
- [Transaction lookup](examples/transaction-links/ui.json) adds a fifth hotfix target, `transactions.search`. Only exact transaction IDs are allowed. The `tx:` prefix changes list and CSV filtering only. Other filters, amounts, statuses and processing are unchanged. Set the exact panel version. On mismatch, normal lookup resumes.

Progress belongs to the account, installation and version in Rezeis. A new version starts over. Rolling back restores the older progress. Disable and uninstall retain answers. Account deletion removes them. Revocation immediately blocks submissions. Open screens refresh approximately every 30 seconds.

## Entry screens and section blocks

Requires updated Rezeis and Reiwa builds with `web.extension-placements`. Versions .89 and .71 do not support these destinations. Run `node src/cli.mjs slots` for the catalogue and exact grants. Installation requires DEV, settings edit permission and the panel's `REZEIS_EXTENSIONS_PREVIEW` switch.

- [entry-layout](examples/entry-layout/ui.json) styles both screens with `cabinet.auth`. Choose exactly one slot. Use `cabinet.login` or `cabinet.register` for one screen and grant exactly the corresponding `ui.` permission. Different layouts require distinct package IDs. Overlapping layouts cannot be active together.
- The package name or editable title and the default message are public. Operators can edit copy, layout, button presentation and provider order while disabled. Authors can specify width, density and sheet. Existing provider, registration, support and subtitle switches still apply.
- Order applies to available sign-in options. Unlisted providers follow. The Telegram widget stays separate. Only providers-first with a redirect button can collapse the form. Failure leaves it open. Reiwa owns credential handling and destinations.
- [renewal-guide](examples/renewal-guide/ui.json) places a notice on three screens. New sections support metrics, lists, progress, details and inline pages. Declare `placement` for editable position (before or after) and order (0–99). Default is before, order 50. Up to five destinations per package and four notices per section. Do not mix placement with legacy slots.
- Disabling takes effect on the next read. An open sign-in form keeps its layout until reopened. Legacy flows and balance displays remain profile-only. Calculations stay in the dashboard and profile.

```sh
node src/cli.mjs slots
node src/cli.mjs create my-entry entry-layout
node src/cli.mjs validate my-entry
node src/cli.mjs preview my-entry
node src/cli.mjs build my-entry
```

## Start from a template

After `npm ci --ignore-scripts`, use the name of any bundled example directory.
For a game with two routes, run

```sh
node src/cli.mjs create my-plugin station-modes
```

Change the ID, name and publisher in `my-plugin/manifest.json`. Edit the copy
and routes in `my-plugin/ui.json`, then run

```sh
node src/cli.mjs validate my-plugin
node src/cli.mjs preview my-plugin
node src/cli.mjs simulate my-plugin 0,1 ice
node src/cli.mjs build my-plugin
```

The default template is `service-status`. The CLI refuses existing directories.
The Developers tab in the panel offers starter commands and a copyable AI brief.

### Your own formula in the panel and profile

With Node.js 26, run `npm ci --ignore-scripts` in the kit directory, then run

```sh
node src/cli.mjs create my-tool data-planner
node src/cli.mjs validate my-tool
node src/cli.mjs preview my-tool
node src/cli.mjs simulate my-tool 60,30,2
node src/cli.mjs build my-tool
```

[Data usage](examples/data-planner/) returns `[45, 0]` for one hour per day
on two devices for 30 days. Install the package from `my-tool/dist`, set the
hourly rate to 1000 MB and save the draft. Click Calculate before enabling.
Expect 60 GB and “Above allowance”. After approval the same tool appears on
the dashboard and in its own profile tab on compatible Reiwa instances.
[Capacity planning](examples/capacity-planner/) runs only on the dashboard.
For `1200,35` expect 420 connections and six nodes including a spare.

1. Set manifest `type: "module"`, grant `run.module.compute` and add
   `ui.admin.dashboard` or `ui.cabinet.profile` for each corresponding slot.
   In `ui.json` use `component: "compute"`, tone and message in `defaults`,
   optional `fields.title` and a bilingual `compute.action` up to 32 characters per language.
2. Declare 1–4 `inputs` and 0–4 operator `parameters`, each with a bilingual
   `label` up to 64 characters and integers `min ≤ initial ≤ max` within ±1,000,000.
   Each parameter has a unique stable `key` matching `^[a-z][a-z0-9-]{0,31}$`.
   Omit `defaults.parameters`. Never use secrets as parameters.
3. Declare 1–4 `outputs`, each with a `label`. For text output provide
   `labels` with 2–8 bilingual options up to 100 characters per language.
   Return a zero-based option index or, without options, a signed integer.
4. Edit [logic.wat](examples/data-planner/logic.wat) up to 32 KiB.
   The `compute-v1` format exports a single function named `compute`.
   It takes nine `i32` arguments and returns one `i32`. For each output the
   panel passes its zero-based index, four inputs, then four parameters in
   declaration order. Empty slots are zero. Test arithmetic at both extremes.
   The CLI embeds up to 4096 bytes of WebAssembly into `ui.json`. Omit `wasm`
   in the source JSON. The resulting JSON still has an 8 KiB limit.
5. No imports, linear memory, globals, other functions, network, account or
   database access. Each click runs a separate process with a 1.5 second
   timeout. A trap, timeout or unknown option drops the whole result.
   For `SOURCE`, `WAT` or `ABI` check the source, for `FIELDS` check the
   field definitions, for `COMPUTE` reproduce the exact inputs. No rewards are granted.
6. Bump the package version for an update. Disable before replacing or rolling back.
   The panel keeps settings by key. Reset parameters and save before switching
   to a version with incompatible ranges.

### Operator form

Declare one or more controls in `ui.fields` with Russian and English labels
up to 64 characters each. Rezeis stores the typed overrides. These controls
require no additional grants. Omit fields for hotfixes and never add `values`
to `ui.defaults`.

| Field | Editable value | Default source |
|---|---|---|
| `title` | Notice or tab title, 64 characters per language | `manifest.name` |
| `pageTitle` | Page title, 64 characters per language | `page.title` |
| `pageMessage` | Page body, 400 characters per language | `page.message` |
| `pageCode` | Public code, 1–48 characters | `page.code` |
| `goal` | Integer target from 1 to 1,000,000 points | `pointsGoal.target` |
| `scenario` | Selected game route | `flow` |

Each binding requires the corresponding content. [Club settings](examples/club-settings/ui.json)
demonstrates all notice fields. Never include a private code. Changing the goal
does not rewrite any explanatory copy.

In [station-modes](examples/station-modes/ui.json), `fields.scenario` supplies
a `label`, the main route name `base` and 1–4 additional `options`.
Each option needs a stable unique `id`, a `label` and its own `flow`.
All routes together must fit within the 8 KiB UI file limit.
The `routes` output of `preview` counts all paths and winning paths at the
default pass mark. Zero wins means the game cannot be won.
Pass the option ID after the path to `simulate` or omit it for the main route.

Disable the package before editing. Review the content, play a test game if
applicable, save the draft and re-enable it. Updates and rollbacks retain
settings. If a revision removes a selected route or field, use Restore package
values and save the draft first. This resets only the custom fields. Tone,
main message and pass mark remain unchanged.

## Two package types with behavior

On a test instance set `REZEIS_EXTENSIONS_PREVIEW=true` for the panel API.
Open **System → Extensions** as DEV with `settings:edit`.
For Rezeis Admin 0.9.7.95 use version 1.0.9 of `search-fix`, `partner-links`, `withdrawal-links` and `csv-header`. Version 1.0.6 of `transaction-links` enables exact transaction ID search. All five fixes are pinned to this panel version.
Copy both JSON files from the relevant example and set your own ID, publisher and bilingual copy.
The offline simulator assumes the requested permissions and panel version. It cannot verify a deployment.

### Temporary fix

[search-fix](examples/search-fix/) parses Telegram links in user search and CSV exports.
Use `type: "hotfix"`, `component: "hotfix"`, `slots: []`, the sole grant `fix.users.search`
and an exact four-part `hotfix.panelVersion`. This example targets `users.search`.
The first matching rule wins. Use 1–8 unique literal prefixes. Removing a prefix and optionally
one trailing slash must leave 1–128 ASCII letters, digits, hyphens or underscores.
The result is an exact lookup by `username`, `referralCode` or `id`.
An unmatched input produces `null` in the simulator and uses normal search in Rezeis.

```sh
node src/cli.mjs preview examples/search-fix
node src/cli.mjs simulate examples/search-fix https://t.me/Example/
node src/cli.mjs build examples/search-fix
```

[csv-header](examples/csv-header/) handles consumers that expect column names
on line one of the user CSV. Target `users.csv`, request only `fix.users.csv` and
specify a boolean `bom` instead of rules. This omits the Excel `sep=,` hint.
Setting `bom: false` also removes the UTF-8 byte order mark. The delimiter,
cell encoding, columns and separate registration export remain unchanged.
Run `node src/cli.mjs preview examples/csv-header` to check the output format.

[partner-links](examples/partner-links/) targets `partners.search` with the
`fix.partners.search` grant. [withdrawal-links](examples/withdrawal-links/)
targets `withdrawals.search` with the `fix.withdrawals.search` grant. Both allow
only the `username` field. List filters, ordering and payout amounts stay intact.

All four fixes can run together. Use a distinct ID for each target. Only one fix
per target can apply on the current version. Disable it before updating or rolling
back the package. A panel upgrade bypasses the rule. Downgrading the panel to the matching version
can reactivate it. Disable the package once the panel ships a fix. Application files remain intact.

### Game tab

[signal-station](examples/signal-station/) adds a game to the profile in a compatible Reiwa.
Use `type: "module"`, `component: "flow"`, slot `cabinet.profile` and both `ui.cabinet.profile`
and `run.cabinet.flow`. The operator can set the introduction and `defaults.passPercent` (1–100).
Define 1–12 reachable steps in `flow`, with 2–4 choices each. Steps and choices are zero-based
in JSON and CLI input. Each choice scores 0 or 1. Set `next` to a later step or to the
length of `flow` to end the game.

```sh
node src/cli.mjs simulate examples/signal-station start
node src/cli.mjs simulate examples/signal-station 1,0,1
node src/cli.mjs build examples/signal-station
```

The panel replays the path on every choice. At a 75% pass mark, `1,0,1` wins with 3/3 and
`0,0,1` falls short with 2/3. Hiding the tab or changing settings resets progress. Choices
can be replayed. Never use the result to grant rewards. Balances and subscriptions stay unchanged.
Omit notice-specific fields, scripts and extra files from both package types.

## First notice

For the first test, install dependencies and run
`node src/cli.mjs build examples/operator-notes`. Upload the `.rzx` from
`examples/operator-notes/dist/` in Extensions. This example requests only
the dashboard. For a compatible Reiwa instance, build both placements with
`node src/cli.mjs build examples/service-status`. Review both languages before
enabling: the message is visible to all signed-in subscribers.

Use Node.js 26. Copy just `extension-kit` and run these commands inside it.
The initial install needs npm packages or a populated cache. Afterwards the CLI
works offline without Docker, a database, credentials or product sources.

```sh
npm ci --ignore-scripts
node src/cli.mjs create my-status
node src/cli.mjs validate my-status
node src/cli.mjs preview my-status
node src/cli.mjs build my-status
node src/cli.mjs validate my-status/dist/org.example.service-status-1.0.0.rzx
```

Commands print JSON to stdout. `preview` is a data simulation, not a browser.
`simulation.ru` and `simulation.en` each contain two cards, one for the operator
dashboard and one for the subscriber profile. The simulation assumes all requested
permissions and capabilities **in memory only**. `validate` and `preview` take a
directory or a built archive. Compare `sha256` for the same build.

## Customize it

1. Edit [manifest.json](examples/service-status/manifest.json): choose an ID such
   as `org.example.support-hours`, a publisher and two names (`ru`, `en`).
   Keep the ID stable. Use three numeric version components without a `v` prefix.
2. In [ui.json](examples/service-status/ui.json), choose slots and a tone:
   `info`, `success` or `warning`. Provide both translations. Messages allow
   400 characters, names 64. Use plain text, not HTML or templates. Do not
   include personal data or secrets.
3. For a subscriber-only notice use `slots: ["cabinet.profile"]` and
   `permissions: ["ui.cabinet.profile"]`. The operator pair is `admin.dashboard`
   and `ui.admin.dashboard`. Both missing and unnecessary permissions fail.
4. Validate, preview, build and validate the output. Bump the version for each
   changed build. An existing different file is not overwritten. Operator
   overrides take precedence over new defaults on compatible updates.

## Card blocks

Build the [loyalty demo](examples/loyalty-demo/ui.json) for both placements.

```sh
node src/cli.mjs validate examples/loyalty-demo
node src/cli.mjs preview examples/loyalty-demo
node src/cli.mjs build examples/loyalty-demo
```

In `ui.json`, add an optional ordered array of 1–4 `blocks` next to `defaults`.
Use `{"ru":"…","en":"…"}` for all text. Labels allow 64 characters per language.

| type | Fields |
|---|---|
| `metric` | `label` and a `value` of up to 40 characters |
| `progress` | `label` and an integer `percent` from 0 to 100 |
| `list` | `items` with 1–5 entries of up to 100 characters each |
| `details` | `label` and an expandable `body` of up to 400 characters |

Keep the required message meaningful on its own. Basic notice clients show
that message without the blocks. Operators can edit tone and message. Blocks
follow the package during updates and rollbacks. Review both languages before
enabling. All subscribers see identical values. The demo cannot read balances
or award points. Omit `blocks` for a basic notice.

## Personal points goal

[Summit Club](examples/personal-goal/ui.json) shows current points and progress
on both the card and its page. Review both possible messages.

```sh
node src/cli.mjs preview examples/personal-goal
node src/cli.mjs build examples/personal-goal
```

- Set only `slots: ["cabinet.profile"]` in `ui.json`. Without actions, request
  exactly `ui.cabinet.profile` and `display.self.points`.
- Set `pointsGoal.target` to an integer from 1 to 1,000,000. Provide `below` and
  `reached` in Russian and English, up to 200 characters each. At equality the
  subscriber sees `reached`. A lower balance can switch back to `below`.
  Both messages are public. Keep secrets and personal codes out of them.
- CLI examples use simulated `demoPoints`. After explicit operator approval
  Reiwa shows each signed-in subscriber their own points. Neither message appears
  when the balance is unavailable. Publishers receive no data. Reaching the goal
  cannot credit or debit points or authorize a discount.

## Profile actions

[Summit Club with actions](examples/club-actions/ui.json) combines a goal and
three buttons. You can also use buttons without a goal. Add `actions` at the
root of `ui.json`. For example, for one button use `"actions": ["plans"]` with
`["ui.cabinet.profile", "open.plans"]` in the manifest.

| Action | Additional permission | Destination |
| --- | --- | --- |
| `quests` | `open.quests` | Quest dialog when the list has entries |
| `exchange` | `open.exchange` | Exchange options when at least one is available |
| `plans` | `open.plans` | Plan catalogue when purchases are allowed |

Use only `cabinet.profile`. List one to three unique actions in display order.
The card and its page share this list. Reiwa supplies the labels and destinations.
Packages cannot provide URLs, pick a plan or execute a transaction. Preview shows
all requested buttons. Their availability in Reiwa depends on access mode and
the account. Keep the main message useful even when all buttons are hidden.

```sh
node src/cli.mjs preview examples/club-actions
node src/cli.mjs build examples/club-actions
```

## Extension page

[Explorers Club](examples/summit-club/ui.json) adds a cover and an Explore tiers
button to the card. The button opens a page inside the current app.

```sh
node src/cli.mjs validate examples/summit-club
node src/cli.mjs preview examples/summit-club
node src/cli.mjs build examples/summit-club
```

Add one `page` object next to `defaults` in `ui.json`. This example shows the field in isolation.

```json
{
  "page": {
    "label": { "ru": "Уровни клуба", "en": "Explore tiers" },
    "title": { "ru": "Клуб", "en": "Club" },
    "message": { "ru": "Участие бесплатное.", "en": "Membership is free." }
  }
}
```

- `label` and `title` allow 64 characters per language, `message` allows 400.
  Optionally add up to four of the same blocks in `page.blocks`.
- For a cover, run `node src/cli.mjs image cover.png`. Copy the returned `png`
  value to `page.image.png`. Add bilingual `page.image.alt` text of up to
  100 characters per language. Use an 8-bit RGB or RGBA PNG up to 512×256 and
  3 KiB. Omit interlacing, palettes and metadata. Only IHDR, IDAT and IEND
  chunks are supported. The entire `ui.json` must still fit within 8 KiB.
- Set `page.code` to show a Copy code button. Use 1–48 ASCII letters, digits,
  underscores or hyphens starting with a letter or digit. Readers see the same
  value and can copy it explicitly. Copying does not redeem it. Never use private codes.
- Review both translations, cover, page and code before enabling. The app
  provides navigation and the return link. Packages cannot supply URLs or scripts.
  Revoking the grant removes the page on the next poll. Older clients may only
  show the base card.

## Troubleshooting

Exit status `0` means success and `1` means rejection. For example, `GRANTS`
at `manifest.json/permissions` lists the exact required permissions in `error.en`.
In the simulator `UNSUPPORTED` means the host lacks a slot; `DENIED` means
the operator has not granted access.

| Code | Action |
|---|---|
| `MISSING`, `JSON`, `SIZE` | Check the regular file name, UTF-8 encoding and size |
| `SCHEMA_*` | Look up the field in the [manifest schema](schemas/manifest.schema.json) or [UI schema](schemas/ui.schema.json) |
| `PACKAGE` | Rebuild with the CLI rather than repacking by hand |
| `CONFLICT`, `VERSION` | Bump the version; restoring the previous revision is a separate operation |
| `IDENTITY` | Do not replace the ID or publisher during an update |

SDK 1-preview.1 and 2.0 use a stored ZIP with exactly `manifest.json` and `ui.json` at the
root (8 KiB each, 18 KiB total archive limit). Other source files are not bundled.
Use unique JSON keys: `JSON.parse` keeps the last value for duplicate keys.
Use the pinned builder. Format validation and SHA-256 neither authenticate the
publisher nor verify the message. The CLI is not a server-side upload
handler for untrusted files.

`npm test` covers the CLI and [installation model](src/preview.mjs), including
failed upgrades, revoked permissions, rollback and settings retention. This
contract exposes no HTTP API, events, outbound calls or access to application code.
