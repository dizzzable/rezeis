# Plugin SDK 9.0 · JavaScript clients and application data

[Русский](SDK-9.0.md) · [First app](FIRST-PLUGIN.en.md) · [Manifest](schemas/manifest90.schema.json) · [App](schemas/ui90-app.schema.json) · [Game](schemas/ui90.schema.json) · [Platform](schemas/platform90.schema.json)

Use `apiVersion: "9.0"`, `type: "module"` and `kind: "app"` or `"game"`. The Kit sets the catalog and version markers. Both `web.extension-sdk-v90` and `panel.extension-sdk-v90` are required. Forms retain the requirements of [SDK 8.0](SDK-8.0.en.md). Older packages keep their contracts.

## 1. Requests and decisions

In [app-workflow](examples/app-workflow/) the cabinet collects a support message and an image. The guest stores a tip preference. Operators can filter requests, assign an owner, ask for clarification and decide. If a reply is lost, check the request receipt by ID before retrying. Clarification supersedes the earlier submission. A member can withdraw a pending request. The request window is 30 days. Withdrawal cannot recall data already sent to an external service.

Declare forms, set `receipts: true` in `business.platform.fullstack` and request `fullstack.receipts` alongside `fullstack.forms`. With the member's consent, the host can send the form name and final state. The callback receives no message, attachments or submission identifiers.

```js
const unsubscribe = sdk.onRequest(({ form, state }) => {
  if (form === 'support') sdk.text('outcome', state)
})
```

Possible states are `accepted`, `declined` and `withdrawn`. Call `unsubscribe()` to stop listening. See [the localized handler](examples/app-workflow/runtime/main.js). This is a display hint. Never treat it as proof of payment or authority to issue a reward. In the [scenario](examples/app-workflow/scenario.json), a synthetic `receipt` follows `hostForm`. A duplicate decision without a new submission fails.

## 2. Games and prize reservations

[Orbital league](examples/game-league/) uses server-side WASM to check the sector, timing and round state. The participant count and high score from approved moves illustrate shared statistics. The server calculates the final season standings and issues personal codes. No prize is stored in the browser.

Check inventory, the reward budget in days, minimum score and game limits in the panel. Choose automatic or supervised handling for the season. In supervised mode recalculate standings and reserve a place before issuing its reward. Release an unused reservation if necessary. Check the current state and compensation decision for issued codes. Redeemed codes may require manual review. After a timeout reconcile before retrying. Closing a reward season is final. Test only with disposable rewards in an isolated installation.

## 3. Executable client and offline host checks

```sh
node src/cli.mjs create marks app-data
node src/cli.mjs client marks
node src/cli.mjs client marks --check
node src/cli.mjs types marks
node src/cli.mjs types marks --check
node src/cli.mjs doctor marks "@marks/scenario.json"
node src/cli.mjs doctor marks --hosts "@hosts.json"
```

To embed the 9.0 client put the exact marker `/* @rzx-client */` at the start of the first line of `runtime/main.js`. The Kit inserts code from the validated declaration. The author copy in `runtime/client.generated.js` is neither executed by the packer nor read as an additional archive input. Local edits are protected. For SDK 5.0–8.0 generate a standalone client and bundle it before your script within that version's limits. Existing `sdk.api` calls still work. A stale generated file fails `--check`.

Use `client.routes.read('')` with positional arguments, or `client.api('read', [''])` for inconvenient names. The client checks argument counts and types, signed integer ranges, record IDs, cursors, revisions and strings up to 256 characters. `client.watch` supports local reads at intervals of 8000–60000 ms. In games `client.move` checks move numbers and input bounds. Form submission methods are unavailable. Rezeis enforces access, quotas and versions independently.

Export a sanitized host snapshot from the panel. Doctor reads this file locally with no host connection. Provide `panel` and `cabinet` with `version` and `capabilities`, plus optional installation lists `permissions`, `hidden` and `disabled`. Omit addresses, keys and personal information. `hostCheck` lists versions, missing features and rights, hidden placements and disabled methods. Missing capabilities or grants return a nonzero exit code. With no grant list, `permissionsChecked` is false. Hidden placements and disabled methods are reported separately. A snapshot can become stale.

## 4. Synthetic scenarios

Open the scenario recorder in the developer workspace, start recording, navigate or add steps and stop recording. Add synthetic fields, the built-in PNG, a sample submission, network and theme changes, pauses, motion settings or game actions. Use test commands and coordinates. Never record passwords, real documents or real customer activity.

Save one local scenario in the browser or download JSON. A scenario can contain up to 64 steps. To replay, import JSON, select comparison with another build, pick a second `.rzx` from the same project and run it. The server checks uploaded archives without installing them. Review the first divergent step. This format is separate from the CLI `scenario.json`. Playback cannot establish compatibility across real devices and networks.

## 5. Builder

Compose a card, a list, a dialog and actions in the panel. Preview sound and motion in both themes. Export the source ZIP, extract into a separate directory and run `validate`, `types` and `build`. The exported installable package is also available for direct inspection. The operator approves placements and visibility. Sign-in, funds, confirmation, forms and consent remain host controls.

## 6. Event center and signed receipts

Enable stopping retries on unknown outcomes for the selected grant. Older installations retain their previous behavior until opt-in. If an acknowledgement is lost, inspect the event ID, delivery history, expiry and destination group limits. Receivers must persist each UUID idempotently in the same transaction as the effect.

For the [Node receiver](sidecar60/README.en.md), call GET `/v1/receipts/<uuid>` from a trusted server with bearer `SDK60_READER` and without Origin or Cookie. Never put the reader key in the browser. The receiver returns only `id`, `timestamp`, `outcome` and `signature`. Sign the exact string `rezeis/receipt/1.<timestamp>.<id>.<outcome>` with the separate event key `SDK60_HOOK` using HMAC-SHA256, lowercase hex. Time is in Unix seconds. Copy only the JSON into the Event Center receipt reconciliation for the event ID. The receipt must follow the uncertain attempt, be no more than 120 seconds old and never be dated in the future.

A `received` result ends delivery. With `absent` an operator may approve one retry using the same UUID before expiry and within six total attempts. A missing inbox record cannot establish that an external effect never occurred. Account for retention, database replacement and late acknowledgements. These signed receipts are independent of `sdk.onRequest`.

## 7. Data and temporary connections

Two installations can use the same table names from [app-data](examples/app-data/). Methods can access only declared tables within their installation and scope. Members have separate personal records. Guests do not receive SQL access to the core database.

| Operation | Grant | Result |
|---|---|---|
| `page` | `platform.query` | Up to 100 records in ascending ID order. Start with an empty string, then pass the last ID |
| `aggregate` | `platform.query` | One row with `value`. Count is a number, min and max are integers, sum and avg are decimal strings. Empty input yields null except for count |
| `revision` | `platform.cas` | One row containing an opaque personal revision UUID |
| `expect` | `platform.cas` | Checks the expected UUID as the first operation of a write batch |

Use up to four aggregates per method. Use equality on ID or indexed fields in `where`. Specify an integer `column` for `sum`, `min`, `max` and `avg`. Averages round to six decimal places. Read the revision and the first page in the same request. Restart paging if the revision changes.

```js
const snapshot = await client.routes.read('')
const revision = snapshot.rows[0][0].revision
// Invoke the write from a separate explicit user action.
const saved = await client.routes.record(revision, '000001', 5)
const nextRevision = saved.rows[3][0].revision
```

The read returns a revision, three-row page, count, sum and average. The write checks the revision, updates two tables and returns the next revision. With `expect` all mutating API methods must start with this check. Conflicts, relation violations, quota failures and replies over 64 KiB roll back the entire batch. After a lost reply read again before writing. Server event updates also invalidate a revision. Refresh after restore or generation change.

In migration rehearsal, test a sample first. The host copies up to 32 rows per table plus dependencies. Complex chains can require a full rehearsal. Operators see only counts and sizes. Run a full rehearsal and take a backup before updating.

For temporary use of an operator-owned external store declare a validated [HTTPS integration](SDK-7.0.en.md) and `fullstack.connector: {"route":"lookup","ttlMinutes":15}`. Use server or trusted mode and grants `fullstack.connector`, `fullstack.integrations` and `platform.api`. Declare 5–1440 minutes. The operator approves an endpoint, a unique secret and a duration within the declaration. Time starts when settings are approved. After expiry the host denies this route until renewed explicitly. The connector grants neither direct database connectivity nor guest SQL execution. The sample lookup returns a synthetic tip. Operators implement actual storage in their own service.
