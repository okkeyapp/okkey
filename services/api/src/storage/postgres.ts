import { StorageConnectionError, StorageQueryError } from "./errors.ts";

type PgPoolLike = {
  connect(): Promise<PgClientLike>;
  query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  end(): Promise<void>;
  on(event: "error", listener: (error: Error) => void): void;
};

type PgClientLike = {
  query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  release(): void;
};

export interface QueryExecutor {
  query<T>(sql: string, params?: unknown[]): Promise<T[]>;
}

/** Optional pool settings applied when opening a Postgres connection pool. */
export interface PostgresPoolOptions {
  /** pg Pool `max` (default 10). */
  max?: number;
  /** How long to wait for a free pool client (ms). */
  connectionTimeoutMillis?: number;
  /**
   * Postgres `idle_in_transaction_session_timeout` in ms.
   * Ends sessions that stay idle inside an open transaction.
   */
  idleInTransactionSessionTimeoutMs?: number;
  /**
   * Postgres `statement_timeout` in ms. `0` disables the limit.
   * Migrations clear this for the migration transaction via SET LOCAL.
   */
  statementTimeoutMs?: number;
}

export class PostgresDatabase implements QueryExecutor {
  private readonly pool: PgPoolLike;

  constructor(pool: PgPoolLike) {
    this.pool = pool;
  }

  static async connect(
    databaseUrl: string,
    poolOptions: PostgresPoolOptions = {},
  ): Promise<PostgresDatabase> {
    let PoolCtor: new (opts: Record<string, unknown>) => PgPoolLike;

    try {
      const pgModule = (await import("pg")) as {
        Pool: new (opts: Record<string, unknown>) => PgPoolLike;
      };
      PoolCtor = pgModule.Pool;
    } catch {
      throw new StorageConnectionError(
        "Postgres driver is not installed. Install dependency `pg`.",
      );
    }

    const connectionTimeoutMillis = poolOptions.connectionTimeoutMillis ?? 10_000;
    const idleInTransactionSessionTimeoutMs =
      poolOptions.idleInTransactionSessionTimeoutMs ?? 60_000;
    const statementTimeoutMs = poolOptions.statementTimeoutMs ?? 120_000;
    const max = poolOptions.max ?? 10;

    const startupOptions = [
      `-c idle_in_transaction_session_timeout=${Math.max(0, idleInTransactionSessionTimeoutMs)}`,
      `-c statement_timeout=${Math.max(0, statementTimeoutMs)}`,
    ].join(" ");

    const pool = new PoolCtor({
      connectionString: databaseUrl,
      max,
      connectionTimeoutMillis,
      options: startupOptions,
    });
    // An idle client closed by the server (restart, pg_terminate_backend, DROP
    // DATABASE) emits `error`. Without a listener the process crashes, including
    // the next test that happens to be running.
    pool.on("error", () => {});
    const db = new PostgresDatabase(pool);
    await pingWithRetry(db);
    return db;
  }

  async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    try {
      const result = await this.pool.query<T>(sql, params);
      return result.rows;
    } catch (error) {
      throw new StorageQueryError("postgres query failed", error);
    }
  }

  async transaction<T>(fn: (tx: QueryExecutor) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const tx: QueryExecutor = {
        query: async <R>(sql: string, params: unknown[] = []) => {
          const result = await client.query<R>(sql, params);
          return result.rows;
        },
      };
      const result = await fn(tx);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async ping(): Promise<void> {
    await this.query("SELECT 1");
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

const CONNECT_RETRY_ATTEMPTS = 120;
const CONNECT_RETRY_DELAY_MS = 1000;

async function pingWithRetry(db: PostgresDatabase): Promise<void> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= CONNECT_RETRY_ATTEMPTS; attempt += 1) {
    try {
      await db.ping();
      return;
    } catch (error) {
      lastError = error;
      if (!isRetryableConnectError(error) || attempt === CONNECT_RETRY_ATTEMPTS) {
        throw error;
      }
      await delay(CONNECT_RETRY_DELAY_MS);
    }
  }
  throw lastError;
}

function isRetryableConnectError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("ECONNREFUSED") || message.includes("ENOTFOUND") || message.includes("ETIMEDOUT")) {
    return true;
  }
  if (typeof error === "object" && error !== null) {
    const details = (error as { details?: unknown }).details;
    const detailsText = details instanceof Error ? details.message : String(details ?? "");
    if (
      detailsText.includes("ECONNREFUSED") ||
      detailsText.includes("ENOTFOUND") ||
      detailsText.includes("ETIMEDOUT")
    ) {
      return true;
    }
  }
  return false;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
