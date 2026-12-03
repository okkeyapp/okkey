/**
 * Migration delta helpers for release preparation.
 *
 * Reports SQL migrations added between a previous published tag and a candidate
 * ref, plus a pointer to the API upgrade test that exercises upgrades from the
 * previous baseline.
 */

import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const MIGRATIONS_DIR = join(ROOT, "services/api/migrations");
const UPGRADE_TEST_FILE =
  "services/api/test/migrations-unique-numbers.test.ts";

/** Known last migration filenames shipped with published tags. */
export const TAG_LAST_MIGRATION = {
  "v1.0.0-beta.2": "0043_recovery_possession.sql",
  "1.0.0-beta.2": "0043_recovery_possession.sql",
};

/**
 * @param {string} tag
 */
export function normalizeTag(tag) {
  const t = String(tag || "").trim();
  if (!t) return null;
  return t.startsWith("v") ? t : `v${t}`;
}

/**
 * @param {{ cwd?: string }} [opts]
 * @returns {string[]}
 */
export function listLocalMigrationFiles(opts = {}) {
  const dir = opts.cwd ? join(opts.cwd, "services/api/migrations") : MIGRATIONS_DIR;
  return readdirSync(dir)
    .filter((name) => /^\d{4}_.+\.sql$/.test(name))
    .sort((a, b) => a.localeCompare(b));
}

/**
 * @param {string} ref
 * @param {{ cwd?: string }} [opts]
 * @returns {string[]}
 */
export function listMigrationFilesAtRef(ref, opts = {}) {
  const cwd = opts.cwd || ROOT;
  const raw = execFileSync(
    "git",
    ["ls-tree", "-r", "--name-only", ref, "--", "services/api/migrations"],
    { cwd, encoding: "utf8" },
  );
  return raw
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /\/\d{4}_.+\.sql$/.test(line))
    .map((line) => line.split("/").pop())
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));
}

/**
 * @param {string[]} previous
 * @param {string[]} current
 * @returns {string[]}
 */
export function migrationDelta(previous, current) {
  const prev = new Set(previous);
  return current.filter((name) => !prev.has(name));
}

/**
 * Human-oriented upgrade test pointer for a previous tag.
 * @param {string | null} previousTag
 * @param {{ owner?: string, repo?: string, candidateSha?: string }} [opts]
 */
export function upgradeTestInfo(previousTag, opts = {}) {
  const owner = opts.owner || "okkeyapp";
  const repo = opts.repo || "okkey";
  const sha = opts.candidateSha || "dev";
  const fileLink = `https://github.com/${owner}/${repo}/blob/${sha}/${UPGRADE_TEST_FILE}`;
  const normalized = previousTag ? normalizeTag(previousTag) : null;

  if (!normalized) {
    return {
      status: /** @type {const} */ ("no data yet"),
      link: fileLink,
      detail: "No previous published tag — upgrade test N/A for a first release.",
      testName: null,
      file: UPGRADE_TEST_FILE,
    };
  }

  if (normalized === "v1.0.0-beta.2" || normalized === "v1.0.0-beta.1") {
    return {
      status: /** @type {const} */ ("no data yet"),
      link: fileLink,
      detail:
        'Upgrade coverage: test "upgrade from v1.0.0-beta.2 applies migrations after 0043 once" in migrations-unique-numbers.test.ts (run via yarn test:api / Unit Tests workflow). Result link is filled when CI evidence is attached.',
      testName: "upgrade from v1.0.0-beta.2 applies migrations after 0043 once",
      file: UPGRADE_TEST_FILE,
    };
  }

  return {
    status: /** @type {const} */ ("no data yet"),
    link: fileLink,
    detail: `Previous tag ${normalized}: confirm an upgrade path test exists for this baseline, then attach the CI run link.`,
    testName: null,
    file: UPGRADE_TEST_FILE,
  };
}

/**
 * Full migration section for the prepare report.
 * @param {{
 *   previousTag: string | null,
 *   candidateRef: string,
 *   candidateSha?: string,
 *   cwd?: string,
 *   owner?: string,
 *   repo?: string,
 * }} args
 */
export function collectMigrationInfo(args) {
  const owner = args.owner || "okkeyapp";
  const repo = args.repo || "okkey";
  const migrationsLink = `https://github.com/${owner}/${repo}/tree/${args.candidateSha || args.candidateRef}/services/api/migrations`;

  let previousFiles = [];
  let currentFiles = [];
  let detail = "";
  /** @type {"PASS" | "FAIL" | "no data yet"} */
  let status = "no data yet";

  try {
    currentFiles = listMigrationFilesAtRef(args.candidateRef, { cwd: args.cwd });
  } catch (error) {
    return {
      status: /** @type {const} */ ("FAIL"),
      link: migrationsLink,
      detail: `Could not list migrations at candidate: ${error instanceof Error ? error.message : String(error)}`,
      added: [],
      previousFiles: [],
      currentFiles: [],
      upgradeTest: upgradeTestInfo(args.previousTag, args),
    };
  }

  if (!args.previousTag) {
    status = "PASS";
    detail = `First published baseline — ${currentFiles.length} migration file(s) on candidate.`;
  } else {
    try {
      previousFiles = listMigrationFilesAtRef(args.previousTag, { cwd: args.cwd });
      const added = migrationDelta(previousFiles, currentFiles);
      status = "PASS";
      detail =
        added.length === 0
          ? `No new SQL migrations between ${args.previousTag} and ${args.candidateRef}.`
          : `Added ${added.length} migration(s): ${added.join(", ")}`;
      return {
        status,
        link: migrationsLink,
        detail,
        added,
        previousFiles,
        currentFiles,
        upgradeTest: upgradeTestInfo(args.previousTag, args),
      };
    } catch (error) {
      status = "FAIL";
      detail = `Could not list migrations at previous tag ${args.previousTag}: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  return {
    status,
    link: migrationsLink,
    detail,
    added: migrationDelta(previousFiles, currentFiles),
    previousFiles,
    currentFiles,
    upgradeTest: upgradeTestInfo(args.previousTag, args),
  };
}
