# Rezeis Extension Kit · 1-preview.1

[Русский](README.md) · [Example](examples/service-status/) · [AI author guide](skills/rezeis-extension-development/SKILL.md)

An isolated authoring prototype for `.rzx` packages. Build a notice, inspect the
two localized views and simulate updates. **Released panels do not have an
installer yet.** No changes are sent to Rezeis or Reiwa. The CLI is not on npm.

## Two package types with behavior

Use a local build with the installer, `REZEIS_EXTENSIONS_PREVIEW` enabled and a DEV account.
A matching version on a released image without the installer cannot load a package.
Copy both JSON files from the relevant example and set your own ID, publisher and bilingual copy.
The offline simulator assumes the requested permissions and panel version. It cannot verify a deployment.

### Temporary fix

[search-fix](examples/search-fix/) parses Telegram links in user search and CSV exports.
Use `type: "hotfix"`, `component: "hotfix"`, `slots: []`, the sole grant `fix.users.search`
and an exact four-part `hotfix.panelVersion`. The only target is `users.search`.
The first matching rule wins. Use 1–8 unique literal prefixes. Removing a prefix and optionally
one trailing slash must leave 1–128 ASCII letters, digits, hyphens or underscores.
The result is an exact lookup by `username`, `referralCode` or `id`.
An unmatched input produces `null` in the simulator and uses normal search in Rezeis.

```sh
node src/cli.mjs preview examples/search-fix
node src/cli.mjs simulate examples/search-fix https://t.me/Example/
node src/cli.mjs build examples/search-fix
```

Only one fix can apply to this target on the current version. Disable it before updating or rolling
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

For the private pilot, install dependencies and run
`node src/cli.mjs build examples/operator-notes`. Upload the `.rzx` from
`examples/operator-notes/dist/` in Extensions. This example requests only
the dashboard. For a compatible Reiwa pilot, build both placements with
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

Preview format: a stored ZIP with exactly `manifest.json` and `ui.json` at the
root (8 KiB each, 18 KiB total archive limit). Other source files are not bundled.
Use unique JSON keys: `JSON.parse` keeps the last value for duplicate keys.
Use the pinned builder. Format validation and SHA-256 neither authenticate the
publisher nor verify the message. This prototype is not a server-side upload
handler for untrusted files.

`npm test` covers the CLI and [installation model](src/preview.mjs), including
failed upgrades, revoked permissions, rollback and settings retention. This
contract exposes no HTTP API, events, outbound calls or executable modules.
