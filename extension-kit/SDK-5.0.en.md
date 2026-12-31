# Plugin SDK 5.0 · Applications with storage

[Русский](SDK-5.0.md) · [Manifest](schemas/manifest50.schema.json) · [Compiled UI schema](schemas/ui50.schema.json) · [Platform](schemas/platform50.schema.json) · [JS types](src/sdk50.d.ts) · [Tests](test/package50.test.mjs)

## Start with a template

[Setup checklist](examples/platform-tasks/) is a personal to-do list. Add a task, mark it complete or remove it. Only the current participant can access their rows. No device management, payments or external network access are required.

[Orbit journal](examples/platform-diary/) combines Canvas, dynamic buttons and shared scores. Checking in takes one move. The server counts at most one new day per UTC day. A separate setting controls the bookmark. The `login` hook records a visit. The optional `progress` webhook illustrates outbound delivery. Leave the destination list empty during isolated testing.

Install dependencies with `npm ci` under Node 26 in the Extension Kit directory. The following commands run offline.

```sh
node src/cli.mjs create tasks platform-tasks
node src/cli.mjs validate tasks
node src/cli.mjs preview tasks
node src/cli.mjs simulate tasks "@tasks/scenario.json"
node src/cli.mjs build tasks
node src/cli.mjs inspect tasks/dist/org.example.platform-tasks-1.0.0.rzx
node src/cli.mjs create diary platform-diary
node src/cli.mjs debug diary "@diary/scenario.json"
node src/cli.mjs build diary
```

In `tasks` adding, completing and deleting the task should leave zero rows. In `diary` two check-ins on one day earn a score of 1. `debug.trace` includes calls and results for each step. A `sent: false` field confirms no delivery. On failure check `debug.completed` and `debug.failure`. The `simulate` command exits with an error on an invalid scenario.

## Package layout

Use `apiVersion: "5.0"`, `kind: "game"` and `type: "module"`. Both `runtime` and `platform` are required under `ui.business`. The [SDK 4.0 grants, packaging, WASM and limits](SDK-4.0.en.md) still apply. Put application tables and route declarations in `platform`. Game scripts run only in the isolated Worker. SDK 4.0 rejects the `platform` field. Existing packages keep their versions and permissions.

| Permission | Required for |
|---|---|
| `platform.storage` | Application tables, always required |
| `platform.api` | Any route triggered by `api` |
| `platform.ui` | Virtual DOM in `dom` and `hybrid` modes |
| `platform.shared` | Installation-wide shared data |
| `platform.webhook` | Any outbound event alias |
| `platform.checkout` | Pending invoice signals `beforePurchase` and `beforeRenewal` |

Request these in addition to game permissions. Include only the ones you actually use. The `inspect` command reports permissions and the archive digest. Both templates are unsigned.

## Data and routes

Set `platform.storage.version` to 1–1,000,000, `maxRows` to 1–10,000 and `maxBytes` to 1024–8 MiB. Declare 1–16 tables with 1–16 columns each. Values may be `int` (i32), `bool` or `text` up to 1024 characters. Columns allow `null`. A text column may name a target table using `references`. References always stay within a single scope. `indexes` may name up to four fields for filtering and sorting.

Table and column names contain up to 31 characters. Start with a lowercase ASCII letter, then use lowercase ASCII letters, digits or underscores. The host supplies the row `id` and ownership context. Row IDs use 1–96 ASCII letters, digits, hyphens or underscores. `principal`, `prototype` and `constructor` are reserved.

Declare 1–24 routes in `platform.routes`. A name starts with a lowercase ASCII letter and may also contain digits, hyphens and underscores, up to 32 characters. Each route accepts 1–32 operations. Routes responding to the same automatic event have a combined limit of 32 operations. The checklist example contains the following route.

```json
{
  "name": "save",
  "trigger": "api",
  "scope": "personal",
  "operations": [
    {
      "sql": "UPSERT INTO tasks (id,done,day) VALUES ($1,$2,$3)",
      "params": [{"arg": 0}, {"arg": 1}, {"fact": "day"}]
    },
    { "sql": "SELECT * FROM tasks ORDER BY id LIMIT 20" }
  ]
}
```

At build time the Kit converts SQL to typed operations. No executable SQL text enters the package. Check one statement in PowerShell with `node src/cli.mjs sql 'SELECT * FROM tasks WHERE done = $1' '[{"arg":0}]'`. SQL parameters start at 1 and API arguments at 0. Use at most 4096 characters and 32 parameters per statement. Only numeric `LIMIT` accepts literals. Comments, arbitrary expressions, multiple statements and direct access to host tables are forbidden.

| Authoring form | Structured operation |
|---|---|
| `SELECT * FROM tasks WHERE id = $1` | `get` |
| `SELECT * FROM tasks WHERE done = $1 ORDER BY id DESC LIMIT 10` | `list`, default 20, maximum 100 |
| `UPSERT INTO tasks (id,done) VALUES ($1,$2)` | `put` preserves unspecified fields on an existing row |
| `UPDATE tasks SET done = $2 WHERE id = $1` | `patch` changes existing rows only |
| `DELETE FROM tasks WHERE id = $1` | `delete` returns the ID of the deleted row |

Use `id` or an indexed column for `where` and `orderBy`. You can also author [structured operations](src/platform-spec50.ts) directly. `{"arg":0}` selects the first of up to eight arguments. API routes accept strings up to 256 characters, i32 integers and booleans. A `move` hook receives numeric move inputs. Business events take no arguments. `{"fact":"day"}` substitutes the server UTC day number. Other available facts include `principal`, `score`, `sequence` and `move`. `ageDays` and `points` require `readUser`. `planId` and `daysLeft` require `readSubscription`.

For `scope: "personal"` the host determines the current participant. With `scope: "shared"` treat data as visible to every participating user of this installation. Shared API routes are read-only. Server hooks and accepted moves can write shared rows only with the current participant's `{"fact":"principal"}` key, without client arguments in the stored values. Packages with shared routes cannot request `readUser` or `readSubscription`. Keep personal information out of shared tables.

## Interface and live updates

Choose `canvas`, `dom` or `hybrid` for `platform.ui`. The latter two expose a virtual tree through `sdk.document`. Use `createElement`, `getElementById`, `querySelector` with a single tag, class or ID, `appendChild`, `replaceChildren`, `textContent`, `hidden` and `disabled`. Give each button a unique ID and an `onclick` handler. Apply classes defined in `runtime/style.css`. The host document, sign-in forms and arbitrary HTML remain inaccessible. This example calls the `list` and `save` routes from the checklist template.

```js
const root = sdk.document.body
const toggle = sdk.document.createElement('button')
toggle.id = 'install'
toggle.className = 'action'
let checked = false
let pending = false
function update(rows) {
  checked = rows.some(row => row.id === 'install' && row.done)
  toggle.textContent = checked ? '✓' : '○'
}
toggle.onclick = async () => {
  if (pending) return
  pending = true
  toggle.disabled = true
  try {
    const reply = await sdk.api('save', ['install', !checked])
    update(reply.rows[1])
  } catch {
    toggle.textContent = '!'
  } finally {
    pending = false
    toggle.disabled = false
  }
}
root.appendChild(toggle)
const stop = sdk.watch('list', [], data => {
  if (data && !pending) update(data.rows[0])
})
```

The response has one array of rows per operation in `rows`. Replies are limited to 64 KiB. On failure `sdk.api` rejects its promise. Do not retry writes blindly. Each user gesture allows one write or move. `sdk.watch` accepts read-only routes, reports failures with `null` and returns an unsubscribe function. Call `stop()` on leaving your custom page. Use up to three watches with a period of 8–60 seconds, default 15. The cabinet receives snapshots via SSE or periodic reads. Each read counts against the quota.

## Events and delivery

Use `trigger: "move"` to handle an accepted move. For a business event such as `login` or `renewal`, subscribe using `business.events`. The host runs operations inside its transaction and still checks reward requests separately.

The personal-only `beforePurchase` and `beforeRenewal` triggers observe pending invoices. Keep them out of `events`. No invoice ID or amount is supplied. These signals do not run WASM, modify a quote or prove payment. Use a `{"checkout":"beforeRenewal"}` fixture step with a matching route for an offline test.

The optional `webhook` on an automatic route contains an alias only. An operator configures a public HTTPS destination and secret in the panel. No delivery occurs without configuration. The JSON body contains `id`, `event`, `route` and `at`. The receiver checks the `X-Rezeis-Timestamp` and verifies `X-Rezeis-Signature` as `v1=` followed by the hex HMAC-SHA256 of the timestamp, a dot and the raw body. Deduplicate using `Idempotency-Key`. Packages receive no endpoint URL, secret or response body.

## Testing and upgrades

Use up to 32 steps in `scenario.json`. Combine `{"route":"list","readonly":true}`, `{"route":"save","args":["install",true]}` and game moves. Each run starts with an empty fixture store. No JS execution, outbound delivery or live account access occurs. Estimated record size is approximate. Test real quotas, migration and revocation separately on an isolated PostgreSQL installation.

Use a host pair supporting `web.extension-platform-v50`. Approve the game policy first, then routes and quotas before enabling. Preview uses synthetic responses. Leave outbound destinations empty in local tests. Disable the extension before changing settings, exporting or restoring. Keep a protected copy of the data before upgrading. An export is bound to the installation and server key and may contain private data.

Increase `storage.version` for schema changes. Add tables, nullable columns and indexes. Type changes and column removal are unsupported. Each installation can retain up to 256 schema versions. A rollback uses a previously approved schema and preserves additional fields. Review permissions before re-enabling. Verify a backup before erasing data.
