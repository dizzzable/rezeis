# Plugin SDK 3.3 · Multi-file packages

[Русский](SDK-3.3.md) · [Manifest](schemas/manifest33.schema.json) · [UI](schemas/ui.schema.json)

## Build a package

Run the following in `extension-kit` with Node 26. Use `npm ci` first in a fresh checkout.

```sh
node src/cli.mjs create my-guide studio-gallery
node src/cli.mjs validate my-guide
node src/cli.mjs build my-guide
node src/cli.mjs inspect my-guide/dist/org.example.studio-gallery-1.0.0.rzx
node src/cli.mjs preview my-guide
node src/cli.mjs simulate examples/compute-example 5
node src/cli.mjs create my-game trail-game
node src/cli.mjs build my-game
node src/cli.mjs create my-theme entry-theme
node src/cli.mjs build my-theme
```

[Entry theme](examples/entry-theme/ui.json) uses a local decorative banner. The sole grant styles the native sign-in and registration screens.

[Before sunset](examples/trail-game/ui.json) is a three-turn game for both surfaces. The `trail-game` template shares components and local artwork. It demonstrates navigation, `add`, `roll` and `reset`. Scores last for the current page and never issue rewards.

The [field guide](examples/studio-gallery/ui.json) adds a cabinet tab. Two pages share a single component and image. `inspect` reports SHA-256, requested permissions, files and sizes. `preview` returns JSON for both languages. The host displays the tab after installation, approval of its grants and activation.

The [calculator](examples/compute-example/logic.wat) returns 35 days for five weeks. The CLI compiles `logic.wat` (up to 32 KiB) into `ui.compute.wasm`. Define `component: "compute"` and `compute` directly in `ui.json` and omit `wasm` from the source. The isolated compute-v1 ABI still permits up to 4096 bytes with no imports, memory or access to host data.

## Pick the package kind

Use `manifestVersion: 1`, `apiVersion: "3.3"`, the existing `type`, the new `kind` and the exact permissions required by the expanded UI. Limits include ZIP headers and the directory.

| kind | Maximum | Content |
|---|---:|---|
| `fix` | 256 KiB | `hotfix` targeting one panel version |
| `theme` | 10 MiB | `declarative` with `auth` or Studio. Sign-in customizations always use this kind |
| `page` | 20 MiB | `declarative` without `auth` or `skin` |
| `game` | 50 MiB | `module` with `flow`, or `declarative` with `tab.questions` or interactive Studio |
| `module` | 50 MiB | `module` with `compute` or `flow`, or `declarative` with interactive Studio |

An interactive Studio app must have a `range`, `select` or `button` with a nonempty `run` reachable from the first page on at least one surface. Navigation and reset alone are insufficient. The 50 MiB budget accommodates interface assets. Formula sizes and runtime permissions stay the same.

## Split the UI across files

Reference a [page](examples/studio-gallery/pages/home.json) with `{"$ref":"pages/home.json"}` in `studio.cabinet.pages`. A page item can similarly hold `{"$ref":"components/hero.json"}`. A reference replaces the entire value. It has no sibling fields. Paths start at the package root and can only reference JSON in `pages/` or `components/`. Reuse components as needed. Cycles, missing references and unused files fail validation.

Each surface can have up to 16 pages of 32 items. A `reset` control restores `initial`. The order in `pages` determines page indices after expansion.

| Location | Value |
|---|---|
| Image | `{"type":"image","label":{"ru":"Горы","en":"Mountains"},"asset":"assets/art/hills.png","fit":"cover"}`. Also supports `contain` |
| Item icon | Use `iconAsset` instead of `icon`. Images cannot have icons |
| Studio app theme | `theme.backgroundAsset` and `theme.fontAsset` |
| Sign-in | `skin.bannerAsset`. The host retains input and authentication controls |

## Limits

- Use UTF-8 and unique JSON keys. Maximum 256 files, 8 KiB manifest and 1 MiB total JSON. Expanded `ui.json` is limited to 512 KiB, depth 32, 2048 expansions and 65,536 nodes. Schema and permission checks apply after expansion.
- Use up to three subdirectories under `assets/`, `pages/` and `components/`. Paths are limited to 180 characters. Segments and basenames must match `[A-Za-z0-9][A-Za-z0-9_-]{0,47}`. Use `/` and lowercase extensions. Windows device names, filesystem links, external addresses and duplicate paths including case aliases are prohibited.
- Images are limited to 8 MiB each, 4096 × 4096 and 33,554,432 pixels combined. Use static 8-bit RGB/RGBA PNG without interlacing or extra chunks, single-scan baseline JPEG with optional JFIF without thumbnail, or WebP with one VP8/VP8L chunk. Strip metadata. Use `.png`, `.jpg`, `.jpeg` or `.webp`.
- Up to four TrueType `.woff2` fonts of 1 MiB each and 4 MiB each after decompression. Validation covers sizes, table directory, header and Brotli data. Private data, SVG, color fonts, collections and metadata are unsupported. Verify glyphs, JPEG and WebP rendering in the target browser.
- The builder includes the two root JSON files and the three package directories, compiling `logic.wat` when needed. README and `dist/` stay local. The ZIP STORE timestamp is 2000-01-01 00:00 local time. File order is `manifest.json`, `ui.json` and remaining paths sorted by ASCII. Compact JSON uses `JSON.stringify` property order. Rebuilding the same input yields the same SHA-256. Increment `version` before changing an existing build.
- These packages are unsigned. `publisherVerified: false` means the publisher is unverified. Asset paths provide no permission to access data, the network, arbitrary code or privileged adapters. SDK 1-preview.1 and 2.0 retain their 18 KiB cap. The signed 3.0–3.2 formats keep their own tools.

Run `npm test` to verify the CLI. In a full Rezeis checkout, `node scripts/sync-package33.mjs --check` compares the host parser and panel interactivity check against the SDK source.
