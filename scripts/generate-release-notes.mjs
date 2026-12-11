#!/usr/bin/env node
/**
 * Draft English release notes from Conventional Commit PR references, and
 * sync CHANGELOG.md from an approved docs/releases/v<version>.md.
 *
 * Usage:
 *   node scripts/generate-release-notes.mjs --from v1.0.0-beta.2 --to v1.0.0-beta.3 --version 1.0.0-beta.3
 *   node scripts/generate-release-notes.mjs --version 1.0.0-beta.3 --changelog
 *
 * Writes:
 *   - docs/releases/vX.Y.Z[-pre].md  (draft; refuse overwrite unless --force)
 *   - CHANGELOG.md                   (only with --changelog; markers for new sections)
 *
 * Does not create a GitHub Release, does not tag, and does not call the network.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { collectMigrationInfo } from "./release/migration-info.mjs";

const DEFAULT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PR_REPO = "https://github.com/okkeyapp/okkey";

const AREA_ORDER = [
  "Web",
  "API / self-host",
  "Deploy / images / CI",
  "Extension",
  "Docs",
  "Other",
];

const TYPE_SECTIONS = [
  { key: "feat", heading: "Features", empty: "_None in this range._" },
  { key: "fix", heading: "Fixes", empty: "_None in this range._" },
  { key: "security", heading: "Security", empty: "_None in this range._" },
  {
    key: "under_the_hood",
    heading: "Under the hood",
    empty: "_None in this range._",
  },
  { key: "other", heading: "Other", empty: "_None in this range._" },
];

const UNDER_THE_HOOD_TYPES = new Set([
  "chore",
  "ci",
  "build",
  "refactor",
  "perf",
  "test",
  "style",
  "docs",
]);

const CONVENTIONAL =
  /^(?<type>feat|fix|chore|docs|ci|test|refactor|perf|style|build|security)(?:\((?<scope>[^)]+)\))?(?<breaking>!)?:\s*(?<description>.+)$/i;

/**
 * Product SemVer → Chrome / Edge / AMO store number.
 * Mirrors apps/extension/src/lib/extensionStoreVersion.ts:
 *   X.Y.Z-beta.N → X.Y.Z.N
 *   X.Y.Z-rc.N   → X.Y.Z.(100+N)
 *   X.Y.Z        → X.Y.Z.1000
 */
export function productSemverToStoreVersion(semver) {
  const trimmed = String(semver).trim().replace(/^v/i, "");
  const match =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(beta|rc)\.([1-9]\d*))?$/.exec(
      trimmed,
    );
  if (!match) {
    throw new Error(
      `Unsupported product SemVer "${semver}". Expected X.Y.Z, X.Y.Z-beta.N, or X.Y.Z-rc.N.`,
    );
  }
  const major = match[1];
  const minor = match[2];
  const patch = match[3];
  const channel = match[4];
  if (!channel) return `${major}.${minor}.${patch}.1000`;
  const pre = Number(match[5]);
  if (!Number.isInteger(pre) || pre < 1 || pre > 99) {
    throw new Error(`Pre-release number must be in 1..99, got ${match[5]}.`);
  }
  const fourth = channel === "beta" ? pre : 100 + pre;
  return `${major}.${minor}.${patch}.${fourth}`;
}

export function normalizeVersion(version) {
  const raw = String(version).trim();
  if (!raw) throw new Error("version is required");
  return raw.startsWith("v") ? raw : `v${raw}`;
}

export function imageTagForVersion(version) {
  return normalizeVersion(version).replace(/^v/, "");
}

export function parseArgs(argv) {
  const out = {
    from: null,
    to: "HEAD",
    version: null,
    changelog: false,
    force: false,
    root: null,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--from") out.from = argv[++i];
    else if (a === "--to") out.to = argv[++i];
    else if (a === "--version") out.version = argv[++i];
    else if (a === "--changelog") out.changelog = true;
    else if (a === "--force") out.force = true;
    else if (a === "--root") out.root = argv[++i];
    else if (a === "--help" || a === "-h") {
      console.log(`Usage:
  node scripts/generate-release-notes.mjs --from <git-ref> --version <semver> [--to HEAD] [--force]
  node scripts/generate-release-notes.mjs --version <semver> --changelog

Options:
  --force       Overwrite an existing docs/releases/v<version>.md draft
  --changelog   Insert CHANGELOG.md from the approved docs/releases file
  --root <dir>  Repository root (tests / local overrides)`);
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }
  if (!out.version) throw new Error("--version is required");
  if (!out.changelog && !out.from) {
    throw new Error("--from is required unless --changelog is set");
  }
  return out;
}

export function extractPrNumbers(subject) {
  const numbers = [];
  const re = /\(#(\d+)\)/g;
  let m;
  while ((m = re.exec(subject)) !== null) {
    numbers.push(Number(m[1]));
  }
  return numbers;
}

export function isMergeSubject(subject) {
  return /^Merge (pull request|branch)\b/i.test(subject);
}

export function isReleaseChore(subject) {
  return /^chore:\s*release\b/i.test(subject);
}

export function parseConventional(subject) {
  const cleaned = subject.replace(/(\s*\(#\d+\))+\s*$/g, "").trim();
  const match = CONVENTIONAL.exec(cleaned);
  if (!match || !match.groups) {
    return {
      type: null,
      scope: null,
      breaking: false,
      description: cleaned,
      conventional: false,
    };
  }
  return {
    type: match.groups.type.toLowerCase(),
    scope: match.groups.scope ? match.groups.scope.toLowerCase() : null,
    breaking: Boolean(match.groups.breaking),
    description: match.groups.description.trim(),
    conventional: true,
  };
}

export function sectionKeyForCommit(parsed) {
  if (!parsed.conventional || !parsed.type) return "other";
  if (parsed.type === "security" || parsed.scope === "security") {
    return "security";
  }
  if (parsed.type === "feat") return "feat";
  if (parsed.type === "fix") return "fix";
  if (UNDER_THE_HOOD_TYPES.has(parsed.type)) return "under_the_hood";
  return "other";
}

export function areaForPaths(paths) {
  const counts = new Map(AREA_ORDER.map((name) => [name, 0]));
  for (const raw of paths) {
    const path = String(raw).replace(/\\/g, "/");
    let matched = "Other";
    if (path.startsWith("apps/web/") || path === "apps/web") matched = "Web";
    else if (
      path.startsWith("services/api/") ||
      path === "services/api" ||
      path.startsWith("services/worker/") ||
      path === "services/worker"
    ) {
      matched = "API / self-host";
    } else if (
      path.startsWith("deploy/") ||
      path === "deploy" ||
      path.startsWith(".github/") ||
      path === ".github"
    ) {
      matched = "Deploy / images / CI";
    } else if (path.startsWith("apps/extension/") || path === "apps/extension") {
      matched = "Extension";
    } else if (path.startsWith("docs/") || path === "docs") matched = "Docs";
    counts.set(matched, (counts.get(matched) || 0) + 1);
  }
  let best = "Other";
  let bestCount = -1;
  for (const area of AREA_ORDER) {
    const count = counts.get(area) || 0;
    if (count > bestCount) {
      best = area;
      bestCount = count;
    }
  }
  if (bestCount <= 0) return "Other";
  return best;
}

function git(root, args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export function listRangeCommits(root, from, to) {
  const range = `${from}..${to}`;
  const raw = git(root, [
    "log",
    "--pretty=format:%H%x09%P%x09%s",
    range,
  ]);
  if (!raw.trim()) return [];
  return raw
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [hash, parents, ...subjectParts] = line.split("\t");
      const subject = subjectParts.join("\t");
      const parentList = parents.trim() ? parents.trim().split(/\s+/) : [];
      return {
        hash,
        parents: parentList,
        subject,
        isMerge: parentList.length > 1,
      };
    });
}

export function commitPaths(root, hash) {
  const raw = git(root, [
    "diff-tree",
    "--no-commit-id",
    "--name-only",
    "-r",
    hash,
  ]);
  return raw
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Collect unique PRs from (#N) references in the range.
 * Dedupes by PR number (cherry-pick subjects may list (#A) (#B)).
 * Skips merge commits and "chore: release".
 */
export function collectPullRequests(root, from, to) {
  const commits = listRangeCommits(root, from, to);
  const byPr = new Map();

  for (const commit of commits) {
    if (commit.isMerge || isMergeSubject(commit.subject)) continue;
    if (isReleaseChore(commit.subject)) continue;
    const numbers = extractPrNumbers(commit.subject);
    if (numbers.length === 0) continue;

    const parsed = parseConventional(commit.subject);
    const paths = commitPaths(root, commit.hash);
    const area = areaForPaths(paths);
    const section = sectionKeyForCommit(parsed);

    for (const number of numbers) {
      if (byPr.has(number)) continue;
      byPr.set(number, {
        number,
        title: parsed.description || commit.subject,
        subject: commit.subject,
        hash: commit.hash,
        area,
        section,
        conventional: parsed.conventional,
        type: parsed.type,
        paths,
      });
    }
  }

  return [...byPr.values()].sort((a, b) => a.number - b.number);
}

function prLink(number) {
  return `[#${number}](${PR_REPO}/pull/${number})`;
}

function formatPrBullet(pr) {
  return `- ${pr.title} (${prLink(pr.number)})`;
}

function renderSectionBody(prs, emptyLabel) {
  if (prs.length === 0) return emptyLabel;
  const byArea = new Map(AREA_ORDER.map((name) => [name, []]));
  for (const pr of prs) {
    const list = byArea.get(pr.area) || byArea.get("Other");
    list.push(pr);
  }
  const blocks = [];
  for (const area of AREA_ORDER) {
    const items = byArea.get(area) || [];
    if (items.length === 0) continue;
    blocks.push(`**${area}**\n${items.map(formatPrBullet).join("\n")}`);
  }
  return blocks.join("\n\n");
}

export function fillTemplate(tpl, vars) {
  let out = tpl;
  for (const [k, v] of Object.entries(vars)) {
    out = out.split(`{{${k}}}`).join(v);
  }
  return out;
}

export function buildDraftMarkdown({
  template,
  versionDisplay,
  prevVersion,
  imageTag,
  storeVersion,
  from,
  to,
  prs,
  migrationInfo,
}) {
  const bySection = Object.fromEntries(TYPE_SECTIONS.map((s) => [s.key, []]));
  for (const pr of prs) {
    (bySection[pr.section] || bySection.other).push(pr);
  }

  const sectionBodies = {};
  for (const section of TYPE_SECTIONS) {
    sectionBodies[section.key] = renderSectionBody(
      bySection[section.key],
      section.empty,
    );
  }

  // Keep the published release shape: Features/Fixes/Security/Under the hood.
  // Non-conventional PRs are appended under "Under the hood" as **Other**.
  let underTheHood = sectionBodies.under_the_hood;
  if (sectionBodies.other && sectionBodies.other !== "_None in this range._") {
    if (underTheHood === "_None in this range._") {
      underTheHood = sectionBodies.other;
    } else {
      underTheHood = `${underTheHood}\n\n${sectionBodies.other}`;
    }
  }

  const intro = [
    `> **Draft, needs human review.** Generated from PR references in \`${from}..${to}\`.`,
    ``,
    `Okkey ${versionDisplay.replace(/^v/, "")} follows [${prevVersion}](${PR_REPO}/releases/tag/${prevVersion}). _Replace this introduction before publishing._`,
  ].join("\n");

  const dbRollback = migrationInfo.dbRollback ? "yes" : "no";

  return fillTemplate(template, {
    VERSION: versionDisplay,
    PREV_VERSION: prevVersion,
    IMAGE_TAG: imageTag,
    STORE_VERSION: storeVersion,
    LAST_MIGRATION: migrationInfo.lastMigration,
    MIN_UPGRADE_FROM: migrationInfo.minimumUpgradeFrom,
    DB_ROLLBACK: dbRollback,
    INTRO: intro,
    HIGHLIGHTS: "_Fill in after human review._",
    FEATURES: sectionBodies.feat,
    FIXES: sectionBodies.fix,
    SECURITY: sectionBodies.security,
    UNDER_THE_HOOD: underTheHood,
  });
}

export function draftPathFor(root, versionDisplay) {
  return join(root, "docs", "releases", `${versionDisplay}.md`);
}

export function writeReleaseDraft({ root, versionDisplay, body, force }) {
  const releasesDir = join(root, "docs", "releases");
  mkdirSync(releasesDir, { recursive: true });
  const path = draftPathFor(root, versionDisplay);
  if (existsSync(path) && !force) {
    throw new Error(
      `${path} already exists. Re-run with --force to overwrite the draft.`,
    );
  }
  writeFileSync(path, `${body.trim()}\n`, "utf8");
  return path;
}

const CHANGELOG_STOP_HEADINGS = new Set([
  "install",
  "upgrade",
  "extension",
  "docs",
]);

/**
 * Extract Highlights … Under the hood from an approved release notes file.
 * Install / Upgrade / Extension / Docs / Full Changelog are omitted.
 */
export function extractChangelogBody(releaseMarkdown) {
  const lines = releaseMarkdown.split(/\r?\n/);
  let start = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (/^#{2,3}\s+Highlights\b/i.test(lines[i])) {
      start = i;
      break;
    }
  }
  if (start === -1) {
    throw new Error(
      "Approved release notes must include a Highlights section for CHANGELOG sync.",
    );
  }

  const out = [];
  for (let i = start; i < lines.length; i += 1) {
    const line = lines[i];
    const heading = /^(#{2,3})\s+(.+?)\s*$/.exec(line);
    if (heading && i > start) {
      const title = heading[2].replace(/\s+/g, " ").trim().toLowerCase();
      if (CHANGELOG_STOP_HEADINGS.has(title)) break;
      if (/^\*\*Full Changelog\*\*/i.test(line)) break;
    }
    if (/^\*\*Full Changelog\*\*/i.test(line)) break;
    out.push(line);
  }

  while (out.length > 0 && out[out.length - 1].trim() === "") out.pop();
  const body = out.join("\n").trim();
  if (!body) {
    throw new Error("CHANGELOG body extracted from release notes is empty.");
  }
  return body;
}

function findUnmarkedVersionHeading(changelog, versionDisplay) {
  const escaped = versionDisplay.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^##\\s+${escaped}\\s*$`, "m");
  return re.test(changelog);
}

export function upsertChangelogSection({
  changelog,
  versionDisplay,
  sectionBody,
}) {
  const begin = `<!-- AUTO:BEGIN:${versionDisplay} -->`;
  const end = `<!-- AUTO:END:${versionDisplay} -->`;
  const block = `${begin}\n<a id="${versionDisplay}"></a>\n\n## ${versionDisplay}\n\n${sectionBody.trim()}\n${end}`;

  const start = changelog.indexOf(begin);
  const stop = changelog.indexOf(end);
  if (start !== -1 && stop !== -1 && stop > start) {
    const before = changelog.slice(0, start);
    const after = changelog.slice(stop + end.length).replace(/^\n*/, "\n");
    return `${before}${block}${after}`;
  }

  if (findUnmarkedVersionHeading(changelog, versionDisplay)) {
    throw new Error(
      `CHANGELOG.md already has an unmarked ## ${versionDisplay} section. Refusing to duplicate it.`,
    );
  }

  // Insert after the header / instructions, before the first ## version section.
  const firstSection = changelog.search(/\n##\s+v?\d/);
  if (firstSection === -1) {
    const base = changelog.trimEnd();
    return `${base}\n\n${block}\n`;
  }
  const before = changelog.slice(0, firstSection + 1);
  const after = changelog.slice(firstSection + 1);
  return `${before}${block}\n\n${after}`;
}

export function syncChangelogFromRelease({ root, versionDisplay }) {
  const releasePath = draftPathFor(root, versionDisplay);
  if (!existsSync(releasePath)) {
    throw new Error(
      `Missing approved release notes at ${releasePath}. Generate and review the draft first.`,
    );
  }
  const releaseMarkdown = readFileSync(releasePath, "utf8");
  const sectionBody = extractChangelogBody(releaseMarkdown);
  const changelogPath = join(root, "CHANGELOG.md");
  const existing = existsSync(changelogPath)
    ? readFileSync(changelogPath, "utf8")
    : `# Changelog\n\n`;
  const next = upsertChangelogSection({
    changelog: existing,
    versionDisplay,
    sectionBody,
  });
  writeFileSync(changelogPath, next.endsWith("\n") ? next : `${next}\n`, "utf8");
  return { changelogPath, releasePath };
}

export function run(argv = process.argv, options = {}) {
  const args = parseArgs(argv);
  const root = args.root || options.root || DEFAULT_ROOT;
  const versionDisplay = normalizeVersion(args.version);

  if (args.changelog) {
    const result = syncChangelogFromRelease({ root, versionDisplay });
    console.log(`Updated ${result.changelogPath} from ${result.releasePath}`);
    return { mode: "changelog", ...result, versionDisplay };
  }

  const prevVersion = normalizeVersion(args.from);
  const imageTag = imageTagForVersion(versionDisplay);
  const storeVersion = productSemverToStoreVersion(versionDisplay);
  const prs = collectPullRequests(root, args.from, args.to);
  const templatePath = join(root, "docs", "release-notes.template.md");
  if (!existsSync(templatePath)) {
    throw new Error(`Missing template at ${templatePath}`);
  }
  const template = readFileSync(templatePath, "utf8");
  const migrationsDir = join(root, "services", "api", "migrations");
  const fixturePath = join(
    root,
    "services",
    "api",
    "test",
    "fixtures",
    "previous-release-migrations.json",
  );
  const migrationInfo = collectMigrationInfo({ migrationsDir, fixturePath });
  const body = buildDraftMarkdown({
    template,
    versionDisplay,
    prevVersion,
    imageTag,
    storeVersion,
    from: args.from,
    to: args.to,
    prs,
    migrationInfo,
  });
  const path = writeReleaseDraft({
    root,
    versionDisplay,
    body,
    force: args.force,
  });

  const counts = Object.fromEntries(TYPE_SECTIONS.map((s) => [s.key, 0]));
  for (const pr of prs) counts[pr.section] = (counts[pr.section] || 0) + 1;

  console.log(`Wrote ${path}`);
  console.log(
    `PRs collected: ${prs.length} (feat=${counts.feat} fix=${counts.fix} security=${counts.security} under_the_hood=${counts.under_the_hood} other=${counts.other})`,
  );
  console.log(
    `Migrations: last=${migrationInfo.lastMigration}; minimum upgrade from=${migrationInfo.minimumUpgradeFrom}; DB rollback=${migrationInfo.dbRollback ? "yes" : "no"}`,
  );
  return { mode: "draft", path, prs, versionDisplay, counts, migrationInfo };
}

const isDirectRun =
  process.argv[1] &&
  fileURLToPath(import.meta.url) === process.argv[1];

if (isDirectRun) {
  try {
    run(process.argv);
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
