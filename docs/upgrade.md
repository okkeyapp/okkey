# Upgrade

Upgrade a Docker Compose install by pinning a new container tag, pulling the signed images, and starting the stack again. The API and the worker apply SQL files in `services/api/migrations` on startup and record them in `schema_migrations`.

## Upgrade a Compose install

Keep `~/okkey/.env` and the Docker volumes. The installer does not change `OKKEY_IMAGE_TAG` in an existing `.env` when you run it again. Edit the file yourself.

1. Back up the database, the MinIO volume, and `.env`. See [backup.md](backup.md).
2. In `~/okkey/.env`, set `OKKEY_IMAGE_TAG` to `<tag>`.
3. Refresh the compose file from git tag `v<tag>`, then pull and start.

```bash
cd ~/okkey
curl -fsSL -o docker-compose.prod.yml \
  "https://raw.githubusercontent.com/okkeyapp/okkey/v<tag>/deploy/docker/docker-compose.prod.yml"
docker compose -p okkey -f docker-compose.prod.yml --env-file .env pull
```

Verify `api`, `worker`, and `web` with the cosign command in [install.md](install.md). Then start:

```bash
docker compose -p okkey -f docker-compose.prod.yml --env-file .env up -d
```

Check <http://127.0.0.1:4000/health> on the same machine.

`OKKEY_RESET_VOLUMES=1` deletes Postgres, Redis, and MinIO data. Do not set it during an upgrade.

If `OKKEY_INSTALL_DIR` is not `~/okkey`, `cd` there and use that directory's lowercase name as the `-p` project name.

For this release, `<tag>` is `1.0.0-beta.4` and the git tag is `v1.0.0-beta.4`.

## Optional reverse proxy

Starting with 1.0.0-beta.4 the optional self-host proxy uses nginx 1.30.8. That closes CVE-2026-123007 and CVE-2026-123633 (HTTP/2). See the [nginx security advisories](https://nginx.org/en/security_advisories.html). Pulling the core `api`, `web`, and `worker` images does not update the proxy: copy the new `proxy` directory from git tag `v1.0.0-beta.4` and rebuild it:

```bash
cd ~/okkey
docker compose -p okkey -f docker-compose.prod.yml -f proxy/docker-compose.proxy.yml \
  --env-file .env up -d --build proxy
```

If you run your own nginx with HTTP/2 in front of Okkey, use nginx 1.30.7 or later, or 1.31.9 or later.

## Self-host system updates

The production Compose file runs an `update-agent` service (same API image; Docker socket mounted only there). The API checks a core update feed. When `OKKEY_UPDATE_CORE_FEED_URL` is empty, the default is `https://github.com/okkeyapp/okkey/releases/latest/download/feed.json`. That feed lists signed `.okpkg` packages (for example `okkey-1.0.0-beta.4.okpkg` on the [v1.0.0-beta.4](https://github.com/okkeyapp/okkey/releases/tag/v1.0.0-beta.4) release).

An admin applies an available update from the web UI (**Update**). The agent downloads the package, verifies the signature with the core update public key, and applies it. That public key is built in; an empty `OKKEY_UPDATE_TRUSTED_PUBLIC_KEY` uses the built-in key, and a non-empty value overrides it. Set `OKKEY_UPDATE_ISOLATED=true` to skip every online update check. Offline upload and enterprise feed variables are documented in [`deploy/docker/.env.example`](../deploy/docker/.env.example).

When upgrading from 1.0.0-beta.3, if `.env` still has the previous key, clear `OKKEY_UPDATE_TRUSTED_PUBLIC_KEY` or set the new key, then recreate `api` and `update-agent`:

```bash
docker compose -p okkey -f docker-compose.prod.yml --env-file .env up -d api update-agent
```

A plain restart does not reload `.env`.
