/**
 * Enterprise managed policy (chrome.storage.managed / Firefox 3rdparty).
 *
 * Schema keys must match public/managed_schema.json exactly:
 * - ServerUrl
 * - DenyExternalServerUrls
 */

import { OKKEY_SAAS_WEB_BASE_URL } from "./deviceChannel.ts";
import { extensionManagedStorage } from "./extensionStorageApi.ts";
import { normalizeWebBaseUrl } from "./storage.ts";

export const MANAGED_POLICY_KEYS = {
  serverUrl: "ServerUrl",
  denyExternalServerUrls: "DenyExternalServerUrls",
} as const;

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

function asTrimmedString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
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
