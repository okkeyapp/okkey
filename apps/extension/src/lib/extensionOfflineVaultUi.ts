/**
 * Encrypted last-known workspace / vault metadata for the extension popup when
 * the API is unreachable after unlock (TSK-421).
 *
 * Ciphertext lives in chrome.storage.local under the same `okkey.extension.*`
 * prefix as the vault bundle (cleared on logout / wipe). Plaintext is sealed
 * with the account vault key via XChaCha20-Poly1305 — no workspace names in
 * plaintext storage, and no vault keys written to disk.
 *
 * Item plaintext continues to come from the existing IndexedDB materialized
 * cache (`listCachedWorkspaceVaultItems`).
 */

import { aeadDecrypt, aeadEncrypt, b64Decode, b64Encode, randomBytes } from "@okkey/crypto";
import {
  DEFAULT_DELETED_ITEMS_RETENTION_DAYS,
  DEFAULT_WORKSPACE_CAPSULE_POLICIES,
  normalizePlanTier,
  type PlanTier,
  type Vault,
  type Workspace,
} from "@okkey/types";

import { extensionLocalStorage } from "./extensionStorageApi.ts";

const SNAPSHOT_KEY_PREFIX = "okkey.extension.offlineVaultUi.u.";
const NONCE_LEN = 24;
const AAD = new TextEncoder().encode("okkey-extension-offline-vault-ui-v1");
const SNAPSHOT_VERSION = 1 as const;

export type ExtensionOfflineVaultUiWorkspace = {
  id: string;
  name: string;
  planTier: PlanTier;
  deletedItemsRetentionDays: number;
};

export type ExtensionOfflineVaultUiVault = {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  icon: string;
  isPersonal: boolean;
  cryptoVersion: number;
};

export type ExtensionOfflineVaultUiSnapshot = {
  version: typeof SNAPSHOT_VERSION;
  currentWorkspaceId: string | null;
  workspaces: ExtensionOfflineVaultUiWorkspace[];
  vaultsByWorkspaceId: Record<string, ExtensionOfflineVaultUiVault[]>;
};

export function extensionOfflineVaultUiStorageKey(userId: string): string {
  return `${SNAPSHOT_KEY_PREFIX}${userId}`;
}

export function extensionOfflineVaultUiSnapshotIsUsable(
  snapshot: ExtensionOfflineVaultUiSnapshot | null | undefined,
): boolean {
  return Boolean(snapshot && snapshot.workspaces.length > 0);
}

/** Pure header routing for offline vault UI (testable without crypto). */
export function resolveExtensionOfflineVaultHeader(input: {
  serverOffline: boolean;
  currentWorkspaceName: string | null | undefined;
}): {
  titleMode: "workspace" | "generic" | "offline";
  showEmailFallback: boolean;
} {
  if (input.currentWorkspaceName) {
    return { titleMode: "workspace", showEmailFallback: false };
  }
  if (input.serverOffline) {
    return { titleMode: "offline", showEmailFallback: false };
  }
  return { titleMode: "generic", showEmailFallback: true };
}

/**
 * Show the “showing saved data” banner only when the popup is offline and
 * painting from a usable encrypted cache (not the empty no-cache state).
 */
export function shouldShowExtensionOfflineCachedBanner(input: {
  serverOffline: boolean;
  hasCachedWorkspaceData: boolean;
}): boolean {
  return input.serverOffline && input.hasCachedWorkspaceData;
}

/**
 * Keep empty icon strings empty so {@link vaultDisplayIcon} can apply the
 * personal/home vs shared default — never invent a generic emoji here.
 */
export function normalizeOfflineVaultIcon(icon: string | null | undefined): string {
  return typeof icon === "string" ? icon.trim() : "";
}

function storageArea() {
  return extensionLocalStorage();
}

export function workspaceFromOfflineSnapshot(
  entry: ExtensionOfflineVaultUiWorkspace,
): Workspace {
  const now = new Date(0).toISOString();
  return {
    id: entry.id,
    name: entry.name,
    ownerId: entry.id,
    planTier: entry.planTier,
    planCustomOverride: false,
    planFeatureOverrides: {},
    deletedItemsRetentionDays: entry.deletedItemsRetentionDays,
    allowedFileExtensions: [],
    maxFileSizeMb: 25,
    filesInItemsEnabled: true,
    capsulePolicies: { ...DEFAULT_WORKSPACE_CAPSULE_POLICIES },
    createdAt: now,
    updatedAt: now,
  };
}

export function vaultFromOfflineSnapshot(entry: ExtensionOfflineVaultUiVault): Vault {
  const now = new Date(0).toISOString();
  return {
    id: entry.id,
    workspaceId: entry.workspaceId,
    name: entry.name,
    description: entry.description,
    icon: normalizeOfflineVaultIcon(entry.icon),
    isPersonal: entry.isPersonal,
    cryptoVersion: entry.cryptoVersion,
    createdAt: now,
    updatedAt: now,
  };
}

export function buildExtensionOfflineVaultUiSnapshot(input: {
  workspaces: readonly Workspace[];
  currentWorkspaceId: string | null;
  vaultsByWorkspaceId: ReadonlyMap<string, readonly Vault[]> | Record<string, readonly Vault[]>;
}): ExtensionOfflineVaultUiSnapshot {
  const vaultsByWorkspaceId: Record<string, ExtensionOfflineVaultUiVault[]> = {};
  const source =
    input.vaultsByWorkspaceId instanceof Map
      ? input.vaultsByWorkspaceId
      : new Map(Object.entries(input.vaultsByWorkspaceId));
  for (const [workspaceId, vaults] of source.entries()) {
    vaultsByWorkspaceId[workspaceId] = vaults.map((vault) => ({
      id: vault.id,
      workspaceId: vault.workspaceId,
      name: vault.name,
      description: vault.description,
      icon: normalizeOfflineVaultIcon(vault.icon),
      isPersonal: Boolean(vault.isPersonal),
      cryptoVersion: vault.cryptoVersion,
    }));
  }
  return {
    version: SNAPSHOT_VERSION,
    currentWorkspaceId: input.currentWorkspaceId,
    workspaces: input.workspaces.map((workspace) => ({
      id: workspace.id,
      name: workspace.name,
      planTier: normalizePlanTier(workspace.planTier),
      deletedItemsRetentionDays:
        workspace.deletedItemsRetentionDays ?? DEFAULT_DELETED_ITEMS_RETENTION_DAYS,
    })),
    vaultsByWorkspaceId,
  };
}

function parseSnapshot(raw: unknown): ExtensionOfflineVaultUiSnapshot | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const o = raw as Partial<ExtensionOfflineVaultUiSnapshot>;
  if (o.version !== SNAPSHOT_VERSION || !Array.isArray(o.workspaces)) {
    return null;
  }
  const workspaces: ExtensionOfflineVaultUiWorkspace[] = [];
  for (const entry of o.workspaces) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const id = typeof entry.id === "string" ? entry.id.trim() : "";
    const name = typeof entry.name === "string" ? entry.name.trim() : "";
    if (!id || !name) {
      continue;
    }
    workspaces.push({
      id,
      name,
      planTier: normalizePlanTier(entry.planTier),
      deletedItemsRetentionDays:
        typeof entry.deletedItemsRetentionDays === "number" &&
        Number.isFinite(entry.deletedItemsRetentionDays)
          ? entry.deletedItemsRetentionDays
          : DEFAULT_DELETED_ITEMS_RETENTION_DAYS,
    });
  }
  if (workspaces.length === 0) {
    return null;
  }
  const vaultsByWorkspaceId: Record<string, ExtensionOfflineVaultUiVault[]> = {};
  const rawVaults =
    o.vaultsByWorkspaceId && typeof o.vaultsByWorkspaceId === "object"
      ? o.vaultsByWorkspaceId
      : {};
  for (const [workspaceId, list] of Object.entries(rawVaults)) {
    if (!Array.isArray(list)) {
      continue;
    }
    vaultsByWorkspaceId[workspaceId] = list
      .map((vault) => {
        if (!vault || typeof vault !== "object") {
          return null;
        }
        const id = typeof vault.id === "string" ? vault.id.trim() : "";
        const name = typeof vault.name === "string" ? vault.name.trim() : "";
        if (!id || !name) {
          return null;
        }
        return {
          id,
          workspaceId:
            typeof vault.workspaceId === "string" && vault.workspaceId.trim()
              ? vault.workspaceId.trim()
              : workspaceId,
          name,
          description: typeof vault.description === "string" ? vault.description : "",
          // Preserve empty icon so personal vaults keep the home default offline.
          icon: normalizeOfflineVaultIcon(
            typeof vault.icon === "string" ? vault.icon : "",
          ),
          isPersonal: Boolean(vault.isPersonal),
          cryptoVersion:
            typeof vault.cryptoVersion === "number" && Number.isFinite(vault.cryptoVersion)
              ? vault.cryptoVersion
              : 2,
        } satisfies ExtensionOfflineVaultUiVault;
      })
      .filter((vault): vault is ExtensionOfflineVaultUiVault => vault != null);
  }
  const currentWorkspaceId =
    typeof o.currentWorkspaceId === "string" && o.currentWorkspaceId.trim()
      ? o.currentWorkspaceId.trim()
      : null;
  return {
    version: SNAPSHOT_VERSION,
    currentWorkspaceId,
    workspaces,
    vaultsByWorkspaceId,
  };
}

function sealSnapshot(vaultKey: Uint8Array, snapshot: ExtensionOfflineVaultUiSnapshot): string {
  if (vaultKey.byteLength !== 32) {
    throw new Error("vault key must be 32 bytes");
  }
  const plaintext = new TextEncoder().encode(JSON.stringify(snapshot));
  const nonce = randomBytes(NONCE_LEN);
  const ciphertext = aeadEncrypt("xchacha20-poly1305", vaultKey, nonce, AAD, plaintext);
  const out = new Uint8Array(nonce.length + ciphertext.length);
  out.set(nonce, 0);
  out.set(ciphertext, nonce.length);
  return b64Encode(out);
}

function openSnapshot(
  vaultKey: Uint8Array,
  ciphertextB64: string,
): ExtensionOfflineVaultUiSnapshot | null {
  if (vaultKey.byteLength !== 32) {
    return null;
  }
  try {
    const blob = b64Decode(ciphertextB64);
    if (blob.length <= NONCE_LEN) {
      return null;
    }
    const nonce = blob.subarray(0, NONCE_LEN);
    const ciphertext = blob.subarray(NONCE_LEN);
    const plaintext = aeadDecrypt("xchacha20-poly1305", vaultKey, nonce, AAD, ciphertext);
    const raw = JSON.parse(new TextDecoder().decode(plaintext)) as unknown;
    return parseSnapshot(raw);
  } catch {
    return null;
  }
}

export async function writeExtensionOfflineVaultUiSnapshot(input: {
  userId: string;
  vaultKey: Uint8Array;
  snapshot: ExtensionOfflineVaultUiSnapshot;
}): Promise<void> {
  const area = storageArea();
  if (!area) {
    return;
  }
  if (!extensionOfflineVaultUiSnapshotIsUsable(input.snapshot)) {
    return;
  }
  const key = extensionOfflineVaultUiStorageKey(input.userId);
  const ciphertextB64 = sealSnapshot(input.vaultKey, input.snapshot);
  await area.set({ [key]: ciphertextB64 });
}

export async function readExtensionOfflineVaultUiSnapshot(input: {
  userId: string;
  vaultKey: Uint8Array;
}): Promise<ExtensionOfflineVaultUiSnapshot | null> {
  const area = storageArea();
  if (!area) {
    return null;
  }
  const key = extensionOfflineVaultUiStorageKey(input.userId);
  const bag = await area.get(key);
  const raw = bag[key];
  if (typeof raw !== "string" || !raw.trim()) {
    return null;
  }
  return openSnapshot(input.vaultKey, raw);
}

export async function clearExtensionOfflineVaultUiSnapshot(userId: string): Promise<void> {
  const area = storageArea();
  if (!area) {
    return;
  }
  await area.remove(extensionOfflineVaultUiStorageKey(userId));
}

export function pickOfflineWorkspaceId(
  snapshot: ExtensionOfflineVaultUiSnapshot,
  preferredId: string | null,
): string | null {
  if (preferredId && snapshot.workspaces.some((workspace) => workspace.id === preferredId)) {
    return preferredId;
  }
  if (
    snapshot.currentWorkspaceId &&
    snapshot.workspaces.some((workspace) => workspace.id === snapshot.currentWorkspaceId)
  ) {
    return snapshot.currentWorkspaceId;
  }
  return snapshot.workspaces[0]?.id ?? null;
}
