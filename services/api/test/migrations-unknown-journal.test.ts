import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import {
  applySqlMigrations,
  assertNoUnknownJournalMigrations,
  MIGRATION_APPLIED_NAME_ALIASES,
} from "../src/storage/migrate.ts";
import type { PostgresDatabase, QueryExecutor } from "../src/storage/postgres.ts";

function createLoggerStub() {
  return {
    info(_message: string, _extra?: Record<string, unknown>) {},
    warn(_message: string, _extra?: Record<string, unknown>) {},
    error(_message: string, _extra?: Record<string, unknown>) {},
  };
}

function writeMigrationsDir(t: TestContext, filenames: readonly string[]): string {
  const dir = mkdtempSync(path.join(tmpdir(), "okkey-mig-unknown-"));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  for (const filename of filenames) {
    writeFileSync(path.join(dir, filename), "SELECT 1;\n", "utf8");
  }
  return dir;
}

test("assertNoUnknownJournalMigrations lists unknown rows clearly", () => {
  assert.doesNotThrow(() =>
    assertNoUnknownJournalMigrations(["0001_init.sql"], ["0001_init.sql", "0002_next.sql"]),
  );
  assert.throws(
    () =>
      assertNoUnknownJournalMigrations(
        ["0001_init.sql", "0099_future.sql", "0098_also_future.sql"],
        ["0001_init.sql"],
      ),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /database schema is newer than this image version/i);
      assert.match(error.message, /0098_also_future\.sql/);
      assert.match(error.message, /0099_future\.sql/);
      assert.match(error.message, /Restore the database dump taken before the upgrade/i);
      return true;
    },
  );
});

test("applySqlMigrations refuses a journal row the image does not ship", async (t) => {
  if (await skipIfPostgresDown(t)) {
    return;
  }
  const migrationsDir = writeMigrationsDir(t, ["0001_init.sql", "0002_next.sql"]);
  await withSchema(async ({ db, query }) => {
    await query(`
      CREATE TABLE schema_migrations (
        filename text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await query("INSERT INTO schema_migrations (filename) VALUES ($1)", ["0001_init.sql"]);
    await query("INSERT INTO schema_migrations (filename) VALUES ($1)", ["0002_next.sql"]);
    await query("INSERT INTO schema_migrations (filename) VALUES ($1)", [
      "0099_unknown_future.sql",
    ]);

    await assert.rejects(
      () => applySqlMigrations(db, { migrationsDir, logger: createLoggerStub() }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /database schema is newer than this image version/i);
        assert.match(error.message, /0099_unknown_future\.sql/);
        assert.match(error.message, /Restore the database dump taken before the upgrade/i);
        return true;
      },
    );

    const ledger = await query<{ filename: string }>(
      "SELECT filename FROM schema_migrations ORDER BY filename",
    );
    assert.deepEqual(
      ledger.map((row) => row.filename),
      ["0001_init.sql", "0002_next.sql", "0099_unknown_future.sql"],
    );
  });
});

test("applySqlMigrations starts normally and stays idle on a matching schema", async (t) => {
  if (await skipIfPostgresDown(t)) {
    return;
  }
  const migrationsDir = writeMigrationsDir(t, ["0001_init.sql", "0002_next.sql"]);
  await withSchema(async ({ db, query }) => {
    const first = await applySqlMigrations(db, { migrationsDir, logger: createLoggerStub() });
    assert.deepEqual(first.applied, ["0001_init.sql", "0002_next.sql"]);
    assert.deepEqual(first.skipped, []);

    const again = await applySqlMigrations(db, { migrationsDir, logger: createLoggerStub() });
    assert.deepEqual(again.applied, []);
    assert.deepEqual(again.skipped, ["0001_init.sql", "0002_next.sql"]);

    const ledger = await query<{ filename: string }>(
      "SELECT filename FROM schema_migrations ORDER BY filename",
    );
    assert.deepEqual(
      ledger.map((row) => row.filename),
      ["0001_init.sql", "0002_next.sql"],
    );
  });
});

test("legacy alias journal rows are rewritten and not treated as unknown", async (t) => {
  if (await skipIfPostgresDown(t)) {
    return;
  }
  const currentFiles = Object.keys(MIGRATION_APPLIED_NAME_ALIASES).sort((left, right) =>
    left.localeCompare(right),
  );
  assert.ok(currentFiles.length > 0);
  const migrationsDir = writeMigrationsDir(t, currentFiles);

  await withSchema(async ({ db, query }) => {
    await query(`
      CREATE TABLE schema_migrations (
        filename text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    for (const current of currentFiles) {
      const legacy = MIGRATION_APPLIED_NAME_ALIASES[current]?.[0];
      assert.ok(legacy, current);
      await query("INSERT INTO schema_migrations (filename) VALUES ($1)", [legacy]);
    }

    const before = await query<{ filename: string }>(
      "SELECT filename FROM schema_migrations ORDER BY filename",
    );
    assert.equal(
      before.some((row) => currentFiles.includes(row.filename)),
      false,
    );

    const upgraded = await applySqlMigrations(db, { migrationsDir, logger: createLoggerStub() });
    assert.deepEqual(upgraded.applied, []);
    assert.deepEqual(upgraded.skipped, currentFiles);

    const ledger = await query<{ filename: string }>(
      "SELECT filename FROM schema_migrations ORDER BY filename",
    );
    assert.deepEqual(
      ledger.map((row) => row.filename),
      currentFiles,
    );

    const again = await applySqlMigrations(db, { migrationsDir, logger: createLoggerStub() });
    assert.deepEqual(again.applied, []);
    assert.deepEqual(again.skipped, currentFiles);
  });
});

const databaseUrl = process.env.DATABASE_URL ?? "postgresql://okkey:okkey@127.0.0.1:5432/okkey";

async function skipIfPostgresDown(t: TestContext): Promise<boolean> {
  try {
    const { Client } = await import("pg");
    const client = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 1500 });
    await client.connect();
    await client.query("SELECT 1");
    await client.end();
    return false;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    t.skip(`Postgres unavailable (${message})`);
    return true;
  }
}

type SqlQuery = <T>(sql: string, params?: unknown[]) => Promise<T[]>;

async function withSchema(
  run: (ctx: { db: PostgresDatabase; query: SqlQuery }) => Promise<void>,
): Promise<void> {
  const { Client } = (await import("pg")) as {
    Client: new (opts: { connectionString: string }) => {
      connect(): Promise<void>;
      query(
        sql: string,
        params?: unknown[],
      ): Promise<{ rows: unknown[]; rowCount: number | null }>;
      end(): Promise<void>;
    };
  };
  const schema = `mig_unk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  const query: SqlQuery = async <T>(sql: string, params: unknown[] = []) => {
    const result = await client.query(sql, params);
    return result.rows as T[];
  };
  const db = {
    async transaction<T>(fn: (tx: QueryExecutor) => Promise<T>): Promise<T> {
      await client.query("BEGIN");
      try {
        const value = await fn({ query });
        await client.query("COMMIT");
        return value;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    },
  } as PostgresDatabase;
  try {
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}`);
    await run({ db, query });
  } finally {
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await client.end();
  }
}
