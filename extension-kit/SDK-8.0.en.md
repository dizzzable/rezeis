# Plugin SDK 8.0 · Project types and submissions

[Русский](SDK-8.0.md) · [Manifest](schemas/manifest80.schema.json) · [App](schemas/ui80-app.schema.json) · [Game](schemas/ui80.schema.json) · [Platform](schemas/platform80.schema.json) · [Tests](test/package80.test.mjs)

## Build a first app

Choose [support requests](examples/app-support/) for an optional local attachment or [tournament entries](examples/app-tournament/) for confirmed delivery to an organizer. Neither starter requires WASM. Run these commands from the Kit directory with Node 26.

```sh
npm ci --ignore-scripts
npm run check:types
npm test
node src/cli.mjs create help app-support
node src/cli.mjs types help
node src/cli.mjs types help --check
node src/cli.mjs doctor help "@help/scenario.json"
node src/cli.mjs build help
node src/cli.mjs inspect help/dist/org.example.app-support-1.0.0.rzx
node src/cli.mjs dev help
```

For the CLI alone without WAT and TypeScript compilers use `npm ci --omit=dev --omit=optional --ignore-scripts`. Type generation, app builds and simulation remain available. Full installation is required to compile WAT and run the test suite.

The examples are unsigned. Use compatible test hosts and synthetic data with no external endpoints. Review package provenance and requested permissions before activation. Developer workspace sends selected builds to your panel for inspection.

## 1. Per-project types

`types <directory>` generates `runtime/sdkNN.d.ts` from the validated contract of SDK 5.0–8.0 projects. For 8.0 this is `runtime/sdk80.d.ts`. It changes no archive, version, permissions or production data. New 8.0 starters receive declarations at creation. Run the command explicitly for existing projects. Move any manually edited declarations aside first. The generator refuses to overwrite unrecognized files and custom edits.

Open one app per TypeScript project. Apps have independent global `sdk` declarations. Include the declaration in your project with ES2021 and WebWorker libraries. For JavaScript enable type checking in your editor.

```ts
const data = await sdk.api('load')
const expanded: boolean | null | undefined = data.rows[0][0]?.expanded
await sdk.api('save', [!expanded])
const stop = sdk.watch('load', [], snapshot => {
  if (snapshot) sdk.visible('details', snapshot.rows[0][0]?.expanded === true)
})
```

Use the snippet inside a user action handler for `app-support`. Call `stop()` when leaving the screen. A write requires a fresh user gesture. Mutations and integrations cannot be watched. In [app-service](examples/app-service/), `lookup` accepts a single string and returns only `status` and `message`. In [app-tournament](examples/app-tournament/), `register` is reserved for a host form and cannot be called via `sdk.api`.

The types reflect operation order, argument positions, column types and potentially empty results. Deletes return only the ID. The server still enforces numeric ranges, string lengths, consent and current grants. Type assertions confer no access.

If a route variable may refer to a read or a write, narrow its name before supplying arguments. For multiple possible names TypeScript accepts only arguments valid for every one. In `dom` mode the types reflect `sdk.canvas === null` and `sdk.surface === "none"`.

An `arg` index can be reused across operations only for compatible field types. A text identifier and a boolean column cannot share one value. A `move` supplies integers only. SDK 8.0 rejects impossible bindings during package validation. On older packages fix conflicting routes before generating declarations. When adapting game source into an ordinary app move the old `sdk70-game.d.ts` file out of runtime.

Regenerate after changes to the manifest or API. In your own CI use `node src/cli.mjs types help --check`. A missing or stale file produces a nonzero exit code without rewriting it. Run `npm run check:types` for the supplied Kit examples. For compatibility checks with both host repositories, use Node 26, matching sources with SDK 8 forms, and installed dependencies for Kit, Rezeis, Reiwa and its SPA. Run `node rezeis/e2e/sdk80-contracts.mjs` from their common parent directory. This exercises the actual parsers with synthetic inputs without HTTP or a database. Use `--panel-only` for Rezeis alone.

## 2. Rehearse an upgrade and rollback

Compare project folders or archives of the same app with `node src/cli.mjs compare old.rzx new.rzx`. Disable the extension and choose Test on a copy in Rezeis before an update or rollback. Review permissions, tables, columns, indexes, quotas, placements and previous domains. The trial checks the storage schema without running extension code. Back up first. Installation, permissions and external destinations require separate approval. Review links and consent after a generation change.

## 3. Developer workspace scenarios

Record up to 64 steps. Change the member, subscription state, login, consent, API availability and bot link. Simulate an external timeout or lost write acknowledgement. Save the scenario locally, export JSON or replay it on a second build of the same app. Use synthetic situations only. The workspace file format differs from the CLI `scenario.json`. Live preview grants no access to a production account.

## 4. Host forms

The host renders and processes submissions. The app can show guidance but never receives submitted fields, attachments or authority to submit a form. Operators can review recipients, fields and required flags. Members review their data and any external domain before confirming.

- Use `apiVersion: "8.0"`, `type: "module"`, `kind: "app"`, `component: "app"`, the `fullstack.forms` grant and `server` or `trusted` trust. Forms require `web.extension-forms-v80` and `panel.extension-forms-v80`. SDK 8 games retain the [game contract](SDK-7.0.en.md) without host forms.
- Declare 1–4 forms in `business.platform.fullstack.forms`. Each unique `id` starts with a lowercase ASCII letter and contains up to 32 ASCII letters and digits. Provide nonblank `ru` and `en` texts up to 80 characters for `title` and each field `label`.
- Include 1–8 fields per form with unique `name` values. Start with a lowercase ASCII letter. Use lowercase ASCII letters, digits and underscores, up to 31 characters. Reserved system and sensitive names such as password, login, email and token are prohibited. Never ask for secrets in free-text fields. Set `required` for each field.
- Only `select` uses `options` with 2–12 distinct nonblank strings of up to 64 characters. Text accepts up to 256 characters without control codes. An `integer` accepts decimal integers from −999999999 through 999999999 without leading zeros. A required `checkbox` must be checked. Supply string values to the simulator, including an empty string for a blank optional field.
- `image` is local only. The server accepts static 8-bit RGB/RGBA PNG up to 512×256, without metadata or animation, up to 40960 Base64 characters without a prefix. All values together must fit within 48000 bytes.
- Omit `route` for panel-only submissions. An external form references a `fullstack.integrations` route with exactly matching field names in the same order. For the tournament this is `nickname`, `division`, `players`, `accepted`. Implement the [signed protocol](SDK-7.0.en.md) on your service and return a string `status`. Operators set the endpoint and a separate secret. The form remains unavailable without its configured endpoint. The bundled `sidecar60` implements `lookup` tips. Supply your own handler for `register`.
- Members may withdraw pending items under Requests and status. Operators accept or decline submissions in the panel. Delivery and the operator's decision are independent. If the reply is lost, check with the receiver before retrying. Withdrawal in the panel cannot delete data already sent elsewhere.

Use the `hostForm` step in the [support](examples/app-support/scenario.json) or [tournament](examples/app-tournament/scenario.json) CLI fixture. These synthetic checks do not submit a request or expose field values in traces. Review `untestedForms` in the `doctor` report.

## 5. Delivery and diagnostics

Open Events and schedules for 24-hour delivery metrics, age of the oldest queued item and totals by event. A domain limit defers delivery until capacity is available. Review consent history and recovery results. Missing consent prevents retroactive delivery. The local probe checks acceptance, replay, invalid signatures and conflicts without external delivery. Receivers must still handle duplicates and reversals arriving before confirmations.

## 6. Catalog

Search matches app titles. Favorites belong to the current account. A stale link never authorizes a new generation. Use `node src/cli.mjs link UUID GENERATION /help/ios` with the actual installation UUID and generation. See the [7.0 guide](SDK-7.0.en.md) for on-demand loading and limits on Workers and SSE.

## 7. Resumable backups

Disable the app and choose an encrypted `.rzx70` backup of up to 300 MiB. The panel stages encrypted chunks of 512 KiB in shared storage. After interruption reselect the same file with the same admin access, installation and generation. Expiry or a new transfer may require restarting. At 100% only the upload has finished. Applying the data requires separate confirmation. After validating the schema and contents, the panel replaces that installation's data and changes its generation. Retain the original host key. The independent service database and rewards ledger are outside this archive.
