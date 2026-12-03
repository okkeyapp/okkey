# TSK-19 Dual-Annotator Agreement Report

Generated: 2026-12-03T20:05:00.000Z

## Status

Annotator B for live corpus pages is **empty and reserved for independent human labeling** (Petya). Machine-generated B labels from the previous pass were removed and must not be treated as dual labeling.

Synthetic fixtures retain dual A/B annotations for the CI metrics smoke path.

## Summary

- Corpus pages: **253**
- Pages with annotator A annotated: see `reports/baseline.json` / annotation files
- Pages with annotator B annotated (live sites): **0** (empty stubs awaiting human B)
- Fixture pages with dual A/B: **6**
- Field-role / page-kind kappa for live dual labeling: **n/a** until human B is committed

## Notes

- Corpus pages were reshot with Playwright Chromium into the gitignored `cache/` (HTML + screenshot + snapshots). Third-party HTML/screenshots are never committed.
- Headed retry passes (Chromium `headless: false` under xvfb) re-attempted blocked/timeout/error pages and captured pages with zero visible inputs; pages that already had visible inputs were left untouched, and previously good captures are preserved if a retry would demote them.
- Annotator A files were preserved (not rewritten from hints during the reshoot).
- Blind labeling pack for annotator B is produced outside git (screenshot + empty B template with blank `pageKind` per rendered page; no A labels).
- Schema has no adjudicated/gold field.

## Disagreements

_Not applicable until human annotator B labels are committed._
