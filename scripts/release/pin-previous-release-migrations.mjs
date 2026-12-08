#!/usr/bin/env node
/**
 * Pin the migration file list (+ content hashes) from the latest published
 * release tag into a fixture consumed by the schema upgrade integration test.
 *
 * The test must not call git at runtime; refresh this fixture after each
 * published release (and before merging migrations that assume that baseline).
 *
 * Usage:
 *   node scripts/release/pin-previous-release-migrations.mjs
 *   node scripts/release/pin-previous-release-migrations.mjs --tag v1.0.0-beta.3
 *   node scripts/release/pin-previous-release-migrations.mjs --dry-run
 *
 * Writes:
 *   services/api/test/fixtures/previous-release-migrations.json
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, "../..");
export const DEFAULT_FIXTURE_PATH = join(
  REPO_ROOT,
  "services/api/test/fixtures/previous-release-migrations.json",
);
const MIGRATIONS_PREFIX = "services/api/migrations/";
const RELEASE_TAG_RE = /^v\d/;

/**
 * @typedef {{ major: number, minor: number, patch: number, prerelease: Array<string|number>|null }} ParsedSemVer
 */

/**
 * @param {string} tag
 * @returns {ParsedSemVer | null}
 */
export function parseReleaseTag(tag) {
  const match = /^v(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/.exec(tag);
  if (!match) {
    return null;
  }
  const prerelease = match[4]
    ? match[4].split(".").map((part) => (/^\d+$/.test(part) ? Number(part) : part))
    : null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease,
  };
}

/**
 * SemVer order: higher core version wins; a release without prerelease beats
 * the same X.Y.Z with any prerelease (1.0.0 > 1.0.0-beta.3).
 * @param {string} left
 * @param {string} right
 * @returns {number}
 */
export function compareReleaseTags(left, right) {
  const a = parseReleaseTag(left);
  const b = parseReleaseTag(right);
  if (!a && !b) {
    return left.localeCompare(right);
  }
  if (!a) {
    return -1;
  }
  if (!b) {
    return 1;
  }
  if (a.major !== b.major) {
    return a.major - b.major;
  }
  if (a.minor !== b.minor) {
    return a.minor - b.minor;
  }
  if (a.patch !== b.patch) {
    return a.patch - b.patch;
  }
  if (a.prerelease === null && b.prerelease === null) {
    return 0;
  }
  if (a.prerelease === null) {
    return 1;
  }
  if (b.prerelease === null) {
    return -1;
  }
  const len = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < len; i += 1) {
    const leftPart = a.prerelease[i];
    const rightPart = b.prerelease[i];
    if (leftPart === undefined) {
      return -1;
    }
    if (rightPart === undefined) {
      return 1;
    }
    if (leftPart === rightPart) {
      continue;
    }
    if (typeof leftPart === "number" && typeof rightPart === "number") {
      return leftPart - rightPart;
    }
    if (typeof leftPart === "number") {
      return -1;
    }
    if (typeof rightPart === "number") {
      return 1;
    }
    const cmp = String(leftPart).localeCompare(String(rightPart));
    if (cmp !== 0) {
      return cmp;
    }
  }
  return 0;
}

/**
 * @param {string[]} tags
 * @returns {string}
 */
export function pickLatestReleaseTag(tags) {
  const releaseTags = tags.filter((tag) => RELEASE_TAG_RE.test(tag) && parseReleaseTag(tag));
  if (releaseTags.length === 0) {
    throw new Error("no published v* release tags found");
  }
  return releaseTags.reduce((best, tag) =>
    compareReleaseTags(tag, best) > 0 ? tag : best,
  );
}

/**
 * @param {string} cwd
 * @returns {string[]}
 */
export function listGitTags(cwd = REPO_ROOT) {
  const raw = execFileSync("git", ["tag", "-l", "v*"], {
    cwd,
    encoding: "utf8",
  });
  return raw
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * @param {string} tag
 * @param {string} cwd
 * @returns {string[]}
 */
export function listMigrationFilenamesAtTag(tag, cwd = REPO_ROOT) {
  const raw = execFileSync(
    "git",
    ["ls-tree", "-r", "--name-only", tag, "--", MIGRATIONS_PREFIX],
    { cwd, encoding: "utf8" },
  );
  return raw
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith(MIGRATIONS_PREFIX))
    .map((line) => line.slice(MIGRATIONS_PREFIX.length))
    .filter((name) => /^\d{4}_.+\.sql$/i.test(name))
    .sort((left, right) => left.localeCompare(right));
}

/**
 * @param {string} tag
 * @param {string} filename
 * @param {string} cwd
 * @returns {string}
 */
export function sha256MigrationAtTag(tag, filename, cwd = REPO_ROOT) {
  const content = execFileSync("git", ["show", `${tag}:${MIGRATIONS_PREFIX}${filename}`], {
    cwd,
    encoding: "buffer",
    maxBuffer: 16 * 1024 * 1024,
  });
  return createHash("sha256").update(content).digest("hex");
}

/**
 * @param {{ releaseTag: string, migrations: Array<{ filename: string, sha256: string }>, generatedAt?: string }} input
 */
export function buildPreviousReleaseFixture(input) {
  return {
    releaseTag: input.releaseTag,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    refreshCommand: "node scripts/release/pin-previous-release-migrations.mjs",
    note:
      "Pinned migration list from the latest published release tag. Refresh after each release. The upgrade test fails if any pinned file's content changed on the current branch (applied migrations must be immutable).",
    migrations: input.migrations,
  };
}

/**
 * @param {string[]} argv
 */
export function parsePinArgs(argv) {
  const out = {
    tag: null,
    dryRun: false,
    fixturePath: DEFAULT_FIXTURE_PATH,
    help: false,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      out.help = true;
    } else if (arg === "--dry-run") {
      out.dryRun = true;
    } else if (arg === "--tag") {
      const value = argv[++i];
      if (!value) {
        throw new Error("--tag requires a value");
      }
      out.tag = value;
    } else if (arg === "--out") {
      const value = argv[++i];
      if (!value) {
        throw new Error("--out requires a path");
      }
      out.fixturePath = resolve(value);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return out;
}

function printHelp() {
  console.log(`Usage: node scripts/release/pin-previous-release-migrations.mjs [--tag <vX.Y.Z[-pre]>] [--out <path>] [--dry-run]

Selects the highest published v* release tag (or --tag), lists
services/api/migrations/*.sql at that tag, and writes sha256 pins to:
  services/api/test/fixtures/previous-release-migrations.json

Refresh after publishing a release so CI upgrades from that schema.`);
}

/**
 * @param {string[]} argv
 * @param {{ cwd?: string, log?: (text: string) => void }} [io]
 * @returns {number}
 */
export function runPinPreviousReleaseMigrationsCli(argv, io = {}) {
  const cwd = io.cwd ?? REPO_ROOT;
  const log = io.log ?? ((text) => process.stdout.write(text));
  const args = parsePinArgs(argv);
  if (args.help) {
    printHelp();
    return 0;
  }

  const releaseTag = args.tag ?? pickLatestReleaseTag(listGitTags(cwd));
  if (!parseReleaseTag(releaseTag)) {
    throw new Error(`not a release tag: ${releaseTag}`);
  }

  const filenames = listMigrationFilenamesAtTag(releaseTag, cwd);
  if (filenames.length === 0) {
    throw new Error(`no migration files at ${releaseTag}`);
  }

  const migrations = filenames.map((filename) => ({
    filename,
    sha256: sha256MigrationAtTag(releaseTag, filename, cwd),
  }));

  const fixture = buildPreviousReleaseFixture({ releaseTag, migrations });
  const json = `${JSON.stringify(fixture, null, 2)}\n`;

  if (args.dryRun) {
    log(json);
    return 0;
  }

  mkdirSync(dirname(args.fixturePath), { recursive: true });
  writeFileSync(args.fixturePath, json, "utf8");
  log(
    `pinned ${migrations.length} migrations from ${releaseTag} → ${args.fixturePath}\n`,
  );
  return 0;
}

const isDirectRun =
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isDirectRun) {
  try {
    process.exitCode = runPinPreviousReleaseMigrationsCli(process.argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
