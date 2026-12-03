import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  compareReleaseTags,
  pickLatestReleaseTag,
} from "../release/pin-previous-release-migrations.mjs";
import {
  dbRollbackSupported,
  formatMigrationInfo,
  latestMigrationFilename,
  listMigrationFilenames,
  parseMigrationInfoArgs,
  runMigrationInfoCli,
} from "../release/migration-info.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const scriptPath = join(root, "scripts/release/migration-info.mjs");

test("listMigrationFilenames returns lexical order", () => {
  const dir = mkdtempSync(join(tmpdir(), "okkey-mig-info-"));
  try {
    writeFileSync(join(dir, "0002_b.sql"), "-- b\n");
    writeFileSync(join(dir, "0001_a.sql"), "-- a\n");
    writeFileSync(join(dir, "readme.txt"), "skip\n");
    assert.deepEqual(listMigrationFilenames(dir), ["0001_a.sql", "0002_b.sql"]);
    assert.equal(latestMigrationFilename(dir), "0002_b.sql");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("db rollback is always no while migrations are forward-only", () => {
  assert.equal(dbRollbackSupported(), false);
  assert.equal(
    formatMigrationInfo({
      lastMigration: "0064_vault_event_version.sql",
      dbRollback: dbRollbackSupported(),
    }),
    "last migration: 0064_vault_event_version.sql\nDB rollback: no\n",
  );
});

test("parseMigrationInfoArgs accepts --migrations-dir", () => {
  const parsed = parseMigrationInfoArgs([
    "node",
    "migration-info.mjs",
    "--migrations-dir",
    "/tmp/migrations",
  ]);
  assert.equal(parsed.migrationsDir, "/tmp/migrations");
});

test("runMigrationInfoCli prints last migration from a temp dir", () => {
  const dir = mkdtempSync(join(tmpdir(), "okkey-mig-info-cli-"));
  try {
    writeFileSync(join(dir, "0010_last.sql"), "-- last\n");
    writeFileSync(join(dir, "0009_first.sql"), "-- first\n");
    let out = "";
    const code = runMigrationInfoCli(
      ["node", "migration-info.mjs", "--migrations-dir", dir],
      { log: (text) => { out += text; } },
    );
    assert.equal(code, 0);
    assert.equal(out, "last migration: 0010_last.sql\nDB rollback: no\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI entrypoint prints migration info for the repo migrations dir", () => {
  const result = spawnSync(process.execPath, [scriptPath], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^last migration: \d{4}_.+\.sql\nDB rollback: no\n$/);
});

test("pickLatestReleaseTag prefers highest published semver tag", () => {
  assert.equal(
    pickLatestReleaseTag([
      "v0.0.0-pr19.4",
      "v1.0.0-beta.2",
      "v1.0.0-beta.3",
      "v1.0.0-beta.1",
    ]),
    "v1.0.0-beta.3",
  );
  assert.equal(compareReleaseTags("v1.0.0", "v1.0.0-beta.3"), 1);
  assert.equal(compareReleaseTags("v1.0.0-beta.3", "v1.0.0-beta.2"), 1);
  assert.equal(
    pickLatestReleaseTag(["v1.0.0-beta.3", "v1.0.0"]),
    "v1.0.0",
  );
});

test("latestMigrationFilename throws on empty directory", () => {
  const dir = mkdtempSync(join(tmpdir(), "okkey-mig-info-empty-"));
  try {
    mkdirSync(join(dir, "nested"));
    assert.throws(() => latestMigrationFilename(dir), /no migration files/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
