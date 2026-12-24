# Plugin SDK 2.0 · Rezeis and Reiwa

Local preview. Apply migrations through `20261224190000_extension_studio` including `20261224180000_extension_progress`, update the panel first, then Reiwa. The preview switch `REZEIS_EXTENSIONS_PREVIEW` defaults to off. Managing extensions requires DEV and `settings:edit`. All live Reiwa API peers must declare `web.extension-placements` and `web.extension-studio-v2` for cabinet plugins. Tabs also require `web.extension-tabs`. The released .89/.71 pair lacks these features.

| Goal | Starter |
| --- | --- |
| Build private pages | [studio-club](examples/studio-club/ui.json) gives each admin a shift counter and each subscriber a star game with a personal account dialog. Stars have no monetary value. |
| Replace shortcuts | [studio-home](examples/studio-home/ui.json) replaces dashboard quick actions in Rezeis. In Reiwa it adds shortcuts around the native subscription controls. Only one layout can own each home. Disable home-layout first. |
| Embed a form | [studio-calculator](examples/studio-calculator/ui.json) adds an estimate after both plan lists. Checkout prices remain authoritative. |
| Style login and registration | [studio-entry](examples/studio-entry/ui.json) customizes provider order, gradient, font, rounding and transition timing. Disable other login plugins first. Credential fields and provider URLs stay under host control. |

In Extensions choose the interactive SDK 2.0 template. Fill out the identity and bilingual copy. Choose one or both products. Switch between Rezeis and Reiwa to edit each screen independently. The editor takes one app object such as the contents of studio.cabinet. Change colors, font, background, motion and persistence. The preview uses synthetic facts. Download or review the package. Check source, digest, text and permissions before enabling. Publisher strings alone do not authenticate the publisher. Use the CLI for entry styling, dashboard overrides or inline placements.

Run in extension-kit using Node 26

```sh
npm ci --ignore-scripts
node src/cli.mjs slots
node src/cli.mjs create my-club studio-club
node src/cli.mjs validate my-club
node src/cli.mjs preview my-club
node src/cli.mjs simulate my-club '{"side":"admin","events":[{"sequence":0,"page":0,"item":1}]}'
node src/cli.mjs build my-club
```


Expect `{"sequence":1,"values":[1]}`. The resulting file is under my-club/dist. Change the package ID, publisher and copy before distributing your own project. Use test IDs in the cabinet tab audience before enabling. Ordinary placements and entry copy are shared with the entire respective audience.

## Contract

- Two UTF-8 files of up to 8192 bytes each, packed by the CLI within 18 KiB. Use manifestVersion 1, apiVersion "2.0" and type "declarative". In ui.json use component "notice", slots, defaults and [studio](schemas/studio.schema.json) with admin and/or cabinet matching the selected surfaces. Each side serves its own slots. Use up to five slots and exactly the required permissions (up to twelve). Public entry uses auth and [skin](schemas/skin.schema.json) instead of studio. Version 1-preview.1 keeps its own contract.
- Tabs need tab.icon and tab.order. Keep them separate from inline placements. Sections support placement.position (before or after) and order. The cabinet.profile slot retains its original notice and module format.
- Define 1–8 pages with title and 1–16 items each. Indices start at zero. Only secondary pages may be modal. Choose one or two columns, and wide to span a row. Narrow containers collapse to one column. All labels, titles and choices need ru and en. Components include text, metric, progress, range, select, button and link. Use a built-in icon. Link destinations include subscriptions, plans, support and transactions. Devices are available in Reiwa, users and analytics in Rezeis. Links require a click.
- Use theme per screen or item with accent and gradient colors in #RRGGBB, angle, spacing, radius, system font and surface. Foreground and base colors come from the host. Motion triggers are enter, visible, tap and change. Duration is 80–900 ms. Choose easing and up to five frames with x and y in pixels, scale and opacity in percent and rotate in degrees. The host restores the resting frame and respects reduced motion. Public skin limits form transitions to 80–500 ms.
- The initial array defines up to 16 integers bounded to ±1,000,000. A source is an index or approved host fact. A when clause compares source with value via eq, ne, lt or gte. Buttons may specify a page and/or run up to eight sequential steps. Each step uses target index, op and value (integer or {"from":0}). Commands are set, add, subtract, multiply, divide, random and roll. For a positive bound, random assigns a random integer from zero up to the exclusive bound, roll adds it. Values truncate and clamp after each step. Division by zero cancels the command. Do not use game state for awards or real transactions.
- Persist is limited to tabs. Send the revision, sequence, page, item and a value for range or select. The server checks audience, permissions and sequence, then computes the change. State belongs to an installation, package version and account. Without persistence state lasts until unmount.
- Declare ui.<slot> and run.studio for interactive views. Storage needs store.self.state or store.admin.state, links require open.host, replaceActions needs layout.admin.home or layout.cabinet.home. Private cabinet tabs can read points (display.self.points), subscriptions (read.self.subscriptions) and deviceLimit (read.self.deviceLimit). The last sums numeric limits on active subscriptions, not actual connected devices. Packages cannot supply scripts, CSS, arbitrary URLs or network calls and have no access to credentials or payment processing.
- Disable before updating. Keep ID and publisher, increment version. Different content for the same version is rejected. New versions start fresh. Rollback restores the prior version's state. Updating the host preserves the installed plugin and its data. Disabling stops writes. Reopen or wait for the next refresh (usually 30 seconds in a visible view). Entry reloads on open. Logical removal retains state. Disable SDK 2 plugins before downgrading the host. When accounts merge, only the surviving account’s own state and answers remain. The deleted account’s private data is removed with it.
