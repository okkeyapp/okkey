/**
 * Schema upgrade from the previous published release on non-empty data (TSK-81).
 *
 * Baseline migrations are pinned in
 * `fixtures/previous-release-migrations.json` (generated from the latest v*
 * release tag). Refresh with:
 *   node scripts/release/pin-previous-release-migrations.mjs
 *
 * Applied migration SQL must stay immutable: if a pinned file's content on
 * the current branch diverges from the release pin, this suite fails loudly.
 *
 * Broken-migration behavior (documented, not changed): `applySqlMigrations`
 * wraps the whole run in one transaction with `pg_advisory_xact_lock`. A
 * failing file rolls back every file applied in that same run. Rows committed
 * by earlier successful runs stay recorded exactly once. There is no
 * per-file savepoint.
 */
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import {
  copyFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { PostgresDatabase } from "../src/storage/postgres.ts";
import { applySqlMigrations, defaultMigrationsDir } from "../src/storage/migrate.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = defaultMigrationsDir();
const fixturePath = path.join(
  __dirname,
  "fixtures/previous-release-migrations.json",
);
const databaseUrl =
  process.env.DATABASE_URL ?? "postgresql://okkey:okkey@127.0.0.1:5432/okkey";

type PreviousReleaseFixture = {
  releaseTag: string;
  refreshCommand: string;
  migrations: Array<{ filename: string; sha256: string }>;
};

type TempDatabase = {
  databaseUrl: string;
  registerClientClose: (close: () => Promise<void>) => void;
};

function createLoggerStub() {
  return {
    info(_message: string, _extra?: Record<string, unknown>) {},
    warn(_message: string, _extra?: Record<string, unknown>) {},
    error(_message: string, _extra?: Record<string, unknown>) {},
  };
}

function listMigrationSqlFiles(dir: string = migrationsDir): string[] {
  return readdirSync(dir)
    .filter((name) => /^\d{4}_.+\.sql$/i.test(name))
    .sort((left, right) => left.localeCompare(right));
}

/**
 * Next free `NNNN_…sql` name after the highest numbered file already present.
 * Used for intentional broken-probe files so a real N+1 on `dev` cannot collide.
 */
function nextBrokenProbeMigrationFilename(
  existingFilenames: readonly string[],
  suffix = "tsk81_broken_probe.sql",
): string {
  let highest = 0;
  for (const name of existingFilenames) {
    const match = /^(\d{4})_/i.exec(name);
    if (!match) {
      continue;
    }
    const value = Number(match[1]);
    if (Number.isFinite(value) && value > highest) {
      highest = value;
    }
  }
  const next = String(highest + 1).padStart(4, "0");
  return `${next}_${suffix}`;
}

function loadPreviousReleaseFixture(): PreviousReleaseFixture {
  const raw = JSON.parse(readFileSync(fixturePath, "utf8")) as PreviousReleaseFixture;
  assert.ok(raw.releaseTag, "fixture must include releaseTag");
  assert.ok(Array.isArray(raw.migrations) && raw.migrations.length > 0);
  return raw;
}

function sha256File(filePath: string): string {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

/**
 * Fail loudly when a previously released migration file was edited on this branch.
 * Applied migrations must be immutable; ship a new numbered file instead.
 */
function assertPinnedMigrationsImmutable(fixture: PreviousReleaseFixture): string[] {
  const filenames: string[] = [];
  for (const entry of fixture.migrations) {
    const onDisk = path.join(migrationsDir, entry.filename);
    let actual: string;
    try {
      actual = sha256File(onDisk);
    } catch (error) {
      assert.fail(
        `pinned migration ${entry.filename} from ${fixture.releaseTag} is missing on disk (${error instanceof Error ? error.message : String(error)}). Applied migrations must remain available.`,
      );
    }
    assert.equal(
      actual,
      entry.sha256,
      `pinned migration ${entry.filename} from ${fixture.releaseTag} changed on this branch (expected sha256 ${entry.sha256}, got ${actual}). Applied migrations must be immutable; add a new numbered file instead of editing ${entry.filename}. Refresh the pin only after a new release: ${fixture.refreshCommand}`,
    );
    filenames.push(entry.filename);
  }
  return filenames;
}

function writePinnedMigrationsDir(
  t: TestContext,
  filenames: readonly string[],
): string {
  const dir = mkdtempSync(path.join(tmpdir(), "okkey-prev-release-mig-"));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  for (const filename of filenames) {
    copyFileSync(path.join(migrationsDir, filename), path.join(dir, filename));
  }
  return dir;
}

async function probePostgres(): Promise<boolean> {
  try {
    const pgModule = (await import("pg")) as {
      Client: new (opts: {
        connectionString: string;
        connectionTimeoutMillis?: number;
      }) => {
        connect(): Promise<void>;
        query(sql: string): Promise<unknown>;
        end(): Promise<void>;
      };
    };
    const client = new pgModule.Client({
      connectionString: databaseUrl,
      connectionTimeoutMillis: 1500,
    });
    try {
      await client.connect();
      await client.query("SELECT 1");
      return true;
    } finally {
      await client.end();
    }
  } catch {
    return false;
  }
}

async function settle(close: () => Promise<void>): Promise<void> {
  try {
    await close();
  } catch {
    // Best-effort teardown; FORCE drop covers stragglers.
  }
}

async function createTempDatabase(t: TestContext): Promise<TempDatabase | null> {
  if (!(await probePostgres())) {
    t.skip("Postgres unavailable");
    return null;
  }

  const admin = await PostgresDatabase.connect(databaseUrl);
  const dbName = `okkey_mig_upgrade_${randomBytes(8).toString("hex")}`;
  const clientClosers: Array<() => Promise<void>> = [];

  t.after(async () => {
    for (const close of clientClosers.splice(0)) {
      await settle(close);
    }
    try {
      await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    } finally {
      await settle(() => admin.close());
    }
  });

  try {
    await admin.query(`CREATE DATABASE ${dbName}`);
  } catch (error) {
    t.skip(`CREATE DATABASE unavailable: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }

  const url = new URL(databaseUrl);
  url.pathname = `/${dbName}`;
  return {
    databaseUrl: url.toString(),
    registerClientClose: (close) => {
      clientClosers.push(close);
    },
  };
}

/** Fixture-only values (no real secrets). Opaque bytea stands in for ciphertext. */
async function insertRealisticFixtureRows(db: PostgresDatabase): Promise<{
  userId: string;
  workspaceId: string;
  vaultId: string;
  itemId: string;
  email: string;
  itemCiphertext: Buffer;
}> {
  const userId = "8100000000000000001";
  const workspaceId = "8100000000000000002";
  const vaultId = "8100000000000000003";
  const itemId = "8100000000000000004";
  const email = "upgrade-fixture@okkey.example";
  const itemCiphertext = Buffer.from("fixture-encrypted-item-v1", "utf8");

  await db.query(
    `
      INSERT INTO users (id, email, public_key, encrypted_private_key, server_key_share)
      VALUES ($1, $2, $3, $4, $5)
    `,
    [
      userId,
      email,
      "fixture-user-public-key-base64",
      Buffer.from("fixture-encrypted-private-key", "utf8"),
      Buffer.from("fixture-server-key-share", "utf8"),
    ],
  );

  await db.query(
    `
      INSERT INTO workspaces (id, name, owner_id, plan_tier)
      VALUES ($1, $2, $3, 'FREE')
    `,
    [workspaceId, "Upgrade Fixture Workspace", userId],
  );

  await db.query(
    `
      INSERT INTO vaults (id, workspace_id, name, is_personal, owner_id, crypto_version)
      VALUES ($1, $2, $3, true, $4, 2)
    `,
    [vaultId, workspaceId, "Personal", userId],
  );

  await db.query(
    `
      INSERT INTO items (id, vault_id, encrypted_data, version)
      VALUES ($1, $2, $3, 1)
    `,
    [itemId, vaultId, itemCiphertext],
  );

  return { userId, workspaceId, vaultId, itemId, email, itemCiphertext };
}

async function assertFixtureReadable(
  db: PostgresDatabase,
  fixture: Awaited<ReturnType<typeof insertRealisticFixtureRows>>,
): Promise<void> {
  const users = await db.query<{
    id: string;
    email: string;
    public_key: string;
  }>("SELECT id::text AS id, email, public_key FROM users WHERE id = $1", [
    fixture.userId,
  ]);
  assert.equal(users.length, 1);
  assert.equal(users[0]?.email, fixture.email);
  assert.equal(users[0]?.public_key, "fixture-user-public-key-base64");

  const workspaces = await db.query<{ id: string; name: string; owner_id: string }>(
    "SELECT id::text AS id, name, owner_id::text AS owner_id FROM workspaces WHERE id = $1",
    [fixture.workspaceId],
  );
  assert.equal(workspaces.length, 1);
  assert.equal(workspaces[0]?.name, "Upgrade Fixture Workspace");
  assert.equal(workspaces[0]?.owner_id, fixture.userId);

  const vaults = await db.query<{
    id: string;
    name: string;
    is_personal: boolean;
    owner_id: string;
  }>(
    `
      SELECT id::text AS id, name, is_personal, owner_id::text AS owner_id
      FROM vaults
      WHERE id = $1
    `,
    [fixture.vaultId],
  );
  assert.equal(vaults.length, 1);
  assert.equal(vaults[0]?.name, "Personal");
  assert.equal(vaults[0]?.is_personal, true);
  assert.equal(vaults[0]?.owner_id, fixture.userId);

  const items = await db.query<{ id: string; encrypted_data: Buffer; version: number }>(
    `
      SELECT id::text AS id, encrypted_data, version
      FROM items
      WHERE id = $1
    `,
    [fixture.itemId],
  );
  assert.equal(items.length, 1);
  assert.equal(items[0]?.version, 1);
  assert.ok(Buffer.isBuffer(items[0]?.encrypted_data));
  assert.equal(
    Buffer.compare(items[0]!.encrypted_data, fixture.itemCiphertext),
    0,
  );
}

async function readMigrationLedger(db: PostgresDatabase): Promise<string[]> {
  const rows = await db.query<{ filename: string }>(
    "SELECT filename FROM schema_migrations ORDER BY filename",
  );
  return rows.map((row) => row.filename);
}

function assertExactOnce(filenames: readonly string[], expected: readonly string[]): void {
  assert.deepEqual([...filenames], [...expected]);
  assert.equal(new Set(filenames).size, filenames.length);
}

test("nextBrokenProbeMigrationFilename is one past the highest numbered file", () => {
  assert.equal(
    nextBrokenProbeMigrationFilename([
      "0001_init.sql",
      "0064_vault_event_version.sql",
    ]),
    "0065_tsk81_broken_probe.sql",
  );
  assert.equal(
    nextBrokenProbeMigrationFilename([
      "0001_init.sql",
      "0065_real.sql",
      "0064_vault_event_version.sql",
    ]),
    "0066_tsk81_broken_probe.sql",
  );
  assert.equal(
    nextBrokenProbeMigrationFilename([
      "0001_init.sql",
      "0065_real.sql",
      "0066_also_real.sql",
    ]),
    "0067_tsk81_broken_probe.sql",
  );
  assert.equal(nextBrokenProbeMigrationFilename([]), "0001_tsk81_broken_probe.sql");
});

test("previous-release migration pins are immutable on this branch", () => {
  const fixture = loadPreviousReleaseFixture();
  const pinned = assertPinnedMigrationsImmutable(fixture);
  assert.equal(pinned[0], "0001_init.sql");
  assert.equal(pinned.at(-1), fixture.migrations.at(-1)?.filename);
  assert.match(fixture.releaseTag, /^v\d/);

  const current = listMigrationSqlFiles();
  for (const filename of pinned) {
    assert.ok(
      current.includes(filename),
      `current migrations must still include pinned ${filename}`,
    );
  }
  // Pinned list must be an exact prefix of the current tree through the last
  // pinned filename. When tip matches the published release there may be no
  // newer files yet; the upgrade path is then a no-op apply.
  assert.deepEqual(
    current.filter((name) => name.localeCompare(pinned[pinned.length - 1]!) <= 0),
    pinned,
  );
});

test("upgrade from previous release keeps fixture data and records new migrations once", async (t) => {
  const created = await createTempDatabase(t);
  if (!created) {
    return;
  }

  const fixture = loadPreviousReleaseFixture();
  const pinned = assertPinnedMigrationsImmutable(fixture);
  const previousDir = writePinnedMigrationsDir(t, pinned);
  const currentFiles = listMigrationSqlFiles();
  const expectedNew = currentFiles.filter(
    (name) => name.localeCompare(pinned[pinned.length - 1]!) > 0,
  );

  const db = await PostgresDatabase.connect(created.databaseUrl);
  created.registerClientClose(async () => {
    await db.close();
  });

  const baseline = await applySqlMigrations(db, {
    migrationsDir: previousDir,
    logger: createLoggerStub(),
  });
  assert.deepEqual(baseline.applied, pinned);
  assert.deepEqual(baseline.skipped, []);

  const rows = await insertRealisticFixtureRows(db);

  const upgrade = await applySqlMigrations(db, {
    migrationsDir,
    logger: createLoggerStub(),
  });
  assert.deepEqual(upgrade.applied, expectedNew);
  assert.deepEqual(upgrade.skipped, pinned);

  await assertFixtureReadable(db, rows);

  // 0061 backfills existing users during apply. When that file is already on
  // the previous-release pin, the fixture insert uses the column default
  // (false) and only proves the column remains readable.
  const tour = await db.query<{ product_tour_completed: boolean }>(
    "SELECT product_tour_completed FROM users WHERE id = $1",
    [rows.userId],
  );
  if (expectedNew.includes("0061_product_tour.sql")) {
    assert.equal(tour[0]?.product_tour_completed, true);
  } else {
    assert.equal(typeof tour[0]?.product_tour_completed, "boolean");
  }

  const vaultTip = await db.query<{ event_version: number }>(
    "SELECT event_version FROM vaults WHERE id = $1",
    [rows.vaultId],
  );
  assert.equal(vaultTip[0]?.event_version, 0);

  const ledger = await readMigrationLedger(db);
  assertExactOnce(ledger, currentFiles);

  const second = await applySqlMigrations(db, {
    migrationsDir,
    logger: createLoggerStub(),
  });
  assert.deepEqual(second.applied, []);
  assert.deepEqual(second.skipped, currentFiles);
  assertExactOnce(await readMigrationLedger(db), currentFiles);
});

test("concurrent upgrade starts (api + worker) converge without duplicate ledger rows", async (t) => {
  const created = await createTempDatabase(t);
  if (!created) {
    return;
  }

  const fixture = loadPreviousReleaseFixture();
  const pinned = assertPinnedMigrationsImmutable(fixture);
  const previousDir = writePinnedMigrationsDir(t, pinned);
  const currentFiles = listMigrationSqlFiles();

  const setup = await PostgresDatabase.connect(created.databaseUrl);
  created.registerClientClose(async () => {
    await setup.close();
  });
  await applySqlMigrations(setup, {
    migrationsDir: previousDir,
    logger: createLoggerStub(),
  });
  const rows = await insertRealisticFixtureRows(setup);

  const left = await PostgresDatabase.connect(created.databaseUrl);
  const right = await PostgresDatabase.connect(created.databaseUrl);
  created.registerClientClose(async () => {
    await left.close();
  });
  created.registerClientClose(async () => {
    await right.close();
  });

  const [a, b] = await Promise.all([
    applySqlMigrations(left, { migrationsDir, logger: createLoggerStub() }),
    applySqlMigrations(right, { migrationsDir, logger: createLoggerStub() }),
  ]);

  const appliedTotal = a.applied.length + b.applied.length;
  const skippedPinnedTotal =
    a.skipped.filter((name) => pinned.includes(name)).length +
    b.skipped.filter((name) => pinned.includes(name)).length;
  const expectedNewCount = currentFiles.length - pinned.length;
  assert.equal(appliedTotal, expectedNewCount);
  assert.equal(skippedPinnedTotal, pinned.length * 2);
  if (expectedNewCount > 0) {
    assert.equal(
      a.applied.length === 0 || b.applied.length === 0,
      true,
      "one starter should wait on the advisory lock and observe the peer's apply as skipped",
    );
  } else {
    assert.equal(a.applied.length, 0);
    assert.equal(b.applied.length, 0);
  }

  await assertFixtureReadable(left, rows);
  assertExactOnce(await readMigrationLedger(left), currentFiles);
});

test("broken migration rolls back its migrate transaction; earlier committed files stay once", async (t) => {
  const created = await createTempDatabase(t);
  if (!created) {
    return;
  }

  const fixture = loadPreviousReleaseFixture();
  const pinned = assertPinnedMigrationsImmutable(fixture);
  const previousDir = writePinnedMigrationsDir(t, pinned);

  const db = await PostgresDatabase.connect(created.databaseUrl);
  created.registerClientClose(async () => {
    await db.close();
  });

  await applySqlMigrations(db, {
    migrationsDir: previousDir,
    logger: createLoggerStub(),
  });
  await insertRealisticFixtureRows(db);

  // Copy the full current tree and append a broken file after the latest migration.
  const brokenDir = mkdtempSync(path.join(tmpdir(), "okkey-broken-mig-"));
  t.after(() => {
    rmSync(brokenDir, { recursive: true, force: true });
  });
  const currentFiles = listMigrationSqlFiles();
  for (const filename of currentFiles) {
    copyFileSync(path.join(migrationsDir, filename), path.join(brokenDir, filename));
  }
  const brokenName = nextBrokenProbeMigrationFilename(currentFiles);
  writeFileSync(
    path.join(brokenDir, brokenName),
    "-- intentional failure for TSK-81 negative coverage\nSELECT 1/0;\n",
    "utf8",
  );

  await assert.rejects(
    () => applySqlMigrations(db, { migrationsDir: brokenDir, logger: createLoggerStub() }),
    (error: unknown) => {
      const text = error instanceof Error ? `${error.message} ${String((error as { cause?: unknown }).cause ?? "")}` : String(error);
      assert.match(text, /division by zero|postgres query failed/i);
      return true;
    },
  );

  // Actual runner behavior: one transaction for the whole run. Files that would
  // have applied before the broken file in the same run are rolled back too.
  // Only previously committed (previous-release) rows remain, each exactly once.
  const ledger = await readMigrationLedger(db);
  assertExactOnce(ledger, pinned);
  assert.equal(ledger.includes(brokenName), false);

  const users = await db.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM users",
  );
  assert.equal(users[0]?.count, "1");
});
