# Okkey

> **Mirror:** the GitHub repository is a read-only mirror. Primary development happens in Forgejo.

Okkey is a password manager you run on your own server. The browser encrypts vault items before they are stored. The source is open, under the [GNU Affero General Public License v3.0 or later](LICENSE), and development happens in this public repository.

Run Okkey when you want the server under your control, and when you want to read the code that handles your vault.

Documentation: [Russian](https://docs.okkey.io/) and [English](https://docs.okkey.io/en/).

The web app is available in English, Russian, German, French, Spanish, Brazilian Portuguese, and Dutch. The browser extension is available in the [Chrome Web Store](https://chromewebstore.google.com/detail/okkey/nfpenbabhggobikelncliiidopdfomnj); its UI uses the same languages.

## Status

[v1.0.0-beta.5](CHANGELOG.md#v1.0.0-beta.5) is the current public beta. It is not production-ready. An independent security audit has not been done. This beta improves browser extension autofill on multi-step login flows (#539) and adds the plugin audit event contract (#514). The browser extension is available in the [Chrome Web Store](https://chromewebstore.google.com/detail/okkey/nfpenbabhggobikelncliiidopdfomnj). Published container images are the web app, the API, and the worker.

## Vault key (since 1.0.0-beta.3)

The account vault key is the XOR of three 32-byte shares: a server share stored on the server, a device share, and a password share derived from the master password with Argon2id. Since 1.0.0-beta.3, the device share is stored on the server only as a hybrid envelope (X25519 + ML-KEM-768) for a key that stays on the device. The master password never leaves the device. A leak of the server database or a server backup is not enough to brute-force the master password offline. This does not protect against a fully compromised server that serves a substituted web client, or against malware on the device.

## Try the public demo

Try the Okkey web app without creating an account at [https://demo.okkey.io/](https://demo.okkey.io/). On the sign-in page, the demo email and master password are already filled in - just click Sign in.

Do not enter real passwords or personal secrets. The public demo is a shared sandbox.

## Quick start

You need Docker Engine 28.0 or newer, the Docker Compose plugin, and [cosign](https://docs.sigstore.dev/cosign/system_config/installation/) on your `PATH`. Full steps are in [docs/install.md](docs/install.md).

On tag v1.0.0-beta.5 the installer defaults `OKKEY_REF` to `v1.0.0-beta.5`. The command below pins the script, the files it downloads, and the container tag. Put the variables on the right side of `|`.

```bash
curl -fsSL https://raw.githubusercontent.com/okkeyapp/okkey/v1.0.0-beta.5/deploy/docker/install.sh \
  | OKKEY_REF=v1.0.0-beta.5 OKKEY_IMAGE_TAG=1.0.0-beta.5 bash
```

The installer asks for an email address and saves it as `OKKEY_SALES_EMAIL`. On a machine with no terminal, set that variable on the right side of `|` as well. The container tag `1.0.0-beta.5` is published when the git tag `v1.0.0-beta.5` is created.

When the installer finishes, open the printed web URL. The default is <http://localhost:8080>.

Self-host system updates: the Compose stack includes an `update-agent` service. An admin can apply a signed `.okpkg` from the release `feed.json` in the web UI. Details are in [docs/upgrade.md](docs/upgrade.md).

## What you can use

Names below are the English labels in the web app.

- **All items** in a **Personal vault**, organized with **Folders**
- Item types: **Login / Password**, **Secure note**, **Credit card**, **Personal data**, **Passport**, **Loyalty card**, **Vehicle**, **Travel booking**, **Secure files**, **API credentials**, **Database**, **Server**, **Wi-Fi router**, **Bank account**, **Crypto wallet**
- **Capsules** are encrypted records for secure sharing via email or chat. On a default self-hosted server, **Advanced settings** (**Views**, **Time**, **Access**, **Password**, **Approval**) show "Not available on your current plan"
- **Monitoring** calculates a security score from records you can access in the current workspace. Analysis runs locally
- **Tools**: **Generator** (**Password**, **Passphrase**, **Username**), **Import**, **Export**
- **Master password**, **PIN code**, and **Biometric unlock** on this browser
- Sign-in: **Email confirmation**, **Passkey**, **Hardware key**
- **Two-factor authentication** with an **Authenticator app** and **Backup codes**
- **Recovery key**
- **Create vault** for a shared vault, and inviting more workspace members (within plan quotas)

**Trusted devices** and **Trusted contacts** are unavailable in the web app. The restore screen says web recovery via a remote trusted device is not available yet, and interactive contact recovery in the web app is not available yet.

## How to help

Read [CONTRIBUTING.md](CONTRIBUTING.md) for local setup, tests, and pull requests. The community standard is [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

Bug reports, feature requests, and documentation issues use the templates in this repository. Report vulnerabilities in private, as described in [SECURITY.md](SECURITY.md). Do not open a public issue for a vulnerability.

## Documentation

- [User documentation](https://docs.okkey.io/) (Russian) and [English](https://docs.okkey.io/en/)
- [Install](docs/install.md)
- [Upgrade](docs/upgrade.md)
- [Backup and restore](docs/backup.md)
- [Security model](docs/security-model.md)
- [Security policy](SECURITY.md)
- [Changelog](CHANGELOG.md)
- [License](LICENSE)

