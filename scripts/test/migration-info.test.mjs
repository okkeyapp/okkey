import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  compareReleaseTags,
  pickLatestReleaseTag,
} from "../release/pin-previous-release-migrations.mjs";
import {
  collectMigrationInfo,
  dbRollbackSupported,
  formatMigrationInfo,
  latestMigrationFilename,
  listMigrationFilenames,
  minimumUpgradeFromVersion,
  parseMigrationInfoArgs,
  runMigrationInfoCli,
  stripLeadingReleaseV,
} from "../release/migration-info.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const scriptPath = join(root, "scripts/release/migration-info.mjs");
const repoFixturePath = join(
  root,
  "services/api/test/fixtures/previous-release-migrations.json",
);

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
      minimumUpgradeFrom: "1.0.0-beta.4",
      dbRollback: dbRollbackSupported(),
    }),
    [
      "last migration: 0064_vault_event_version.sql",
      "minimum upgrade from: 1.0.0-beta.4",
      "DB rollback: no",
      "",
    ].join("\n"),
  );
});

test("minimumUpgradeFromVersion reads the pinned previous-release fixture", () => {
  assert.equal(stripLeadingReleaseV("v1.0.0-beta.4"), "1.0.0-beta.4");
  assert.equal(stripLeadingReleaseV("1.0.0-beta.4"), "1.0.0-beta.4");

  const dir = mkdtempSync(join(tmpdir(), "okkey-mig-info-fixture-"));
  try {
    const fixturePath = join(dir, "previous-release-migrations.json");
    writeFileSync(
      fixturePath,
      JSON.stringify({
        releaseTag: "v1.0.0-beta.4",
        migrations: [{ filename: "0001_init.sql", sha256: "abc" }],
      }),
      "utf8",
    );
    assert.equal(minimumUpgradeFromVersion(fixturePath), "1.0.0-beta.4");

    const migrationsDir = join(dir, "migrations");
    mkdirSync(migrationsDir);
    writeFileSync(join(migrationsDir, "0001_init.sql"), "-- init\n");
    writeFileSync(join(migrationsDir, "0002_next.sql"), "-- next\n");
    assert.deepEqual(
      collectMigrationInfo({ migrationsDir, fixturePath }),
      {
        lastMigration: "0002_next.sql",
        minimumUpgradeFrom: "1.0.0-beta.4",
        dbRollback: false,
      },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parseMigrationInfoArgs accepts --migrations-dir and --fixture", () => {
  const parsed = parseMigrationInfoArgs([
    "node",
    "migration-info.mjs",
    "--migrations-dir",
    "/tmp/migrations",
    "--fixture",
    "/tmp/fixture.json",
  ]);
  assert.equal(parsed.migrationsDir, "/tmp/migrations");
  assert.equal(parsed.fixturePath, "/tmp/fixture.json");
});

test("runMigrationInfoCli prints all three migration fields", () => {
  const dir = mkdtempSync(join(tmpdir(), "okkey-mig-info-cli-"));
  try {
    const migrationsDir = join(dir, "migrations");
    mkdirSync(migrationsDir);
    writeFileSync(join(migrationsDir, "0010_last.sql"), "-- last\n");
    writeFileSync(join(migrationsDir, "0009_first.sql"), "-- first\n");
    const fixturePath = join(dir, "fixture.json");
    writeFileSync(
      fixturePath,
      JSON.stringify({ releaseTag: "v2.0.0-beta.1", migrations: [] }),
      "utf8",
    );
    let out = "";
    const code = runMigrationInfoCli(
      [
        "node",
        "migration-info.mjs",
        "--migrations-dir",
        migrationsDir,
        "--fixture",
        fixturePath,
      ],
      { log: (text) => { out += text; } },
    );
    assert.equal(code, 0);
    assert.equal(
      out,
      [
        "last migration: 0010_last.sql",
        "minimum upgrade from: 2.0.0-beta.1",
        "DB rollback: no",
        "",
      ].join("\n"),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI entrypoint prints migration info for the repo", () => {
  const result = spawnSync(process.execPath, [scriptPath], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(
    result.stdout,
    /^last migration: \d{4}_.+\.sql\nminimum upgrade from: \d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?\nDB rollback: no\n$/,
  );
  const pinned = JSON.parse(readFileSync(repoFixturePath, "utf8"));
  assert.match(
    result.stdout,
    new RegExp(`minimum upgrade from: ${pinned.releaseTag.replace(/^v/, "")}\\n`),
  );
});

test("pickLatestReleaseTag prefers highest published semver tag", () => {
  assert.equal(
    pickLatestReleaseTag([
      "v0.0.0-pr19.4",
      "v1.0.0-beta.2",
      "v1.0.0-beta.3",
      "v1.0.0-beta.1",
      "v1.0.0-beta.4",
    ]),
    "v1.0.0-beta.4",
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
