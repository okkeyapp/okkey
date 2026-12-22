<!--
Okkey release notes template (English).
Used by scripts/generate-release-notes.mjs to draft docs/releases/v<version>.md.
The approved file is the single source for public notes and CHANGELOG sections.
Do not paste private enterprise or security-issue details into the public notes.
-->

# Okkey {{VERSION}}

{{INTRO}}

### Highlights

{{HIGHLIGHTS}}

## Features

{{FEATURES}}

## Fixes

{{FIXES}}

## Security

{{SECURITY}}

## Under the hood

{{UNDER_THE_HOOD}}

## Install

```bash
curl -fsSL https://raw.githubusercontent.com/okkeyapp/okkey/{{VERSION}}/deploy/docker/install.sh \
  | OKKEY_REF={{VERSION}} OKKEY_IMAGE_TAG={{IMAGE_TAG}} bash
```

## Upgrade

- Last migration: `{{LAST_MIGRATION}}`
- Minimum version you can upgrade from: `{{MIN_UPGRADE_FROM}}`
- DB rollback: {{DB_ROLLBACK}}

```bash
cd ~/okkey
sed -i 's/^OKKEY_IMAGE_TAG=.*/OKKEY_IMAGE_TAG={{IMAGE_TAG}}/' .env
curl -fsSL -o docker-compose.prod.yml \
  https://raw.githubusercontent.com/okkeyapp/okkey/{{VERSION}}/deploy/docker/docker-compose.prod.yml
docker compose -p okkey -f docker-compose.prod.yml --env-file .env pull
docker compose -p okkey -f docker-compose.prod.yml --env-file .env up -d
```

## Extension

The product SemVer of this release is `{{VERSION}}`. The store number for the browser extension, when it is published, is `{{STORE_VERSION}}`. This GitHub Release does not attach an extension zip.

## Docs

- [Install](https://github.com/okkeyapp/okkey/blob/{{VERSION}}/docs/install.md)
- [Upgrade](https://github.com/okkeyapp/okkey/blob/{{VERSION}}/docs/upgrade.md)
- [Security model](https://github.com/okkeyapp/okkey/blob/{{VERSION}}/docs/security-model.md)
- [Backup](https://github.com/okkeyapp/okkey/blob/{{VERSION}}/docs/backup.md)

**Full Changelog**: https://github.com/okkeyapp/okkey/compare/{{PREV_VERSION}}...{{VERSION}}
