/**
 * TSK-624: optional build-past-updates-until hook + public probe flag.
 * Absent hook / default → false. Modules off uses 403, not 402 soft-lock.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  ENTERPRISE_MODULE_FEATURES,
  PUBLIC_ENTERPRISE_LICENSE_KEYS,
  buildPublicEnterpriseLicenseResponse,
  normalizeEnterpriseLicenseReleaseFields,
} from "@okkey/types";

import { buildEnterprisePluginContext } from "../src/plugins/create-context.ts";
import {
  buildPluginConfig,
  type ApiEnterprisePluginContext,
} from "../src/plugins/types.ts";
import {
  isEnterpriseModulesEntitlementActive,
  workspacePlanFeatureWriteDecision,
} from "../src/plan-entitlements.ts";
import { createTestApiConfig } from "./test-api-config.ts";

/** Mirror of GET /public/features fields derived from config. */
function publicFeaturesProbe(config: {
  enterpriseModulesEnabled: boolean;
  enterpriseLicenseVerified: boolean;
  enterpriseLicenseLapsed?: boolean;
  enterpriseLicenseExpiresAt?: string | null;
  enterpriseLicenseBuildPastUpdatesUntil?: boolean;
  deploymentMode: "self_hosted" | "saas";
}) {
  return {
    enterpriseModulesActive: isEnterpriseModulesEntitlementActive(config),
    enterpriseLicenseManagementAvailable: config.enterpriseModulesEnabled === true,
    deploymentMode: config.deploymentMode,
    enterpriseLicenseLapsed: config.enterpriseLicenseLapsed === true,
    enterpriseLicenseExpiresAt: config.enterpriseLicenseExpiresAt ?? null,
    enterpriseLicenseBuildPastUpdatesUntil:
      config.enterpriseLicenseBuildPastUpdatesUntil === true,
  };
}

function buildHookContext(config = createTestApiConfig()): {
  config: ReturnType<typeof createTestApiConfig>;
  ctx: ApiEnterprisePluginContext;
} {
  const pluginConfig = buildPluginConfig(config);
  const ctx = buildEnterprisePluginContext({
    app: { route() {}, pluginsReady: Promise.resolve() } as never,
    config,
    pluginConfig,
    resolveUserId: async () => null,
    resolveUserIdAllowUnboundDevice: async () => null,
    postgres: {} as never,
    redis: undefined,
    publicAppBaseUrl: "",
    resolvePublicAppBaseUrl: async () => "",
    emailTemplates: undefined,
    geoIp: undefined,
    repositories: {} as never,
    services: {} as never,
    outboundMail: {
      isOutboundMailActive: async () => false,
      sendOutboundEmail: async () => {},
    },
  });
  return { config, ctx };
}

test("hook absent / default → enterpriseLicenseBuildPastUpdatesUntil is false", () => {
  const config = createTestApiConfig({
    deploymentMode: "self_hosted",
    enterpriseModulesEnabled: true,
    enterpriseLicenseVerified: false,
  });
  assert.equal(config.enterpriseLicenseBuildPastUpdatesUntil, false);
  assert.equal(publicFeaturesProbe(config).enterpriseLicenseBuildPastUpdatesUntil, false);
  assert.equal(buildPluginConfig(config).enterpriseLicenseBuildPastUpdatesUntil, false);
});

test("setEnterpriseLicenseBuildPastUpdatesUntil updates config and /public/features mirror", () => {
  const { config, ctx } = buildHookContext(
    createTestApiConfig({
      deploymentMode: "self_hosted",
      enterpriseModulesEnabled: true,
      enterpriseLicenseVerified: false,
    }),
  );

  assert.equal(typeof ctx.setEnterpriseLicenseBuildPastUpdatesUntil, "function");
  assert.equal(ctx.config.enterpriseLicenseBuildPastUpdatesUntil, false);

  ctx.setEnterpriseLicenseBuildPastUpdatesUntil(true);
  assert.equal(config.enterpriseLicenseBuildPastUpdatesUntil, true);
  assert.equal(ctx.config.enterpriseLicenseBuildPastUpdatesUntil, true);
  assert.equal(publicFeaturesProbe(config).enterpriseLicenseBuildPastUpdatesUntil, true);

  ctx.setEnterpriseLicenseBuildPastUpdatesUntil(false);
  assert.equal(config.enterpriseLicenseBuildPastUpdatesUntil, false);
  assert.equal(publicFeaturesProbe(config).enterpriseLicenseBuildPastUpdatesUntil, false);
});

test("verified=true clears buildPastUpdatesUntil", () => {
  const { config, ctx } = buildHookContext(
    createTestApiConfig({
      deploymentMode: "self_hosted",
      enterpriseModulesEnabled: true,
      enterpriseLicenseVerified: false,
      enterpriseLicenseBuildPastUpdatesUntil: true,
    }),
  );

  assert.equal(ctx.config.enterpriseLicenseBuildPastUpdatesUntil, true);
  ctx.setEnterpriseLicenseVerified(true);
  assert.equal(config.enterpriseLicenseBuildPastUpdatesUntil, false);
  assert.equal(ctx.config.enterpriseLicenseBuildPastUpdatesUntil, false);
});

test("build past updates-until → Free (403), not soft-lock (402)", () => {
  const config = createTestApiConfig({
    deploymentMode: "self_hosted",
    enterpriseModulesEnabled: true,
    enterpriseLicenseVerified: false,
    enterpriseLicenseLapsed: false,
    enterpriseLicenseBuildPastUpdatesUntil: true,
    enterpriseLicenseExpiresAt: "2025-01-01T00:00:00.000Z",
  });
  const features = publicFeaturesProbe(config);
  assert.equal(features.enterpriseModulesActive, false);
  assert.equal(features.enterpriseLicenseLapsed, false);
  assert.equal(features.enterpriseLicenseBuildPastUpdatesUntil, true);
  assert.equal(features.enterpriseLicenseExpiresAt, "2025-01-01T00:00:00.000Z");

  for (const feature of ENTERPRISE_MODULE_FEATURES) {
    const write = workspacePlanFeatureWriteDecision(config, { planTier: "ENTERPRISE" }, feature);
    assert.equal(write.allowed, false, feature);
    if (!write.allowed) {
      assert.equal(write.code, "PLAN_FEATURE_REQUIRED", feature);
      assert.equal(write.status, 403, feature);
    }
  }
});

test("GET /public/enterprise-license allowlist includes buildPastUpdatesUntil", () => {
  assert.deepEqual([...PUBLIC_ENTERPRISE_LICENSE_KEYS].sort(), [
    "buildPastUpdatesUntil",
    "enterpriseLicenseLapsed",
    "licenseActive",
    "requestId",
  ]);
  const body = buildPublicEnterpriseLicenseResponse({
    enterpriseLicenseLapsed: false,
    licenseActive: false,
    buildPastUpdatesUntil: true,
    requestId: "req_test",
  });
  assert.deepEqual(Object.keys(body).sort(), [...PUBLIC_ENTERPRISE_LICENSE_KEYS].sort());
  assert.equal(body.buildPastUpdatesUntil, true);
  assert.equal(body.licenseActive, false);
  assert.equal(body.enterpriseLicenseLapsed, false);

  const absent = buildPublicEnterpriseLicenseResponse({
    enterpriseLicenseLapsed: false,
    licenseActive: false,
    requestId: "req_absent",
  });
  assert.equal(absent.buildPastUpdatesUntil, false);
});

test("workspace license release fields pass-through with null/false defaults", () => {
  assert.deepEqual(normalizeEnterpriseLicenseReleaseFields(undefined), {
    buildReleasedAt: null,
    buildPastUpdatesUntil: false,
  });
  assert.deepEqual(normalizeEnterpriseLicenseReleaseFields({}), {
    buildReleasedAt: null,
    buildPastUpdatesUntil: false,
  });
  assert.deepEqual(
    normalizeEnterpriseLicenseReleaseFields({
      buildReleasedAt: " 2026-06-01T00:00:00.000Z ",
      buildPastUpdatesUntil: true,
    }),
    {
      buildReleasedAt: "2026-06-01T00:00:00.000Z",
      buildPastUpdatesUntil: true,
    },
  );
  assert.deepEqual(
    normalizeEnterpriseLicenseReleaseFields({
      buildReleasedAt: "   ",
      buildPastUpdatesUntil: false,
    }),
    {
      buildReleasedAt: null,
      buildPastUpdatesUntil: false,
    },
  );
});
