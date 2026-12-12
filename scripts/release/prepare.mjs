#!/usr/bin/env node
/**
 * Release preparation report (stops before tagging).
 *
 * Usage:
 *   node scripts/release/prepare.mjs --ref release/1.0.0-beta.4 --version 1.0.0-beta.4
 *   node scripts/release/prepare.mjs --ref v1.0.0-beta.3 --version 1.0.0-beta.3 --previous-tag v1.0.0-beta.2
 *
 * Reads GITHUB_TOKEN / GH_TOKEN for GitHub API (read-only). Never prints the token.
 * Does not create tags, GitHub Releases, or move image tags.
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  aggregateChecklist,
  renderJsonReport,
  renderMarkdownReport,
} from "./lib/report.mjs";
import {
  collectCiStatus,
  parseRepoFromRemote,
  readGithubToken,
} from "./lib/github.mjs";
import { inspectCandidateImages } from "./lib/images.mjs";
import { buildReleaseNotesDraft } from "./lib/notes.mjs";
import {
  checkDevStaysPlaceholder,
  checkReleaseBranchVersion,
} from "./lib/version.mjs";
import {
  collectMigrationInfo,
  resolveUpgradeTestCheck,
} from "./lib/migrations.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

/**
 * @param {string[]} argv
 */
export function parseArgs(argv) {
  const out = {
    ref: null,
    version: null,
    previousTag: null,
    outDir: ROOT,
    smokeReport: null,
    help: false,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--ref") out.ref = argv[++i];
    else if (a === "--version") out.version = argv[++i];
    else if (a === "--previous-tag") out.previousTag = argv[++i];
    else if (a === "--out-dir") out.outDir = resolve(argv[++i]);
    else if (a === "--smoke-report") out.smokeReport = resolve(argv[++i]);
    else if (a === "--help" || a === "-h") out.help = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  return out;
}

/**
 * @param {string} ref
 * @param {{ cwd?: string }} [opts]
 */
export function resolveCandidateSha(ref, opts = {}) {
  const cwd = opts.cwd || ROOT;
  return execFileSync("git", ["rev-parse", `${ref}^{commit}`], {
    cwd,
    encoding: "utf8",
  }).trim();
}

/**
 * Prefer an explicit previous tag; otherwise the latest v* tag before candidate.
 * @param {string} candidateSha
 * @param {string | null} explicit
 * @param {{ cwd?: string }} [opts]
 */
export function resolvePreviousTag(candidateSha, explicit, opts = {}) {
  if (explicit) {
    return explicit.startsWith("v") ? explicit : `v${explicit}`;
  }
  const cwd = opts.cwd || ROOT;
  try {
    const tag = execFileSync(
      "git",
      ["describe", "--tags", "--abbrev=0", "--match", "v*", `${candidateSha}^`],
      { cwd, encoding: "utf8" },
    ).trim();
    return tag || null;
  } catch {
    return null;
  }
}

/**
 * @returns {{ id: string, title: string, status: "no data yet", link: null, detail: string, manual: true, blocking: false }[]}
 */
export function manualQaItems() {
  return [
    {
      id: "manual-qa-web",
      title: "Manual QA — web regression",
      status: /** @type {const} */ ("no data yet"),
      link: null,
      detail: "Unchecked until a human attaches evidence link",
      manual: true,
      blocking: false,
    },
    {
      id: "manual-qa-extension",
      title: "Manual QA — extension regression",
      status: /** @type {const} */ ("no data yet"),
      link: null,
      detail: "Unchecked until a human attaches evidence link",
      manual: true,
      blocking: false,
    },
  ];
}

/**
 * @param {{
 *   ref: string,
 *   version: string,
 *   previousTag?: string | null,
 *   outDir?: string,
 *   smokeReport?: string | null,
 *   cwd?: string,
 *   token?: string | null,
 *   fetchImpl?: Function,
 *   inspectImages?: typeof inspectCandidateImages,
 * }} args
 */
export async function prepareReleaseReport(args) {
  const cwd = args.cwd || ROOT;
  const version = String(args.version).replace(/^v/, "");
  const candidateSha = resolveCandidateSha(args.ref, { cwd });
  const previousTag = resolvePreviousTag(
    candidateSha,
    args.previousTag ?? null,
    { cwd },
  );
  const remote = (() => {
    try {
      return execFileSync("git", ["remote", "get-url", "origin"], {
        cwd,
        encoding: "utf8",
      }).trim();
    } catch {
      return process.env.GITHUB_REPOSITORY || "okkeyapp/okkey";
    }
  })();
  const { owner, repo } = parseRepoFromRemote(remote);
  const token = args.token !== undefined ? args.token : readGithubToken();

  /** @type {import("./lib/report.mjs").ChecklistItem[]} */
  const items = [];

  const ci = await collectCiStatus({
    owner,
    repo,
    sha: candidateSha,
    token,
    fetchImpl: args.fetchImpl,
  });
  items.push({
    id: "ci",
    title: "CI status (candidate SHA)",
    status: ci.status,
    link: ci.link,
    detail: ci.detail,
    blocking: true,
  });

  const inspect = args.inspectImages || inspectCandidateImages;
  const imageResults = inspect({ version, sha: candidateSha });
  for (const img of imageResults) {
    items.push({
      id: `image-${img.service}`,
      title: `Container image ${img.service} (${img.tag})`,
      status: img.status,
      link: img.link,
      detail: img.detail,
      blocking: true,
    });
  }
  const imagesOverall =
    imageResults.every((r) => r.status === "PASS")
      ? "PASS"
      : imageResults.some((r) => r.status === "FAIL")
        ? "FAIL"
        : "no data yet";
  items.push({
    id: "images",
    title: "Container images (signature / SBOM / provenance / OCI labels)",
    status: imagesOverall,
    link: imageResults[0]?.link || null,
    detail: imageResults.map((r) => `${r.service}:${r.status}`).join(", "),
    blocking: true,
  });

  const migrations = collectMigrationInfo({
    previousTag,
    candidateRef: args.ref,
    candidateSha,
    cwd,
    owner,
    repo,
  });
  items.push({
    id: "migrations",
    title: "Migrations delta vs previous tag",
    status: migrations.status,
    link: migrations.link,
    detail: migrations.detail,
    blocking: true,
  });

  const upgradeTest = resolveUpgradeTestCheck({
    owner,
    repo,
    sha: candidateSha,
    runs: ci.runs,
  });
  items.push({
    id: "migrations-upgrade-test",
    title: "Upgrade test from previous published tag (migrations-upgrade-test)",
    status: upgradeTest.status,
    link: upgradeTest.link,
    detail: upgradeTest.detail,
    // FAIL blocks; "no data yet" does not (check may not have started).
    // Never PASS without a check-run link.
    blocking: upgradeTest.status === "FAIL",
  });

  const versionCheck = checkReleaseBranchVersion({
    candidateRef: args.ref,
    targetVersion: version,
    candidateSha,
    cwd,
  });
  items.push({
    id: "version-bump",
    title: "package.json version matches target on candidate (not branch name alone)",
    status: versionCheck.status,
    link: versionCheck.link,
    detail:
      versionCheck.status === "FAIL"
        ? `${versionCheck.detail} (release branch cut must bump root package.json; matching the branch name alone is not enough)`
        : versionCheck.detail,
    blocking: true,
  });

  const devVersion = checkDevStaysPlaceholder({ cwd });
  items.push({
    id: "dev-version",
    title: "dev stays package.json 0.0.1",
    status: devVersion.status,
    link: devVersion.link,
    detail: devVersion.detail,
    blocking: false,
  });

  const notes = await buildReleaseNotesDraft({
    version,
    fromRef: previousTag,
    toRef: candidateSha,
    owner,
    repo,
    token,
    fetchImpl: args.fetchImpl,
    cwd,
  });
  items.push({
    id: "release-notes-draft",
    title: "Release notes draft (RU + EN) embedded below",
    status: /** @type {const} */ ("PASS"),
    link: `https://github.com/${owner}/${repo}/compare/${encodeURIComponent(previousTag || "v0.0.0")}...${candidateSha}`,
    detail: `DRAFT generated from ${notes.source}; human must edit before publish`,
    blocking: false,
  });

  items.push(...manualQaItems());

  /** @type {object | null} */
  let smoke = null;
  if (args.smokeReport && existsSync(args.smokeReport)) {
    smoke = JSON.parse(readFileSync(args.smokeReport, "utf8"));
    const smokeStatus = smoke.ok ? "PASS" : "FAIL";
    items.push({
      id: "clean-install-smoke",
      title: "Clean-install / upgrade smoke",
      status: smokeStatus,
      link: smoke.link || smoke.html_url || null,
      detail: smoke.detail || smoke.summary || JSON.stringify(smoke).slice(0, 300),
      blocking: true,
    });
  } else {
    items.push({
      id: "clean-install-smoke",
      title: "Clean-install / upgrade smoke",
      status: /** @type {const} */ ("no data yet"),
      link: null,
      detail:
        "Run scripts/release/clean-install-smoke.mjs and pass --smoke-report, or use release-prepare.yml",
      blocking: false,
    });
  }

  const generatedAt = new Date().toISOString();
  const report = {
    version,
    candidateRef: args.ref,
    candidateSha,
    previousTag,
    generatedAt,
    items,
    releaseNotesDraft: notes.draft,
    extra: {
      images: imageResults,
      migrations,
      smoke,
      owner,
      repo,
    },
  };

  const outDir = args.outDir || ROOT;
  mkdirSync(outDir, { recursive: true });
  const base = `release-prep-${version}`;
  const mdPath = join(outDir, `${base}.md`);
  const jsonPath = join(outDir, `${base}.json`);
  writeFileSync(mdPath, renderMarkdownReport(report), "utf8");
  writeFileSync(jsonPath, renderJsonReport(report), "utf8");

  const agg = aggregateChecklist(items);
  return { report, mdPath, jsonPath, ok: agg.ok, aggregate: agg };
}

function printHelp() {
  console.log(`Usage: node scripts/release/prepare.mjs --ref <git-ref> --version <semver> [options]

Options:
  --previous-tag <tag>   Previous published tag (default: git describe)
  --out-dir <dir>        Output directory (default: repo root)
  --smoke-report <path>  Optional JSON from clean-install-smoke.mjs
  --help                 Show this help

Never creates tags, GitHub Releases, or moves image tags.
Requires GITHUB_TOKEN or GH_TOKEN for CI / PR title lookups (read-only).`);
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help) {
    printHelp();
    process.exit(0);
  }
  if (!args.ref || !args.version) {
    printHelp();
    throw new Error("--ref and --version are required");
  }

  const result = await prepareReleaseReport({
    ref: args.ref,
    version: args.version,
    previousTag: args.previousTag,
    outDir: args.outDir,
    smokeReport: args.smokeReport,
  });

  console.log(`Wrote ${result.mdPath}`);
  console.log(`Wrote ${result.jsonPath}`);
  console.log(
    result.ok
      ? "Blocking checks: OK (no FAIL)"
      : `Blocking checks FAILED: ${result.aggregate.failed.map((i) => i.id).join(", ")}`,
  );
  if (!result.ok) process.exit(1);
}

const isDirect =
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isDirect) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  });
}
