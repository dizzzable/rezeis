# SDK 6.0 · Operator-managed service

[Русский](README.md) · [Local approval template](allowlist.example.json)

The local operator agent manages one installation on a dedicated Docker engine. It starts only reviewed local images. The application runs in its own container. Installing an extension alone starts nothing.

## Synthetic checks

Use Node 26 and local Docker with Linux containers, isolated bridge gateway mode and cached postgres:18-alpine and node:26-alpine. Image builds require npm access or cached Docker layers.

```sh
npm ci --ignore-scripts
npm test
npm run test:docker
```

The first suite starts disposable PostgreSQL on a random loopback port. The second builds two local images and checks control commands, isolation, snapshots, restore, upgrades, rollback and revocation. Test resources use fresh names and are removed afterwards. To test switching from Node to a Go application without secrets and back on Linux amd64, run the following with Go installed.

```sh
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 GOTOOLCHAIN=local GOPROXY=off go build -trimpath -o go-demo/demo go-demo/main.go
SDK60_TEST_GO=1 npm run test:docker
```

## Provisioning

1. Use a dedicated machine or VM. The agent needs access to a local Docker engine. Keep all primary Rezeis services, databases, other applications and secrets elsewhere. Review each image and source before approval. Set disk quotas and block access to infrastructure networks at the host. A remote daemon or DOCKER_CONTEXT override is unsupported.
2. Build the approved service and obtain both immutable local image IDs. Compare these with the reviewed artifacts on reinstall.

```sh
docker build --pull=false -t operator-offers:1.0.0 .
docker image inspect --format '{{.Id}}' operator-offers:1.0.0 postgres:18-alpine
```

3. Copy allowlist.example.json outside the repository. Use appId offers and version 1.0.0 for org.example.fullstack-offers. Set installationId and generation to the approved active installation. Specify both sha256 IDs with 64 lowercase hex characters. Approve at most eight unique versions. Each version is pinned permanently to an image and access level. Set access to events to grant access to this application's DB, webhook and reader credentials or none for ingress only.
4. Set up a private persistent local directory (0700 on Linux or owner-only ACL on Windows). Use a secret manager to pass six distinct secrets as environment variables, each 32–128 characters from [a-zA-Z0-9_=-] with at least 32 random bytes before encoding. Do not pass keys as command-line arguments, package fields or end-user browser data.

| Name | Use |
|---|---|
| SDK60_CONTROL | Rezeis and agent only, command authentication |
| SDK60_BACKUP | Agent only, snapshot encryption |
| SDK60_ADMIN | Administrator of dedicated PostgreSQL |
| SDK60_APP | Limited sidecar role in developer |
| SDK60_HOOK | Rezeis event endpoint and application |
| SDK60_READER | Trusted server statistics access |

5. Run exactly one supervised agent per installation with restart on failure. Pass absolute paths and an unprivileged port.

```sh
node agent.mjs /etc/operator/offers.json /srv/operator/state 9860
```

6. The agent listens on 127.0.0.1. Reverse proxy only POST /v1/control over HTTPS on 443 with a Rezeis IP allowlist and rate limits. Configure SDK60_CONTROL as the management credential in Rezeis. For events connect a separate HTTPS gateway only to the sdk60-<scope>-ingress network (scope is printed at launch). Forward POST /v1/hooks/rezeis to api on 8080 with original bytes and Content-Length. Use SDK60_HOOK as the separate offers webhook credential in Rezeis. Both external endpoints require public IPv4 DNS and valid certificates. Never publish container or DB ports or share server credentials with the guest.
7. Confirm start, verify running and check /health over ingress. Before upgrades back up, stop the application and agent, add the new image, change the selected version and generation, reapprove and start both. Keep older images approved only for rollback. To rotate DB credentials, separately update existing PostgreSQL roles.

### Rotating credentials and changing limits

Stop the app and the agent before changing limits or credentials. Update the operator secret manager and the corresponding Rezeis settings. Restart the agent, approve a fresh app start and verify `status`. If a crash left a container running with retired keys or stale CPU or memory limits, reconciliation stops it even for an unchanged version and generation. Starting the app again creates a container with current settings. The management key belongs to the agent and is never passed to the app.

Keep service passwords and keys out of Dockerfile ENV declarations. The agent checks reserved `SDK60_*` credential names at launch. Restrict access to the local Docker engine and secret manager. A Docker administrator can inspect container environment variables.

## Commands and recovery

Rezeis signs JSON containing id (UUID), appId, installationId, generation, version and action. X-Rezeis-Timestamp carries Unix seconds. X-Rezeis-Signature is v1= plus hex HMAC-SHA256 over timestamp, a dot and raw body. Idempotency-Key must match id. Clock skew is limited to ±120 seconds. Check status after timeouts. Successful retries with the same id return current state without replay. Verify failed or interrupted operations before using a new id. Requests for unapproved generations are rejected. Only one operation runs at a time with a single priority slot for a signed stop. Disconnecting after acceptance does not cancel the operation. The agent records stop before waiting, resumes it after a restart and blocks new starts until the stop succeeds.

- status reports state, version and UTC leaseExpiresAt or null. logs returns the last ten operations without application output. Claims are kept for eight days, with up to 10,000 mutations per period. Emergency stop remains available.
- start selects the current approved image or renews its lease for leaseSeconds (60–86400). Only a newly approved start renews it. stop preserves the database. Stop before disabling in Rezeis. If access is withdrawn without stop, the agent will stop the app on expiry. Agent failure suspends this timer until restart. Use an independent supervisor for a hard deadline.
- backup stores one encrypted snapshot of schema sidecar (AES-256-GCM, pg_dump compressed limit 32 MiB) in local agent SQLite. A successful snapshot replaces its predecessor. Back up the private directory while the agent is down and store the key separately. Establish independent volume backups and rehearse recovery.
- restore requires a stopped application. Only a snapshot from this installation can be restored. Import into a new database runs under the limited role. A successful restore atomically switches database names. The old database remains as sdk60_previous until the next restore. Verify data before start.
- rollback selects only a previously running, still approved image. Restore the appropriate snapshot separately for incompatible migrations. A subsequent start selects the configured version again. For a permanent rollback, revert the corresponding package and refresh the approval.

## Application contract

Use a reviewed Linux image with HEALTHCHECK and UID/GID 1000, in Node.js, Go, Python, Rust or another language. Read-only root, 8 MiB /tmp, no host mounts, no Docker socket or published ports. Limits are 96–1024 MiB RAM, 0.25/0.5/1/2 CPUs and 48 processes. Images declaring VOLUME are rejected. Consult Docker [network isolation](https://docs.docker.com/engine/network/port-publishing/) and [daemon access](https://docs.docker.com/engine/security/).

The Node example receives SDK60_DB_APP, SDK60_WEBHOOK and SDK60_READER inside the container. Append SQL migrations to database.mjs. POST /v1/hooks/rezeis atomically stores a signed delivery and a job. Conflicting repeats return 409. Retry an interrupted delivery with the original UUID. Keep webhook secrets unique to an installation and rotate on generation changes. SKIP LOCKED workers retry up to five times, reconcile seven UTC dates and process late arrivals. External effects need separate idempotency guarantees. GET /v1/jobs, GET /v1/counts and WebSocket /v1/live require Bearer SDK60_READER without Origin or cookies. Read REST after reconnecting. The minimal Go service implements only /health and /v1/info. Both samples leave payments, subscriptions and rewards untouched.

## SDK 7.0 compatibility

Approve events and schedules separately after activation in Rezeis. Use the offers alias and /v1/hooks/rezeis for app-service. Changing approval cancels pending messages from the old configuration. Management access remains separate. A new generation requires fresh consent.

purchaseConfirmed, planChanged, supportReply and calendar use the same signed envelope. Calendar messages carry the schedule ID in route and the intended UTC instant in at. Other events use the alias in route. paymentReversed includes the original confirmation UUID in reverses and a reversal value of partial, full or chargeback. The handler retains this reference in the job payload. Record a reversal even if it arrives before the original delivery or the original never arrives. Never grant rewards based on delivery counts. Repeated IDs count once.

To enable the optional app-service lookup, explicitly grant events+lookup to a fresh image and add a separate SDK60_LOOKUP credential. Do not change permissions of a version already pinned. Proxy only POST /v1/lookup like webhooks, with the separate lookup integration key. Only the billing and device topic values and signed 64-hex request IDs are accepted. The response has status and message fields. The operation has no side effects. Neither events nor none images receive the lookup credential.

## SDK 9.0 delivery reconciliation

From a trusted operator server call GET /v1/receipts/<uuid> with Bearer SDK60_READER and no Origin or Cookie. Use the exact lowercase delivery UUID. The server returns only id, timestamp, outcome and signature. Paste this JSON into the Rezeis event center to verify it against the current webhook key. A received outcome confirms that the receiver registered this ID. It does not prove that a reward was granted or an external action completed. An absent outcome only means the current inbox has no matching record. Account for the eight-day retention and database changes. Reconcile independently before repeating any irreversible action.

SDK60_HOOK signs rezeis/receipt/1.<timestamp>.<id>.<outcome> with HMAC-SHA256 in lowercase hex. The timestamp is in Unix seconds. Never pass credentials to the cabinet, guest code or shell arguments.
