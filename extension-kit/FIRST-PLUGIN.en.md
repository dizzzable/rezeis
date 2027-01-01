# Your first Rezeis and Reiwa app

[Русский](FIRST-PLUGIN.md) · [SDK 9.0 reference](SDK-9.0.en.md) · [Starter](examples/app-workflow/)

Build a support app. The member gets a tip and the cabinet's own form. The operator reviews a submission in the panel. The app can show a decision without receiving the message or attachment.

## 1. Start a project

Extract the Kit and open a terminal in the folder containing `package.json`. Use Node 26. For a regular app without game or TypeScript compilers run the following.

```sh
npm ci --omit=dev --omit=optional --ignore-scripts
node src/cli.mjs create my-help app-workflow
node src/cli.mjs templates
```

The command creates a new directory. Keep running commands from the original Kit directory. For WAT games and the full test suite install with `npm ci --ignore-scripts`.

## 2. Customize the starter

Set your own unique ID, publisher and bilingual title in `my-help/manifest.json`. Edit the description, form title and fields in `ui.json`. The tips use `runtime/view.html`, `runtime/style.css` and `runtime/main.js`. Keep `/* @rzx-client */` as the first line for the embedded client. The Kit generates `client.generated.js` and `sdk90.d.ts`.

```sh
node src/cli.mjs client my-help
node src/cli.mjs types my-help
node src/cli.mjs validate my-help
node src/cli.mjs doctor my-help "@my-help/scenario.json"
```

After changing form fields update the synthetic values in `scenario.json` too. Never use personal data. On failure check the reported path. Use `debug` for the trace. The client runs in the compatible host sandbox.

## 3. Build and preview

```sh
node src/cli.mjs build my-help
node src/cli.mjs dev my-help
```

Find the package under `my-help/dist`. The second command prints the path to `preview.rzx` and rebuilds it on changes. Use Ctrl+C to stop. Open Extensions → Developer workspace on your test panel. Select the build or watch `preview.rzx` in supported browsers. Inspection sends the selected builds to your server. Test a narrow screen, both themes, revoked access and an unavailable API.

## 4. Use a test pair

Use Rezeis and Reiwa with SDK 9.0 support, a disposable database and the DEV role. Review grants and the form recipient. Approve installation, save app access and configure Data and API. Leave external destinations empty. Enable the app. In a test member account open Apps, select the app, give consent and submit a synthetic request. Check the displayed outcome after an operator decision. If a reply is lost, check status first.

To build a new release increment the package version and regenerate the client and declarations. Compare permissions and back up data before installation. Demo packages are unsigned. Some game permissions can issue real rewards and approved discounts can change checkout amounts.
