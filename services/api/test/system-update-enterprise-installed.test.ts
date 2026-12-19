import test from "node:test";
import assert from "node:assert/strict";

import { isEnterpriseModulesEntitlementActive } from "../src/plan-entitlements.ts";
import { createSystemUpdateService } from "../src/system-updates/service.ts";

/**
 * Mirrors createApiApp wiring: enterpriseInstalled must require a verified license,
 * not merely enterpriseModulesEnabled.
 */
function enterpriseInstalledFromConfig(config: {
  enterpriseModulesEnabled: boolean;
  enterpriseLicenseVerified: boolean;
}): boolean {
  return isEnterpriseModulesEntitlementActive(config);
}

test("isEnterpriseModulesEntitlementActive requires modules and a verified license", () => {
  assert.equal(
    isEnterpriseModulesEntitlementActive({
      enterpriseModulesEnabled: true,
      enterpriseLicenseVerified: false,
    }),
    false,
  );
  assert.equal(
    isEnterpriseModulesEntitlementActive({
      enterpriseModulesEnabled: false,
      enterpriseLicenseVerified: true,
    }),
    false,
  );
  assert.equal(
    isEnterpriseModulesEntitlementActive({
      enterpriseModulesEnabled: true,
      enterpriseLicenseVerified: true,
    }),
    true,
  );
});

test("system updates omit enterprise when license is not verified", async () => {
  const enterpriseInstalled = enterpriseInstalledFromConfig({
    enterpriseModulesEnabled: true,
    enterpriseLicenseVerified: false,
  });
  assert.equal(enterpriseInstalled, false);

  const service = createSystemUpdateService({
    deploymentMode: "self_hosted",
    currentVersion: "1.0.0",
    enterpriseInstalled,
    enterpriseVersion: "1.0.0",
    coreFeedUrl: "",
    isolated: true,
    agent: {
      async start() {
        throw new Error("no apply");
      },
      async get() {
        return null;
      },
    },
    isAdmin: async () => true,
  });

  const status = await service.statusFor("owner");
  assert.equal(status.enterpriseInstalled, false);
  assert.equal(
    status.components.some((row) => row.component === "enterprise"),
    false,
  );
});

test("system updates include enterprise when modules are licensed", async () => {
  const enterpriseInstalled = enterpriseInstalledFromConfig({
    enterpriseModulesEnabled: true,
    enterpriseLicenseVerified: true,
  });
  assert.equal(enterpriseInstalled, true);

  const service = createSystemUpdateService({
    deploymentMode: "self_hosted",
    currentVersion: "1.0.0",
    enterpriseInstalled,
    enterpriseVersion: "1.0.0-enterprise",
    coreFeedUrl: "",
    isolated: true,
    agent: {
      async start() {
        throw new Error("no apply");
      },
      async get() {
        return null;
      },
    },
    isAdmin: async () => true,
  });

  const status = await service.statusFor("owner");
  assert.equal(status.enterpriseInstalled, true);
  assert.equal(
    status.components.some((row) => row.component === "enterprise"),
    true,
  );
});
