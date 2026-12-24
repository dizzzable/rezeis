# Rezeis · Technical reference

[← Project page](../README.en.md) · [Русский](reference.md)

[Docs](https://rezeiwa.rest/en/docs/) · [Modules](https://rezeiwa.rest/en/docs/modules/) · [Updating](https://rezeiwa.rest/en/docs/getting-started/updating/) · [Release notes](../RELEASE_NOTES.md)

## Rezeis on desktop and mobile

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="readme/en-dark.webp">
  <img src="readme/en-light.webp" width="100%" alt="Rezeis dashboard with subscriptions and payments on desktop and as a mobile app" />
</picture>

**[Install the PWA](https://rezeiwa.rest/en/docs/modules/how-to/pwa/).** Open the operator panel over HTTPS. In Chrome on Android choose **Install app**. In Safari on iPhone choose **Share → Add to Home Screen**.

## Quick start

[Operator guide](#operator-guide) · [Updating](#updating)

Rezeis owns customer accounts, plans, subscriptions, payments and settings. [Reiwa](https://github.com/dizzzable/reiwa) presents them in the browser and Telegram. An external Remnawave panel manages nodes and client configurations.

1. Choose **one VPS** for a shared Docker network and [one proxy for two domains](../rezeis-admin/deploy/proxies/README.md), or **[two VPSs](https://github.com/dizzzable/reiwa/blob/main/docs/split-vps-deployment.md)** for independent hosts and proxies. Keep Remnawave separate.
2. Prepare Docker with Compose and point your two domains at the corresponding hosts. Start with the panel. Place the [production Compose file](../rezeis-admin/docker-compose.yml) and [environment template](../rezeis-admin/.env.example) in `/opt/rezeis`, naming the latter `.env`.
3. Set the panel domain, HTTPS origin, database and Redis passwords, encryption key, Remnawave host and integration token. Generate the internal shared secret **once** for both services. See the [variable reference](../rezeis-admin/docs/environment.md) and [command walkthrough in Russian](reference.md#-quick-start).
4. Start the [Docker stack](#docker), configure HTTPS and sign in. Check that Remnawave groups are visible. Create a test plan with a duration, data allowance and device limit.
5. Issue an API token for Reiwa under **Settings → API tokens**. Connect the cabinet and verify a trial with a test account before accepting payments.

## Docker

The API and `rezeis-worker` use the same `ghcr.io/dizzzable/rezeis` image. Compose pulls it automatically. From the configured panel directory:

```sh
cd /opt/rezeis
docker compose up -d
docker compose ps
docker compose logs --tail=100 rezeis rezeis-worker
```

## Operator guide

| Task | Where to look | What to verify |
|---|---|---|
| Issue access | Plans → Subscriptions | Check the assigned group, expiry and limits on the subscription itself. |
| Investigate a payment | Payments | Match the transaction reference and provider confirmation before issuing access again. |
| Set up the cabinet | WEB Reiwa → Brand | Preview both modes of the Reiwa theme before saving. Upgrades preserve existing branding. |
| Allow profile pictures | WEB Reiwa → Navigation | Set photo sources, upload permission and the fallback logo. A custom photo takes priority. |
| Help a subscriber | Support tickets | Reply in the existing conversation. An unread reply can be on a closed ticket. |
| Offer renewals in Telegram | Bot map | Enable the Renew button if needed. It is off by default. Check a fresh menu. |

## Updating

[Rezeis v0.9.7.90](https://github.com/dizzzable/rezeis/releases/tag/v0.9.7.90) adds Plugin SDK 2.0 and the NEIX Connect pilot. Back up PostgreSQL off the host. Upgrade the panel and worker together, verify the six migrations since 0.9.7.89 and repeat the [startup checks](#docker). Then update the cabinet and bot to [Reiwa v0.9.7.72](https://github.com/dizzzable/reiwa/releases/tag/v0.9.7.72). Both integrations are off by default. [Extensions](https://rezeiwa.rest/en/docs/modules/how-to/extensions/) · [NEIX Connect](https://rezeiwa.rest/en/docs/modules/how-to/neix-connect/)

Extensions are opt-in. Set `REZEIS_EXTENSIONS_PREVIEW=true` only in the Rezeis API environment on a test instance. Open **System → Extensions** as DEV with `settings:edit`. A profile tab appears after activation on a compatible panel. [Extensions guide](https://rezeiwa.rest/en/docs/modules/how-to/extensions/).

If a migration fails, stop before updating Reiwa. Consult the [recovery guide in Russian](reference.md#восстановление-из-бэкапа) rather than switching to an older image against an incompatible schema.

[Full technical reference in Russian](reference.md#-возможности) · [Release notes](../RELEASE_NOTES.md) · [MIT license](../LICENSE)
