import test from "node:test";
import assert from "node:assert/strict";

import {
  assertServerUrlAllowedByManagedPolicy,
  isSaasHostAllowed,
  MANAGED_POLICY_DENY_EXTERNAL_URL_ERROR,
  MANAGED_POLICY_DENY_NO_ALLOWED_URL_ERROR,
  MANAGED_POLICY_KEYS,
  parseManagedPolicy,
  readManagedPolicy,
  resolvePreferredServerUrl,
} from "./managedPolicy.ts";

test("parseManagedPolicy reads ServerUrl and DenyExternalServerUrls", () => {
  const parsed = parseManagedPolicy({
    [MANAGED_POLICY_KEYS.serverUrl]: "https://vault.example.com/app",
    [MANAGED_POLICY_KEYS.denyExternalServerUrls]: true,
  });
  assert.equal(parsed.serverUrl, "https://vault.example.com");
  assert.equal(parsed.denyExternalServerUrls, true);
});

test("parseManagedPolicy ignores invalid ServerUrl and non-true deny flag", () => {
  const parsed = parseManagedPolicy({
    [MANAGED_POLICY_KEYS.serverUrl]: "ftp://bad",
    [MANAGED_POLICY_KEYS.denyExternalServerUrls]: "yes",
  });
  assert.equal(parsed.serverUrl, null);
  assert.equal(parsed.denyExternalServerUrls, false);
});

test("assertServerUrlAllowedByManagedPolicy allows any URL when deny is off", () => {
  assert.doesNotThrow(() =>
    assertServerUrlAllowedByManagedPolicy("https://other.example.com", {
      serverUrl: "https://vault.example.com",
      denyExternalServerUrls: false,
    }),
  );
});

test("assertServerUrlAllowedByManagedPolicy refuses URLs outside allowlist", () => {
  assert.throws(
    () =>
      assertServerUrlAllowedByManagedPolicy("https://other.example.com", {
        serverUrl: "https://vault.example.com",
        denyExternalServerUrls: true,
      }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal(err.message, MANAGED_POLICY_DENY_EXTERNAL_URL_ERROR);
      return true;
    },
  );
});

test("assertServerUrlAllowedByManagedPolicy requires ServerUrl when deny is on", () => {
  assert.throws(
    () =>
      assertServerUrlAllowedByManagedPolicy("https://vault.example.com", {
        serverUrl: null,
        denyExternalServerUrls: true,
      }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal(err.message, MANAGED_POLICY_DENY_NO_ALLOWED_URL_ERROR);
      return true;
    },
  );
});

test("assertServerUrlAllowedByManagedPolicy accepts the policy ServerUrl", () => {
  assert.doesNotThrow(() =>
    assertServerUrlAllowedByManagedPolicy("vault.example.com", {
      serverUrl: "https://vault.example.com",
      denyExternalServerUrls: true,
    }),
  );
});

test("isSaasHostAllowed is false for isolated builds and deny policy", () => {
  assert.equal(
    isSaasHostAllowed({
      policy: { serverUrl: null, denyExternalServerUrls: false },
      isolatedBuild: true,
      saasWebBaseUrl: "https://example-saas.test",
    }),
    false,
  );
  assert.equal(
    isSaasHostAllowed({
      policy: { serverUrl: "https://vault.example.com", denyExternalServerUrls: true },
      isolatedBuild: false,
      saasWebBaseUrl: "https://example-saas.test",
    }),
    false,
  );
  assert.equal(
    isSaasHostAllowed({
      policy: { serverUrl: null, denyExternalServerUrls: false },
      isolatedBuild: false,
      saasWebBaseUrl: "https://example-saas.test",
    }),
    true,
  );
  assert.equal(
    isSaasHostAllowed({
      policy: { serverUrl: null, denyExternalServerUrls: false },
      isolatedBuild: false,
      saasWebBaseUrl: "",
    }),
    false,
  );
});

test("resolvePreferredServerUrl prefers managed ServerUrl", () => {
  assert.equal(
    resolvePreferredServerUrl({
      policy: { serverUrl: "https://vault.example.com", denyExternalServerUrls: true },
      uiWebBaseUrl: "https://other.example.com",
    }),
    "https://vault.example.com",
  );
  assert.equal(
    resolvePreferredServerUrl({
      policy: { serverUrl: null, denyExternalServerUrls: false },
      uiWebBaseUrl: "https://other.example.com",
    }),
    "https://other.example.com",
  );
});

test("readManagedPolicy returns empty policy when managed storage is missing", async () => {
  const g = globalThis as {
    chrome?: unknown;
    browser?: unknown;
  };
  const prevChrome = g.chrome;
  const prevBrowser = g.browser;
  g.chrome = undefined;
  g.browser = undefined;
  try {
    const policy = await readManagedPolicy();
    assert.deepEqual(policy, { serverUrl: null, denyExternalServerUrls: false });
  } finally {
    g.chrome = prevChrome;
    g.browser = prevBrowser;
  }
});

test("readManagedPolicy reads chrome.storage.managed", async () => {
  const g = globalThis as {
    chrome?: {
      storage?: {
        managed?: {
          get: (keys: string[]) => Promise<Record<string, unknown>>;
        };
      };
    };
  };
  const prev = g.chrome;
  g.chrome = {
    storage: {
      managed: {
        async get() {
          return {
            ServerUrl: "https://vault.example.com",
            DenyExternalServerUrls: true,
          };
        },
      },
    },
  };
  try {
    const policy = await readManagedPolicy();
    assert.equal(policy.serverUrl, "https://vault.example.com");
    assert.equal(policy.denyExternalServerUrls, true);
  } finally {
    g.chrome = prev;
  }
});
