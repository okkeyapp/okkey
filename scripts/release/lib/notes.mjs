/**
 * Draft bilingual release notes for the prepare report (never published).
 * Prefers merged PR titles; falls back to Conventional Commit subjects like
 * scripts/generate-release-notes.mjs.
 */

import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { listMergedPrTitles } from "./github.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");

/**
 * @param {string[]} subjects
 */
export function classifySubjects(subjects) {
  const feat = [];
  const fix = [];
  const other = [];
  for (const s of subjects) {
    if (/^(feat)(\(.+\))?!?:/i.test(s)) feat.push(s);
    else if (/^(fix)(\(.+\))?!?:/i.test(s)) fix.push(s);
    else other.push(s);
  }
  return { feat, fix, other };
}

/**
 * @param {string} from
 * @param {string} to
 * @param {{ cwd?: string }} [opts]
 */
export function gitLogSubjects(from, to, opts = {}) {
  const cwd = opts.cwd || ROOT;
  const raw = execFileSync("git", ["log", "--pretty=format:%s", `${from}..${to}`], {
    cwd,
    encoding: "utf8",
  });
  return raw
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * @param {string[]} lines
 * @param {string} emptyLabel
 */
function bullets(lines, emptyLabel) {
  if (lines.length === 0) return `- ${emptyLabel}`;
  return lines.map((l) => `- ${l}`).join("\n");
}

/**
 * @param {{
 *   version: string,
 *   fromRef: string | null,
 *   toRef: string,
 *   owner?: string,
 *   repo?: string,
 *   token?: string | null,
 *   fetchImpl?: Function,
 *   cwd?: string,
 * }} args
 */
export async function buildReleaseNotesDraft(args) {
  const versionDisplay = args.version.startsWith("v")
    ? args.version
    : `v${args.version}`;
  let titles = [];
  let source = "none";

  if (args.fromRef) {
    const prs = await listMergedPrTitles({
      owner: args.owner || "okkeyapp",
      repo: args.repo || "okkey",
      fromRef: args.fromRef,
      toSha: args.toRef,
      token: args.token,
      fetchImpl: args.fetchImpl,
    });
    if (prs.titles.length > 0) {
      titles = prs.titles;
      source = "merged PR titles";
    } else {
      try {
        titles = gitLogSubjects(args.fromRef, args.toRef, { cwd: args.cwd });
        source = "git commit subjects (generate-release-notes style)";
      } catch {
        titles = [];
        source = prs.error
          ? `unavailable (${prs.error})`
          : "unavailable";
      }
    }
  }

  const { feat, fix, other } = classifySubjects(titles);
  const noneEn = "_None in this range._";
  const noneRu = "_Нет в этом диапазоне._";

  const draft = `> **DRAFT** — for human edit only. Do not publish this block as a GitHub Release.

### Source
- Range: \`${args.fromRef ?? "(no previous tag)"}\` → \`${args.toRef}\`
- Titles from: ${source}

## English

### What's new
${bullets(feat, noneEn)}

### Fixes
${bullets(fix, noneEn)}

### Other changes
${bullets(other, noneEn)}

## Русский

### Что нового
${bullets(feat, noneRu)}

### Исправления
${bullets(fix, noneRu)}

### Прочие изменения
${bullets(other, noneRu)}

_Version label: ${versionDisplay}_
`;

  return { draft, titles, source, feat, fix, other };
}
