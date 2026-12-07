# Release note drafts

Public release notes are English-only. The approved file
`docs/releases/v<version>.md` is the single source for GitHub Release text and
for the matching `CHANGELOG.md` section.

## Draft from git history

```bash
node scripts/generate-release-notes.mjs \
  --from v1.0.0-beta.3 \
  --to HEAD \
  --version 1.0.0-beta.4
```

This writes `docs/releases/v1.0.0-beta.4.md` marked **draft, needs human review**.
The generator collects PR numbers from `(#N)` in commit subjects, groups them by
touched paths and Conventional Commit type, and fills Install / Upgrade /
Extension / Full Changelog from the template. It does **not** overwrite an
existing draft unless you pass `--force`. It does not tag, call `gh`, or publish.

## Sync CHANGELOG after review

After the draft is approved:

```bash
node scripts/generate-release-notes.mjs --version 1.0.0-beta.4 --changelog
```

That inserts Highlights through Under the hood into `CHANGELOG.md` (no
Install / Upgrade / Docs). New sections use `AUTO:BEGIN` / `AUTO:END` markers so
re-runs stay idempotent. An existing unmarked section for the same version is
refused so hand-written history is not duplicated.
