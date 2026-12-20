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
  /** ISO-8601 end instant when known; null when unset. */
  enterpriseLicenseExpiresAt: string | null;
  /** True when this Enterprise build is after updates-until (Free mode). */
  enterpriseLicenseBuildPastUpdatesUntil: boolean;
  publicAppBaseUrl: string;
  defaultEmailLocale: string;
  trustedProxyHops: number;
};

/** Copy only allowlisted fields into a plain object (no getters / no secret keys). */
export function buildPluginConfig(config: ApiConfig): PluginConfig {
  return {
    deploymentMode: config.deploymentMode,
    deploymentModeRequested: config.deploymentModeRequested,
    hostedDeploymentConfirmed: config.hostedDeploymentConfirmed,
    enterpriseModulesEnabled: config.enterpriseModulesEnabled,
    enterpriseLicenseVerified: config.enterpriseLicenseVerified,
    enterpriseLicenseLapsed: config.enterpriseLicenseLapsed,
    enterpriseLicenseExpiresAt: config.enterpriseLicenseExpiresAt,
    enterpriseLicenseBuildPastUpdatesUntil: config.enterpriseLicenseBuildPastUpdatesUntil,
    publicAppBaseUrl: config.publicAppBaseUrl,
    defaultEmailLocale: config.defaultEmailLocale,
    trustedProxyHops: config.trustedProxyHops,
  };
}
