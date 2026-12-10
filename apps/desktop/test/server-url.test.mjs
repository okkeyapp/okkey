import assert from "node:assert/strict";
import test from "node:test";

import {
  DESKTOP_DEV_API_BASE_URL,
  getConfiguredServerUrl,
  normalizeServerUrl,
} from "../src/serverUrl.mjs";
import {
  DESKTOP_DEVICE_CHANNEL,
  buildDesktopRuntimeConfig,
  buildDesktopRuntimeConfigScript,
} from "../src/runtimeConfig.mjs";

test("getConfiguredServerUrl falls back to local API in development", () => {
  assert.equal(getConfiguredServerUrl({}), DESKTOP_DEV_API_BASE_URL);
  assert.equal(
    getConfiguredServerUrl({ OKKEY_API_BASE_URL: "   " }),
    DESKTOP_DEV_API_BASE_URL,
  );
});

test("getConfiguredServerUrl prefers OKKEY_API_BASE_URL", () => {
  assert.equal(
    getConfiguredServerUrl({
      OKKEY_API_BASE_URL: "https://vault.example.com/",
      OKKEY_API_PUBLIC_URL: "https://other.example.com",
      VITE_API_BASE_URL: "http://localhost:9999",
    }),
    "https://vault.example.com",
  );
});

test("normalizeServerUrl rejects unsafe or invalid values", () => {
  assert.equal(normalizeServerUrl("undefined"), null);
  assert.equal(normalizeServerUrl("ftp://x"), null);
  assert.equal(normalizeServerUrl('https://evil.example/"'), null);
  assert.equal(normalizeServerUrl("https://ok.example/api/v1/"), "https://ok.example/api/v1");
});

test("runtime config injects Desktop channel and absolute API URL", () => {
  const config = buildDesktopRuntimeConfig({
    OKKEY_API_BASE_URL: "http://127.0.0.1:4000",
  });
  assert.deepEqual(config, {
    apiBaseUrl: "http://127.0.0.1:4000",
    channel: DESKTOP_DEVICE_CHANNEL,
  });

  const script = buildDesktopRuntimeConfigScript({
    OKKEY_API_BASE_URL: "http://127.0.0.1:4000",
  });
  assert.match(script, /window\.__OKKEY_RUNTIME__/);
  assert.match(script, /Desktop/);
  assert.match(script, /http:\/\/127\.0\.0\.1:4000/);
  assert.equal(script.includes("masterPassword"), false);
  assert.equal(script.includes("vaultKey"), false);
});
