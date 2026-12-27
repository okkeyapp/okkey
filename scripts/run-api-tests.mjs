#!/usr/bin/env node
// Runs services/api/test/*.test.ts in two disjoint groups:
//   parallel: pure unit tests (no Postgres/Redis/migrations/shared external state)
//   serial:   tests touching Postgres/Redis/migrations/integration-env/e2e (--test-concurrency=1)
// Classification is conservative: anything that looks DB-related goes to serial.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TEST_DIR = path.join(ROOT, "services/api/test");

const FILENAME_SERIAL = [/\.integration\.test\.ts$/, /\.e2e\.test\.ts$/, /^migrations-.*\.test\.ts$/];

const CONTENT_SERIAL = [
  /integration-env/,
  /skipIfPostgresDown/,
  /process\.env\.(DATABASE_URL|REDIS_URL|POSTGRES_\w+)/,
  /\bREDIS_URL\b/,
  /["']ioredis["']|["']pg["']|["']redis["']/,
  /\bTRUNCATE\s+TABLE\b|\bDROP\s+(TABLE|SCHEMA|DATABASE)\b|\bCREATE\s+DATABASE\b/i,
  /\b(runMigrations|applyMigrations|applySqlMigrations)\b/,
  /\bcreateStorageLayer\b/,
  // Runtime (non type-only) imports of the real Postgres layer.
  /^import\s+(?!type\b)[^;]*?from\s+["'][^"']*src\/storage\/(postgres|migrate|index)\.ts["']/m,
];

export function discoverTests(dir = TEST_DIR) {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".test.ts"))
    .sort();
}

function localImports(source) {
  const out = [];
  for (const m of source.matchAll(/from\s+["']\.\/([^"']+\.ts)["']/g)) out.push(m[1]);
  return out;
}

export function partitionTests(dir = TEST_DIR) {
  const all = discoverTests(dir);
  const sources = new Map();
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".ts"))) {
    sources.set(f, readFileSync(path.join(dir, f), "utf8"));
  }
  const isDirect = (f) =>
    FILENAME_SERIAL.some((r) => r.test(f)) || CONTENT_SERIAL.some((r) => r.test(sources.get(f) ?? ""));

  // Non-test helper modules that are DB-bound taint every test importing them (transitively).
  const tainted = new Set(
    [...sources.keys()].filter((f) => !f.endsWith(".test.ts") && isDirect(f)),
  );
  for (let changed = true; changed; ) {
    changed = false;
    for (const [f, src] of sources) {
      if (f.endsWith(".test.ts") || tainted.has(f)) continue;
      if (localImports(src).some((i) => tainted.has(i))) {
        tainted.add(f);
        changed = true;
      }
    }
  }

  const parallel = [];
  const serial = [];
  for (const f of all) {
    const dependsOnTainted = localImports(sources.get(f)).some((i) => tainted.has(i));
    (isDirect(f) || dependsOnTainted ? serial : parallel).push(f);
  }
  assertPartition(all, parallel, serial);
  return { all, parallel, serial };
}

export function assertPartition(all, parallel, serial) {
  const seen = new Map();
  for (const f of [...parallel, ...serial]) seen.set(f, (seen.get(f) ?? 0) + 1);
  const duplicated = [...seen].filter(([, n]) => n > 1).map(([f]) => f);
  const missed = all.filter((f) => !seen.has(f));
  const unknown = [...seen.keys()].filter((f) => !all.includes(f));
  if (duplicated.length || missed.length || unknown.length) {
    throw new Error(
      `API test partition invariant violated: missed=[${missed}] duplicated=[${duplicated}] unknown=[${unknown}]`,
    );
  }
}

export function resolveConcurrency(env = process.env, available = os.availableParallelism()) {
  const raw = env.API_TEST_CONCURRENCY;
  if (raw !== undefined && raw.trim() !== "") {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1) {
      throw new Error(`Invalid API_TEST_CONCURRENCY=${JSON.stringify(raw)} (expected positive integer)`);
    }
    return n;
  }
  return Math.max(2, Math.min(available, 6));
}

function runGroup(label, files, concurrency) {
  if (files.length === 0) return 0;
  console.log(`\n[test:api] ${label}: ${files.length} files, --test-concurrency=${concurrency}`);
  const result = spawnSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "--import",
      "./services/api/test/apply-api-test-rate-limits.ts",
      "--test",
      `--test-concurrency=${concurrency}`,
      ...files.map((f) => path.join("services/api/test", f)),
    ],
    { cwd: ROOT, stdio: "inherit" },
  );
  return result.status ?? 1;
}

function main(argv) {
  const list = argv.includes("--list") || argv.includes("--dry-run");
  const { all, parallel, serial } = partitionTests();
  const concurrency = resolveConcurrency();

  if (list) {
    console.log(`total: ${all.length}\nparallel: ${parallel.length} (concurrency ${concurrency})\nserial: ${serial.length}`);
    console.log("\n# parallel\n" + parallel.join("\n"));
    console.log("\n# serial\n" + serial.join("\n"));
    return 0;
  }

  // Serial group first: DB state is never shared with the parallel group's processes.
  const serialStatus = runGroup("serial", serial, 1);
  const parallelStatus = runGroup("parallel", parallel, concurrency);
  console.log(
    `\n[test:api] summary: parallel ${parallel.length} files (${parallelStatus === 0 ? "ok" : "FAILED"}), ` +
      `serial ${serial.length} files (${serialStatus === 0 ? "ok" : "FAILED"})`,
  );
  return serialStatus === 0 && parallelStatus === 0 ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
