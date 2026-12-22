import test from "node:test";
import assert from "node:assert/strict";

import {
  assertServerUrlAllowedByManagedPolicy,
  isManagedPolicyEmpty,
  isSaasHostAllowed,
  MANAGED_POLICY_DENY_EXTERNAL_URL_ERROR,
  MANAGED_POLICY_DENY_NO_ALLOWED_URL_ERROR,
  MANAGED_POLICY_KEYS,
  MANAGED_POLICY_SESSION_KEY,
  managedPoliciesEqual,
  managedPolicyKeysChanged,
  parseManagedPolicy,
  readManagedPolicy,
  readManagedPolicySessionSnapshot,
  readManagedPolicyWithRetry,
  refreshManagedPolicySnapshot,
  resolvePreferredServerUrl,
  subscribeManagedPolicy,
  writeManagedPolicySessionSnapshot,
  EMPTY_MANAGED_POLICY,
} from "./managedPolicy.ts";

type StorageAreaMock = {
  get: (keys?: unknown) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
  remove: (keys: string | string[]) => Promise<void>;
};

type OnChangedListener = (
  changes: Record<string, { newValue?: unknown; oldValue?: unknown }>,
  areaName: string,
) => void;

function installManagedStorageMocks(input: {
  managed?: Record<string, unknown>;
  session?: Record<string, unknown>;
}): {
  managed: Record<string, unknown>;
  session: Record<string, unknown>;
  emitManagedChange: (
    changes: Record<string, { newValue?: unknown; oldValue?: unknown }>,
  ) => void;
  restore: () => void;
} {
  const managedStore = input.managed ?? {};
  const sessionStore = input.session ?? {};
  const listeners = new Set<OnChangedListener>();
  const g = globalThis as {
    chrome?: unknown;
    browser?: unknown;
  };
  const prevChrome = g.chrome;
  const prevBrowser = g.browser;

  const managedArea: StorageAreaMock = {
    async get(keys) {
      if (keys == null) return { ...managedStore };
      if (typeof keys === "string") {
        return keys in managedStore ? { [keys]: managedStore[keys] } : {};
      }
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const key of keys) {
          if (key in managedStore) out[key] = managedStore[key];
        }
        return out;
      }
      return {};
    },
    async set(items) {
      Object.assign(managedStore, items);
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const key of list) delete managedStore[key];
    },
  };
  const sessionArea: StorageAreaMock = {
    async get(keys) {
      if (typeof keys === "string") {
        return keys in sessionStore ? { [keys]: sessionStore[keys] } : {};
      }
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const key of keys) {
          if (key in sessionStore) out[key] = sessionStore[key];
        }
        return out;
      }
      return { ...sessionStore };
    },
    async set(items) {
      Object.assign(sessionStore, items);
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const key of list) delete sessionStore[key];
    },
  };

  g.chrome = {
    storage: {
      managed: managedArea,
      session: sessionArea,
      onChanged: {
        addListener(listener: OnChangedListener) {
          listeners.add(listener);
        },
        removeListener(listener: OnChangedListener) {
          listeners.delete(listener);
        },
      },
    },
  };
  g.browser = undefined;

  return {
    managed: managedStore,
    session: sessionStore,
    emitManagedChange(changes) {
      for (const listener of listeners) {
        listener(changes, "managed");
      }
    },
    restore() {
      g.chrome = prevChrome;
      g.browser = prevBrowser;
    },
  };
}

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

test("policy present at open: refreshManagedPolicySnapshot reads managed and writes session", async () => {
  const mocks = installManagedStorageMocks({
    managed: {
      ServerUrl: "https://vault.example.com",
      DenyExternalServerUrls: true,
    },
  });
  try {
    const policy = await refreshManagedPolicySnapshot({ delaysMs: [0], sleep: async () => {} });
    assert.equal(policy.serverUrl, "https://vault.example.com");
    assert.equal(policy.denyExternalServerUrls, true);
    const snapshot = await readManagedPolicySessionSnapshot();
    assert.deepEqual(snapshot, policy);
    assert.ok(mocks.session[MANAGED_POLICY_SESSION_KEY]);
  } finally {
    mocks.restore();
  }
});

test("readManagedPolicyWithRetry keeps trying while first reads are empty", async () => {
  let attempts = 0;
  const policy = await readManagedPolicyWithRetry({
    delaysMs: [0, 0, 0],
    sleep: async () => {},
    async readLive() {
      attempts += 1;
      if (attempts < 3) {
        return { ...EMPTY_MANAGED_POLICY };
      }
      return {
        serverUrl: "https://vault.example.com",
        denyExternalServerUrls: true,
      };
    },
  });
  assert.equal(attempts, 3);
  assert.equal(policy.serverUrl, "https://vault.example.com");
  assert.equal(isManagedPolicyEmpty(policy), false);
});

test("refreshManagedPolicySnapshot prefers warm session cache when live read stays empty", async () => {
  const mocks = installManagedStorageMocks({
    managed: {},
    session: {
      [MANAGED_POLICY_SESSION_KEY]: {
        serverUrl: "https://vault.example.com",
        denyExternalServerUrls: true,
      },
    },
  });
  try {
    const policy = await refreshManagedPolicySnapshot({
      delaysMs: [0],
      sleep: async () => {},
    });
    assert.equal(policy.serverUrl, "https://vault.example.com");
    assert.equal(policy.denyExternalServerUrls, true);
  } finally {
    mocks.restore();
  }
});

test("policy arriving after open via onChanged updates snapshot and notifies", async () => {
  const mocks = installManagedStorageMocks({ managed: {} });
  const seen: Array<{ serverUrl: string | null; denyExternalServerUrls: boolean }> = [];
  try {
    const stop = subscribeManagedPolicy((policy) => {
      seen.push(policy);
    });
    mocks.managed.ServerUrl = "https://vault.example.com";
    mocks.managed.DenyExternalServerUrls = true;
    mocks.emitManagedChange({
      ServerUrl: { newValue: "https://vault.example.com" },
      DenyExternalServerUrls: { newValue: true },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(seen.length, 1);
    assert.equal(seen[0]?.serverUrl, "https://vault.example.com");
    assert.equal(seen[0]?.denyExternalServerUrls, true);
    const snapshot = await readManagedPolicySessionSnapshot();
    assert.deepEqual(snapshot, seen[0]);
    stop();
  } finally {
    mocks.restore();
  }
});

test("policy removed via onChanged clears snapshot and notifies empty policy", async () => {
  const mocks = installManagedStorageMocks({
    managed: {
      ServerUrl: "https://vault.example.com",
      DenyExternalServerUrls: true,
    },
  });
  const seen: Array<{ serverUrl: string | null; denyExternalServerUrls: boolean }> = [];
  try {
    await writeManagedPolicySessionSnapshot({
      serverUrl: "https://vault.example.com",
      denyExternalServerUrls: true,
    });
    const stop = subscribeManagedPolicy((policy) => {
      seen.push(policy);
    });
    delete mocks.managed.ServerUrl;
    delete mocks.managed.DenyExternalServerUrls;
    mocks.emitManagedChange({
      ServerUrl: { oldValue: "https://vault.example.com" },
      DenyExternalServerUrls: { oldValue: true },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(seen.length, 1);
    assert.deepEqual(seen[0], EMPTY_MANAGED_POLICY);
    assert.equal(isManagedPolicyEmpty(seen[0]!), true);
    const snapshot = await readManagedPolicySessionSnapshot();
    assert.deepEqual(snapshot, EMPTY_MANAGED_POLICY);
    stop();
  } finally {
    mocks.restore();
  }
});

test("managedPolicyKeysChanged and managedPoliciesEqual helpers", () => {
  assert.equal(managedPolicyKeysChanged({ ServerUrl: { newValue: "https://x" } }), true);
  assert.equal(managedPolicyKeysChanged({ other: { newValue: 1 } }), false);
  assert.equal(
    managedPoliciesEqual(
      { serverUrl: "https://vault.example.com", denyExternalServerUrls: true },
      { serverUrl: "https://vault.example.com", denyExternalServerUrls: true },
    ),
    true,
  );
  assert.equal(
    managedPoliciesEqual(
      { serverUrl: "https://vault.example.com", denyExternalServerUrls: true },
      { serverUrl: null, denyExternalServerUrls: true },
    ),
    false,
  );
});
