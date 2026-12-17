# Changelog

All notable changes come from the approved English release notes in
`docs/releases/v<version>.md` (same source as GitHub Release text). Draft with
`scripts/generate-release-notes.mjs`, review the file, then sync with
`--changelog`. Do not edit `AUTO:BEGIN` / `AUTO:END` blocks by hand.

To draft notes for the next tag:

```bash
node scripts/generate-release-notes.mjs --from v1.0.0-beta.4 --version 1.0.0-beta.5
node scripts/generate-release-notes.mjs --version 1.0.0-beta.5 --changelog
```

The first command writes `docs/releases/v1.0.0-beta.5.md` only. The second inserts
Highlights through Under the hood into this file. Do **not** publish a GitHub
Release or push a git tag from this script.

<!-- AUTO:BEGIN:v1.0.0-beta.5 -->
<a id="v1.0.0-beta.5"></a>

## v1.0.0-beta.5

Okkey 1.0.0-beta.5 follows [v1.0.0-beta.4](https://github.com/okkeyapp/okkey/releases/tag/v1.0.0-beta.4). This beta adds managed browser policy and self-hosted distribution for the browser extension, better autofill on multi-step login pages, and more reliable offline and isolated self-host updates. It also fixes CVE-2026-136270 (libc6) in the `api` and `worker` images. Back up before you upgrade.

### Highlights

- **Managed policy and self-hosted extension distribution.** Administrators can preset the Okkey server URL through browser policy and install the extension from their own server (#538, #542).
- **Better autofill.** Form and field classification and fixes for multi-step, single-page and iframe login flows (#400, #539).
- **Self-host updates.** The standard Compose file passes the license key to `api` and `update-agent` (#501), the full offline release archive can be uploaded (#533), and offline apply works for digest-pinned enterprise images (#537).
- **Security fix.** The `api` and `worker` images ship libc6 2.36-9+deb12u15, which fixes CVE-2026-136270 (#543).

### Features

**Web**
- TSK-85 desktop login, unlock and vault read ([#507](https://github.com/okkeyapp/okkey/pull/507))

**API / self-host**
- TSK-275 read-only shared vaults and lapse banners ([#471](https://github.com/okkeyapp/okkey/pull/471))
- TSK-486 resolve enterprise registry token before image pull ([#496](https://github.com/okkeyapp/okkey/pull/496))
- TSK-517 audit event contract for plugins ([#514](https://github.com/okkeyapp/okkey/pull/514))
- TSK-491 add onDevicePendingApproval plugin hook ([#517](https://github.com/okkeyapp/okkey/pull/517))
- TSK-543 require clientShare for plugin device auto-approval ([#519](https://github.com/okkeyapp/okkey/pull/519))

**Extension**
- TSK-19 autofill form/field classification ladder ([#400](https://github.com/okkeyapp/okkey/pull/400))
- TSK-120 managed policy and self-hosted distribution for the extension ([#538](https://github.com/okkeyapp/okkey/pull/538))
- TSK-121 autofill polish for complex login flows ([#539](https://github.com/okkeyapp/okkey/pull/539))

**Other**
- TSK-111 rewrite release notes template and generator ([#488](https://github.com/okkeyapp/okkey/pull/488))
- TSK-84 add Tauri desktop shell ([#502](https://github.com/okkeyapp/okkey/pull/502))
- TSK-499 desktop server URL, CORS and origin ([#506](https://github.com/okkeyapp/okkey/pull/506))
- TSK-81 add migration fields to release notes ([#515](https://github.com/okkeyapp/okkey/pull/515))

### Fixes

**Web**
- TSK-511 serve SPA with no-cache and immutable assets ([#509](https://github.com/okkeyapp/okkey/pull/509))
- TSK-514 avoid caching 404s for hashed web assets ([#513](https://github.com/okkeyapp/okkey/pull/513))
- TSK-482 refresh plan entitlements after license upload ([#525](https://github.com/okkeyapp/okkey/pull/525))
- TSK-480 clean markdown from multiline rich editor ([#529](https://github.com/okkeyapp/okkey/pull/529))
- TSK-616 bind device before authenticator enrollment offer ([#534](https://github.com/okkeyapp/okkey/pull/534))
- remount web routes when plan entitlements change ([#535](https://github.com/okkeyapp/okkey/pull/535))
- TSK-620 refresh plan-gated settings after license upload ([#536](https://github.com/okkeyapp/okkey/pull/536))

**API / self-host**
- attach registry pull credentials only to the allowed registry host ([#499](https://github.com/okkeyapp/okkey/pull/499))
- TSK-471 run capsule open queries on the transaction client ([#503](https://github.com/okkeyapp/okkey/pull/503))
- report LICENSE_KEY_MISSING when enterprise feed key is unset ([#504](https://github.com/okkeyapp/okkey/pull/504))
- TSK-265 harden replaceContainer rollback reliability ([#508](https://github.com/okkeyapp/okkey/pull/508))
- TSK-81 compute broken-probe migration number ([#518](https://github.com/okkeyapp/okkey/pull/518))
- TSK-541 refuse to start on a newer database schema ([#521](https://github.com/okkeyapp/okkey/pull/521))
- TSK-542 skip authenticator offer when 2FA enrollment is disabled ([#522](https://github.com/okkeyapp/okkey/pull/522))
- tighten unbound device lookup and trusted re-login bind ([#526](https://github.com/okkeyapp/okkey/pull/526))
- TSK-56 scope pending recovery binding to its session ([#527](https://github.com/okkeyapp/okkey/pull/527))
- TSK-483 resume setup after leaving on recovery key step ([#530](https://github.com/okkeyapp/okkey/pull/530))
- TSK-505 update agent stage logs and concise job errors ([#531](https://github.com/okkeyapp/okkey/pull/531))
- TSK-507 isolated update agent skips registry token and pins same-repo digest ([#532](https://github.com/okkeyapp/okkey/pull/532))
- TSK-506 accept full offline release archive upload ([#533](https://github.com/okkeyapp/okkey/pull/533))
- TSK-619 isolated apply of digest-pinned enterprise images ([#537](https://github.com/okkeyapp/okkey/pull/537))

**Deploy / images / CI**
- TSK-498 upload desktop Linux CI binary artifact ([#512](https://github.com/okkeyapp/okkey/pull/512))

**Extension**
- TSK-625 read managed policy reliably on first popup open ([#542](https://github.com/okkeyapp/okkey/pull/542), cherry-pick [#551](https://github.com/okkeyapp/okkey/pull/551))

**Other**
- TSK-553 escape formula-like values in CSV export ([#547](https://github.com/okkeyapp/okkey/pull/547))
- TSK-504 pass license key to api and update-agent ([#501](https://github.com/okkeyapp/okkey/pull/501))
- TSK-499 keep desktop API URL across webview reload ([#511](https://github.com/okkeyapp/okkey/pull/511))
- TSK-479 neutral icon for lost item link ([#528](https://github.com/okkeyapp/okkey/pull/528))

### Security

- The `api` and `worker` images upgrade libc6 to 2.36-9+deb12u15, which fixes CVE-2026-136270 ([#543](https://github.com/okkeyapp/okkey/pull/543)).

### Under the hood

**Web**
- cover recovery enroll retry, unlock PIN, personal vault ACL ([#523](https://github.com/okkeyapp/okkey/pull/523))

**API / self-host**
- cover shared vault read under lapsed enterprise license ([#510](https://github.com/okkeyapp/okkey/pull/510))

**Deploy / images / CI**
- add temporary libc6 exception for distroless base images ([#500](https://github.com/okkeyapp/okkey/pull/500))
- TSK-498 build desktop app in CI ([#505](https://github.com/okkeyapp/okkey/pull/505))

**Docs**
- link the extension in Chrome Web Store ([#524](https://github.com/okkeyapp/okkey/pull/524))

**Other**
- TSK-81 schema upgrade from previous release ([#469](https://github.com/okkeyapp/okkey/pull/469))
- TSK-19: dual A/B labeling + live corpus baseline ([#468](https://github.com/okkeyapp/okkey/pull/468))
- TSK-478: Ignore GHA cache export errors and retry digest push ([#520](https://github.com/okkeyapp/okkey/pull/520))
<!-- AUTO:END:v1.0.0-beta.5 -->

<a id="v1.0.0-beta.4"></a>

## v1.0.0-beta.4

_Released 2026-12-08._

Public beta after v1.0.0-beta.3. The browser extension is not part of this container release. Installer and image pins use `v1.0.0-beta.4` / `1.0.0-beta.4`. Sourced from `scripts/generate-release-notes.mjs --from v1.0.0-beta.3 --version 1.0.0-beta.4` against `dev`.

### Web

- Self-host first-run setup wizard, including UI redesign and setup follow-ups ([#370](https://github.com/okkeyapp/okkey/pull/370), [#455](https://github.com/okkeyapp/okkey/pull/455), [#409](https://github.com/okkeyapp/okkey/pull/409), [#430](https://github.com/okkeyapp/okkey/pull/430), [#431](https://github.com/okkeyapp/okkey/pull/431), [#456](https://github.com/okkeyapp/okkey/pull/456)).
- First-sign-in product tour and sidebar tips banner ([#369](https://github.com/okkeyapp/okkey/pull/369), [#372](https://github.com/okkeyapp/okkey/pull/372), [#405](https://github.com/okkeyapp/okkey/pull/405)).
- Permanent delete and empty trash for Recently deleted, with empty-trash control in the list footer ([#381](https://github.com/okkeyapp/okkey/pull/381), [#454](https://github.com/okkeyapp/okkey/pull/454)).
- Loyalty card, vehicle, and travel booking item categories ([#399](https://github.com/okkeyapp/okkey/pull/399)).
- UI translations for German, French, Spanish, Brazilian Portuguese, and Dutch, with locale coverage restored ([#402](https://github.com/okkeyapp/okkey/pull/402), [#448](https://github.com/okkeyapp/okkey/pull/448), [#374](https://github.com/okkeyapp/okkey/pull/374), [#436](https://github.com/okkeyapp/okkey/pull/436)).
- UI theme polish (accent themes, dark neutrals, theme tokens) ([#406](https://github.com/okkeyapp/okkey/pull/406)).
- Sign in with a linked login item ([#386](https://github.com/okkeyapp/okkey/pull/386)).
- Keep the vault key in memory only on web; derive biometric unlock from WebAuthn PRF ([#432](https://github.com/okkeyapp/okkey/pull/432), [#434](https://github.com/okkeyapp/okkey/pull/434)).
- Mobile viewport, auth layout, device-approval, and date/time picker fixes ([#373](https://github.com/okkeyapp/okkey/pull/373), [#377](https://github.com/okkeyapp/okkey/pull/377), [#396](https://github.com/okkeyapp/okkey/pull/396), [#371](https://github.com/okkeyapp/okkey/pull/371), [#393](https://github.com/okkeyapp/okkey/pull/393), [#408](https://github.com/okkeyapp/okkey/pull/408), [#375](https://github.com/okkeyapp/okkey/pull/375), [#380](https://github.com/okkeyapp/okkey/pull/380)).
- Passkey unlock and recovery follow-ups after device approval ([#385](https://github.com/okkeyapp/okkey/pull/385)).
- Stop the production web API base from falling back to localhost ([#383](https://github.com/okkeyapp/okkey/pull/383)).
- Item record fields and dark theme polish; default `FAVICON_PROVIDER` changed from `off` to `direct` (self-host upgrades: set `FAVICON_PROVIDER=off` explicitly if you relied on the old default) ([#473](https://github.com/okkeyapp/okkey/pull/473)).
- Setup wizard copy fixes for the Server step and lockout messaging ([#461](https://github.com/okkeyapp/okkey/pull/461)).
- Keep setup-wizard invitations as pending when email delivery is skipped ([#475](https://github.com/okkeyapp/okkey/pull/475)).
- Show the first-run setup wizard when opened via `127.0.0.1` as well as `localhost` ([#476](https://github.com/okkeyapp/okkey/pull/476)).
- Password generator and trash/purge strings in all UI languages ([#470](https://github.com/okkeyapp/okkey/pull/470)).
- Corrected Dutch UI strings ([#465](https://github.com/okkeyapp/okkey/pull/465)).
- Show installed version and short commit SHAs in the isolated System update window ([#457](https://github.com/okkeyapp/okkey/pull/457)).

### API / self-host

- Workspace invitations by link without email, including invite-link registration without an email code ([#368](https://github.com/okkeyapp/okkey/pull/368), [#395](https://github.com/okkeyapp/okkey/pull/395)).
- Enforce a single workspace on self-hosted instances ([#428](https://github.com/okkeyapp/okkey/pull/428)).
- Enforce shared vault and seat quotas atomically ([#442](https://github.com/okkeyapp/okkey/pull/442)).
- Rate limit and recipient allowlist for plugin outbound mail ([#446](https://github.com/okkeyapp/okkey/pull/446)).
- Harden device binding proof; accept only UUID guest ids; generate guest session ids with Web Crypto only ([#433](https://github.com/okkeyapp/okkey/pull/433), [#445](https://github.com/okkeyapp/okkey/pull/445), [#440](https://github.com/okkeyapp/okkey/pull/440)).
- Ensure fixed-window rate limit keys always expire ([#429](https://github.com/okkeyapp/okkey/pull/429)).
- License and enterprise plugin gating: live license flags, modules only after plugin confirm, scoped plugin config, safe update-feed redirects ([#443](https://github.com/okkeyapp/okkey/pull/443), [#435](https://github.com/okkeyapp/okkey/pull/435), [#449](https://github.com/okkeyapp/okkey/pull/449), [#398](https://github.com/okkeyapp/okkey/pull/398), [#379](https://github.com/okkeyapp/okkey/pull/379), [#387](https://github.com/okkeyapp/okkey/pull/387)).

### Deploy / images

- Align cosign verify image refs with Compose precedence; verify image signatures in the update agent ([#391](https://github.com/okkeyapp/okkey/pull/391), [#394](https://github.com/okkeyapp/okkey/pull/394)).
- Pin and bump web/edge nginx Alpine images (including 1.30.8 for the optional self-host proxy) ([#451](https://github.com/okkeyapp/okkey/pull/451), [#441](https://github.com/okkeyapp/okkey/pull/441), [#452](https://github.com/okkeyapp/okkey/pull/452)).
- Refresh OpenSSL (`libssl3`, `libcrypto3`) and busybox packages in the web runtime image; nginx stays 1.30.8 ([#464](https://github.com/okkeyapp/okkey/pull/464)).
- Docker Compose install defaults and published images pin `OKKEY_REF=v1.0.0-beta.4` and `OKKEY_IMAGE_TAG=1.0.0-beta.4`.
- If the trusted public key for core update packages has changed, replace `OKKEY_UPDATE_TRUSTED_PUBLIC_KEY` in the installation `.env` before applying a core package signed with the new key, then recreate `api` and `update-agent` with `docker compose -p okkey -f docker-compose.prod.yml --env-file .env up -d api update-agent`. A plain restart does not reload `.env`. A package signed with the previous key is not accepted after the replacement.
- The public key for verifying core update packages is now built in; an empty `OKKEY_UPDATE_TRUSTED_PUBLIC_KEY` uses it and a non-empty value overrides it. Installs upgrading from 1.0.0-beta.3 with the previous key in `.env` must clear it or set the new key, then recreate `api` and `update-agent` ([#485](https://github.com/okkeyapp/okkey/pull/485)).

### Extension (not in the container release)

- Sign in with in extension save and autofill ([#388](https://github.com/okkeyapp/okkey/pull/388)).
- Autofill for loyalty card, vehicle, and travel booking ([#401](https://github.com/okkeyapp/okkey/pull/401)).
- Offline unlock when the server is unreachable ([#447](https://github.com/okkeyapp/okkey/pull/447)).

### Docs / CI / license

- Public install and guide pins for beta.3, then docs links and UI language list ([#424](https://github.com/okkeyapp/okkey/pull/424), [#458](https://github.com/okkeyapp/okkey/pull/458)).
- License-gated enterprise modules on self-host; Core OpenAPI `GET /public/features` ([#437](https://github.com/okkeyapp/okkey/pull/437), [#450](https://github.com/okkeyapp/okkey/pull/450)).
- Plain AGPL-3.0 text in `LICENSE`, header moved to `NOTICE` ([#425](https://github.com/okkeyapp/okkey/pull/425)).
- PR image Trivy scan gate and least-privilege workflow permissions ([#382](https://github.com/okkeyapp/okkey/pull/382), [#439](https://github.com/okkeyapp/okkey/pull/439)).

<a id="v1.0.0-beta.3"></a>

## v1.0.0-beta.3

Public beta after v1.0.0-beta.2. The browser extension is not part of this release. Installer and image pins use `v1.0.0-beta.3` / `1.0.0-beta.3`.

- Device share of the account vault key is stored on the server only as a hybrid X25519 + ML-KEM-768 envelope for a key that stays on the device. A leak of the server database alone is not enough to brute-force the master password offline.
- Self-host system updates: Compose runs an `update-agent` service; an admin can apply a signed `.okpkg` from the GitHub Releases `feed.json` (or an uploaded offline package).
- Shared vaults and additional workspace members are available in Core (within plan quotas).
- Workspace owner can edit server SMTP and the public app URL in **Server mail** settings.
- Pending devices can be approved with a passkey (PRF wrap), including unlock follow-ups after approval.
- A newly chosen master password must be at least 12 characters.
- When outbound mail is not configured, self-host auth can use a login key / codes written to the worker logs.
- Hybrid ML-DSA-65 signatures (crypto profile v2) and related strict-mode shared-vault signature checks.
- Docker Compose install defaults and published images pin `OKKEY_REF=v1.0.0-beta.3` and `OKKEY_IMAGE_TAG=1.0.0-beta.3`.

<a id="v1.0.0-beta.2"></a>

## v1.0.0-beta.2

First public release. The browser extension is not part of this release.

- Docker Compose install from `deploy/docker/install.sh`. On tag v1.0.0-beta.2 the installer defaults `OKKEY_REF` to `v1.0.0-beta.2`.
- Published container images: `ghcr.io/okkeyapp/api`, `ghcr.io/okkeyapp/web`, and `ghcr.io/okkeyapp/worker`. The publish workflow signs those three images with cosign.
- The web app encrypts vault items in the browser and stores them through the API.
- A recovery key wraps the account vault key on the client. The server stores the wrapped key and a public possession key. A new browser proves the recovery key by signing a one-time challenge as a pending device.
