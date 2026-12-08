# Self Hosting

Okkey supports self-hosted deployment so organisations can run Core on their own infrastructure.

Client-side encryption is unchanged: the server administrator **cannot read vault data**.

---

## Self-host in 5 minutes

Preferred path — **no monorepo clone**. Pin the release. Cosign signature verification stays on (the installer default):

```bash
curl -fsSL https://raw.githubusercontent.com/okkeyapp/okkey/v1.0.0-beta.4/deploy/docker/install.sh \
  | OKKEY_REF=v1.0.0-beta.4 OKKEY_IMAGE_TAG=1.0.0-beta.4 bash
```

Full guide, manual compose, TLS notes, and image tags:

→ [`deploy/docker/README.md`](../../deploy/docker/README.md)

**First-run:** on self-hosted installs with an empty `users` table, email login may skip OTP for one exclusive first-admin claim (`bootstrapRequired` on `POST /auth/email/start`) so that admin can register without SMTP. Overlapping empty-catalog starts still require OTP for non-claimants. Once any user exists, normal email OTP applies.

**Crypto policy:** self-host compose defaults to `DEPLOY_ENV=dev` and `CRYPTO_ALLOWED_PROFILE_VERSIONS=2`. Vault items require profile `v2` for read and write. Profile `v1` is forbidden in every environment, and `CRYPTO_ALLOWED_PROFILE_VERSIONS` can only narrow that allowlist. New registration uses `password_kdf_params_version=2`. See [`deploy/docker/README.md`](../../deploy/docker/README.md).

---

## Deployment Methods

Supported:

- Docker Compose (`deploy/docker/`)

Kubernetes and Helm are planned and are not part of v1.0.0. Only Docker Compose is supported.

### Requirements (Docker Compose)

- **Docker Engine ≥ 28.0** (and the Compose plugin). Before 28.0, ports published on `127.0.0.1` were still reachable from other hosts on the same L2 segment ([moby#45610](https://github.com/moby/moby/issues/45610)). The production compose file publishes the API port on loopback only and assumes true host loopback isolation.

### API publish (loopback)

`deploy/docker/docker-compose.prod.yml` binds the API host port to `127.0.0.1` only. Same-host health checks work (`http://127.0.0.1:4000/health`). Clients on other machines cannot use `http://<server>:4000` (or a web UI that points at a host-published API URL on that port). Network access requires the reverse proxy under `deploy/docker/proxy` (TLS, `TRUSTED_PROXY_HOPS=1`). Details: [`deploy/docker/README.md`](../../deploy/docker/README.md).

---

## Required Services

Self-hosted installation includes:

- `okkey-api` (`ghcr.io/okkeyapp/api`) — HTTP API; runs SQL migrations on start
- `okkey-worker` (`ghcr.io/okkeyapp/worker`) — background jobs (item purge, capsule cleanup, Redis email queue)
- `okkey-web` (`ghcr.io/okkeyapp/web`) — web UI
- PostgreSQL 16
- Redis 7
- S3-compatible object storage (MinIO in the default compose)

See also [`docs/deploy_targets.md`](../deploy_targets.md) and [`services/worker/README.md`](../../services/worker/README.md).

---

## Example Docker Setup

Production (published images):

```bash
cd ~/okkey   # or OKKEY_INSTALL_DIR
docker compose -f docker-compose.prod.yml --env-file .env up -d
```

Local development infrastructure only (Postgres / Redis / MinIO — **not** the app images):

```bash
cp .env.example .env
yarn infra:up
```

---

## Configuration

Main environment variables:

```text
DATABASE_URL
REDIS_URL
S3_ENDPOINT
S3_ACCESS_KEY
S3_SECRET_KEY
JWT_SECRET          # alias; SESSION_SECRET preferred
SESSION_SECRET
PUBLIC_APP_URL
OKKEY_API_PUBLIC_URL  # browser-facing API origin for the web container
CORS_ORIGIN
```

`install.sh` generates strong `JWT_SECRET` / `SESSION_SECRET` / DB / MinIO passwords into `.env`.

---

## Favicon preview

Login-item favicon preview (`POST /favicon/preview`) defaults to fetching icons from the website
itself (`FAVICON_PROVIDER=direct`). For each Website URL field the API probes, in order:
the full URL (HTML `<link rel=icon>` / related), the subdomain/origin root, then the
registrable domain root (eTLD+1). Subsequent URL fields use the same order.

```text
FAVICON_PROVIDER=direct
```

Set `FAVICON_PROVIDER=off` to disable remote preview (clients fall back to monograms).

`FAVICON_PROVIDER=google` is an explicit opt-in that sends login-item website domains
to Google's favicon service. Prefer `direct` or `off` for self-hosted deployments.

`POST /favicon/preview` status codes:

- `200` — favicon image bytes
- `404` — site reachable, no favicon found (clients may clear a previous icon)
- `503 FAVICON_UNAVAILABLE` — DNS / refused / timeout / upstream 5xx (clients keep a previous icon)

Record favicon attachments (upload purpose `item-favicon`) are stored on any plan and are
not gated by the workspace `filesInItems` entitlement or attachment size limits. The API keeps
at most one `item-favicon` attachment per record/template (new upload replaces the previous
icon-slot object) and accepts the purpose only when `itemId` already exists as a
**non-deleted** vault item (event-log `referenced_item_id` and not in
`vault_item_soft_deletes`) or a workspace item template in that vault's workspace.

---

## Capsule GeoIP

Capsule approval can resolve requester country/city locally from any City-compatible MMDB file.
No requester IP is sent to a third party.

```text
GEOIP_ENABLED=true
GEOIP_PROVIDER=dbip
GEOIP_DB_PATH=/geoip/city.mmdb
GEOIP_AUTO_UPDATE=true
TRUSTED_PROXY_HOPS=1
```

When `TRUSTED_PROXY_HOPS≥1`, keep the API unreachable except via the trusted proxy (self-host `deploy/docker/docker-compose.prod.yml` binds the published API port to `127.0.0.1`; nginx uses Docker DNS `api:4000`). Do not re-publish the API on `0.0.0.0`. Off-host clients must use the `deploy/docker/proxy` edge, not the host API port.

The optional `geoip-updater` service (repo-root compose profile `geoip`) downloads DB-IP City Lite into a shared volume.
The production MVP compose leaves GeoIP off by default (`GEOIP_ENABLED=false`).

DB-IP City Lite data is licensed under CC BY 4.0; interfaces displaying its location data must
link to https://db-ip.com.

---

## Storage

PostgreSQL:

- metadata
- events
- users
- devices

Object storage:

- attachments
- encrypted files

---

## Updates

```bash
docker compose -f docker-compose.prod.yml --env-file .env pull
docker compose -f docker-compose.prod.yml --env-file .env up -d
```

Images:

- `ghcr.io/okkeyapp/api`
- `ghcr.io/okkeyapp/web`
- `ghcr.io/okkeyapp/worker`

Tag scheme (see [`deploy/docker/README.md`](../../deploy/docker/README.md) and `.github/workflows/publish-images.yml`):

- `workflow_dispatch` → floating `:dev` (published only by that manual run; not on push to `dev`)
- push to `release/<version>` or `hotfix/<version>` → `:<version>-candidate`, `:<version>-<sha7>` (no `:latest`, no final SemVer pin)
- pre-release tag e.g. `v1.0.0-beta.4` → `:1.0.0-beta.4` only (current image-backed release pin)
- clean SemVer tag `vX.Y.Z` on `main` → `:X.Y.Z`, `:X.Y`, `:X` (`:latest` only via manual `workflow_dispatch` + `push_latest=true`)
- installs pin `OKKEY_REF=v1.0.0-beta.4` and `OKKEY_IMAGE_TAG=1.0.0-beta.4` (never an unpinned ref or floating `:latest`)
- Core images only (`api` / `web` / `worker`); browser extension is not part of this publish path
- Cosign keyless GitHub OIDC on non-PR publishes; GHCR Core packages are public for pull

---

## Database Migrations

On API (and worker) start, SQL files under `services/api/migrations/` are applied in order and recorded in `schema_migrations`.

A database created by v1.0.0-beta.1 has no `schema_migrations` table (that release applied `0001`–`0034` with `psql` and had no migrator). On first start the API recognizes that schema from `user_totp_credentials.backup_codes_exported_at` and the absence of later columns, records `0001`–`0034` as already applied, and runs only the migrations after `0034`. It does not mark every file applied. An existing database that matches no known checkpoint is refused instead of skipping SQL.

### Item templates structure-only (`0037` / `0038`)

Workspace item templates store form structure only (section/field layout). Pre-filled field values are not kept on the server.

After upgrading past migrations `0037_item_templates_structure_only.sql` and `0038_item_templates_structure_allowlist.sql`:

- Existing templates become empty forms (labels/types remain; previous field values are cleared).
- Cleared values may still exist in Postgres `pg_wal`, archived WAL / PITR history, replicas, filesystem/volume snapshots, and older logical backups until those are rotated or expire.
- Recommended post-upgrade hygiene during a maintenance window: `VACUUM (FULL) workspace_item_templates;`, then rotate backups/snapshots so retained dumps no longer include previous payloads.
- Warning: `VACUUM (FULL)` takes an **exclusive lock** on the table and blocks reads/writes for the duration of the rewrite. Prefer a quiet window.

---

## Enterprise Features

Self-hosted Core can be extended (separate `okkey-enterprise` repo) with:

- SSO
- LDAP / SCIM
- audit logs
- custom domains

Enterprise is not required to run Core.

---

## Security in Self Hosted Mode

Even in self-hosting, encryption remains client-side.
Server administrator **cannot read vault data**.
