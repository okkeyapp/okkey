import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const desktopRoot = join(root, "..");
const srcUrl = pathToFileURL(join(desktopRoot, "src", "serverUrl.ts")).href;

const {
  SERVER_URL_HTTPS_REQUIRED_ERROR,
  SERVER_URL_INVALID_ERROR,
  SERVER_URL_REQUIRED_ERROR,
  __setServerUrlStoreForTests,
  clearServerUrl,
  getServerUrl,
  isLoopbackHostname,
  normalizeServerUrl,
  setServerUrl,
  tryNormalizeServerUrl,
} = await import(srcUrl);

test("isLoopbackHostname only accepts localhost and 127.0.0.1", () => {
  assert.equal(isLoopbackHostname("localhost"), true);
  assert.equal(isLoopbackHostname("127.0.0.1"), true);
  assert.equal(isLoopbackHostname("LOCALHOST"), true);
  assert.equal(isLoopbackHostname("example.com"), false);
  assert.equal(isLoopbackHostname("localhost.example.com"), false);
  assert.equal(isLoopbackHostname("192.168.1.1"), false);
});

test("normalizeServerUrl requires a value and http(s) only", () => {
  assert.throws(() => normalizeServerUrl(""), (err) => err.message === SERVER_URL_REQUIRED_ERROR);
  assert.throws(
    () => normalizeServerUrl("   "),
    (err) => err.message === SERVER_URL_REQUIRED_ERROR,
  );
  assert.throws(
    () => normalizeServerUrl("ftp://files.example"),
    (err) => err.message === SERVER_URL_INVALID_ERROR,
  );
  assert.throws(
    () => normalizeServerUrl("https://user:pass@vault.example"),
    (err) => err.message === SERVER_URL_INVALID_ERROR,
  );
});

test("normalizeServerUrl requires https except for loopback http", () => {
  assert.equal(normalizeServerUrl("https://vault.example.com"), "https://vault.example.com");
  assert.equal(
    normalizeServerUrl("https://vault.example.com/api/"),
    "https://vault.example.com/api",
  );
  assert.equal(normalizeServerUrl("vault.example.com"), "https://vault.example.com");
  assert.equal(normalizeServerUrl("http://localhost:4000"), "http://localhost:4000");
  assert.equal(normalizeServerUrl("http://127.0.0.1:4000/"), "http://127.0.0.1:4000");
  assert.throws(
    () => normalizeServerUrl("http://vault.example.com"),
    (err) => err.message === SERVER_URL_HTTPS_REQUIRED_ERROR,
  );
  assert.throws(
    () => normalizeServerUrl("http://192.168.0.10:4000"),
    (err) => err.message === SERVER_URL_HTTPS_REQUIRED_ERROR,
  );
});

test("tryNormalizeServerUrl returns null for empty input", () => {
  assert.equal(tryNormalizeServerUrl(""), null);
  assert.equal(tryNormalizeServerUrl("  "), null);
  assert.equal(tryNormalizeServerUrl("https://okkey.example"), "https://okkey.example");
});

test("getServerUrl/setServerUrl use the injected store and re-validate", async () => {
  const memory = {
    value: null,
    async get() {
      return this.value;
    },
    async set(url) {
      this.value = url;
    },
    async clear() {
      this.value = null;
    },
  };
  __setServerUrlStoreForTests(memory);

  assert.equal(await getServerUrl(), null);
  assert.equal(await setServerUrl("https://api.example.com/"), "https://api.example.com");
  assert.equal(await getServerUrl(), "https://api.example.com");
  assert.equal(memory.value, "https://api.example.com");

  await assert.rejects(
    () => setServerUrl("http://evil.example"),
    (err) => err.message === SERVER_URL_HTTPS_REQUIRED_ERROR,
  );
  assert.equal(await getServerUrl(), "https://api.example.com");

  await clearServerUrl();
  assert.equal(await getServerUrl(), null);
  __setServerUrlStoreForTests(null);
});

test("desktop package exposes the typed serverUrl module path", () => {
  const pkg = JSON.parse(readFileSync(join(desktopRoot, "package.json"), "utf8"));
  assert.equal(pkg.name, "@okkey/desktop");
  assert.equal(
    readFileSync(join(desktopRoot, "src", "serverUrl.ts"), "utf8").includes("export async function getServerUrl"),
    true,
  );
  // Login/unlock must use this module; the temporary TSK-85 .mjs accessor is gone.
  assert.equal(pkg.exports?.["./serverUrl"], "./src/serverUrl.ts");
  assert.throws(
    () => readFileSync(join(desktopRoot, "src", "serverUrl.mjs"), "utf8"),
    (err) => err && err.code === "ENOENT",
  );
});
