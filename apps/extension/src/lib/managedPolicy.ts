/**
 * Enterprise managed policy (chrome.storage.managed / Firefox 3rdparty).
 *
 * Schema keys must match public/managed_schema.json exactly:
 * - ServerUrl
 * - DenyExternalServerUrls
 *
 * Shared source of truth: a session-storage snapshot refreshed from
 * chrome.storage.managed (with brief startup retries + onChanged).
 * Background and popup both read/write the same snapshot key.
 */

import { OKKEY_SAAS_WEB_BASE_URL } from "./deviceChannel.ts";
import {
  extensionManagedStorage,
  extensionSessionStorage,
} from "./extensionStorageApi.ts";
import { normalizeWebBaseUrl } from "./storage.ts";

export const MANAGED_POLICY_KEYS = {
  serverUrl: "ServerUrl",
  denyExternalServerUrls: "DenyExternalServerUrls",
} as const;

/** Session snapshot shared by the service worker and popup. */
export const MANAGED_POLICY_SESSION_KEY = "okkey.extension.managedPolicy.v1" as const;

export type ExtensionManagedPolicy = {
  /** Normalized http(s) origin when set; otherwise null. */
  serverUrl: string | null;
  /** When true, only ServerUrl is allowed; SaaS / other URLs are refused. */
  denyExternalServerUrls: boolean;
};

export const MANAGED_POLICY_DENY_EXTERNAL_URL_ERROR =
  "Server URL is not allowed by managed policy";

export const MANAGED_POLICY_DENY_NO_ALLOWED_URL_ERROR =
  "Managed policy denies external server URLs but ServerUrl is not set";

export const EMPTY_MANAGED_POLICY: ExtensionManagedPolicy = {
  serverUrl: null,
  denyExternalServerUrls: false,
};

/** Default retry schedule for the Chrome force-install managed-storage race. */
export const MANAGED_POLICY_RETRY_DELAYS_MS = [0, 50, 100, 200, 400] as const;

function asTrimmedString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

export function isManagedPolicyEmpty(policy: ExtensionManagedPolicy): boolean {
  return policy.serverUrl === null && policy.denyExternalServerUrls === false;
}

export function managedPoliciesEqual(
  a: ExtensionManagedPolicy,
  b: ExtensionManagedPolicy,
): boolean {
  return a.serverUrl === b.serverUrl && a.denyExternalServerUrls === b.denyExternalServerUrls;
}

/**
 * Parse raw managed-storage values (Chrome / Firefox policy payloads).
 * Invalid ServerUrl values are ignored (treated as unset) so a bad policy
 * does not crash boot; deny flag still applies when set.
 */
export function parseManagedPolicy(
  raw: Record<string, unknown> | null | undefined,
): ExtensionManagedPolicy {
  if (!raw || typeof raw !== "object") {
    return { ...EMPTY_MANAGED_POLICY };
  }
  const denyExternalServerUrls = raw[MANAGED_POLICY_KEYS.denyExternalServerUrls] === true;
  const serverRaw = asTrimmedString(raw[MANAGED_POLICY_KEYS.serverUrl]);
  let serverUrl: string | null = null;
  if (serverRaw) {
    try {
      serverUrl = normalizeWebBaseUrl(serverRaw);
    } catch {
      serverUrl = null;
    }
  }
  return { serverUrl, denyExternalServerUrls };
}

function parseSessionSnapshot(raw: unknown): ExtensionManagedPolicy | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const record = raw as Record<string, unknown>;
  const denyExternalServerUrls = record.denyExternalServerUrls === true;
  const serverRaw = asTrimmedString(record.serverUrl);
  let serverUrl: string | null = null;
  if (serverRaw) {
    try {
      serverUrl = normalizeWebBaseUrl(serverRaw);
    } catch {
      return null;
    }
  }
  return { serverUrl, denyExternalServerUrls };
}

/** Read enterprise policy from chrome.storage.managed (empty when unavailable). */
export async function readManagedPolicy(): Promise<ExtensionManagedPolicy> {
  const area = extensionManagedStorage();
  if (!area) {
    return { ...EMPTY_MANAGED_POLICY };
  }
  try {
    const result = await area.get([
      MANAGED_POLICY_KEYS.serverUrl,
      MANAGED_POLICY_KEYS.denyExternalServerUrls,
    ]);
    return parseManagedPolicy(result as Record<string, unknown>);
  } catch {
    return { ...EMPTY_MANAGED_POLICY };
  }
}

export async function readManagedPolicySessionSnapshot(): Promise<ExtensionManagedPolicy | null> {
  const area = extensionSessionStorage();
  if (!area) {
    return null;
  }
  try {
    const result = await area.get(MANAGED_POLICY_SESSION_KEY);
    return parseSessionSnapshot(result[MANAGED_POLICY_SESSION_KEY]);
  } catch {
    return null;
  }
}

export async function writeManagedPolicySessionSnapshot(
  policy: ExtensionManagedPolicy,
): Promise<void> {
  const area = extensionSessionStorage();
  if (!area) {
    return;
  }
  try {
    await area.set({
      [MANAGED_POLICY_SESSION_KEY]: {
        serverUrl: policy.serverUrl,
        denyExternalServerUrls: policy.denyExternalServerUrls,
      },
    });
  } catch {
    /* session may be unavailable in some test / restricted contexts */
  }
}

export type ReadManagedPolicyWithRetryOptions = {
  /** Delays before each attempt (ms). First entry 0 = immediate. */
  delaysMs?: readonly number[];
  sleep?: (ms: number) => Promise<void>;
  /** Override live managed read (tests). */
  readLive?: () => Promise<ExtensionManagedPolicy>;
};

const defaultSleep = (ms: number): Promise<void> =>
  ms <= 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Read managed policy with brief retries while Chrome is still applying
 * force-install enterprise policy on first popup open.
 */
export async function readManagedPolicyWithRetry(
  options: ReadManagedPolicyWithRetryOptions = {},
): Promise<ExtensionManagedPolicy> {
  const delays = options.delaysMs ?? MANAGED_POLICY_RETRY_DELAYS_MS;
  const sleep = options.sleep ?? defaultSleep;
  const readLive = options.readLive ?? readManagedPolicy;
  let last: ExtensionManagedPolicy = { ...EMPTY_MANAGED_POLICY };
  for (let i = 0; i < delays.length; i += 1) {
    const delay = delays[i] ?? 0;
    if (delay > 0) {
      await sleep(delay);
    }
    last = await readLive();
    if (!isManagedPolicyEmpty(last)) {
      return last;
    }
  }
  return last;
}

/**
 * Refresh the shared session snapshot from live managed storage (with retry).
 * Prefer a non-empty live result; if live stays empty, keep any prior session
 * snapshot so a warm service-worker cache still wins over a flaky first read.
 */
export async function refreshManagedPolicySnapshot(
  options: ReadManagedPolicyWithRetryOptions = {},
): Promise<ExtensionManagedPolicy> {
  const cached = await readManagedPolicySessionSnapshot();
  const live = await readManagedPolicyWithRetry(options);
  if (!isManagedPolicyEmpty(live)) {
    await writeManagedPolicySessionSnapshot(live);
    return live;
  }
  if (cached && !isManagedPolicyEmpty(cached)) {
    return cached;
  }
  await writeManagedPolicySessionSnapshot(EMPTY_MANAGED_POLICY);
  return { ...EMPTY_MANAGED_POLICY };
}

/**
 * Resolve the current shared policy: refresh from managed (retry) and sync the
 * session snapshot used by both the service worker and the popup.
 */
export async function resolveManagedPolicySnapshot(
  options: ReadManagedPolicyWithRetryOptions = {},
): Promise<ExtensionManagedPolicy> {
  return refreshManagedPolicySnapshot(options);
}

type StorageChangeBag = Record<string, { newValue?: unknown; oldValue?: unknown }>;

type StorageChangedEvent = {
  addListener: (
    callback: (changes: StorageChangeBag, areaName: string) => void,
  ) => void;
  removeListener: (
    callback: (changes: StorageChangeBag, areaName: string) => void,
  ) => void;
};

function resolveStorageOnChanged(): StorageChangedEvent | null {
  const g = globalThis as {
    chrome?: { storage?: { onChanged?: StorageChangedEvent } };
    browser?: { storage?: { onChanged?: StorageChangedEvent } };
  };
  if (g.chrome?.storage?.onChanged) {
    return g.chrome.storage.onChanged;
  }
  if (g.browser?.storage?.onChanged) {
    return g.browser.storage.onChanged;
  }
  return null;
}

/**
 * True when an onChanged payload touches managed policy keys (or clears them).
 */
export function managedPolicyKeysChanged(changes: StorageChangeBag): boolean {
  return (
    Object.prototype.hasOwnProperty.call(changes, MANAGED_POLICY_KEYS.serverUrl) ||
    Object.prototype.hasOwnProperty.call(changes, MANAGED_POLICY_KEYS.denyExternalServerUrls)
  );
}

/**
 * Subscribe to chrome.storage.onChanged for the managed area.
 * On any managed-policy key change, re-reads managed storage and updates the
 * session snapshot, then invokes onChange with the new policy (including empty
 * when policy is removed).
 */
export function subscribeManagedPolicy(
  onChange: (policy: ExtensionManagedPolicy) => void,
  options: {
    readLive?: () => Promise<ExtensionManagedPolicy>;
  } = {},
): () => void {
  const event = resolveStorageOnChanged();
  if (!event) {
    return () => {};
  }
  const readLive = options.readLive ?? readManagedPolicy;
  const listener = (changes: StorageChangeBag, areaName: string) => {
    if (areaName !== "managed") {
      return;
    }
    if (!managedPolicyKeysChanged(changes)) {
      return;
    }
    void (async () => {
      const policy = await readLive();
      await writeManagedPolicySessionSnapshot(policy);
      onChange(policy);
    })();
  };
  event.addListener(listener);
  return () => {
    event.removeListener(listener);
  };
}

/**
 * Background entry: seed the shared snapshot and keep it fresh on policy changes.
 */
export function wireManagedPolicySync(): () => void {
  void resolveManagedPolicySnapshot();
  return subscribeManagedPolicy(() => {
    /* snapshot already written inside subscribeManagedPolicy */
  });
}

/**
 * Whether SaaS / store-host fallback may be offered.
 * Isolated builds and deny-external policy both forbid it.
 */
export function isSaasHostAllowed(options: {
  policy: ExtensionManagedPolicy;
  isolatedBuild?: boolean;
  saasWebBaseUrl?: string;
}): boolean {
  if (options.isolatedBuild) {
    return false;
  }
  if (options.policy.denyExternalServerUrls) {
    return false;
  }
  const saas = (options.saasWebBaseUrl ?? OKKEY_SAAS_WEB_BASE_URL).trim();
  return saas.length > 0;
}

/**
 * Enforce DenyExternalServerUrls against a candidate web base URL.
 * Throws when the URL is outside the policy allowlist (ServerUrl).
 */
export function assertServerUrlAllowedByManagedPolicy(
  webBaseUrl: string,
  policy: ExtensionManagedPolicy,
): void {
  if (!policy.denyExternalServerUrls) {
    return;
  }
  if (!policy.serverUrl) {
    throw new Error(MANAGED_POLICY_DENY_NO_ALLOWED_URL_ERROR);
  }
  const normalized = normalizeWebBaseUrl(webBaseUrl);
  if (normalized !== policy.serverUrl) {
    throw new Error(MANAGED_POLICY_DENY_EXTERNAL_URL_ERROR);
  }
}

/**
 * Prefer managed ServerUrl when present; otherwise keep the UI preference.
 */
export function resolvePreferredServerUrl(input: {
  policy: ExtensionManagedPolicy;
  uiWebBaseUrl: string;
}): string {
  if (input.policy.serverUrl) {
    return input.policy.serverUrl;
  }
  return input.uiWebBaseUrl;
}
