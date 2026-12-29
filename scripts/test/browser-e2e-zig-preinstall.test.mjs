import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const workflowPath = join(root, ".github/workflows/browser-e2e.yml");
const workflow = readFileSync(workflowPath, "utf8");

const CACHE_PATHS = ["packages/crypto/dist", "apps/extension/public/okkey_crypto_engine_bg.wasm"];
const CACHE_KEY_PREFIX = "crypto-wasm-";
const CACHE_KEY_INPUTS = ["rust/crypto-engine/**", "Cargo.toml", "Cargo.lock", "packages/crypto/scripts/build.mjs"];

/**
 * Minimal, dependency-free parser for the job/step structure used in this
 * workflow. It splits the file by indentation instead of matching text anywhere.
 */
function parseJobs(yaml) {
  const lines = yaml.split("\n");
  const jobsIndex = lines.findIndex((line) => line === "jobs:");
  assert.ok(jobsIndex >= 0, "workflow has no top-level jobs: block");

  const jobs = {};
  let current = null;
  let step = null;

  for (let i = jobsIndex + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    if (/^\S/.test(line)) break; // next top-level key

    const jobMatch = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (jobMatch) {
      current = { id: jobMatch[1], lines: [], steps: [] };
      jobs[jobMatch[1]] = current;
      step = null;
      continue;
    }
    if (!current) continue;

    current.lines.push(line);
    const stepMatch = /^ {6}- (.*)$/.exec(line);
    if (stepMatch) {
      step = { header: stepMatch[1], lines: [line] };
      current.steps.push(step);
      continue;
    }
    if (step) {
      // Steps are the only nested list entries under `steps:` (indent 6).
      step.lines.push(line);
    }
  }

  for (const job of Object.values(jobs)) {
    job.text = job.lines.join("\n");
    job.steps = job.steps.map((s) => ({ text: s.lines.join("\n") }));
  }
  return jobs;
}

/** Returns the first step in a job whose text matches the pattern. */
function findStep(job, pattern) {
  return job.steps.find((s) => pattern.test(s.text));
}

function stepIndex(job, pattern) {
  return job.steps.findIndex((s) => pattern.test(s.text));
}

function cacheStepOf(job) {
  return job.steps.find((s) => /uses: actions\/cache@/.test(s.text) && /crypto-wasm-/.test(s.text));
}

function keyLineOf(text) {
  const match = /^\s+key:\s*(.+)$/m.exec(text);
  return match ? match[1].trim() : null;
}

function pathsOf(text) {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => /^\s+path:\s*\|\s*$/.test(l));
  assert.ok(start >= 0, "cache step has no path: block");
  const indent = lines[start].search(/\S/);
  const paths = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === "") continue;
    if (line.search(/\S/) <= indent) break; // next sibling key, e.g. `key:`
    paths.push(line.trim());
  }
  return paths;
}

function listFiles(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".git") continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) listFiles(full, out);
    else out.push(full);
  }
  return out;
}

const jobs = parseJobs(workflow);

test("browser-e2e workflow defines the expected jobs", () => {
  for (const id of ["changes", "build-wasm", "browser-e2e-run", "browser-e2e"]) {
    assert.ok(jobs[id], `job ${id} missing`);
  }
});

test("build-wasm restores the crypto WASM cache with the expected paths and key", () => {
  const job = jobs["build-wasm"];
  const cache = cacheStepOf(job);
  assert.ok(cache, "build-wasm has no crypto-wasm cache restore step");
  assert.match(cache.text, /id: wasm-cache/);
  assert.deepEqual(pathsOf(cache.text), CACHE_PATHS);
  const key = keyLineOf(cache.text);
  assert.ok(key?.startsWith(`${CACHE_KEY_PREFIX}\${{ runner.os }}-`), `unexpected cache key: ${key}`);
});

test("the cache key covers the Rust and WASM build sources", () => {
  const key = keyLineOf(cacheStepOf(jobs["build-wasm"]).text);
  const hashed = /hashFiles\(([^)]*)\)/.exec(key);
  assert.ok(hashed, "cache key does not hash any source files");
  for (const input of CACHE_KEY_INPUTS) {
    assert.ok(hashed[1].includes(`'${input}'`), `cache key does not hash ${input}`);
  }
});

test("build-wasm installs Rust with wasm32 target and wasm-pack before building, only on cache miss", () => {
  const job = jobs["build-wasm"];
  const rust = findStep(job, /uses: dtolnay\/rust-toolchain@/);
  assert.ok(rust, "build-wasm does not set up Rust");
  assert.match(rust.text, /targets: wasm32-unknown-unknown/);
  assert.match(rust.text, /toolchain: \$\{\{ env\.RUST_TOOLCHAIN \}\}/);
  assert.match(rust.text, /if: steps\.wasm-cache\.outputs\.cache-hit != 'true'/);

  const wasmPack = findStep(job, /run: bash scripts\/ci\/install-wasm-pack\.sh/);
  assert.ok(wasmPack, "build-wasm does not install wasm-pack");
  assert.match(wasmPack.text, /cache-hit != 'true'/);

  const build = findStep(job, /run: yarn build:wasm/);
  assert.ok(build, "build-wasm does not build WASM");
  assert.match(build.text, /if: steps\.wasm-cache\.outputs\.cache-hit != 'true'/);

  const rustIdx = stepIndex(job, /uses: dtolnay\/rust-toolchain@/);
  const packIdx = stepIndex(job, /install-wasm-pack\.sh/);
  const buildIdx = stepIndex(job, /run: yarn build:wasm/);
  assert.ok(rustIdx < packIdx && packIdx < buildIdx, "Rust, wasm-pack and WASM build must run in that order");
});

test("browser-e2e-run depends on build-wasm and restores the same cache with the same key", () => {
  const job = jobs["browser-e2e-run"];
  assert.match(job.text, /needs:[\s\S]*?- build-wasm/, "browser-e2e-run must need build-wasm");

  const cache = cacheStepOf(job);
  assert.ok(cache, "browser-e2e-run does not restore the crypto WASM cache");
  assert.deepEqual(pathsOf(cache.text), CACHE_PATHS);

  const buildKey = keyLineOf(cacheStepOf(jobs["build-wasm"]).text);
  assert.equal(keyLineOf(cache.text), buildKey, "cache key differs from build-wasm");
});

test("browser-e2e-run fails when the cache artifact is missing", () => {
  const job = jobs["browser-e2e-run"];
  const verify = findStep(job, /if: steps\.wasm-cache\.outputs\.cache-hit != 'true'/);
  assert.ok(verify, "browser-e2e-run has no guard for a missing cache");
  assert.match(verify.text, /exit 1/, "missing-cache guard must exit non-zero");
  assert.match(verify.text, /::error::/, "missing-cache guard must emit an error annotation");
});

test("browser-e2e-run consumes the cached WASM before building the web app and extension", () => {
  const job = jobs["browser-e2e-run"];
  const cacheIdx = stepIndex(job, /id: wasm-cache/);
  const webIdx = stepIndex(job, /Build web like apps\/web\/Dockerfile/);
  const extIdx = stepIndex(job, /yarn build:extension:chromium/);
  assert.ok(cacheIdx >= 0 && webIdx > cacheIdx, "web build must follow the WASM cache restore");
  assert.ok(extIdx > cacheIdx, "extension build must follow the WASM cache restore");
});

test("browser-e2e-run and its shards never rebuild WASM", () => {
  const job = jobs["browser-e2e-run"];
  assert.doesNotMatch(job.text, /yarn build:wasm\b/);
  assert.doesNotMatch(job.text, /wasm-pack build/);
  assert.doesNotMatch(job.text, /install-wasm-pack\.sh/);
  assert.doesNotMatch(job.text, /dtolnay\/rust-toolchain/);
});

test("the browser-e2e gate fails if build-wasm (or any required job) does not succeed", () => {
  const job = jobs["browser-e2e"];
  assert.match(job.text, /needs:[\s\S]*?- build-wasm/, "gate must need build-wasm");
  assert.match(job.text, /WASM_RESULT: \$\{\{ needs\.build-wasm\.result \}\}/);
  const gate = findStep(job, /Require path-filtered job result/);
  assert.ok(gate, "gate step missing");
  assert.match(gate.text, /build-wasm finished with/);
  assert.match(gate.text, /case "\$WASM_RESULT" in[\s\S]*success\|skipped\) ;;[\s\S]*exit 1/);
});

test("no workflow, composite action, or build script reintroduces a Zig install", () => {
  const scanned = listFiles(join(root, ".github")).concat(listFiles(join(root, "scripts")));
  const zigInstallers = [];
  for (const file of scanned) {
    if (file.endsWith(".test.mjs")) continue;
    if (!/\.(ya?ml|sh|mjs|js)$/.test(file)) continue;
    const text = readFileSync(file, "utf8");
    if (/\bziglang\b|ziglang\.org|ziglang-\d|command -v zig\b/.test(text)) {
      zigInstallers.push(relative(root, file));
    }
  }

  // Zig is not installed anywhere today. If it is reintroduced, the download
  // must be pinned to a version and verified by SHA-256 before use.
  for (const file of zigInstallers) {
    const text = readFileSync(join(root, file), "utf8");
    assert.match(text, /ZIG_VERSION[:=]/, `${file}: Zig install must pin ZIG_VERSION`);
    assert.match(text, /sha256sum -c|shasum -a 256 -c/, `${file}: Zig download must be SHA-256 verified`);
    assert.match(text, /--proto '=https'/, `${file}: Zig download must be HTTPS-only`);
  }
  assert.deepEqual(zigInstallers, [], "Zig must not be installed in browser-e2e; update this test if that changes");
});
