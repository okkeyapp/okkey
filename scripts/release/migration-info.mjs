#!/usr/bin/env node
/**
 * Print database migration facts for release notes:
 *   - last migration filename
 *   - minimum version you can upgrade from
 *   - DB rollback (always "no" while migrations are forward-only)
 *
 * Minimum upgrade-from is the `releaseTag` in
 * `services/api/test/fixtures/previous-release-migrations.json` (product SemVer,
 * leading `v` stripped). That fixture is the previous published release whose
 * schema the upgrade CI test exercises; refresh it after each release with
 * `node scripts/release/pin-previous-release-migrations.mjs`.
 *
 * Usage:
 *   node scripts/release/migration-info.mjs
 *   node scripts/release/migration-info.mjs --migrations-dir path/to/migrations
 *   node scripts/release/migration-info.mjs --fixture path/to/previous-release-migrations.json
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, "../..");
export const DEFAULT_MIGRATIONS_DIR = join(
  REPO_ROOT,
  "services/api/migrations",
);
export const DEFAULT_PREVIOUS_RELEASE_FIXTURE = join(
  REPO_ROOT,
  "services/api/test/fixtures/previous-release-migrations.json",
);

const MIGRATION_FILE_RE = /^\d{4}_.+\.sql$/i;

/**
 * @param {string} migrationsDir
 * @returns {string[]}
 */
export function listMigrationFilenames(migrationsDir) {
  return readdirSync(migrationsDir)
    .filter((name) => MIGRATION_FILE_RE.test(name))
    .sort((left, right) => left.localeCompare(right));
}

/**
 * @param {string} migrationsDir
 * @returns {string}
 */
export function latestMigrationFilename(migrationsDir) {
  const files = listMigrationFilenames(migrationsDir);
  if (files.length === 0) {
    throw new Error(`no migration files found in ${migrationsDir}`);
  }
  return files[files.length - 1];
}

/**
 * Forward-only migrator: irreversible schema changes cannot be rolled back by
 * re-running older images. Always report "no" while that policy holds.
 * @returns {boolean}
 */
export function dbRollbackSupported() {
  return false;
}

/**
 * @param {string} tag
 * @returns {string}
 */
export function stripLeadingReleaseV(tag) {
  const raw = String(tag || "").trim();
  if (/^v\d/i.test(raw)) {
    return raw.slice(1);
  }
  return raw;
}

/**
 * Read the pinned previous-release fixture and return the product SemVer
 * operators must be on (or newer than that pin’s lineage) before upgrading.
 *
 * @param {string} fixturePath
 * @returns {string} product SemVer without a leading `v` (e.g. 1.0.0-beta.4)
 */
export function minimumUpgradeFromVersion(fixturePath = DEFAULT_PREVIOUS_RELEASE_FIXTURE) {
  let raw;
  try {
    raw = readFileSync(fixturePath, "utf8");
  } catch (error) {
    throw new Error(
      `missing previous-release migration fixture at ${fixturePath} (${error instanceof Error ? error.message : String(error)}). Refresh with: node scripts/release/pin-previous-release-migrations.mjs`,
    );
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(
      `invalid JSON in ${fixturePath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const tag = typeof parsed?.releaseTag === "string" ? parsed.releaseTag.trim() : "";
  if (!tag) {
    throw new Error(`previous-release fixture ${fixturePath} is missing releaseTag`);
  }
  const version = stripLeadingReleaseV(tag);
  if (!version) {
    throw new Error(`previous-release fixture ${fixturePath} has an empty releaseTag`);
  }
  return version;
}

/**
 * @param {{ migrationsDir?: string, fixturePath?: string }} [options]
 * @returns {{ lastMigration: string, minimumUpgradeFrom: string, dbRollback: boolean }}
 */
export function collectMigrationInfo(options = {}) {
  const migrationsDir = options.migrationsDir ?? DEFAULT_MIGRATIONS_DIR;
  const fixturePath = options.fixturePath ?? DEFAULT_PREVIOUS_RELEASE_FIXTURE;
  return {
    lastMigration: latestMigrationFilename(migrationsDir),
    minimumUpgradeFrom: minimumUpgradeFromVersion(fixturePath),
    dbRollback: dbRollbackSupported(),
  };
}

/**
 * @param {{ lastMigration: string, minimumUpgradeFrom: string, dbRollback: boolean }} info
 * @returns {string}
 */
export function formatMigrationInfo(info) {
  const rollback = info.dbRollback ? "yes" : "no";
  return [
    `last migration: ${info.lastMigration}`,
    `minimum upgrade from: ${info.minimumUpgradeFrom}`,
    `DB rollback: ${rollback}`,
    "",
  ].join("\n");
}

/**
 * @param {string[]} argv
 * @returns {{ migrationsDir: string, fixturePath: string, help: boolean }}
 */
export function parseMigrationInfoArgs(argv) {
  const out = {
    migrationsDir: DEFAULT_MIGRATIONS_DIR,
    fixturePath: DEFAULT_PREVIOUS_RELEASE_FIXTURE,
    help: false,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      out.help = true;
    } else if (arg === "--migrations-dir") {
      const value = argv[++i];
      if (!value) {
        throw new Error("--migrations-dir requires a path");
      }
      out.migrationsDir = resolve(value);
    } else if (arg === "--fixture") {
      const value = argv[++i];
      if (!value) {
        throw new Error("--fixture requires a path");
      }
      out.fixturePath = resolve(value);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return out;
}

function printHelp() {
  console.log(`Usage: node scripts/release/migration-info.mjs [--migrations-dir <path>] [--fixture <path>]

Prints:
  last migration: <filename>
  minimum upgrade from: <semver>
  DB rollback: no

minimum upgrade from comes from the previous-release migrations fixture
(releaseTag, leading v stripped). Refresh after each release:
  node scripts/release/pin-previous-release-migrations.mjs

DB rollback stays "no" while services/api/migrations are forward-only.`);
}

/**
 * @param {string[]} argv
 * @param {{ log?: (text: string) => void }} [io]
 * @returns {number} process exit code
 */
export function runMigrationInfoCli(argv, io = {}) {
  const log = io.log ?? ((text) => process.stdout.write(text));
  const args = parseMigrationInfoArgs(argv);
  if (args.help) {
    printHelp();
    return 0;
  }
  log(
    formatMigrationInfo(
      collectMigrationInfo({
        migrationsDir: args.migrationsDir,
        fixturePath: args.fixturePath,
      }),
    ),
  );
  return 0;
}

const isDirectRun =
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isDirectRun) {
  try {
    process.exitCode = runMigrationInfoCli(process.argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
