# Plugin SDK 4.0 · Games and pages

[Русский](SDK-4.0.md) · [JS types](src/sdk40.d.ts) · [Game rules](src/business35.ts) · [HUD grammar](src/markup.ts) · [Tests](test/package40.test.mjs)

## Choose a template

| Template | Features | Expected behaviour |
|---|---|---|
| [runtime-pulse](examples/runtime-pulse/) | Animated targets, coordinates, server timer and team score | Start and throw each consume an attempt. A hit between 250 and 30,000 milliseconds requests one point |
| [runtime-cup](examples/runtime-cup/) | Weekly tournament with server-side hit validation | The top three receive codes for seven, three and one day |
| [runtime-referral](examples/runtime-referral/) | Personal star collection and referral events | A qualifying referral requests a personal three-day code. Switching style consumes an attempt and changes only the constellation style |
| [runtime-portal](examples/runtime-portal/) | Two pages each in Rezeis and Reiwa, animated controls and replacement action groups | Open both dashboards. Verify navigation and restoration of the original controls after disabling |

**Use a test environment.** Enabling these unsigned samples with granted permissions and budgets can issue real benefits. The CLI uses synthetic data. The samples have no official publisher privileges.

From the Extension Kit directory, use Node 26 and dependencies installed via `npm ci`. The following commands run locally.

```sh
node src/cli.mjs slots
node src/cli.mjs create orbit runtime-pulse
node src/cli.mjs validate orbit
node src/cli.mjs preview orbit
node src/cli.mjs debug orbit "@orbit/scenario.json"
node src/cli.mjs simulate orbit "@orbit/scenario.json"
node src/cli.mjs build orbit
node src/cli.mjs inspect orbit/dist/org.example.runtime-pulse-1.0.0.rzx
node src/cli.mjs create cup runtime-cup
node src/cli.mjs debug cup "@cup/scenario.json"
node src/cli.mjs build cup
node src/cli.mjs create friends runtime-referral
node src/cli.mjs simulate friends "@friends/scenario.json"
node src/cli.mjs create desk runtime-portal
node src/cli.mjs preview desk
node src/cli.mjs build desk
```

`preview` shows both localizations. `inspect` reports code size, permissions, checksum and module list. `debug` traces WASM facts and storage writes step by step. Check `debug.completed` and `debug.failure.field` to diagnose an invalid fixture. `simulate` exits with an error when a scenario fails validation. These commands do not execute guest JS. To interact with the sample, use a compatible test pair with `web.extension-runtime-v40` and extensions enabled. Review the game as DEV in the panel. Approve access and budgets separately, then enrol a test player.

## Source and archive

A game directory contains `manifest.json` with `apiVersion: "4.0"`, `type: "module"` and `kind: "game"` plus `ui.json`, `modules/*.wat` or `.wasm` and three regular files in `runtime/`. `main.js` is a function body receiving `sdk`, up to 256 KiB. `view.html` and `style.css` may be empty and accept up to 16 KiB each. Use UTF-8. Links and duplicate sources are rejected. The editor can use `sdk40.d.ts` provided by `create`. Keep tokens, credentials and personal information out of game scripts, markup and storage.

The Kit syntax-checks JS without running it, normalizes CRLF to LF and embeds `js`, `html` and `css` in the archived `ui.business.runtime`. Omit those fields in your source `ui.json`. See the [manifest](schemas/manifest40.schema.json) and [assembled UI](schemas/ui40.schema.json) schemas. Expanded UI is limited to 512 KiB. A game package up to 50 MiB can use up to 16 [compute-v2 modules](SDK-3.4.en.md) at most 10 MiB each. Increment the version when changing an existing build. Older packages retain their original contracts.

Set `ui.slots` to `["cabinet.profile"]`. Select one to five distinct `runtime.placements` among `profile`, `home`, `subscriptions`, `bonuses` and `admin`. The last is preview-only. Always request `ui.cabinet.profile`, `run.module.compute`, `game.state`, `game.canvas` and `game.runtime` in `manifest.permissions`. For every placement except `profile` add `runtime.` followed by its name. Request exactly the matching optional permissions such as `game.audio`, `game.inventory`, `game.rooms`, `game.leaderboard` and each operation used. Surplus permissions are rejected.

## Game rendering

Use a field from 240 × 160 to 1280 × 960 and choose `2d` or `webgl2` for `surface`. Call `sdk.canvas?.getContext(sdk.surface)`. Browser support varies. A limited 2D command set is available without OffscreenCanvas. Keep buttons and text status usable if the requested context is unavailable.

| Call | Behaviour |
|---|---|
| `sdk.on('state', fn)` | Supplies three counters, `remaining`, `locked`, language, theme, `reducedMotion`, inventory, room and server clock. First snapshot arrives after initialization |
| `sdk.frame(fn)` | Receives milliseconds since startup. Reduce animation when `reducedMotion` is set |
| `sdk.on('pointer', fn)` | Receives `type`, `x`, `y` in board coordinates. Handle gesture cancellation |
| `sdk.on('click', fn)` | Receives the activated button ID |
| `sdk.on('key', fn)` | Receives `key` and `down` for arrow keys, space or Enter |
| `sdk.visible(id, shown)` | Shows or hides an element by id within the game. Host controls stay available. |
| `sdk.text(id, value)` | Sets text on a leaf element, up to 512 characters |
| `sdk.sound(hz, ms)` | Short tone after the player enables audio. 80–1800 Hz, 10–250 ms |
| `sdk.move(index, values)` | Requests one move per player gesture. Use a one-based index and up to eight integers within declared bounds. The host supplies the room version, debit confirmation and identity |

Register one handler per event. Move animation and input handling into a Worker without access to the page DOM, network or filesystem. Leave launch and stop controls to the player. Avoid timer-generated moves. Verify decisions and elapsed time on the server.

`view.html` accepts `div`, `span`, `strong`, `small`, `p`, `h1`–`h3`, `em` and `button`, up to 96 nodes and eight levels. An element contains text or child elements. Each button requires a unique `id` and accepts text only. Use double-quoted attributes for `id` and up to four classes in `class`. Names begin with an ASCII letter and contain up to 32 ASCII letters, digits, hyphens or underscores.

`style.css` accepts `#id` and `.class` selectors referring to your markup. Reuse operator theme colours via `var(--accent)`, `var(--accent-text)`, `var(--surface)`, `var(--text)` and `var(--muted)`. Flex layout, text, spacing and borders use a limited [vocabulary](src/markup.ts). No links, arbitrary attributes, network resources or dynamic HTML.

## Server logic

Declare one to eight moves and costs in `business.moves`. Spending points requires `points.debit`, a budget and user confirmation. `compute` runs once for each of four outputs numbered 0–3. The first three set counters in the range 0–1,000,000. The last requests a reward numbered 1–16 or 0 for none. [Economy policies](SDK-3.5.en.md) apply. WASM imports, arbitrary HTTP handlers and SQL are unavailable.

When exporting memory, `game_state` points to 64 `i32` values. Slot `n` starts at byte `game_state + 4*n`.

| Slots | Data |
|---|---|
| 0–39 | Personal storage. The UI can read the first `inventory` values (0–16) |
| 40–47 | Eight shared room integers. Changes require a WASM decision and a current room version |
| 48–55 | User arguments matched to `runtime.inputs`, zero to eight `min` and `max` pairs within i32 |
| 56, 57 | UTC days since Unix epoch and milliseconds since midnight |
| 58, 59 | Milliseconds since last successful move or −1, then today's attempt count before the move |
| 60, 61 | Room number and version or zeros |
| 62, 63 | Argument count and confirmed `referral` event flag |

Use `rooms: 0` for a personal game with event subscriptions. For 1–64 rooms the server assigns players. Treat shared storage as public within the room. Personal events, user and subscription reads are forbidden for shared games. The host refreshes the snapshot. After a concurrent change, repeat the action using the new snapshot. Room state is scoped to the installation generation. Personal saves are scoped by schema and mode. Increase `business.schema` if register meanings change. SDK 3.x saves are separate.

A `scenario.json` fixture can contain up to 12 steps. Supply nondecreasing Unix timestamps in milliseconds via `now`. Include `roomVersion` for every room move. The simulator advances the version after each accepted move. Use `confirmCost` for paid turns. In `runtime-pulse` the first step uses `roll: 2` to select the third lane. The next step hits it with `values: [500]`. Replace the second timestamp 4000 with 31001 to test expiry. Players can automate a visible target. Set budgets and attempt limits independently of game difficulty.

In `runtime-referral` only an event with `move=0`, event number 5 and a confirmed flag in register 63 requests a code. A direct referral needs a qualifying payment after the inviter joins the game. Awarding depends on available budget. Rezeis deduplicates delivery of a business fact. The personal code lasts 30 days. A refund may revoke an unused code. Used codes require review. CLI fixtures simulate events without a live ledger or budget enforcement.

## Seasons and rank prizes

Add `ui.business.runtime.tournament` as in [Orbit Cup](examples/runtime-cup/ui.json). Tournaments require a personal game with `rooms: 0`, `leaderboard: true`, empty `events` and free moves.

- `days` sets a duration of 1–90 days. Optional `startsOn` sets the first season's start at midnight UTC in `YYYY-MM-DD` format. Otherwise periods are counted from 1970-01-01 UTC.
- `scoring: "sum"` adds positive increases in the first counter on accepted moves. `"best"` takes the largest single increase. Decreases are rejected. Scale scores with the cumulative counter ceiling of 1,000,000 in mind.
- `prizes` lists one to ten one-based indices of `promocode.issue` rewards. The example uses `[1,2,3]` for seven, three and one day respectively. WASM cannot request reserved prizes directly through its fourth output.
- During the next season the player claims their previous season prize using host controls. The host checks rank, eligibility, budgets and prior claims. A package upgrade changes the generation and separates standings. Schedule upgrades after prizes have been claimed.

Inspect `trace[].runtime.tournament` in `debug`. `earned` shows each move's gain and `score` shows the player's season score. Four moves earn two points in the fixture without requesting any direct reward. Verify shared rankings and claims on a local database-backed installation. Players can see the target. For valuable rewards, add further challenge validation on the server.

## Panel and cabinet pages

For `runtime-portal` select `type: "declarative"` and `kind: "page"`. The [page manifest](schemas/manifest40-page.schema.json) and [UI schema](schemas/ui40-page.schema.json) use [Studio components](SDK-2.en.md) and a 20 MiB package limit. Supply `ui.studio`. On each dashboard `replaceActions` replaces the actions block with separate `layout.admin.home` or `layout.cabinet.home` approval. `open.host` links target host-approved destinations for that surface. Configure page titles, buttons, transitions and animations in `ui.json`. Page packages cannot run JS or WASM. Installation grants no administrator privileges.
