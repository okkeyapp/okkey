import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "../src/config.ts";
import { PostgresDatabase } from "../src/storage/postgres.ts";
import { skipIfIntegrationUnavailable } from "./integration-env.ts";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("integration: pg_terminate_backend during a transaction rejects without taking down the process", async (t) => {
  if (await skipIfIntegrationUnavailable(t)) {
    return;
  }
  const config = loadConfig();
  const db = await PostgresDatabase.connect(config.databaseUrl, {
    connectionTimeoutMillis: config.pgPoolConnectionTimeoutMillis,
    idleInTransactionSessionTimeoutMs: config.pgIdleInTransactionSessionTimeoutMs,
    statementTimeoutMs: config.pgStatementTimeoutMs,
    keepAlive: config.pgPoolKeepAlive,
    keepAliveInitialDelayMillis: config.pgPoolKeepAliveInitialDelayMillis,
  });
  t.after(async () => {
    await db.close();
  });

  await assert.rejects(
    () =>
      db.transaction(async (tx) => {
        const rows = await tx.query<{ pid: number }>("SELECT pg_backend_pid()::int AS pid");
        const pid = rows[0]?.pid;
        assert.ok(pid && pid > 0);
        // Terminate the checked-out backend from a separate pool connection.
        await db.query("SELECT pg_terminate_backend($1)", [pid]);
        // Give the socket a moment to surface the closed connection.
        await delay(50);
        await tx.query("SELECT 1");
      }),
  );

  const stillAlive = await db.query<{ ok: number }>("SELECT 1 AS ok");
  assert.equal(stillAlive[0]?.ok, 1);
});

test("integration: idle_in_transaction_session_timeout rejects and leaves the pool usable", async (t) => {
  if (await skipIfIntegrationUnavailable(t)) {
    return;
  }
  const config = loadConfig();
  const db = await PostgresDatabase.connect(config.databaseUrl, {
    connectionTimeoutMillis: config.pgPoolConnectionTimeoutMillis,
    // Short enough for the test, long enough to finish BEGIN + SELECT 1.
    idleInTransactionSessionTimeoutMs: 1_000,
    statementTimeoutMs: 0,
    keepAlive: config.pgPoolKeepAlive,
    keepAliveInitialDelayMillis: config.pgPoolKeepAliveInitialDelayMillis,
  });
  t.after(async () => {
    await db.close();
  });

  await assert.rejects(
    () =>
      db.transaction(async (tx) => {
        await tx.query("SELECT 1");
        // Idle past the session timeout while still inside the transaction.
        await delay(2_500);
        await tx.query("SELECT 1");
      }),
  );

  const stillAlive = await db.query<{ ok: number }>("SELECT 1 AS ok");
  assert.equal(stillAlive[0]?.ok, 1);
});
