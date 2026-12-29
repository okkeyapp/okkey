import assert from "node:assert/strict";
import test from "node:test";

import { ENTERPRISE_MODULE_FEATURES } from "@okkey/types";

import { resetCapsuleAccessSettingsProviderForTests } from "../src/capsule/access-settings-provider.ts";
import { createApiApp, type CreateApiAppOptions } from "../src/app.ts";
import type { ApiConfig } from "../src/config.ts";
import type { Logger } from "../src/logger.ts";
import {
  isEnterpriseModulesEntitlementActive,
  workspacePlanFeatureWriteDecision,
} from "../src/plan-entitlements.ts";
import type { ApiEnterprisePlugin, PluginConfig } from "../src/plugins/types.ts";
import { createTestApiConfig } from "./test-api-config.ts";

const logger: Logger = {
  info() {},
  warn() {},
  error() {},
};

function pluginHostOptions(enterprisePlugins: ApiEnterprisePlugin[]): CreateApiAppOptions {
  return {
    postgres: {} as NonNullable<CreateApiAppOptions["postgres"]>,
    workspacesRepository: {} as NonNullable<CreateApiAppOptions["workspacesRepository"]>,
    enterprisePlugins,
  };
}

/** Plugin that reports its license result, then leaves a stale lapse flag behind. */
function licensePlugin(
  verified: boolean,
  seen: { pluginConfig: PluginConfig | null },
): ApiEnterprisePlugin {
  return {
    id: "license",
    async register(ctx) {
      seen.pluginConfig = ctx.config;
      ctx.setEnterpriseLicenseVerified(verified);
      ctx.setEnterpriseLicenseExpiresAt("2025-01-01T00:00:00.000Z");
      ctx.setEnterpriseLicenseLapsed(true);
    },
  };
}

async function startApp(config: ApiConfig, plugins: ApiEnterprisePlugin[]): Promise<void> {
  resetCapsuleAccessSettingsProviderForTests();
  const app = createApiApp(config, logger, {}, pluginHostOptions(plugins));
  await app.pluginsReady;
}

test("startup clears a self-hosted lapse when the plugin verified the license, even past the updates term", async () => {
  const config = createTestApiConfig({
    deploymentMode: "self_hosted",
    enterpriseModulesEnabled: true,
  });
  const seen: { pluginConfig: PluginConfig | null } = { pluginConfig: null };
  await startApp(config, [licensePlugin(true, seen)]);

  assert.equal(config.enterpriseLicenseLapsed, false);
  assert.equal(seen.pluginConfig?.enterpriseLicenseLapsed, false);
  assert.equal(config.enterpriseLicenseExpiresAt, "2025-01-01T00:00:00.000Z");
  assert.equal(isEnterpriseModulesEntitlementActive(config), true);
  for (const feature of ENTERPRISE_MODULE_FEATURES) {
    assert.equal(
      workspacePlanFeatureWriteDecision(config, { planTier: "FREE" }, feature).allowed,
      true,
      feature,
    );
  }
});

test("startup keeps a self-hosted lapse when the plugin did not verify the license", async () => {
  const config = createTestApiConfig({
    deploymentMode: "self_hosted",
    enterpriseModulesEnabled: true,
  });
  const seen: { pluginConfig: PluginConfig | null } = { pluginConfig: null };
  await startApp(config, [licensePlugin(false, seen)]);

  assert.equal(config.enterpriseLicenseLapsed, true);
  assert.equal(seen.pluginConfig?.enterpriseLicenseLapsed, true);
  assert.equal(isEnterpriseModulesEntitlementActive(config), false);
  for (const feature of ENTERPRISE_MODULE_FEATURES) {
    assert.equal(
      workspacePlanFeatureWriteDecision(config, { planTier: "ENTERPRISE" }, feature).allowed,
      false,
      feature,
    );
  }
});

test("startup keeps a self-hosted lapse when no license plugin is loaded", async () => {
  const config = createTestApiConfig({
    deploymentMode: "self_hosted",
    enterpriseModulesEnabled: false,
    enterpriseLicenseVerified: false,
    enterpriseLicenseLapsed: true,
  });
  await startApp(config, []);
  assert.equal(config.enterpriseLicenseLapsed, true);
});

test("startup keeps a hosted lapse even with a verified license", async () => {
  const config = createTestApiConfig({
    deploymentModeRequested: "saas",
    hostedDeploymentConfirmed: true,
    deploymentMode: "saas",
    enterpriseModulesEnabled: true,
  });
  const seen: { pluginConfig: PluginConfig | null } = { pluginConfig: null };
  await startApp(config, [licensePlugin(true, seen)]);

  assert.equal(config.enterpriseLicenseLapsed, true);
  assert.equal(seen.pluginConfig?.enterpriseLicenseLapsed, true);
});
