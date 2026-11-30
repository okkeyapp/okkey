/**
 * Regression: extension unlock session lives in chrome.storage.session only.
 * Survives MV3 service-worker / background restart; clears on browser close,
 * manual lock, and idle timeout. Never writes vault secrets to local / Web Storage.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { vaultDevicePrefsKey } from "@okkey/vault/vault-device-prefs";
import { VAULT_UNLOCK_SESSION_STORAGE_KEY } from "@okkey/vault/vault-unlock-session";

import {
  clearExtensionUnlockSession,
  DEFAULT_EXTENSION_IDLE_LOCK_MS,
  extensionUnlockSessionExceededIdle,
  persistExtensionUnlockSession,
  readExtensionUnlockSessionIfFresh,
} from "./extensionVaultSession.ts";

const USER_ID = "user-ext-session";
const FORBIDDEN_MARKERS = ["vault_key_b64", "password_share_c_b64"] as const;

type StorageAreaMock = {
  get: (keys?: unknown) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
  remove: (keys: string | string[]) => Promise<void>;
  clear: () => Promise<void>;
};

type WebStorageMock = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
  clear: () => void;
  key: (index: number) => string | null;
  length: number;
};

function memoryWebStorage(): WebStorageMock {
  const store = new Map<string, string>();
  return {
    getItem(key) {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    setItem(key, value) {
      store.set(key, value);
    },
    removeItem(key) {
      store.delete(key);
    },
    clear() {
      store.clear();
    },
    key(index) {
      return Array.from(store.keys())[index] ?? null;
    },
    get length() {
      return store.size;
    },
  };
}

function createArea(store: Record<string, unknown>): StorageAreaMock {
  return {
    async get(keys) {
      if (keys == null) return { ...store };
      if (typeof keys === "string") {
        return keys in store ? { [keys]: store[keys] } : {};
      }
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const key of keys) {
          if (key in store) out[key] = store[key];
        }
        return out;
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
    async clear() {
      for (const key of Object.keys(store)) {
        delete store[key];
      }
    },
  };
}

function installExtensionStorage(input?: {
  local?: Record<string, unknown>;
  session?: Record<string, unknown>;
}): {
  local: Record<string, unknown>;
  session: Record<string, unknown>;
  localStorage: WebStorageMock;
  sessionStorage: WebStorageMock;
  restore: () => void;
} {
  const local = input?.local ?? {};
  const session = input?.session ?? {};
  const localStorage = memoryWebStorage();
  const sessionStorage = memoryWebStorage();

  const g = globalThis as {
    browser?: {
      storage?: { local?: StorageAreaMock; session?: StorageAreaMock };
      alarms?: {
        clear: (name?: string) => Promise<boolean>;
        create: (name: string, info: Record<string, unknown>) => Promise<void>;
      };
    };
    chrome?: {
      storage?: { local?: StorageAreaMock; session?: StorageAreaMock };
    };
    localStorage?: WebStorageMock;
    sessionStorage?: WebStorageMock;
  };
  const prevBrowser = g.browser;
  const prevChrome = g.chrome;
  const prevLocalStorage = g.localStorage;
  const prevSessionStorage = g.sessionStorage;

  const localArea = createArea(local);
  const sessionArea = createArea(session);

  g.browser = {
    storage: { local: localArea, session: sessionArea },
    alarms: {
      async clear() {
        return true;
      },
      async create() {},
    },
  };
  g.chrome = {
    storage: { local: localArea, session: sessionArea },
  };
  g.localStorage = localStorage;
  g.sessionStorage = sessionStorage;

  return {
    local,
    session,
    localStorage,
    sessionStorage,
    restore() {
      g.browser = prevBrowser;
      g.chrome = prevChrome;
      g.localStorage = prevLocalStorage;
      g.sessionStorage = prevSessionStorage;
    },
  };
}

function sampleSecrets() {
  return {
    vaultKey: new Uint8Array(32).fill(7),
    passwordShareC: new Uint8Array(32).fill(9),
  };
}

function sessionRaw(session: Record<string, unknown>): string | undefined {
  const value = session[VAULT_UNLOCK_SESSION_STORAGE_KEY];
  return typeof value === "string" ? value : undefined;
}

function bagContainsForbiddenSecrets(bag: Record<string, unknown>): boolean {
  for (const [key, value] of Object.entries(bag)) {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    for (const marker of FORBIDDEN_MARKERS) {
      if (key.includes(marker) || text.includes(marker)) {
        return true;
      }
    }
  }
  return false;
}

function webStorageContainsForbiddenSecrets(storage: WebStorageMock): boolean {
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (!key) continue;
    const value = storage.getItem(key) ?? "";
    for (const marker of FORBIDDEN_MARKERS) {
      if (key.includes(marker) || value.includes(marker)) {
        return true;
      }
    }
  }
  return false;
}

test("persist unlock session writes only chrome.storage.session under the expected key", async () => {
  const mocks = installExtensionStorage({
    local: {
      "okkey.extension.vaultBundle.u.user-ext-session": { device_share_b64: "ZGV2aWNl" },
      [vaultDevicePrefsKey(USER_ID)]: JSON.stringify({ lockOnDeviceSleep: false }),
    },
  });
  try {
    const secrets = sampleSecrets();
    await persistExtensionUnlockSession({
      userId: USER_ID,
      secrets,
      idleLockMs: DEFAULT_EXTENSION_IDLE_LOCK_MS,
    });

    const raw = sessionRaw(mocks.session);
    assert.ok(raw, "expected unlock session in chrome.storage.session");
    assert.match(raw, /"vault_key_b64"/);
    assert.match(raw, /"password_share_c_b64"/);
    assert.match(raw, /"user_id":"user-ext-session"/);
    assert.equal(Object.keys(mocks.session).length, 1);
    assert.equal(Object.keys(mocks.session)[0], VAULT_UNLOCK_SESSION_STORAGE_KEY);

    assert.equal(VAULT_UNLOCK_SESSION_STORAGE_KEY in mocks.local, false);
    assert.equal(bagContainsForbiddenSecrets(mocks.local), false);

    assert.equal(webStorageContainsForbiddenSecrets(mocks.localStorage), false);
    assert.equal(webStorageContainsForbiddenSecrets(mocks.sessionStorage), false);
    assert.equal(mocks.localStorage.getItem(VAULT_UNLOCK_SESSION_STORAGE_KEY), null);
    assert.equal(mocks.sessionStorage.getItem(VAULT_UNLOCK_SESSION_STORAGE_KEY), null);
  } finally {
    mocks.restore();
  }
});

test("service worker / background restart restores unlock from chrome.storage.session", async () => {
  const first = installExtensionStorage();
  let persisted: string | undefined;
  try {
    const secrets = sampleSecrets();
    await persistExtensionUnlockSession({
      userId: USER_ID,
      secrets,
      idleLockMs: 3_600_000,
    });
    persisted = sessionRaw(first.session);
    assert.ok(persisted);

    // Simulate SW/background death: drop API bindings, keep the same session bag
    // (chrome.storage.session survives MV3 worker restarts / Firefox background kills).
    first.restore();
    const afterRestart = installExtensionStorage({
      local: {},
      session: { [VAULT_UNLOCK_SESSION_STORAGE_KEY]: persisted },
    });
    try {
      const fresh = await readExtensionUnlockSessionIfFresh(USER_ID);
      assert.ok(fresh, "vault must stay unlocked after background restart");
      assert.equal(fresh.vaultKey.length, 32);
      assert.deepEqual(Array.from(fresh.vaultKey), Array.from(secrets.vaultKey));
      assert.ok(fresh.passwordShareC);
      assert.deepEqual(Array.from(fresh.passwordShareC), Array.from(secrets.passwordShareC));
      assert.equal(await extensionUnlockSessionExceededIdle(USER_ID), false);
    } finally {
      afterRestart.restore();
    }
  } finally {
    first.restore();
  }
});

test("browser close clearing storage.session leaves the vault locked", async () => {
  const mocks = installExtensionStorage();
  try {
    await persistExtensionUnlockSession({
      userId: USER_ID,
      secrets: sampleSecrets(),
      idleLockMs: 3_600_000,
    });
    assert.ok(sessionRaw(mocks.session));

    // Browser close discards chrome.storage.session.
    for (const key of Object.keys(mocks.session)) {
      delete mocks.session[key];
    }

    const fresh = await readExtensionUnlockSessionIfFresh(USER_ID);
    assert.equal(fresh, null);
    assert.equal(await extensionUnlockSessionExceededIdle(USER_ID), true);
    assert.equal(sessionRaw(mocks.session), undefined);
  } finally {
    mocks.restore();
  }
});

test("manual clearExtensionUnlockSession removes storage.session entry (Lock)", async () => {
  const mocks = installExtensionStorage();
  try {
    await persistExtensionUnlockSession({
      userId: USER_ID,
      secrets: sampleSecrets(),
      idleLockMs: 3_600_000,
    });
    assert.ok(await readExtensionUnlockSessionIfFresh(USER_ID));

    await clearExtensionUnlockSession();

    assert.equal(sessionRaw(mocks.session), undefined);
    assert.equal(await readExtensionUnlockSessionIfFresh(USER_ID), null);
    assert.equal(await extensionUnlockSessionExceededIdle(USER_ID), true);
    // Master password is required again: no restorable session material remains.
    assert.equal(bagContainsForbiddenSecrets(mocks.local), false);
    assert.equal(webStorageContainsForbiddenSecrets(mocks.localStorage), false);
    assert.equal(webStorageContainsForbiddenSecrets(mocks.sessionStorage), false);
  } finally {
    mocks.restore();
  }
});

test("idle timeout makes the unlock session unrestorable and clears storage", async () => {
  const mocks = installExtensionStorage();
  const now = Date.now();
  const realNow = Date.now;
  try {
    await persistExtensionUnlockSession({
      userId: USER_ID,
      secrets: sampleSecrets(),
      idleLockMs: 60_000,
    });
    assert.ok(sessionRaw(mocks.session));

    // Advance past idle_lock_ms with slack so persist() clock skew cannot keep it fresh.
    Date.now = () => now + 61_000;
    const fresh = await readExtensionUnlockSessionIfFresh(USER_ID);
    assert.equal(fresh, null, "stale idle session must not restore unlock");
    assert.equal(
      sessionRaw(mocks.session),
      undefined,
      "stale session entry must be cleared",
    );
    assert.equal(await extensionUnlockSessionExceededIdle(USER_ID), true);
  } finally {
    Date.now = realNow;
    mocks.restore();
  }
});
