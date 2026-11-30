/**
 * Setup/unlock PRF parity with apps/web/src/auth/biometricUnlock.test.ts.
 * Offline boot routing coverage lives in extensionOfflineUnlock.test.ts (okkey#447) — not duplicated here.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { afterEach, before, test } from "node:test";

import { initCrypto, wipeBytes } from "@okkey/crypto";

import {
  setupExtensionBiometricUnlock,
  tryUnlockExtensionWithBiometrics,
} from "./extensionBiometricUnlock.ts";
import {
  readExtensionBioUnlockWrap,
  writeExtensionBioUnlockWrap,
} from "./extensionDeviceUnlockStore.ts";

const USER = "ext-bio-prf-user";
const STORE_KEY = `okkey.vault.deviceUnlock.v1.u.${USER}`;

type StorageArea = {
  get: (keys?: string | null) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
  remove: (keys: string | string[]) => Promise<void>;
};

function installBrowser(store: Record<string, unknown>): () => void {
  const g = globalThis as { browser?: { storage?: { local?: StorageArea } } };
  const previous = g.browser;
  const local: StorageArea = {
    async get(keys) {
      if (typeof keys === "string") {
        return keys in store ? { [keys]: store[keys] } : {};
      }
      return { ...store };
    },
    async set(items) {
      Object.assign(store, items);
    },
    async remove(keys) {
      for (const key of Array.isArray(keys) ? keys : [keys]) {
        delete store[key];
      }
    },
  };
  g.browser = { storage: { local } };
  return () => {
    g.browser = previous;
  };
}

function stubPlatformAuthenticator(available = true): void {
  Object.defineProperty(globalThis, "PublicKeyCredential", {
    configurable: true,
    writable: true,
    value: {
      isUserVerifyingPlatformAuthenticatorAvailable: async () => available,
    },
  });
}

function stubSecureWindow(hostname = "localhost"): void {
  Object.defineProperty(globalThis, "isSecureContext", {
    configurable: true,
    value: true,
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: {
      isSecureContext: true,
      location: { hostname },
      PublicKeyCredential: globalThis.PublicKeyCredential,
      // WASM getrandom uses window.crypto; keep Node's Web Crypto surface.
      crypto: globalThis.crypto,
    },
  });
}

function restoreGlobals(previous: {
  window: unknown;
  navigator: unknown;
  PublicKeyCredential: unknown;
  isSecureContext?: PropertyDescriptor;
}): void {
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: previous.window,
  });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    writable: true,
    value: previous.navigator,
  });
  Object.defineProperty(globalThis, "PublicKeyCredential", {
    configurable: true,
    writable: true,
    value: previous.PublicKeyCredential,
  });
  if (previous.isSecureContext) {
    Object.defineProperty(globalThis, "isSecureContext", previous.isSecureContext);
  } else {
    Reflect.deleteProperty(globalThis, "isSecureContext");
  }
}

function snapshotGlobals() {
  return {
    window: globalThis.window,
    navigator: globalThis.navigator,
    PublicKeyCredential: globalThis.PublicKeyCredential,
    isSecureContext: Object.getOwnPropertyDescriptor(globalThis, "isSecureContext"),
  };
}

function allZero(bytes: Uint8Array | ArrayBuffer): boolean {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return view.every((b) => b === 0);
}

let restoreBrowser: (() => void) | undefined;
let globals: ReturnType<typeof snapshotGlobals> | undefined;

before(async () => {
  const wasmBytes = await readFile(
    new URL("../../../../packages/crypto/dist/okkey_crypto_engine_bg.wasm", import.meta.url),
  );
  await initCrypto({ module_or_path: wasmBytes });
});

afterEach(() => {
  restoreBrowser?.();
  restoreBrowser = undefined;
  if (globals) {
    restoreGlobals(globals);
    globals = undefined;
  }
});

test("setupExtensionBiometricUnlock refuses enable when PRF is missing; no bio record written", async () => {
  const store: Record<string, unknown> = {};
  restoreBrowser = installBrowser(store);
  globals = snapshotGlobals();
  stubPlatformAuthenticator(true);
  stubSecureWindow();
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    writable: true,
    value: {
      credentials: {
        create: async () => ({
          rawId: new Uint8Array([1, 2, 3]).buffer,
          getClientExtensionResults: () => ({ prf: { enabled: false } }),
        }),
        get: async () => null,
      },
    },
  });

  const result = await setupExtensionBiometricUnlock({
    userId: USER,
    vaultKey: new Uint8Array(32).fill(1),
    passwordShareC: new Uint8Array(32).fill(2),
  });
  assert.deepEqual(result, { ok: false, code: "prf_unavailable" });
  assert.equal(await readExtensionBioUnlockWrap(USER), null);
  assert.equal(STORE_KEY in store, false);
});

test("setupExtensionBiometricUnlock refuses enable when PRF length is wrong; no bio record written", async () => {
  const store: Record<string, unknown> = {};
  restoreBrowser = installBrowser(store);
  globals = snapshotGlobals();
  stubPlatformAuthenticator(true);
  stubSecureWindow();
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    writable: true,
    value: {
      credentials: {
        create: async () => ({
          rawId: new Uint8Array([1, 2, 3]).buffer,
          getClientExtensionResults: () => ({
            prf: { enabled: true, results: { first: new Uint8Array(16).fill(5).buffer } },
          }),
        }),
        get: async () => ({
          getClientExtensionResults: () => ({
            prf: { results: { first: new Uint8Array(16).fill(5).buffer } },
          }),
        }),
      },
    },
  });

  const result = await setupExtensionBiometricUnlock({
    userId: USER,
    vaultKey: new Uint8Array(32).fill(1),
    passwordShareC: new Uint8Array(32).fill(2),
  });
  assert.deepEqual(result, { ok: false, code: "prf_unavailable" });
  assert.equal(await readExtensionBioUnlockWrap(USER), null);
});

test("setup derives wrap key from prf.results.first, persists only credential/cipher/salt, zeroes PRF buffer", async () => {
  const store: Record<string, unknown> = {};
  restoreBrowser = installBrowser(store);
  globals = snapshotGlobals();
  stubPlatformAuthenticator(true);
  stubSecureWindow();

  const prfBytes = new Uint8Array(32).fill(5);
  const prfBuffer = prfBytes.buffer;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    writable: true,
    value: {
      credentials: {
        create: async () => ({
          rawId: new Uint8Array([9, 9]).buffer,
          getClientExtensionResults: () => ({
            prf: { enabled: true, results: { first: prfBuffer } },
          }),
        }),
        get: async () => null,
      },
    },
  });

  const vaultKey = new Uint8Array(32).fill(1);
  const passwordShareC = new Uint8Array(32).fill(2);
  try {
    const result = await setupExtensionBiometricUnlock({
      userId: USER,
      vaultKey,
      passwordShareC,
    });
    assert.deepEqual(result, { ok: true });

    const loaded = await readExtensionBioUnlockWrap(USER);
    assert.ok(loaded);
    assert.equal(typeof loaded.credentialIdB64, "string");
    assert.equal(typeof loaded.ciphertextB64, "string");
    assert.equal(typeof loaded.prfSaltB64, "string");
    assert.equal("wrapKeyB64" in loaded, false);

    const raw = JSON.parse(String(store[STORE_KEY])) as { bio: Record<string, unknown> };
    assert.deepEqual(Object.keys(raw.bio).sort(), [
      "ciphertextB64",
      "credentialIdB64",
      "prfSaltB64",
    ]);
    assert.equal("wrapKeyB64" in raw.bio, false);
    assert.equal(JSON.stringify(raw.bio).includes("wrapKey"), false);
    // wipeBytes(prfOutput) zeros the ArrayBuffer view shared with WebAuthn output.
    assert.equal(allZero(prfBuffer), true);
  } finally {
    wipeBytes(vaultKey);
    wipeBytes(passwordShareC);
  }
});

test("tryUnlockExtensionWithBiometrics round-trips unlock material from a PRF-derived key and zeroes PRF buffer", async () => {
  const store: Record<string, unknown> = {};
  restoreBrowser = installBrowser(store);
  globals = snapshotGlobals();
  stubPlatformAuthenticator(true);
  stubSecureWindow();

  const vaultKey = new Uint8Array(32).fill(11);
  const passwordShareC = new Uint8Array(32).fill(22);
  const prfBytes = new Uint8Array(32).fill(5);
  const prfBuffer = prfBytes.buffer;

  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    writable: true,
    value: {
      credentials: {
        create: async () => ({
          rawId: new Uint8Array([1, 2, 3]).buffer,
          getClientExtensionResults: () => ({
            prf: { enabled: true, results: { first: prfBuffer.slice(0) } },
          }),
        }),
        get: async () => ({
          getClientExtensionResults: () => ({
            prf: { results: { first: prfBuffer } },
          }),
        }),
      },
    },
  });

  try {
    const setup = await setupExtensionBiometricUnlock({
      userId: USER,
      vaultKey,
      passwordShareC,
    });
    assert.equal(setup.ok, true);

    // Fresh PRF buffer for unlock (setup wiped the create-time buffer copy).
    prfBytes.fill(5);
    const unlocked = await tryUnlockExtensionWithBiometrics(USER);
    assert.equal(unlocked.ok, true);
    if (unlocked.ok) {
      assert.deepEqual(unlocked.vaultKey, vaultKey);
      assert.deepEqual(unlocked.passwordShareC, passwordShareC);
      wipeBytes(unlocked.vaultKey);
      wipeBytes(unlocked.passwordShareC);
    }
    assert.equal(allZero(prfBuffer), true);
  } finally {
    wipeBytes(vaultKey);
    wipeBytes(passwordShareC);
  }
});

test("tryUnlockExtensionWithBiometrics fails closed when PRF is missing on unlock", async () => {
  const store: Record<string, unknown> = {};
  restoreBrowser = installBrowser(store);
  globals = snapshotGlobals();
  stubPlatformAuthenticator(true);
  stubSecureWindow();

  await writeExtensionBioUnlockWrap(USER, {
    credentialIdB64: Buffer.from([1, 2, 3]).toString("base64url"),
    ciphertextB64: "cipher-b64",
    prfSaltB64: Buffer.alloc(32, 3).toString("base64"),
  });

  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    writable: true,
    value: {
      credentials: {
        get: async () => ({
          getClientExtensionResults: () => ({ prf: { enabled: true } }),
        }),
      },
    },
  });

  const unlocked = await tryUnlockExtensionWithBiometrics(USER);
  assert.deepEqual(unlocked, { ok: false, code: "prf_unavailable" });
});
