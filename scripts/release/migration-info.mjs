#!/usr/bin/env node
/**
 * Print the latest SQL migration filename and whether DB rollback is supported.
 *
 * Migrations are forward-only (no down migrations), so rollback is always "no".
 * Intended for release notes ("last migration", "DB rollback: yes/no").
 *
 * Usage:
 *   node scripts/release/migration-info.mjs
 *   node scripts/release/migration-info.mjs --migrations-dir path/to/migrations
 */
import { readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, "../..");
export const DEFAULT_MIGRATIONS_DIR = join(
  REPO_ROOT,
  "services/api/migrations",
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
 * @param {{ lastMigration: string, dbRollback: boolean }} info
 * @returns {string}
 */
export function formatMigrationInfo(info) {
  const rollback = info.dbRollback ? "yes" : "no";
  return `last migration: ${info.lastMigration}\nDB rollback: ${rollback}\n`;
}

/**
 * @param {string[]} argv
 * @returns {{ migrationsDir: string, help: boolean }}
 */
export function parseMigrationInfoArgs(argv) {
  const out = {
    migrationsDir: DEFAULT_MIGRATIONS_DIR,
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
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return out;
}

function printHelp() {
  console.log(`Usage: node scripts/release/migration-info.mjs [--migrations-dir <path>]

Prints:
  last migration: <filename>
  DB rollback: no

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
  const lastMigration = latestMigrationFilename(args.migrationsDir);
  log(
    formatMigrationInfo({
      lastMigration,
      dbRollback: dbRollbackSupported(),
    }),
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
