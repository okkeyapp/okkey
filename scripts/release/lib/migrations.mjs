/**
 * Migration delta helpers for release preparation.
 *
 * Reuses listMigrationFilenames / latestMigrationFilename from
 * scripts/release/migration-info.mjs (dev / TSK-81). Does not duplicate that CLI.
 */

import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  formatMigrationInfo,
  listMigrationFilenames,
  latestMigrationFilename,
  dbRollbackSupported,
} from "../migration-info.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");

/** Real upgrade suite introduced in TSK-81 (not migrations-unique-numbers). */
export const UPGRADE_TEST_FILE =
  "services/api/test/migrations-previous-release-upgrade.test.ts";

/** GitHub Actions check-run name for that suite. */
export const UPGRADE_CHECK_RUN_NAME = "migrations-upgrade-test";

/**
 * @param {string} tag
 */
export function normalizeTag(tag) {
  const t = String(tag || "").trim();
  if (!t) return null;
  return t.startsWith("v") ? t : `v${t}`;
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
    .filter((line) => /\/\d{4}_.+\.sql$/i.test(line))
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
 * Summarize migrations using the shared migration-info helpers for the working tree,
 * plus a git delta between previous tag and candidate.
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
  let lastMigration = null;
  let rollbackLine = formatMigrationInfo({
    lastMigration: "(unknown)",
    dbRollback: dbRollbackSupported(),
  }).trim();

  try {
    currentFiles = listMigrationFilesAtRef(args.candidateRef, { cwd: args.cwd });
    lastMigration = currentFiles.at(-1) || null;
    if (lastMigration) {
      rollbackLine = formatMigrationInfo({
        lastMigration,
        dbRollback: dbRollbackSupported(),
      }).trim();
    }
  } catch (error) {
    return {
      status: /** @type {const} */ ("FAIL"),
      link: migrationsLink,
      detail: `Could not list migrations at candidate: ${error instanceof Error ? error.message : String(error)}`,
      added: [],
      previousFiles: [],
      currentFiles: [],
      lastMigration: null,
      rollbackLine,
    };
  }

  if (!args.previousTag) {
    status = "PASS";
    detail = `First published baseline — ${currentFiles.length} migration file(s) on candidate. ${rollbackLine}`;
  } else {
    try {
      previousFiles = listMigrationFilesAtRef(args.previousTag, { cwd: args.cwd });
      const added = migrationDelta(previousFiles, currentFiles);
      status = "PASS";
      detail =
        added.length === 0
          ? `No new SQL migrations between ${args.previousTag} and ${args.candidateRef}. ${rollbackLine}`
          : `Added ${added.length} migration(s): ${added.join(", ")}. ${rollbackLine}`;
      return {
        status,
        link: migrationsLink,
        detail,
        added,
        previousFiles,
        currentFiles,
        lastMigration,
        rollbackLine,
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
    lastMigration,
    rollbackLine,
  };
}

/**
 * Resolve the migrations-upgrade-test check-run for a candidate SHA.
 * Never marks done without a link.
 *
 * @param {{
 *   owner: string,
 *   repo: string,
 *   sha: string,
 *   runs?: Array<{ name: string, status: string, conclusion: string | null, html_url?: string | null, id?: number }>,
 * }} args
 */
export function resolveUpgradeTestCheck(args) {
  const fileLink = `https://github.com/${args.owner}/${args.repo}/blob/${args.sha}/${UPGRADE_TEST_FILE}`;
  const runs = Array.isArray(args.runs) ? args.runs : [];
  const match = runs.find((r) => r.name === UPGRADE_CHECK_RUN_NAME);

  if (!match) {
    return {
      status: /** @type {const} */ ("no data yet"),
      link: null,
      detail: `No check run named "${UPGRADE_CHECK_RUN_NAME}" on this SHA yet. Suite file: ${UPGRADE_TEST_FILE}`,
      testFile: UPGRADE_TEST_FILE,
      checkName: UPGRADE_CHECK_RUN_NAME,
      fileLink,
    };
  }

  const link =
    match.html_url ||
    (match.id
      ? `https://github.com/${args.owner}/${args.repo}/runs/${match.id}`
      : null);

  if (!link) {
    return {
      status: /** @type {const} */ ("no data yet"),
      link: null,
      detail: `Check run "${UPGRADE_CHECK_RUN_NAME}" found but has no URL yet.`,
      testFile: UPGRADE_TEST_FILE,
      checkName: UPGRADE_CHECK_RUN_NAME,
      fileLink,
    };
  }

  if (match.status !== "completed") {
    return {
      status: /** @type {const} */ ("no data yet"),
      link,
      detail: `Check run "${UPGRADE_CHECK_RUN_NAME}" is still ${match.status}.`,
      testFile: UPGRADE_TEST_FILE,
      checkName: UPGRADE_CHECK_RUN_NAME,
      fileLink,
    };
  }

  if (match.conclusion === "success") {
    return {
      status: /** @type {const} */ ("PASS"),
      link,
      detail: `Check run "${UPGRADE_CHECK_RUN_NAME}" succeeded (${UPGRADE_TEST_FILE}).`,
      testFile: UPGRADE_TEST_FILE,
      checkName: UPGRADE_CHECK_RUN_NAME,
      fileLink,
    };
  }

  if (match.conclusion === "skipped" || match.conclusion === "neutral") {
    return {
      status: /** @type {const} */ ("no data yet"),
      link,
      detail: `Check run "${UPGRADE_CHECK_RUN_NAME}" concluded ${match.conclusion}.`,
      testFile: UPGRADE_TEST_FILE,
      checkName: UPGRADE_CHECK_RUN_NAME,
      fileLink,
    };
  }

  return {
    status: /** @type {const} */ ("FAIL"),
    link,
    detail: `Check run "${UPGRADE_CHECK_RUN_NAME}" concluded ${match.conclusion}.`,
    testFile: UPGRADE_TEST_FILE,
    checkName: UPGRADE_CHECK_RUN_NAME,
    fileLink,
  };
}

export { listMigrationFilenames, latestMigrationFilename, formatMigrationInfo };
