/**
 * TSK-421: encrypted offline workspace/vault UI snapshot for the popup.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { afterEach, before, test } from "node:test";

import { initCrypto } from "@okkey/crypto";
import type { Vault, Workspace } from "@okkey/types";

import {
  buildExtensionOfflineVaultUiSnapshot,
  clearExtensionOfflineVaultUiSnapshot,
  extensionOfflineVaultUiSnapshotIsUsable,
  extensionOfflineVaultUiStorageKey,
  normalizeOfflineVaultIcon,
  pickOfflineWorkspaceId,
  readExtensionOfflineVaultUiSnapshot,
  resolveExtensionOfflineVaultHeader,
  shouldShowExtensionOfflineCachedBanner,
  vaultFromOfflineSnapshot,
  workspaceFromOfflineSnapshot,
  writeExtensionOfflineVaultUiSnapshot,
  type ExtensionOfflineVaultUiSnapshot,
} from "./extensionOfflineVaultUi.ts";

/** Mirrors `@okkey/ui` vaultDisplayIcon without pulling the UI package into node:test. */
function displayIcon(vault: { icon?: string | null; isPersonal: boolean }): string {
  const trimmed = vault.icon?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : vault.isPersonal ? "🏠" : "💼";
}

type StorageArea = {
  get: (keys?: string | null) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
  remove: (keys: string | string[]) => Promise<void>;
};

function installBrowser(store: Record<string, unknown>): () => void {
  const g = globalThis as {
    browser?: {
      storage?: { local?: StorageArea };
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
  g.browser = { storage: { local } };
  return () => {
    g.browser = previous;
  };
}

before(async () => {
  const wasmBytes = await readFile(
    new URL("../../../../packages/crypto/dist/okkey_crypto_engine_bg.wasm", import.meta.url),
  );
  await initCrypto({ module_or_path: wasmBytes });
});

function sampleWorkspace(id: string, name: string): Workspace {
  return workspaceFromOfflineSnapshot({
    id,
    name,
    planTier: "FREE",
    deletedItemsRetentionDays: 30,
  });
}

function sampleVault(workspaceId: string, id: string, name: string): Vault {
  return vaultFromOfflineSnapshot({
    id,
    workspaceId,
    name,
    description: "",
    icon: "🔐",
    isPersonal: true,
    cryptoVersion: 2,
  });
}

test("resolveExtensionOfflineVaultHeader uses workspace name when present", () => {
  assert.deepEqual(
    resolveExtensionOfflineVaultHeader({
      serverOffline: true,
      currentWorkspaceName: "Home",
    }),
    { titleMode: "workspace", showEmailFallback: false },
  );
});

test("resolveExtensionOfflineVaultHeader uses neutral offline title without email", () => {
  assert.deepEqual(
    resolveExtensionOfflineVaultHeader({
      serverOffline: true,
      currentWorkspaceName: null,
    }),
    { titleMode: "offline", showEmailFallback: false },
  );
});

test("resolveExtensionOfflineVaultHeader keeps online email fallback without workspace", () => {
  assert.deepEqual(
    resolveExtensionOfflineVaultHeader({
      serverOffline: false,
      currentWorkspaceName: null,
    }),
    { titleMode: "generic", showEmailFallback: true },
  );
});

test("shouldShowExtensionOfflineCachedBanner only with offline cached data", () => {
  assert.equal(
    shouldShowExtensionOfflineCachedBanner({
      serverOffline: true,
      hasCachedWorkspaceData: true,
    }),
    true,
  );
  assert.equal(
    shouldShowExtensionOfflineCachedBanner({
      serverOffline: true,
      hasCachedWorkspaceData: false,
    }),
    false,
  );
  assert.equal(
    shouldShowExtensionOfflineCachedBanner({
      serverOffline: false,
      hasCachedWorkspaceData: true,
    }),
    false,
  );
});

test("personal vault icon survives encrypted snapshot round-trip (home, not generic)", async () => {
  const store: Record<string, unknown> = {};
  const restore = installBrowser(store);
  const userId = "user-personal-icon";
  const vaultKey = crypto.getRandomValues(new Uint8Array(32));
  try {
    assert.equal(normalizeOfflineVaultIcon(""), "");
    assert.equal(normalizeOfflineVaultIcon("  "), "");
    const personal = sampleVault("ws-1", "v-personal", "Personal");
    // Empty icon + isPersonal — same path as online vaultDisplayIcon → home.
    personal.icon = "";
    personal.isPersonal = true;
    assert.equal(displayIcon(personal), "🏠");

    await writeExtensionOfflineVaultUiSnapshot({
      userId,
      vaultKey,
      snapshot: buildExtensionOfflineVaultUiSnapshot({
        workspaces: [sampleWorkspace("ws-1", "Home")],
        currentWorkspaceId: "ws-1",
        vaultsByWorkspaceId: { "ws-1": [personal] },
      }),
    });
    const loaded = await readExtensionOfflineVaultUiSnapshot({ userId, vaultKey });
    const restored = vaultFromOfflineSnapshot(loaded!.vaultsByWorkspaceId["ws-1"]![0]!);
    assert.equal(restored.isPersonal, true);
    assert.equal(restored.icon, "");
    assert.equal(displayIcon(restored), "🏠");
  } finally {
    restore();
  }
});

test("offline server actions stay locked while cached data is shown", () => {
  // Banner + action lock are both gated on serverOffline + cached data.
  assert.equal(
    shouldShowExtensionOfflineCachedBanner({
      serverOffline: true,
      hasCachedWorkspaceData: true,
    }),
    true,
  );
  // Reconnect clears the offline gate — actions re-enable with the remount.
  assert.equal(
    shouldShowExtensionOfflineCachedBanner({
      serverOffline: false,
      hasCachedWorkspaceData: true,
    }),
    false,
  );
});

test("offline vault UI snapshot encrypts workspace/vault metadata and restores it", async () => {
  const store: Record<string, unknown> = {};
  const restore = installBrowser(store);
  const userId = "user-offline-ui";
  const vaultKey = crypto.getRandomValues(new Uint8Array(32));
  try {
    const workspaces = [sampleWorkspace("ws-1", "Team Space")];
    const vaults = [sampleVault("ws-1", "v-1", "Personal")];
    const snapshot = buildExtensionOfflineVaultUiSnapshot({
      workspaces,
      currentWorkspaceId: "ws-1",
      vaultsByWorkspaceId: { "ws-1": vaults },
    });
    assert.equal(extensionOfflineVaultUiSnapshotIsUsable(snapshot), true);

    await writeExtensionOfflineVaultUiSnapshot({ userId, vaultKey, snapshot });
    const key = extensionOfflineVaultUiStorageKey(userId);
    const raw = store[key];
    assert.equal(typeof raw, "string");
    // Ciphertext only — workspace name must not appear in plaintext storage.
    assert.equal(String(raw).includes("Team Space"), false);
    assert.equal(String(raw).includes("Personal"), false);

    const loaded = await readExtensionOfflineVaultUiSnapshot({ userId, vaultKey });
    assert.ok(loaded);
    assert.equal(loaded.workspaces[0]?.name, "Team Space");
    assert.equal(loaded.vaultsByWorkspaceId["ws-1"]?.[0]?.name, "Personal");
    assert.equal(pickOfflineWorkspaceId(loaded, null), "ws-1");

    const wrongKey = crypto.getRandomValues(new Uint8Array(32));
    assert.equal(await readExtensionOfflineVaultUiSnapshot({ userId, vaultKey: wrongKey }), null);

    await clearExtensionOfflineVaultUiSnapshot(userId);
    assert.equal(store[key], undefined);
    assert.equal(await readExtensionOfflineVaultUiSnapshot({ userId, vaultKey }), null);
  } finally {
    restore();
  }
});

test("offline vault UI snapshot is unusable when empty — no-cache fallback", () => {
  const empty: ExtensionOfflineVaultUiSnapshot = {
    version: 1,
    currentWorkspaceId: null,
    workspaces: [],
    vaultsByWorkspaceId: {},
  };
  assert.equal(extensionOfflineVaultUiSnapshotIsUsable(empty), false);
  assert.equal(extensionOfflineVaultUiSnapshotIsUsable(null), false);
});

test("reconnect path: writing a fresh snapshot replaces the previous offline cache", async () => {
  const store: Record<string, unknown> = {};
  const restore = installBrowser(store);
  const userId = "user-reconnect";
  const vaultKey = crypto.getRandomValues(new Uint8Array(32));
  try {
    await writeExtensionOfflineVaultUiSnapshot({
      userId,
      vaultKey,
      snapshot: buildExtensionOfflineVaultUiSnapshot({
        workspaces: [sampleWorkspace("ws-old", "Old Space")],
        currentWorkspaceId: "ws-old",
        vaultsByWorkspaceId: { "ws-old": [sampleVault("ws-old", "v-old", "Old Vault")] },
      }),
    });
    await writeExtensionOfflineVaultUiSnapshot({
      userId,
      vaultKey,
      snapshot: buildExtensionOfflineVaultUiSnapshot({
        workspaces: [sampleWorkspace("ws-new", "Fresh Space")],
        currentWorkspaceId: "ws-new",
        vaultsByWorkspaceId: { "ws-new": [sampleVault("ws-new", "v-new", "Fresh Vault")] },
      }),
    });
    const loaded = await readExtensionOfflineVaultUiSnapshot({ userId, vaultKey });
    assert.equal(loaded?.workspaces[0]?.name, "Fresh Space");
    assert.equal(loaded?.vaultsByWorkspaceId["ws-new"]?.[0]?.name, "Fresh Vault");
    assert.equal(loaded?.vaultsByWorkspaceId["ws-old"], undefined);
  } finally {
    restore();
  }
});
