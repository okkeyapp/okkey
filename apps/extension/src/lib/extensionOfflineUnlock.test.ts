/**
 * TSK-421 offline unlock acceptance:
 * - popup boot with unreachable server + local cache → lock screen
 * - no cache → sign-in
 * - offline unlock via PIN / biometrics (PRF); master password needs the server
 * - recovery polling stops once the server is trusted again; vault data reloads
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { afterEach, before, test } from "node:test";

import {
  deriveBioWrapKeyFromPrf,
  generateBioPrfSalt,
  initCrypto,
  unwrapUnlockMaterialWithPin,
  wipeBytes,
  wrapUnlockMaterialWithBioKey,
  wrapUnlockMaterialWithPin,
} from "@okkey/crypto";

import { tryUnlockExtensionWithBiometrics } from "./extensionBiometricUnlock.ts";
import {
  readExtensionBioUnlockWrap,
  readExtensionPinUnlockWrap,
  writeExtensionBioUnlockWrap,
  writeExtensionPinUnlockWrap,
} from "./extensionDeviceUnlockStore.ts";
import {
  extensionVaultCacheIsUsable,
  resolveExtensionTrustErrorBoot,
  shouldPollExtensionTrustRecovery,
  shouldReloadVaultAfterTrustRecovery,
} from "./extensionOfflineBoot.ts";
import {
  EXTENSION_NO_SERVER_CONNECTION_I18N_KEY,
  formatExtensionPopupError,
} from "./apiErrors.ts";
import {
  clearExtensionServerKeyShareMemory,
  ensureExtensionVaultBundle,
} from "./extensionVaultBundle.ts";

const USER_ID = "offline-unlock-user";
const BUNDLE_KEY = `okkey.extension.vaultBundle.u.${USER_ID}`;
const FINGERPRINT_KEY = "okkey.extension.deviceFingerprint";
const DEVICE_UNLOCK_KEY = `okkey.vault.deviceUnlock.v1.u.${USER_ID}`;

const encrypted = {
  crypto_version: 2,
  algorithm: "opaque",
  payload: "cGF5bG9hZA",
  meta: {},
};

type StorageArea = {
  get: (keys?: string | null) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
  remove: (keys: string | string[]) => Promise<void>;
};

function installBrowser(store: Record<string, unknown>): () => void {
  const g = globalThis as {
    browser?: {
      storage?: { local?: StorageArea };
      runtime?: { getURL?: (path: string) => string };
    };
  };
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
  g.browser = {
    storage: { local },
    runtime: {
      getURL: (path: string) => path,
    },
  };
  return () => {
    g.browser = previous;
  };
}

function random32(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(32));
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/u, "");
}

before(async () => {
  const wasmBytes = await readFile(
    new URL("../../../../packages/crypto/dist/okkey_crypto_engine_bg.wasm", import.meta.url),
  );
  await initCrypto({ module_or_path: wasmBytes });
});

afterEach(() => {
  clearExtensionServerKeyShareMemory();
});

test("popup boot: unreachable server + encrypted vault cache → lock screen", () => {
  assert.equal(
    extensionVaultCacheIsUsable({ encrypted_private_key: { payload: encrypted.payload } }),
    true,
  );
  assert.equal(
    resolveExtensionTrustErrorBoot({ hasLocalVaultCache: true, serverUnreachable: true }),
    "unlock",
  );
});

test("popup boot: unreachable server + no vault cache → sign-in", () => {
  assert.equal(extensionVaultCacheIsUsable(null), false);
  assert.equal(
    resolveExtensionTrustErrorBoot({ hasLocalVaultCache: false, serverUnreachable: true }),
    "sign-in",
  );
});

test("popup boot: 401/403/404-style failures never map to offline unlock", () => {
  // Auth failures are thrown before boot routing; non-unreachable errors stay on error UI.
  assert.equal(
    resolveExtensionTrustErrorBoot({ hasLocalVaultCache: true, serverUnreachable: false }),
    "error",
  );
});

test("offline PIN unlock decrypts vault material from the local wrap only", async () => {
  const store: Record<string, unknown> = {};
  const restore = installBrowser(store);
  const vaultKey = random32();
  const passwordShareC = random32();
  const pin = new TextEncoder().encode("482910");
  try {
    const wrap = await wrapUnlockMaterialWithPin({
      vaultKey,
      passwordShareC,
      pinUtf8: pin,
    });
    await writeExtensionPinUnlockWrap(USER_ID, wrap);
    // No network: unlock reads chrome.storage.local and unwraps with the PIN.
    const stored = await readExtensionPinUnlockWrap(USER_ID);
    assert.ok(stored);
    assert.equal(JSON.stringify(store[DEVICE_UNLOCK_KEY]).includes("wrapKey"), false);
    const opened = await unwrapUnlockMaterialWithPin({ wrap: stored, pinUtf8: pin });
    assert.deepEqual(opened.vaultKey, vaultKey);
    assert.deepEqual(opened.passwordShareC, passwordShareC);
    wipeBytes(opened.vaultKey);
    wipeBytes(opened.passwordShareC);
  } finally {
    wipeBytes(vaultKey);
    wipeBytes(passwordShareC);
    wipeBytes(pin);
    restore();
  }
});

test("offline biometric unlock derives the wrap key from WebAuthn PRF against the local cache", async () => {
  const store: Record<string, unknown> = {};
  const restoreBrowser = installBrowser(store);
  const vaultKey = random32();
  const passwordShareC = random32();
  const prfOutput = random32();
  const salt = await generateBioPrfSalt();
  const credentialId = random32();

  const previousWindow = globalThis.window;
  const previousNavigator = globalThis.navigator;
  const previousPKC = globalThis.PublicKeyCredential;
  const previousSecure = Object.getOwnPropertyDescriptor(globalThis, "isSecureContext");

  try {
    const wrapKey = await deriveBioWrapKeyFromPrf({ prfOutput, salt });
    const ciphertextB64 = await wrapUnlockMaterialWithBioKey({
      vaultKey,
      passwordShareC,
      bioWrapKey: wrapKey,
    });
    wipeBytes(wrapKey);

    await writeExtensionBioUnlockWrap(USER_ID, {
      credentialIdB64: bytesToBase64Url(credentialId),
      ciphertextB64,
      prfSaltB64: bytesToBase64(salt),
    });
    const persisted = await readExtensionBioUnlockWrap(USER_ID);
    assert.ok(persisted);
    assert.equal("wrapKeyB64" in (persisted as object), false);
    assert.equal(JSON.stringify(store[DEVICE_UNLOCK_KEY]).includes("wrapKeyB64"), false);

    Object.defineProperty(globalThis, "isSecureContext", {
      configurable: true,
      value: true,
    });
    const PublicKeyCredentialStub = {
      isUserVerifyingPlatformAuthenticatorAvailable: async () => true,
    };
    Object.defineProperty(globalThis, "PublicKeyCredential", {
      configurable: true,
      writable: true,
      value: PublicKeyCredentialStub,
    });
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: {
        isSecureContext: true,
        location: { hostname: "localhost" },
        PublicKeyCredential: PublicKeyCredentialStub,
      },
    });
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      writable: true,
      value: {
        credentials: {
          get: async () => ({
            getClientExtensionResults: () => ({
              prf: { results: { first: prfOutput.slice().buffer } },
            }),
          }),
        },
      },
    });

    const unlocked = await tryUnlockExtensionWithBiometrics(USER_ID);
    assert.equal(unlocked.ok, true);
    if (!unlocked.ok) {
      return;
    }
    assert.deepEqual(unlocked.vaultKey, vaultKey);
    assert.deepEqual(unlocked.passwordShareC, passwordShareC);
    wipeBytes(unlocked.vaultKey);
    wipeBytes(unlocked.passwordShareC);
  } finally {
    wipeBytes(vaultKey);
    wipeBytes(passwordShareC);
    wipeBytes(prfOutput);
    wipeBytes(salt);
    wipeBytes(credentialId);
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: previousWindow,
    });
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      writable: true,
      value: previousNavigator,
    });
    Object.defineProperty(globalThis, "PublicKeyCredential", {
      configurable: true,
      writable: true,
      value: previousPKC,
    });
    if (previousSecure) {
      Object.defineProperty(globalThis, "isSecureContext", previousSecure);
    } else {
      delete (globalThis as { isSecureContext?: unknown }).isSecureContext;
    }
    restoreBrowser();
  }
});

test("offline master-password path keeps the local encrypted vault cache when bootstrap fails", async () => {
  const legacyShare = bytesToBase64(random32());
  const store: Record<string, unknown> = {
    [FINGERPRINT_KEY]: "fp-offline",
    [BUNDLE_KEY]: {
      server_key_share_b64: legacyShare,
      device_share_b64: "ZGV2aWNl",
      password_kdf_salt_b64: "c2FsdA",
      password_kdf_params_version: 2,
      encrypted_private_key: encrypted,
    },
  };
  const restore = installBrowser(store);
  try {
    let networkCalls = 0;
    const bundle = await ensureExtensionVaultBundle({
      userId: USER_ID,
      core: {
        async getVaultUnlockBootstrap() {
          networkCalls += 1;
          throw new Error("server unreachable");
        },
      } as never,
    });
    assert.equal(networkCalls, 1);
    assert.ok(bundle);
    assert.equal(extensionVaultCacheIsUsable(bundle), true);
    assert.equal(bundle.server_key_share_b64, legacyShare);
    // Local cache still holds the legacy share; master password unlock still needs the server.
    const persisted = store[BUNDLE_KEY] as { server_key_share_b64?: string };
    assert.equal(persisted.server_key_share_b64, legacyShare);
  } finally {
    restore();
  }
});

test("recovery: poll while offline unlock/vault, stop once trust is trusted again", () => {
  assert.equal(
    shouldPollExtensionTrustRecovery({
      screen: "unlock",
      trustStatus: "error",
      serverUnreachable: true,
    }),
    true,
  );
  assert.equal(
    shouldPollExtensionTrustRecovery({
      screen: "vault",
      trustStatus: "error",
      serverUnreachable: true,
    }),
    true,
  );
  // Server reachable again — resume normal trusted session flow.
  assert.equal(
    shouldPollExtensionTrustRecovery({ screen: "unlock", trustStatus: "trusted" }),
    false,
  );
  assert.equal(
    shouldPollExtensionTrustRecovery({ screen: "vault", trustStatus: "trusted" }),
    false,
  );
});

test("recovery: when trust returns while vault is unlocked, reload vault data without re-unlock", () => {
  assert.equal(
    shouldReloadVaultAfterTrustRecovery({ nextTrustStatus: "trusted", hasUnlockSecrets: true }),
    true,
  );
  // Still on the lock screen — restore / unlock path handles secrets; no vault remount yet.
  assert.equal(
    shouldReloadVaultAfterTrustRecovery({ nextTrustStatus: "trusted", hasUnlockSecrets: false }),
    false,
  );
});

test("vault load: transport and 5xx map to localized no-connection copy", () => {
  const t = (key: string) =>
    key === EXTENSION_NO_SERVER_CONNECTION_I18N_KEY ? "No connection to the server" : key;
  assert.equal(formatExtensionPopupError(new TypeError("Failed to fetch"), t), "No connection to the server");
  assert.equal(
    formatExtensionPopupError(
      Object.assign(new Error("UNKNOWN: Service Unavailable"), {
        name: "ApiRequestError",
        status: 503,
      }),
      t,
    ),
    "No connection to the server",
  );
  const forbidden = Object.assign(new Error("FORBIDDEN"), { name: "ApiRequestError", status: 403 });
  assert.equal(formatExtensionPopupError(forbidden, t), "FORBIDDEN");
});
