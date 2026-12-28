import test from "node:test";
import assert from "node:assert/strict";

import { claimExtensionShareDelivery, prepareExtensionShareDelivery } from "./deviceShareDelivery.ts";
import { pollExtensionDeviceTrust, registerExtensionDevice } from "./deviceTrust.ts";
import { STORAGE_KEYS, wipeAllExtensionData } from "./storage.ts";

type Store = Record<string, unknown>;

const FINGERPRINT = "fp-1";
const USER_ID = "user-1";
const SECRET_ENVELOPE = "RU5WRUxPUEUtU0VDUkVULVZBTFVF";
const SECRET_SHARE_BYTE = 77;

type DeviceRow = {
  device_id: string;
  device_name: string;
  device_fingerprint: string;
  status: "trusted" | "pending_approval";
  platform: string;
  os_name: string;
  os_version: string;
  app_version: string;
  client_type: string;
  ip_address: string;
  country: string | null;
  city: string | null;
  created_at: string;
  last_seen_at: string | null;
  approved_at: string | null;
  is_current: boolean;
  approval_expires_at: string | null;
};

function deviceRow(id: string, status: DeviceRow["status"]): DeviceRow {
  return {
    device_id: id,
    device_name: "Ext",
    device_fingerprint: FINGERPRINT,
    status,
    platform: "extension",
    os_name: "Chrome",
    os_version: "1",
    app_version: "extension",
    client_type: "extension",
    ip_address: "127.0.0.1",
    country: null,
    city: null,
    created_at: "2026-01-01T00:00:00.000Z",
    last_seen_at: null,
    approved_at: null,
    is_current: true,
    approval_expires_at: null,
  };
}

function installStorage(store: Store): () => void {
  const session: Store = {};
  const area = (data: Store) => ({
    async get(keys?: unknown) {
      if (typeof keys === "string") {
        return keys in data ? { [keys]: data[keys] } : {};
      }
      if (Array.isArray(keys)) {
        const out: Store = {};
        for (const key of keys as string[]) {
          if (key in data) out[key] = data[key];
        }
        return out;
      }
      return { ...data };
    },
    async set(items: Store) {
      Object.assign(data, items);
    },
    async remove(keys: string | string[]) {
      for (const key of Array.isArray(keys) ? keys : [keys]) {
        delete data[key];
      }
    },
    async clear() {
      for (const key of Object.keys(data)) delete data[key];
    },
  });
  const g = globalThis as { browser?: unknown; chrome?: unknown };
  const prevBrowser = g.browser;
  const prevChrome = g.chrome;
  const storage = { local: area(store), session: area(session) };
  g.browser = { storage, runtime: { async sendMessage() {} } };
  g.chrome = { storage };
  return () => {
    g.browser = prevBrowser;
    g.chrome = prevChrome;
  };
}

function apiError(status: number, code: string): Error {
  return Object.assign(new Error("request failed"), {
    name: "ApiRequestError",
    status,
    body: { error: code },
  });
}

let keyCounter = 0;
async function fakeGenerate() {
  keyCounter += 1;
  return {
    x25519PrivateKey: new Uint8Array([keyCounter, 1, 2, 3]),
    x25519PublicKey: new Uint8Array([keyCounter, 5, 6, 7]),
    mlkemPrivateKey: new Uint8Array([keyCounter, 9]),
    mlkemPublicKey: new Uint8Array([keyCounter, 8]),
  };
}

function prepareWithFakeKeys(fingerprint: string) {
  return prepareExtensionShareDelivery(fingerprint, fakeGenerate, async () => undefined);
}

/** Claim with the real claim logic, but without WASM crypto or IndexedDB. */
const claimWithFakeCrypto = (
  core: Parameters<typeof claimExtensionShareDelivery>[0],
  fingerprint: string,
  deviceId: string,
  _open: unknown,
  _init: unknown,
  userId?: string,
) =>
  claimExtensionShareDelivery(
    core,
    fingerprint,
    deviceId,
    async () => new Uint8Array(32).fill(SECRET_SHARE_BYTE),
    async () => undefined,
    userId,
    async () => "wire-share",
  );

/** In-memory stand-in for the server side of the two-step approval. */
function createFakeServer() {
  const state = {
    deviceId: null as string | null,
    status: "none" as "none" | "pending" | "trusted",
    envelope: null as string | null,
    registerCalls: 0,
    fetchCalls: 0,
    confirmCalls: 0,
    failRegister: false,
    failFetch: null as Error | null,
    failConfirm: null as Error | null,
  };
  const core = {
    async listDevices() {
      const row = state.deviceId ? deviceRow(state.deviceId, "pending_approval") : null;
      if (state.status === "trusted" && state.deviceId) {
        return {
          devices: [deviceRow(state.deviceId, "trusted")],
          pending: [],
          blocked: [],
        };
      }
      return { devices: [], pending: row ? [row] : [], blocked: [] };
    },
    async registerDevice() {
      state.registerCalls += 1;
      if (state.failRegister) {
        throw apiError(500, "INTERNAL");
      }
      state.deviceId = "dev-1";
      state.status = "pending";
      state.envelope = null;
      return { device_id: "dev-1", status: "pending_approval" as const };
    },
    async getDeviceShareDelivery() {
      state.fetchCalls += 1;
      if (state.failFetch) {
        throw state.failFetch;
      }
      return { share_delivery_envelope: state.envelope, expires_at: null };
    },
    async confirmDeviceShareDelivery() {
      state.confirmCalls += 1;
      if (state.failConfirm) {
        throw state.failConfirm;
      }
      state.status = "trusted";
      state.envelope = null;
      return { device_id: "dev-1", status: "trusted" as const };
    },
  };
  return { state, core: core as never };
}

function withSession(store: Store): void {
  store[STORAGE_KEYS.session] = {
    access_token: "access",
    user_id: USER_ID,
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  };
}

async function register(core: never): Promise<void> {
  await registerExtensionDevice(core, {
    userId: USER_ID,
    // Hybrid share envelope without WASM crypto or IndexedDB (as in deviceTrustRegistration.test.ts).
    buildDeviceShare: async () => ({ shareB64: "aHlicmlk" }),
    initCrypto: async () => undefined,
    signingPublicKey: async () => "cHVi",
    prepareShareDelivery: prepareWithFakeKeys,
  });
}

function captureWarnings(): { calls: unknown[][]; restore: () => void } {
  const calls: unknown[][] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => {
    calls.push(args);
  };
  return {
    calls,
    restore: () => {
      console.warn = original;
    },
  };
}

test("pending extension stays pending until approved, then claims and becomes trusted", async () => {
  const store: Store = { [STORAGE_KEYS.deviceFingerprint]: FINGERPRINT };
  withSession(store);
  const restore = installStorage(store);
  try {
    const { state, core } = createFakeServer();
    await register(core);
    assert.equal(state.registerCalls, 1);
    assert.equal(store[STORAGE_KEYS.deviceId], "dev-1");

    const waiting = await pollExtensionDeviceTrust(core, "dev-1", { claim: claimWithFakeCrypto });
    assert.equal(waiting.status, "pending");
    assert.equal(waiting.claimError, undefined);
    assert.equal(typeof store[STORAGE_KEYS.shareDeliveryKey], "object");

    state.envelope = SECRET_ENVELOPE;
    const done = await pollExtensionDeviceTrust(core, "dev-1", { claim: claimWithFakeCrypto });
    assert.equal(done.status, "trusted");
    assert.equal(done.deviceId, "dev-1");
    assert.equal(done.claimError, undefined);
    assert.equal(state.confirmCalls, 1);
    assert.equal(store[STORAGE_KEYS.shareDeliveryKey], undefined);
  } finally {
    restore();
  }
});

test("a failed registration keeps the previous one-time key usable", async () => {
  const store: Store = { [STORAGE_KEYS.deviceFingerprint]: FINGERPRINT };
  const restore = installStorage(store);
  try {
    await prepareWithFakeKeys(FINGERPRINT);
    const previous = JSON.stringify(store[STORAGE_KEYS.shareDeliveryKey]);

    const { state, core } = createFakeServer();
    state.failRegister = true;
    await assert.rejects(() => register(core));

    assert.equal(JSON.stringify(store[STORAGE_KEYS.shareDeliveryKey]), previous);
  } finally {
    restore();
  }
});

test("a failed first registration leaves no orphaned one-time key", async () => {
  const store: Store = { [STORAGE_KEYS.deviceFingerprint]: FINGERPRINT };
  const restore = installStorage(store);
  try {
    const { state, core } = createFakeServer();
    state.failRegister = true;
    await assert.rejects(() => register(core));
    assert.equal(store[STORAGE_KEYS.shareDeliveryKey], undefined);
  } finally {
    restore();
  }
});

test("sign-out then sign-in again registers a fresh key and the approval completes", async () => {
  const store: Store = { [STORAGE_KEYS.deviceFingerprint]: FINGERPRINT };
  withSession(store);
  const restore = installStorage(store);
  try {
    const { state, core } = createFakeServer();
    await register(core);
    const firstKey = JSON.stringify(store[STORAGE_KEYS.shareDeliveryKey]);

    // Sign-out wipes extension data, including the one-time private key.
    await wipeAllExtensionData();
    assert.equal(store[STORAGE_KEYS.shareDeliveryKey], undefined);
    assert.equal(store[STORAGE_KEYS.deviceFingerprint], FINGERPRINT);

    // Sign-in again: the server replaces the public key and drops any old envelope.
    withSession(store);
    await register(core);
    assert.equal(state.registerCalls, 2);
    const secondKey = JSON.stringify(store[STORAGE_KEYS.shareDeliveryKey]);
    assert.notEqual(secondKey, firstKey);

    state.envelope = SECRET_ENVELOPE;
    const done = await pollExtensionDeviceTrust(core, "dev-1", { claim: claimWithFakeCrypto });
    assert.equal(done.status, "trusted");
    assert.equal(store[STORAGE_KEYS.shareDeliveryKey], undefined);
  } finally {
    restore();
  }
});

test("a claim failure is surfaced instead of swallowed and keeps the key for retry", async () => {
  const store: Store = { [STORAGE_KEYS.deviceFingerprint]: FINGERPRINT };
  withSession(store);
  const restore = installStorage(store);
  const warnings = captureWarnings();
  try {
    const { state, core } = createFakeServer();
    await register(core);
    state.envelope = SECRET_ENVELOPE;
    state.failConfirm = apiError(500, "DEVICE_CONFIRM_FAILED");

    const failed = await pollExtensionDeviceTrust(core, "dev-1", { claim: claimWithFakeCrypto });
    assert.equal(failed.status, "pending");
    assert.deepEqual(failed.claimError, {
      stage: "confirm",
      status: 500,
      code: "DEVICE_CONFIRM_FAILED",
    });
    assert.equal(typeof store[STORAGE_KEYS.shareDeliveryKey], "object");

    assert.equal(warnings.calls.length, 1);
    const logged = JSON.stringify(warnings.calls);
    assert.ok(!logged.includes(SECRET_ENVELOPE));
    assert.ok(!logged.includes("wire-share"));
    const storedKey = store[STORAGE_KEYS.shareDeliveryKey] as {
      x25519PrivateB64: string;
      mlkemPrivateB64: string;
    };
    assert.ok(!logged.includes(storedKey.x25519PrivateB64));
    assert.ok(!logged.includes(storedKey.mlkemPrivateB64));

    // Retry after the transient failure completes the approval.
    state.failConfirm = null;
    const retried = await pollExtensionDeviceTrust(core, "dev-1", { claim: claimWithFakeCrypto });
    assert.equal(retried.status, "trusted");
    assert.equal(retried.claimError, undefined);
  } finally {
    warnings.restore();
    restore();
  }
});

test("open and fetch failures report their stage", async () => {
  const store: Store = { [STORAGE_KEYS.deviceFingerprint]: FINGERPRINT };
  withSession(store);
  const restore = installStorage(store);
  const warnings = captureWarnings();
  try {
    const { state, core } = createFakeServer();
    await register(core);

    state.failFetch = apiError(500, "INTERNAL");
    const fetchFailed = await pollExtensionDeviceTrust(core, "dev-1", {
      claim: claimWithFakeCrypto,
    });
    assert.equal(fetchFailed.claimError?.stage, "fetch");
    assert.equal(fetchFailed.claimError?.status, 500);

    state.failFetch = null;
    state.envelope = SECRET_ENVELOPE;
    const openFailed = await pollExtensionDeviceTrust(core, "dev-1", {
      claim: (c, fp, id, _o, _i, userId) =>
        claimExtensionShareDelivery(
          c,
          fp,
          id,
          async () => {
            throw new Error("bad envelope");
          },
          async () => undefined,
          userId,
          async () => "wire-share",
        ),
    });
    assert.equal(openFailed.claimError?.stage, "open");
    assert.equal(openFailed.claimError?.status, undefined);
    assert.equal(state.confirmCalls, 0);
  } finally {
    warnings.restore();
    restore();
  }
});

test("a missing or not-yet-written envelope is the normal waiting state", async () => {
  const store: Store = { [STORAGE_KEYS.deviceFingerprint]: FINGERPRINT };
  withSession(store);
  const restore = installStorage(store);
  const warnings = captureWarnings();
  try {
    const { state, core } = createFakeServer();
    await register(core);

    for (const status of [404, 410]) {
      state.failFetch = apiError(status, "DEVICE_SHARE_DELIVERY_NOT_FOUND");
      const snapshot = await pollExtensionDeviceTrust(core, "dev-1", {
        claim: claimWithFakeCrypto,
      });
      assert.equal(snapshot.status, "pending");
      assert.equal(snapshot.claimError, undefined);
    }

    state.failFetch = null;
    state.envelope = null;
    const empty = await pollExtensionDeviceTrust(core, "dev-1", { claim: claimWithFakeCrypto });
    assert.equal(empty.status, "pending");
    assert.equal(empty.claimError, undefined);
    assert.equal(warnings.calls.length, 0);
    assert.equal(typeof store[STORAGE_KEYS.shareDeliveryKey], "object");
  } finally {
    warnings.restore();
    restore();
  }
});

test("a forbidden claim without a signing key is reported as an error", async () => {
  const store: Store = { [STORAGE_KEYS.deviceFingerprint]: FINGERPRINT };
  withSession(store);
  const restore = installStorage(store);
  const warnings = captureWarnings();
  try {
    const { state, core } = createFakeServer();
    await register(core);
    state.failFetch = apiError(403, "DEVICE_SHARE_DELIVERY_FORBIDDEN");

    const snapshot = await pollExtensionDeviceTrust(core, "dev-1", { claim: claimWithFakeCrypto });
    assert.equal(snapshot.status, "pending");
    assert.deepEqual(snapshot.claimError, {
      stage: "fetch",
      status: 403,
      code: "DEVICE_SHARE_DELIVERY_FORBIDDEN",
    });
  } finally {
    warnings.restore();
    restore();
  }
});

test("concurrent claims for the same device decrypt and confirm only once", async () => {
  const store: Store = { [STORAGE_KEYS.deviceFingerprint]: FINGERPRINT };
  withSession(store);
  const restore = installStorage(store);
  try {
    const { state, core } = createFakeServer();
    await register(core);
    state.envelope = SECRET_ENVELOPE;

    const results = await Promise.all([
      claimWithFakeCrypto(core, FINGERPRINT, "dev-1", undefined, undefined, USER_ID),
      claimWithFakeCrypto(core, FINGERPRINT, "dev-1", undefined, undefined, USER_ID),
    ]);
    assert.deepEqual(results, [true, true]);
    assert.equal(state.fetchCalls, 1);
    assert.equal(state.confirmCalls, 1);
  } finally {
    restore();
  }
});

test("a confirm that finds the envelope already consumed is not an error", async () => {
  const store: Store = { [STORAGE_KEYS.deviceFingerprint]: FINGERPRINT };
  withSession(store);
  const restore = installStorage(store);
  try {
    const { state, core } = createFakeServer();
    await register(core);
    state.envelope = SECRET_ENVELOPE;
    state.failConfirm = apiError(404, "DEVICE_SHARE_DELIVERY_NOT_FOUND");

    const claimed = await claimWithFakeCrypto(
      core,
      FINGERPRINT,
      "dev-1",
      undefined,
      undefined,
      USER_ID,
    );
    assert.equal(claimed, false);
    assert.equal(typeof store[STORAGE_KEYS.shareDeliveryKey], "object");
  } finally {
    restore();
  }
});
