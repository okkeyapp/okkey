import assert from "node:assert/strict";
import test from "node:test";
import { assertPartition, discoverTests, partitionTests, resolveConcurrency } from "../run-api-tests.mjs";

const { all, parallel, serial } = partitionTests();

test("partition covers every API test exactly once", () => {
  assert.ok(all.length > 0);
  assert.deepEqual(all, discoverTests());
  assert.deepEqual([...parallel, ...serial].sort(), all);
  assert.equal(new Set([...parallel, ...serial]).size, all.length);
});

test("assertPartition fails on missed or duplicated files", () => {
  assert.throws(() => assertPartition(["a", "b"], ["a"], []), /missed=\[b\]/);
  assert.throws(() => assertPartition(["a"], ["a"], ["a"]), /duplicated=\[a\]/);
});

test("database-backed tests are serial", () => {
  for (const f of [
    "core-flow.integration.test.ts",
    "migrations-empty-database.test.ts",
    "storage.integration.test.ts",
    "two-factor.integration.test.ts",
  ]) {
    assert.ok(serial.includes(f), `${f} should be serial`);
  }
});

test("pure unit tests run in parallel", () => {
  for (const f of ["system-updates.test.ts", "device-session-race.test.ts", "email.sender.test.ts"]) {
    assert.ok(parallel.includes(f), `${f} should be parallel`);
  }
});

test("concurrency resolution", () => {
  assert.equal(resolveConcurrency({}, 1), 2);
  assert.equal(resolveConcurrency({}, 4), 4);
  assert.equal(resolveConcurrency({}, 64), 6);
  assert.equal(resolveConcurrency({ API_TEST_CONCURRENCY: "3" }, 64), 3);
  assert.equal(resolveConcurrency({ API_TEST_CONCURRENCY: " " }, 4), 4);
  assert.throws(() => resolveConcurrency({ API_TEST_CONCURRENCY: "0" }), /Invalid/);
  assert.throws(() => resolveConcurrency({ API_TEST_CONCURRENCY: "abc" }), /Invalid/);
});
