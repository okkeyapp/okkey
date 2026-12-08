# Install

Install Okkey on a machine you control with Docker Compose. The installer downloads the compose file, writes a `.env` file, checks container signatures, and starts the stack.

## Requirements

You need:

- Docker Engine 28.0 or newer, and the Docker Compose plugin (`docker compose version`). The API port is published on `127.0.0.1` only. Engine 28.0 is the version this stack relies on for that loopback publish.
- `curl` and `bash`
- [cosign](https://docs.sigstore.dev/cosign/system_config/installation/) on your `PATH`. The installer verifies signatures unless you set `OKKEY_SKIP_COSIGN_VERIFY=1`.

The default install directory is `~/okkey`. Override it with `OKKEY_INSTALL_DIR`. The Compose project name is the directory name, in lowercase. For `~/okkey` the project name is `okkey`.

The web app listens on port `8080` (`WEB_PORT`). The API listens on port `4000` (`API_PORT`) and is bound to `127.0.0.1`. A browser on another machine cannot call that API port. Network access uses the proxy files in [`deploy/docker/proxy`](../deploy/docker/proxy/README.md).

## Install with the pinned script

On tag v1.0.0-beta.4 the installer defaults `OKKEY_REF` to `v1.0.0-beta.4`. When you pipe the script to `bash`, `OKKEY_REF` is the git ref used to download `deploy/docker/docker-compose.prod.yml` and `deploy/docker/.env.example`. It is separate from the container tag. Set it on the right side of `|`.

The container tag `1.0.0-beta.4` is published when the git tag `v1.0.0-beta.4` is created. Images are `ghcr.io/okkeyapp/api`, `ghcr.io/okkeyapp/web`, and `ghcr.io/okkeyapp/worker`.

```bash
curl -fsSL https://raw.githubusercontent.com/okkeyapp/okkey/v1.0.0-beta.4/deploy/docker/install.sh \
  | OKKEY_REF=v1.0.0-beta.4 OKKEY_IMAGE_TAG=1.0.0-beta.4 bash
```

From a checkout of tag `v1.0.0-beta.4`, the script copies `docker-compose.prod.yml` and `.env.example` from the directory next to `install.sh`. `OKKEY_REF` applies to the piped `curl` command above. Pin the container tag:

```bash
git checkout v1.0.0-beta.4
OKKEY_IMAGE_TAG=1.0.0-beta.4 ./deploy/docker/install.sh
```

The installer asks for an email address and writes it to `OKKEY_SALES_EMAIL`. The API and the worker require it. There is no default. The server uses that address as the recipient for license and plan-change requests. On a machine with no terminal, pass it on the right side of `|`:

```bash
curl -fsSL https://raw.githubusercontent.com/okkeyapp/okkey/v1.0.0-beta.4/deploy/docker/install.sh \
  | OKKEY_REF=v1.0.0-beta.4 OKKEY_IMAGE_TAG=1.0.0-beta.4 OKKEY_SALES_EMAIL=you@example.com bash
```

On a new install the script generates `JWT_SECRET`, `SESSION_SECRET`, `EMAIL_DEAD_LETTER_SEAL_KEY`, `POSTGRES_PASSWORD`, and `MINIO_ROOT_PASSWORD` in `~/okkey/.env`. Keep that file. Postgres keeps the first `POSTGRES_PASSWORD` it was initialized with. Deleting `.env` and running the installer again, while the Postgres volume still exists, makes the installer stop with an error. Restore the old `.env`, or set `OKKEY_RESET_VOLUMES=1` to wipe the volumes and start over. Wiping volumes deletes the database.

On tag `v1.0.0-beta.4`, the installer writes these values. Leave them as written:

```text
DEPLOY_ENV=dev
CRYPTO_ALLOWED_PROFILE_VERSIONS=2
CRYPTO_ROLLOUT_MODE=compat
```

Only profile 2 is allowed (`CRYPTO_ALLOWED_PROFILE_VERSIONS=2`). New registrations use KDF v2.

`EMAIL_PROVIDER` defaults to `logger`. One-time email codes are written to the worker logs. To send real mail, set the `EMAIL_SMTP_*` variables in `.env`. The names are in [`deploy/docker/.env.example`](../deploy/docker/.env.example).

On a self-hosted server the workspace owner can also set SMTP, the sender address, and the public app URL in the web UI. Open workspace settings and use **Server mail**. Those saved values apply to the whole server. A saved host, port, encryption mode, username, password, sender address, or public app URL overrides the matching value from `.env`. When that value is not saved, the server uses `.env`. Leaving the password box blank keeps the saved password. The API uses the public app URL in server-generated links. The API and the worker use the saved SMTP settings when sending mail. `OKKEY_API_PUBLIC_URL`, `CORS_ORIGIN`, and `WEBAUTHN_*` stay in `.env`.

The saved SMTP password is encrypted with `SESSION_SECRET`. After you change `SESSION_SECRET`, that password cannot be decrypted. Enter it again in **Server mail**, or choose **Clear saved password** to drop the saved password and use `EMAIL_SMTP_PASSWORD` with the other saved fields. While the saved password cannot be decrypted and `EMAIL_SMTP_PASSWORD` is set, outbound mail uses the SMTP host, port, encryption, username, and password from `.env` together. The sender address and the public app URL stay on the saved values when those are set.

## Verify image signatures

After `docker compose pull`, `install.sh` runs cosign against the pulled digest of `api`, `worker`, and `web`. Signatures are keyless, from GitHub Actions OIDC (`https://token.actions.githubusercontent.com`), for `.github/workflows/publish-images.yml`. By default the identity trusts `refs/heads/release/*`, `refs/heads/hotfix/*`, and SemVer tags `refs/tags/v*`. `refs/heads/dev` is accepted only with `--allow-dev` (or `OKKEY_COSIGN_ALLOW_DEV=1`). Postgres, Redis, and MinIO images are not signed by that workflow.

To check one image yourself after it has been pulled, use the same anchored identity regexp as `OKKEY_COSIGN_DEFAULT_IDENTITY_REGEXP` in [`deploy/docker/install.sh`](../deploy/docker/install.sh):

```bash
digest="$(docker image inspect --format '{{index .RepoDigests 0}}' ghcr.io/okkeyapp/api:1.0.0-beta.4)"
cosign verify \
  --certificate-identity-regexp '^https://github\.com/okkeyapp/okkey/\.github/workflows/publish-images\.yml@refs/(?:heads/release/[0-9A-Za-z._-]+|heads/hotfix/[0-9A-Za-z._-]+|tags/v[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)$' \
  --certificate-oidc-issuer 'https://token.actions.githubusercontent.com' \
  "$digest"
```

Repeat for `ghcr.io/okkeyapp/worker:1.0.0-beta.4` and `ghcr.io/okkeyapp/web:1.0.0-beta.4`.

`OKKEY_SKIP_COSIGN_VERIFY=1` skips the check and prints a warning. `OKKEY_SKIP_PULL=1` also skips it unless you set `OKKEY_FORCE_COSIGN_VERIFY=1`.

## First login

Open the URL the installer prints. The default is <http://localhost:8080>. The API health check on the same machine is <http://127.0.0.1:4000/health>.

On a self-hosted server, until setup is finished, open `/setup`. The screen title is **First-run setup**.

The installer prints a one-time setup code. If you do not have it, check the API logs. Enter the code in **Setup code** and choose **Continue**.

After 10 wrong attempts the code is locked. Restart the API service to unlock it:

```bash
cd ~/okkey
docker compose -p okkey -f docker-compose.prod.yml --env-file .env restart api
```

On a normal install the same installer code works again after the restart, because its hash is kept in `.env`. A new code appears in the API logs only if `.env` has no setup-code hash.

Wizard steps:

1. **Mail**. Choose a provider template or enter SMTP by hand. **Send test email** checks the server and turns mail on. You can skip mail with **Skip for now**.
2. **Server**. **Public app URL** is the public base URL used in email links. The same address is needed for invitations and the license.
3. **Workspace**. **Workspace name**, an optional logo or color, **Owner email**, **First name**, and **Last name (optional)**. You can add **Invite members (optional)**. Choose **Continue**.
4. **Master password**. Enter **Master password** and **Repeat master password**. The password is at least 12 characters, and the two fields must match. Choose **Register**.
5. **Recovery key**. Choose **Copy** or **Download PDF**, then **Finish setup**. The screen shows the key once. Anyone with the key can restore the vault. Okkey cannot show it again.

After **Finish setup**, **Vault is locked** opens. Enter your master password and choose **Unlock**.

The next account uses **Email confirmation**. With the default `EMAIL_PROVIDER=logger`, read the code from the worker logs:

```bash
cd ~/okkey
docker compose -p okkey -f docker-compose.prod.yml --env-file .env logs -f worker
```

Replace `okkey` if `OKKEY_INSTALL_DIR` is not `~/okkey`. The project name is the lowercase directory name.
