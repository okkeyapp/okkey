# README screenshots

Playwright capture for `docs/assets/readme/*.png`. Not part of `yarn test:browser` or CI browser-e2e.

## Prerequisites

Same stack as browser e2e (see `e2e/README.md`): empty catalog, API + web preview + Mailpit, `OKKEY_SETUP_CODE` aligned with the API.

## Capture

```bash
# from repo root, with API on :4000 and web preview on :4173
yarn screenshots:readme
```

Writes PNGs to `docs/assets/readme/` (`readme-<nn>-<scene>-{light,dark}.png`).

Viewport: **1440×900** at **deviceScaleFactor 1** so each frame stays under ~1 MB while matching a desktop README width.
