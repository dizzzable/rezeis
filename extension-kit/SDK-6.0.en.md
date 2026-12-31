# Plugin SDK 6.0 FullStack

[Русский](SDK-6.0.md) · [Manifest](schemas/manifest60.schema.json) · [UI](schemas/ui60.schema.json) · [Storage](schemas/platform60.schema.json) · [Types](src/sdk60.d.ts) · [Tests](test/package60.test.mjs)

## Get started

Run these commands from Extension Kit with Node 26. [My guide](examples/fullstack-guide/) stores the selected device category in a private row. It needs no device, payment or network permissions.

```sh
npm ci
npm test
node src/cli.mjs templates
node src/cli.mjs create demo fullstack-guide
node src/cli.mjs validate demo
node src/cli.mjs doctor demo "@demo/scenario.json"
node src/cli.mjs preview demo
node src/cli.mjs simulate demo "@demo/scenario.json"
node src/cli.mjs debug demo "@demo/scenario.json"
node src/cli.mjs build demo
node src/cli.mjs inspect demo/dist/org.example.fullstack-guide-1.0.0.rzx
node src/cli.mjs dev demo
```

Run `templates` to list starters, API versions, permissions and available scenarios. Both `inspect` and `validate` parse the Worker body in prebuilt archives. A syntax check runs no client JavaScript and cannot establish browser compatibility.

For automated checks on runtime apps from SDK 4.0 through 6.0 use `doctor` on a directory or a `.rzx` file. Review required cabinet capabilities, used and remaining archive, JSON, JS, HTML and CSS bytes, placements and replacements, storage quotas, read and write routes, webhook aliases, discounts and rewards. Check `allPlans` on offers and `approval.shared` for shared data.

Optionally pass `@path` to a regular JSON file up to 64 KiB. Without this argument `simulation` is `null`. An invalid package or supplied scenario produces a nonzero exit code. On success `untestedRoutes` lists untouched routes and `unmatchedOffers` lists rules never selected. Empty lists do not establish host compatibility. The report omits application source and row values. For detailed traces use `debug` with synthetic data and check `debug.completed`. A successful `debug` command can return the partial trace of a failed scenario.

The `dev` command prints one JSON object per event. Its `file` points to a new `dist/dev-…/preview.rzx`. Each valid change atomically replaces that file. An `invalid` event retains the last valid archive. Deleting the preview file triggers a rebuild of a valid project. Within runtime only the three built files are watched. Run your bundler's own watcher separately. Use Ctrl+C to stop. The CLI opens no network listener, installs nothing and never executes guest JavaScript.

Open Developer workspace → Watch changes in Rezeis and select `preview.rzx`. Each update goes to your panel server for inspection while the workspace is open. Use your own test server only. Browsers without File System Access API can use Choose build again. Preview uses synthetic data. Installation requires separate confirmation.

## Package contract

Set `apiVersion: "6.0"`, `type: "module"`, `kind: "game"`. Apps without rewards still need the host ABI and one or more WASM modules. Keep `ui.business.runtime` and `ui.business.platform` from [SDK 5.0](SDK-5.0.en.md). Add `"fullstack":{"trust":"standard"}` under `platform` and request `fullstack.ui`. Match permissions exactly. Never package an operator server URL, executable container, passwords or tokens.

| Profile | Available requests |
|---|---|
| `standard` | App UI, storage, API and earlier SDK 5.0 permissions |
| `extended` | Adds price rules via `hooks` and `fullstack.hooks` |
| `server` | Adds a service declaration via `service` and `fullstack.service` |
| `trusted` | Adds user-selected section replacement with `fullstack.replace` |

The profile grants no access by itself. The host checks approval, permissions, quotas and installation generation. Even `trusted` has no access to host secrets, the host DOM or raw SQL on the main database. Earlier packages retain their original bounds. Use compatible hosts with `web.extension-fullstack-v60`.

## UI and placement

Declare `ui.slots: ["cabinet.profile"]` and set `runtime.placements` to a subset of `profile`, `home`, `subscriptions`, `bonuses`, `admin`, `plans`, `support`, `referrals`, `transactions`, `notifications`, `faq`, `promo`, `events`. Each placement except `profile` requires `runtime.<placement>`. Showing an app on a page never grants access to the page data. The panel runs isolated synthetic previews. Full screen is a user choice.

- Bundle one self-contained script of up to 1 MiB in `runtime/main.js`. Use Worker-compatible libraries without network imports. Some libraries require adaptation.
- Put up to 16 KiB each in `runtime/view.html` and `runtime/style.css`. The [allowlist](src/markup.ts) accepts up to 384 markup elements, 16 levels and 192 CSS rules, including semantic tags, lists, grids, flex layouts, opacity and limited transitions. Use `sdk.document` in `dom` and `hybrid` modes. Login forms and network calls are unavailable.
- Use operator colours `var(--accent)`, `var(--surface)`, `var(--muted)`, `var(--text)`, `var(--accent-text)`. Honour `state.reducedMotion` in your animation loop.
- Local navigation supports `sdk.router.push('/ios')`, `replace`, `back`, `path`, `subscribe`, 64 history entries and 32 subscribers. Paths start with a slash and contain 1–96 ASCII letters, digits, hyphens, slashes or underscores. Double slashes are invalid.
- Attach local media to a unique `div` using `sdk.media(id, kind, content, caption)`. Use `path` for SVG path data up to 2048 characters on a 24×24 viewBox. For PNG, JPEG, WebP, WOFF2, MP4/WebM video and MPEG/OGG audio use the MIME type and raw Base64. Up to 12 items share a budget of 524288 characters. Audio and video require `runtime.audio`, `game.audio` and user opt-in. Codec support depends on the browser.
- Allow up to 2 MiB of JSON and 50 MiB per archive. Size and execution limits apply.

### Position launch buttons in Rezeis

Disable the SDK 6.0 app and open Data and API → Cabinet placement. For a connected external service, run `stop` first. Settings apply only to supported sections declared in `runtime.placements`, listed below. No `.rzx` rebuild is required.

- Choose Above content (`before`), Below content (`after`) or Hidden (`hidden`) per section. The order ranges from 0 to 99. Lower numbers come first in each group. The initial position is below content at order 90.
- For `trusted` apps with `fullstack.replace`, select Offer section replacement separately for each eligible visible button. Members still choose whether to switch. New approvals start with these checkboxes cleared. Review retained positions and replacement choices when upgrading an existing approval.
- Hiding removes the button and replacement offer in that section. It preserves declared placements and leaves APIs and handlers enabled while the app runs. Disable the relevant routes or the app itself to revoke access. Keep at least one member launch button.
- `profile`, `bonuses` and `admin` keep their usual positions. The admin button does not count as a member entry point.

Save access and enable the app. For the guide, try showing its button above Home at order 10, hiding it on Plans and showing it below Support at order 90.

### Opt-in section replacement

In a separate test copy of `fullstack-guide`, set `business.platform.fullstack` in `ui.json` to `{"trust":"trusted","replace":true}`. Add `fullstack.replace` to `manifest.json` permissions and increment the package version. Run `validate` and `build`. At least one of the following placements is required — `home`, `subscriptions`, `plans`, `support`, `referrals`, `transactions`, `notifications`, `faq`, `promo`, `events`. After operator approval, the user opens the app and chooses to show it in place of the section. The user can restore the standard view. Login, payment confirmations and admin controls stay with the host. For a regular widget omit the field and permission and choose the lowest suitable profile.

## Framework components

Add `<div id="root"></div>` to `view.html`. For ReactDOM use `createRoot(document.getElementById('root'))`. For Vue 3 use `createApp` with `render` and `h`. For Svelte 5 precompile with `{name:'Sample', fragments:'tree'}` and use `mount(Sample,{target:document.getElementById('root')})`. Buttons in static `view.html` require unique IDs. Dynamic buttons with `onclick` or `addEventListener('click', fn)` may omit IDs. Use an ID for `sdk.on('click', fn)`. Dynamic buttons can contain text and safe inline elements such as `span`, `strong` and `em`. Framework comments remain in the virtual tree. Use a project bundler such as esbuild with `bundle:true`, `format:'iife'`, `conditions:['browser']`, `minify:true` and production defines. Copy the output to `runtime/main.js`. Dynamic HTML and external loaders are unavailable. Test specific Three.js and GSAP imports and rendering paths in the sandbox.

## Storage and services

Isolated storage supports up to 64 tables with 64 fields each, 1,000,000 rows, 256 MiB and 96 routes. Tables, columns and routes must fit the operator-approved quotas. Operators can lower `maxRows` and `maxBytes`. Shared access rules, 32 operations per trigger, 8 arguments and 64 KiB responses still apply.

`node src/cli.mjs sql60 "SELECT * FROM guide LIMIT 5"` checks a statement in the authoring SQL subset. The host executes only typed operations. Increment `storage.version` for new tables, indexes, columns or changed quotas in the package. Keep existing columns, types, indexes and references. Rollback restores a previous logical projection.

For an operator-managed service, set `"service":{"id":"offers","version":"1.0.0"}` under `fullstack`. The operator must provision the [separate server](sidecar60/), images, approvals and PostgreSQL. SQL, migrations, queues and WebSocket run separately from the main DB. Configure HTTPS and credentials separately in Rezeis. The `control` channel uses `/v1/control`, the `offers` webhook uses `/v1/hooks/rezeis`. Use independent secrets. Leave both destinations empty for local testing.

## Discounts and events

[The second example](examples/fullstack-offers/) uses personal offers on a synthetic `demo-plan`. Approved offers affect real prices on matching plans. Use an isolated test installation.

```sh
node src/cli.mjs create offers fullstack-offers
node src/cli.mjs debug offers "@offers/scenario.json"
```

Declare 1–16 distinct rules in `fullstack.hooks`. Set `on` to `purchase` or `renewal`. Supported currencies are RUB and USD. `minAmount` and `maxAmount` are inclusive minor-unit bounds. `planIds` restricts the rule to 1–32 plans. Omitting it matches all plans. `discountBps` accepts 1–5000 basis points.

Try `{"quote":"renewal","amountMinor":100100,"planId":"demo-plan","currency":"RUB","approved":["renew","annual"]}`. The best approved matching rule wins. The host rounds the discount down to a whole ruble for RUB or a whole cent for USD. A zero discount never matches. A 50% rule saves 50 RUB for both 101 RUB and 100 RUB purchases. Purchases of 1 RUB and 0.01 USD receive no discount. In this example the discount rounds down to 12,500 minor units, leaving 87,600 payable. A purchase priced in fractional rubles receives no discount. No discount applies with `approved: []`, autopay (`autopay:true`) or an existing discount (`discounted:true`). The simulator only considers one package and the supplied scenario. The server also checks installation state and membership. CLI simulations never charge anyone.

`beforePurchase` and `beforeRenewal` still observe pending invoices as in SDK 5.0. Use `renewal` for a confirmed renewal. Test duplicate delivery with an identical event ID.

## Update and revoke

1. Run `node src/cli.mjs compare old.rzx new.rzx` or select project directories. Check the publisher separately. Review permission, placement, code, schema, service and rule changes. Comparison has no knowledge of live row counts or installation history.
2. Increment the package version. Stop a connected service before disabling the package. Disable the current version and save a backup. The installation data export is authenticated and unencrypted. Store it separately. Back up the independent service separately.
3. Approve installation, grants and economy, then configure Data and API, quotas, trust level and specific discounts. A generation change requires fresh approval. Verify revocation, rollback and retained data on a test pair.
