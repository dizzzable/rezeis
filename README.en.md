<p align="center">
  <strong>English</strong> · <a href="README.md">Русский</a>
</p>

<h1 align="center"><img src="docs/readme/cover.webp" width="100%" alt="Rezeis" /></h1>

<p align="center">
  <strong>VPN subscription management with Remnawave panel integration.</strong><br>
  Create plans, accept payments and give subscribers access.
</p>

<p align="center">
  <a href="https://github.com/dizzzable/rezeis">☆ Star Rezeis</a> ·
  <a href="https://github.com/dizzzable/rezeis/releases/latest">Releases</a> ·
  <a href="#docker">Docker</a> ·
  <a href="LICENSE">MIT</a>
</p>

<p align="center">
  <strong><a href="https://rezeiwa.rest/en/docs/getting-started/installation/">Quick start →</a></strong><br><br>
  <a href="https://rezeiwa.rest/en/docs/">Documentation</a> ·
  <a href="https://rezeiwa.rest/en/docs/modules/">Module directory</a> ·
  <a href="https://github.com/dizzzable/reiwa">Reiwa subscriber cabinet</a>
</p>

---

## Rezeis on desktop and mobile

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/en-dark.webp">
  <img src="docs/readme/en-light.webp" width="100%" alt="Rezeis dashboard with subscriptions and payments on desktop and as a mobile app" />
</picture>

**Install the panel as an app.** Open the operator panel over HTTPS, not the subscriber cabinet. In Chrome on Android choose **Install app**. In Safari on iPhone choose **Share → Add to Home Screen → Add**. Enable **Open as Web App** if offered. The app needs access to your server.

## Quick start

[Operator guide](#operator-guide) · [Updating](#updating)

Rezeis owns customer accounts, plans, subscriptions, payments and settings. [Reiwa](https://github.com/dizzzable/reiwa) presents them in the browser and Telegram. An external Remnawave panel manages nodes and client configurations.

1. Choose **one VPS** for a shared Docker network and [one proxy for two domains](rezeis-admin/deploy/proxies/README.md), or **[two VPSs](https://github.com/dizzzable/reiwa/blob/main/docs/split-vps-deployment.md)** for independent hosts and proxies. Keep Remnawave separate.
2. Prepare Docker with Compose and point your two domains at the corresponding hosts. Start with the panel. Place the [production Compose file](rezeis-admin/docker-compose.yml) and [environment template](rezeis-admin/.env.example) in `/opt/rezeis`, naming the latter `.env`.
3. Set the panel domain, HTTPS origin, database and Redis passwords, encryption key, Remnawave host and integration token. Generate the internal shared secret **once** for both services. See the [variable reference](rezeis-admin/docs/environment.md) and [command walkthrough in Russian](README.md#-quick-start).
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

For [Rezeis v0.9.7.86](https://github.com/dizzzable/rezeis/releases/tag/v0.9.7.86), back up PostgreSQL off the host first. Check pinned image tags, run `docker compose pull` and repeat the [startup checks](#docker). Confirm that `20261213010000_user_avatars` applied and the panel and worker are ready **before** upgrading [Reiwa to v0.9.7.68](https://github.com/dizzzable/reiwa/releases/tag/v0.9.7.68). Uploaded photos count towards database backup size.

If a migration fails, stop before updating Reiwa. Consult the [recovery guide in Russian](README.md#восстановление-из-бэкапа) rather than switching to an older image against an incompatible schema.

[Full technical reference in Russian](README.md#-возможности) · [Release notes](RELEASE_NOTES.md) · [MIT license](LICENSE)
