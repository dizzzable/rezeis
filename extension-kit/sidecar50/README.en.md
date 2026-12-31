# Operator service for Plugin SDK 5.0

[Русский](README.md)

This optional service counts signed events by UTC day. The operator reviews and runs it separately. Installing an `.rzx` never starts containers, installs dependencies or grants access to the Rezeis database. Ordinary plugin data can use the built-in SDK store.

## Local test

Run these commands from this directory with Node 26, a local Docker engine and a cached `postgres:18-alpine` image.

```sh
npm ci --ignore-scripts
npm test
```

The test starts temporary PostgreSQL with its own role on a random loopback port, sends synthetic events and checks authentication, isolation, retries, rollback, REST and WebSocket. It removes the temporary container and volume afterward.

## Run separately

1. Use a dedicated machine, Docker Engine with `gateway_mode_ipv4=isolated` support and Docker Compose with environment-backed secrets. Keep this stack off the Rezeis, Reiwa and shared application networks.
2. Supply four distinct random strings to the Compose process through your secret manager. Use 32–128 characters in `[a-zA-Z0-9_=-]` and at least 32 random bytes before encoding. Keep secrets out of the repository and command line.

| Name | Purpose |
|---|---|
| `SIDECAR_DB_ADMIN` | Separate PostgreSQL admin password available only to the DB container |
| `SIDECAR_DB_APP` | Password for the `sidecar` role in the `developer` database |
| `SIDECAR_WEBHOOK_KEY` | Secret for one webhook destination of one Rezeis installation |
| `SIDECAR_READ_TOKEN` | Statistics access for a trusted server |

3. Start an independent Compose project from this directory.

```sh
docker compose -p sdk50demo config -q
docker compose -p sdk50demo up -d --build --wait
docker compose -p sdk50demo ps
```

4. No host ports are published. Attach a dedicated HTTPS gateway to the example's `sdk50demo_ingress` network only. Forward the exact path `POST /v1/hooks/rezeis` to `http://api:8080/v1/hooks/rezeis` preserving body bytes and `Content-Length`. Apply ingress rate limits. Keep `sdk50demo_private` for the database and API only. External integration requires your public IPv4 hostname with valid TLS on port 443.
5. In Rezeis configure the URL and matching webhook key for the route alias. The next eligible event updates the count. An event records that a route ran. Use verified panel data for payment and prize decisions.

## Contract and limits

- The body contains only `id`, `event`, `route`, `at`. The `X-Rezeis-Signature` header is `v1=<hex>`, an HMAC-SHA256 over `X-Rezeis-Timestamp` in seconds, a dot and the exact body bytes. The `Idempotency-Key` must match the body UUID. The service allows ±120 seconds of clock skew and a maximum 2048-byte body. Events older than seven days are rejected.
- One transaction claims the ID in `sidecar.inbox` and updates `sidecar.daily`. First delivery returns 201, identical retry 200, different content for a claimed ID 409. Extend the handler in `database.mjs` and append migrations there. SHA256 detects changes to applied migrations.
- `GET /v1/counts` lists up to 100 recent groups. `GET /v1/live` with WebSocket Upgrade emits the updated counter after commit. Both require a trusted server sending `Authorization: Bearer <SIDECAR_READ_TOKEN>`. Origin, cookies and URL credentials are rejected. Refresh from REST after reconnecting. This is a single-process demo with no WebSocket event history. The `total` field uses a decimal string.
- For cross-network reads provide a separate protected HTTPS/WSS gateway. Never put secrets in plugins, Reiwa, browsers or Mini Apps. Process limits are 40 requests per second, 8 concurrent HTTP requests and 24 WebSockets.
- Hourly cleanup removes delivery IDs after eight days and aggregates older than 90 days. The operator supplies volume backups, disk quotas, monitoring and TLS. Panel backups do not cover this service.
- Compose uses internal networks, a database volume, separate secrets and CPU, memory and process limits. No host paths are mounted. Compose needs a writable layer to materialize environment-backed secrets. The non-root API process has Node read access to application files and secrets without write permission. Do not execute third-party plugin code here.
- `docker compose -p sdk50demo down` stops the example while keeping its volume. For existing volumes rotate PostgreSQL role passwords separately. The initialization script runs only on new volumes.
