/**
 * Regression: background vault lifecycle locks and clears chrome.storage.session
 * on idle alarm and device lock/sleep. Unlock session survives worker restart
 * until an explicit lock path runs.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { vaultDevicePrefsKey } from "@okkey/vault/vault-device-prefs";
import { VAULT_UNLOCK_SESSION_STORAGE_KEY } from "@okkey/vault/vault-unlock-session";

import {
  IDLE_LOCK_ALARM,
  lockVaultFromBackground,
  onDeviceIdleStateChanged,
  onIdleLockAlarm,
  onPopupClosed,
} from "./extensionVaultLifecycle.ts";
import {
  persistExtensionUnlockSession,
  readExtensionUnlockSessionIfFresh,
} from "./extensionVaultSession.ts";

const USER_ID = "user-ext-lifecycle";

type StorageAreaMock = {
  get: (keys?: unknown) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
  remove: (keys: string | string[]) => Promise<void>;
  clear: () => Promise<void>;
};

type AlarmCall = { name: string; info?: Record<string, unknown> };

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

function installLifecycleMocks(input?: {
  local?: Record<string, unknown>;
  session?: Record<string, unknown>;
}): {
  local: Record<string, unknown>;
  session: Record<string, unknown>;
  clearedAlarms: string[];
  createdAlarms: AlarmCall[];
  restore: () => void;
} {
  const local = input?.local ?? {};
  const session = input?.session ?? {};
  const clearedAlarms: string[] = [];
  const createdAlarms: AlarmCall[] = [];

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
  };
  const prevBrowser = g.browser;
  const prevChrome = g.chrome;

  const localArea = createArea(local);
  const sessionArea = createArea(session);

  g.browser = {
    storage: { local: localArea, session: sessionArea },
    alarms: {
      async clear(name) {
        if (typeof name === "string") clearedAlarms.push(name);
        return true;
      },
      async create(name, info) {
        createdAlarms.push({ name, info });
      },
    },
  };
  g.chrome = {
    storage: { local: localArea, session: sessionArea },
  };

  return {
    local,
    session,
    clearedAlarms,
    createdAlarms,
    restore() {
      g.browser = prevBrowser;
      g.chrome = prevChrome;
    },
  };
}

function sampleSecrets() {
  return {
    vaultKey: new Uint8Array(32).fill(3),
    passwordShareC: new Uint8Array(32).fill(5),
  };
}

function sessionRaw(session: Record<string, unknown>): string | undefined {
  const value = session[VAULT_UNLOCK_SESSION_STORAGE_KEY];
  return typeof value === "string" ? value : undefined;
}

async function seedUnlockSession(
  idleLockMs: number = 3_600_000,
): Promise<void> {
  await persistExtensionUnlockSession({
    userId: USER_ID,
    secrets: sampleSecrets(),
    idleLockMs,
  });
}

test("lockVaultFromBackground clears unlock session (manual Lock path)", async () => {
  const mocks = installLifecycleMocks();
  try {
    await seedUnlockSession();
    assert.ok(sessionRaw(mocks.session));

    await lockVaultFromBackground();

    assert.equal(sessionRaw(mocks.session), undefined);
    assert.equal(await readExtensionUnlockSessionIfFresh(USER_ID), null);
    assert.ok(mocks.clearedAlarms.includes(IDLE_LOCK_ALARM));
  } finally {
    mocks.restore();
  }
});

test("idle lock alarm clears storage.session when idle window elapsed", async () => {
  const mocks = installLifecycleMocks();
  const realNow = Date.now;
  const started = realNow();
  try {
    await seedUnlockSession(30_000);
    assert.ok(sessionRaw(mocks.session));

    Date.now = () => started + 31_000;
    await onIdleLockAlarm();

    assert.equal(sessionRaw(mocks.session), undefined);
    assert.equal(await readExtensionUnlockSessionIfFresh(USER_ID), null);
  } finally {
    Date.now = realNow;
    mocks.restore();
  }
});

test("idle lock alarm reschedules when activity is still within the idle window", async () => {
  const mocks = installLifecycleMocks();
  const realNow = Date.now;
  const started = realNow();
  try {
    await seedUnlockSession(60_000);
    Date.now = () => started + 10_000;

    await onIdleLockAlarm();

    assert.ok(sessionRaw(mocks.session), "session must remain while still active");
    assert.ok(await readExtensionUnlockSessionIfFresh(USER_ID));
    assert.ok(
      mocks.createdAlarms.some((a) => a.name === IDLE_LOCK_ALARM),
      "remaining idle time should reschedule the alarm",
    );
  } finally {
    Date.now = realNow;
    mocks.restore();
  }
});

test("device lock/sleep clears storage.session when lockOnDeviceSleep is enabled", async () => {
  const mocks = installLifecycleMocks({
    local: {
      [vaultDevicePrefsKey(USER_ID)]: JSON.stringify({
        lockOnDeviceSleep: true,
        lockOnPopupClose: false,
      }),
    },
  });
  try {
    await seedUnlockSession();
    assert.ok(sessionRaw(mocks.session));

    await onDeviceIdleStateChanged("locked");

    assert.equal(sessionRaw(mocks.session), undefined);
    assert.equal(await readExtensionUnlockSessionIfFresh(USER_ID), null);
  } finally {
    mocks.restore();
  }
});

test("device lock/sleep leaves session when lockOnDeviceSleep is disabled", async () => {
  const mocks = installLifecycleMocks({
    local: {
      [vaultDevicePrefsKey(USER_ID)]: JSON.stringify({
        lockOnDeviceSleep: false,
        lockOnPopupClose: false,
      }),
    },
  });
  try {
    await seedUnlockSession();
    await onDeviceIdleStateChanged("locked");
    assert.ok(sessionRaw(mocks.session));
    assert.ok(await readExtensionUnlockSessionIfFresh(USER_ID));

    await onDeviceIdleStateChanged("active");
    assert.ok(sessionRaw(mocks.session));
  } finally {
    mocks.restore();
  }
});

test("popup close with lockOnPopupClose clears storage.session", async () => {
  const mocks = installLifecycleMocks({
    local: {
      [vaultDevicePrefsKey(USER_ID)]: JSON.stringify({
        lockOnDeviceSleep: false,
        lockOnPopupClose: true,
      }),
    },
  });
  try {
    await seedUnlockSession();
    await onPopupClosed();
    assert.equal(sessionRaw(mocks.session), undefined);
    assert.equal(await readExtensionUnlockSessionIfFresh(USER_ID), null);
  } finally {
    mocks.restore();
  }
});

test("after unlock, background restart keeps session until idle/sleep lock clears it", async () => {
  const first = installLifecycleMocks();
  let persisted: string | undefined;
  try {
    await seedUnlockSession();
    persisted = sessionRaw(first.session);
    assert.ok(persisted);
    first.restore();

    // Chromium SW restart / Firefox background termination: session bag survives.
    const restarted = installLifecycleMocks({
      local: {
        [vaultDevicePrefsKey(USER_ID)]: JSON.stringify({
          lockOnDeviceSleep: true,
          lockOnPopupClose: false,
        }),
      },
      session: { [VAULT_UNLOCK_SESSION_STORAGE_KEY]: persisted },
    });
    try {
      assert.ok(await readExtensionUnlockSessionIfFresh(USER_ID));

      await onDeviceIdleStateChanged("locked");
      assert.equal(sessionRaw(restarted.session), undefined);
      assert.equal(await readExtensionUnlockSessionIfFresh(USER_ID), null);
    } finally {
      restarted.restore();
    }
  } finally {
    first.restore();
  }
});
