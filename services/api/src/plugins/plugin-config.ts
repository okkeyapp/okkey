import { hkdfSync } from "node:crypto";

import type { ApiConfig, DeploymentMode } from "../config.ts";

/**
 * Non-secret ApiConfig fields exposed to enterprise plugins.
 * Built as an explicit allowlist — never include credentials or sealing keys.
 */
export type PluginConfig = {
  deploymentMode: DeploymentMode;
  deploymentModeRequested: DeploymentMode;
  hostedDeploymentConfirmed: boolean;
  enterpriseModulesEnabled: boolean;
  enterpriseLicenseVerified: boolean;
  enterpriseLicenseLapsed: boolean;
  publicAppBaseUrl: string;
  defaultEmailLocale: string;
  trustedProxyHops: number;
};

/** Known HKDF info labels for {@link derivePluginKey} / `ctx.deriveKey`. */
export const PLUGIN_DERIVE_KEY_LABELS = {
  /**
   * Capsule-access approval tokens and recipient hashes.
   * Replaces direct use of `sessionSecret` in the capsule-access plugin.
   */
  "okkey/plugin/capsule-access/v1": 32,
} as const;

export type PluginDeriveKeyLabel = keyof typeof PLUGIN_DERIVE_KEY_LABELS;

/**
 * HKDF-SHA256 plugin key derivation (Node `hkdfSync`).
 *
 * - IKM: UTF-8 bytes of the API `sessionSecret`
 * - salt: empty (`Buffer.alloc(0)` → RFC 5869 HashLen zeros)
 * - info: the label string (UTF-8), e.g. `okkey/plugin/capsule-access/v1`
 * - length: per-label (32 for capsule-access)
 *
 * Output is not equal to `sessionSecret` and cannot recover it.
 */
export function derivePluginKey(
  sessionSecret: string,
  label: PluginDeriveKeyLabel,
): Buffer {
  const length = PLUGIN_DERIVE_KEY_LABELS[label];
  return Buffer.from(hkdfSync("sha256", sessionSecret, Buffer.alloc(0), label, length));
}

/** Copy only allowlisted fields into a plain object (no getters / no secret keys). */
export function buildPluginConfig(config: ApiConfig): PluginConfig {
  return {
    deploymentMode: config.deploymentMode,
    deploymentModeRequested: config.deploymentModeRequested,
    hostedDeploymentConfirmed: config.hostedDeploymentConfirmed,
    enterpriseModulesEnabled: config.enterpriseModulesEnabled,
    enterpriseLicenseVerified: config.enterpriseLicenseVerified,
    enterpriseLicenseLapsed: config.enterpriseLicenseLapsed,
    publicAppBaseUrl: config.publicAppBaseUrl,
    defaultEmailLocale: config.defaultEmailLocale,
    trustedProxyHops: config.trustedProxyHops,
  };
}

/**
 * Bound `deriveKey` for a plugin context. Caches per label; returns a defensive copy.
 * Does not retain the session secret on the returned function's enumerable surface.
 */
export function createPluginDeriveKey(
  sessionSecret: string,
): (label: PluginDeriveKeyLabel) => Buffer {
  const cache = new Map<PluginDeriveKeyLabel, Buffer>();
  return (label: PluginDeriveKeyLabel): Buffer => {
    if (!(label in PLUGIN_DERIVE_KEY_LABELS)) {
      throw new Error(`unknown plugin derive-key label: ${String(label)}`);
    }
    let key = cache.get(label);
    if (!key) {
      key = derivePluginKey(sessionSecret, label);
      cache.set(label, key);
    }
    return Buffer.from(key);
  };
}
