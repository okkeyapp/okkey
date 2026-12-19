/**
 * Soft-lock decisions when a self-hosted license or SaaS subscription lapses.
 *
 * The plugin sets `enterpriseLicenseLapsed` via `setEnterpriseLicenseLapsed`.
 * On self-hosted, `plan_tier` decides nothing — only the license state does.
 * On SaaS, catalog `plan_tier` stays for quotas; paid features and growth soft-lock.
 *
 * Soft-lock covers paid features AND growth features (shared vaults / seats).
 * Shared-vault ITEM_CREATE/any UPDATE return PLAN_LICENSE_LAPSED when lapsed;
 * ITEM_DELETE (Recently deleted) and PURGE stay allowed.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  ENTERPRISE_MODULE_FEATURES,
  LICENSE_GROWTH_FEATURES,
  PLAN_LICENSE_LAPSED,
  SAAS_PAID_FEATURES,
  getPlanQuotaLimits,
  hasPlanFeature,
  isPlanLicenseLapsed,
  isSelfHostedEnterpriseLicenseLapsed,
  planFeatureAccess,
  planFeatureReadable,
  planFeatureWriteDecision,
  resolveEntitlementPlanTier,
  type PlanFeature,
} from "../../../packages/types/src/plan-features.ts";
import { evaluateSharedVaultItemWriteGate } from "../src/sync/shared-vault-item-write-gate.ts";
import {
  workspaceGetPlanQuotaLimits,
  workspacePlanEntitlementOptions,
  workspacePlanFeatureWriteDecision,
} from "../src/plan-entitlements.ts";

const STORED_TIERS = ["FREE", "PREMIUM", "TEAM", "ENTERPRISE", "FAMILY", null] as const;

const lapsedSelfHost = {
  deploymentMode: "self_hosted" as const,
  enterpriseModulesActive: true,
  enterpriseLicenseLapsed: true,
};

const coreReadableFeatures = [
  "capsules",
  "filesInItems",
  "filesInCapsules",
] as const satisfies readonly PlanFeature[];

test("lapsed self-host soft-locks growth features and enterprise modules", () => {
  for (const planTier of STORED_TIERS) {
    assert.equal(isSelfHostedEnterpriseLicenseLapsed(lapsedSelfHost), true, String(planTier));
    assert.equal(resolveEntitlementPlanTier(planTier, lapsedSelfHost), "FREE", String(planTier));

    for (const feature of LICENSE_GROWTH_FEATURES) {
      assert.equal(planFeatureAccess(planTier, feature, lapsedSelfHost), "lapsed", feature);
      assert.equal(planFeatureReadable(planTier, feature, lapsedSelfHost), true, feature);
      assert.equal(hasPlanFeature(planTier, feature, lapsedSelfHost), false, feature);
      const write = planFeatureWriteDecision(planTier, feature, lapsedSelfHost);
      assert.equal(write.allowed, false, feature);
      if (!write.allowed) {
        assert.equal(write.code, PLAN_LICENSE_LAPSED, feature);
        assert.equal(write.status, 402, feature);
      }
    }

    for (const feature of coreReadableFeatures) {
      assert.equal(planFeatureAccess(planTier, feature, lapsedSelfHost), "granted", feature);
      assert.equal(hasPlanFeature(planTier, feature, lapsedSelfHost), true, feature);
      const write = planFeatureWriteDecision(planTier, feature, lapsedSelfHost);
      assert.equal(write.allowed, true, feature);
    }

    for (const feature of ENTERPRISE_MODULE_FEATURES) {
      assert.equal(planFeatureAccess(planTier, feature, lapsedSelfHost), "lapsed", feature);
      assert.equal(planFeatureReadable(planTier, feature, lapsedSelfHost), true, feature);
      assert.equal(hasPlanFeature(planTier, feature, lapsedSelfHost), false, feature);
      const write = planFeatureWriteDecision(planTier, feature, lapsedSelfHost);
      assert.equal(write.allowed, false, feature);
      if (!write.allowed) {
        assert.equal(write.code, PLAN_LICENSE_LAPSED, feature);
        assert.equal(write.status, 402, feature);
      }
    }

    const storage = planFeatureWriteDecision(planTier, "storageQuotas", lapsedSelfHost);
    assert.equal(storage.allowed, false, String(planTier));
    if (!storage.allowed) {
      assert.equal(storage.code, "PLAN_FEATURE_REQUIRED");
      assert.equal(storage.status, 403);
    }
  }
});

test("lapsed self-host growth writes return 402 even under FREE quotas", () => {
  for (const planTier of STORED_TIERS) {
    const limits = getPlanQuotaLimits(planTier, lapsedSelfHost);
    assert.equal(limits.maxAdditionalMembers, 10, String(planTier));
    assert.equal(limits.maxSharedVaults, 1, String(planTier));

    const members = planFeatureWriteDecision(planTier, "additionalWorkspaceMembers", lapsedSelfHost);
    const vaults = planFeatureWriteDecision(planTier, "sharedVaults", lapsedSelfHost);
    assert.equal(members.allowed, false);
    assert.equal(vaults.allowed, false);
    if (!members.allowed) {
      assert.equal(members.code, PLAN_LICENSE_LAPSED);
    }
    if (!vaults.allowed) {
      assert.equal(vaults.code, PLAN_LICENSE_LAPSED);
    }
  }
});

test("shared-vault ITEM create/update return PLAN_LICENSE_LAPSED when license lapsed; ITEM_DELETE stays allowed", () => {
  const workspace = {
    id: "w1",
    name: "Workspace",
    ownerId: "u1",
    planTier: "ENTERPRISE",
    planCustomOverride: false,
    planFeatureOverrides: {},
    createdAt: "",
    updatedAt: "",
  };
  const sharedVault = {
    id: "v-shared",
    workspaceId: "w1",
    name: "Shared",
    description: "",
    icon: "",
    isPersonal: false,
    ownerId: "u1",
    cryptoVersion: 2,
    createdAt: "",
    updatedAt: "",
  };

  const lapsedRuntime = {
    deploymentMode: "self_hosted" as const,
    enterpriseModulesEnabled: true,
    enterpriseLicenseVerified: false,
    enterpriseLicenseLapsed: true,
  };

  for (const eventType of ["ITEM_CREATE", "ITEM_UPDATE"] as const) {
    const denied = evaluateSharedVaultItemWriteGate({
      vault: sharedVault,
      workspace,
      config: lapsedRuntime,
      eventType,
    });
    assert.equal(denied.ok, false, eventType);
    if (!denied.ok) {
      assert.equal(denied.code, PLAN_LICENSE_LAPSED, eventType);
      assert.equal(denied.statusCode, 402, eventType);
    }
  }
  assert.equal(
    evaluateSharedVaultItemWriteGate({
      vault: sharedVault,
      workspace,
      config: lapsedRuntime,
      eventType: "ITEM_UPDATE",
      itemSoftDeleted: true,
      alreadySoftDeleted: false,
    }).ok,
    false,
  );
  assert.equal(
    evaluateSharedVaultItemWriteGate({
      vault: sharedVault,
      workspace,
      config: lapsedRuntime,
      eventType: "ITEM_DELETE",
    }).ok,
    true,
  );

  const featureOff = evaluateSharedVaultItemWriteGate({
    vault: sharedVault,
    workspace: {
      ...workspace,
      planCustomOverride: true,
      planFeatureOverrides: { sharedVaults: false },
    },
    config: {
      deploymentMode: "self_hosted",
      enterpriseModulesEnabled: true,
      enterpriseLicenseVerified: true,
    },
    eventType: "ITEM_CREATE",
  });
  assert.equal(featureOff.ok, false);
  if (!featureOff.ok) {
    assert.equal(featureOff.code, "PLAN_FEATURE_REQUIRED");
    assert.equal(featureOff.statusCode, 403);
  }
});

test("SaaS subscription lapse soft-locks paid features and growth; keeps plan_tier quotas", () => {
  const flagged = {
    deploymentMode: "saas" as const,
    enterpriseModulesActive: true,
    enterpriseLicenseLapsed: true,
  };
  assert.equal(isSelfHostedEnterpriseLicenseLapsed(flagged), false);
  assert.equal(isPlanLicenseLapsed(flagged), true);
  assert.equal(resolveEntitlementPlanTier("ENTERPRISE", flagged), "ENTERPRISE");
  assert.equal(resolveEntitlementPlanTier("TEAM", flagged), "TEAM");
  assert.equal(resolveEntitlementPlanTier("PREMIUM", flagged), "PREMIUM");
  assert.equal(resolveEntitlementPlanTier("FREE", flagged), "FREE");

  for (const feature of SAAS_PAID_FEATURES) {
    assert.equal(planFeatureAccess("ENTERPRISE", feature, flagged), "lapsed", feature);
    assert.equal(planFeatureReadable("ENTERPRISE", feature, flagged), true, feature);
    const write = planFeatureWriteDecision("ENTERPRISE", feature, flagged);
    assert.equal(write.allowed, false, feature);
    if (!write.allowed) {
      assert.equal(write.code, PLAN_LICENSE_LAPSED, feature);
      assert.equal(write.status, 402, feature);
    }
  }

  for (const feature of LICENSE_GROWTH_FEATURES) {
    assert.equal(planFeatureAccess("ENTERPRISE", feature, flagged), "lapsed", feature);
    const write = planFeatureWriteDecision("ENTERPRISE", feature, flagged);
    assert.equal(write.allowed, false, feature);
    if (!write.allowed) {
      assert.equal(write.code, PLAN_LICENSE_LAPSED, feature);
    }
  }

  assert.equal(planFeatureWriteDecision("ENTERPRISE", "capsules", flagged).allowed, true);
  assert.equal(hasPlanFeature("PREMIUM", "filesInItems", flagged), false);
  assert.equal(getPlanQuotaLimits("ENTERPRISE", flagged).maxAdditionalMembers, null);
  assert.equal(getPlanQuotaLimits("ENTERPRISE", flagged).maxSharedVaults, null);

  // Soft-lock still applies when billing left plan_tier at FREE after non-renewal.
  assert.equal(planFeatureAccess("FREE", "filesInItems", flagged), "lapsed");
  assert.equal(planFeatureAccess("FREE", "monitoring", flagged), "granted");
  assert.equal(planFeatureAccess("FREE", "sharedVaults", flagged), "lapsed");
  assert.equal(planFeatureAccess("FREE", "additionalWorkspaceMembers", flagged), "lapsed");
  const freeRoles = planFeatureWriteDecision("FREE", "customWorkspaceRoles", flagged);
  assert.equal(freeRoles.allowed, false);
  if (!freeRoles.allowed) {
    assert.equal(freeRoles.code, PLAN_LICENSE_LAPSED);
    assert.equal(freeRoles.status, 402);
  }
  assert.equal(planFeatureWriteDecision("FREE", "capsules", flagged).allowed, true);
  assert.equal(hasPlanFeature("FREE", "filesInItems", flagged), false);
  assert.equal(getPlanQuotaLimits("FREE", flagged).maxAdditionalMembers, 3);
  assert.equal(getPlanQuotaLimits("FREE", flagged).maxSharedVaults, 1);
  assert.equal(getPlanQuotaLimits("FREE", flagged).storageQuota.baseMb, 100);
});

test("API runtime helpers require license verification for module entitlements", () => {
  const unverified = {
    deploymentMode: "self_hosted" as const,
    enterpriseModulesEnabled: true,
  };
  const unverifiedOptions = workspacePlanEntitlementOptions(unverified, { planTier: "FREE" });
  assert.equal(unverifiedOptions.enterpriseModulesActive, false);
  assert.equal(unverifiedOptions.enterpriseLicenseLapsed, undefined);

  const config = {
    deploymentMode: "self_hosted" as const,
    enterpriseModulesEnabled: true,
    enterpriseLicenseVerified: true,
  };
  const options = workspacePlanEntitlementOptions(config, { planTier: "FREE" });
  assert.equal(options.enterpriseModulesActive, true);
  assert.equal(options.enterpriseLicenseLapsed, undefined);

  const roles = workspacePlanFeatureWriteDecision(config, { planTier: "FREE" }, "customWorkspaceRoles");
  assert.equal(roles.allowed, true);
  const invites = workspacePlanFeatureWriteDecision(
    config,
    { planTier: "ENTERPRISE" },
    "additionalWorkspaceMembers",
  );
  assert.equal(invites.allowed, true);
  const vaults = workspacePlanFeatureWriteDecision(config, { planTier: "ENTERPRISE" }, "sharedVaults");
  assert.equal(vaults.allowed, true);

  const runtimeQuotas = workspaceGetPlanQuotaLimits(config, { planTier: "ENTERPRISE" });
  assert.equal(runtimeQuotas.maxAdditionalMembers, null);
  assert.equal(runtimeQuotas.maxSharedVaults, null);

  const injected = getPlanQuotaLimits("ENTERPRISE", lapsedSelfHost);
  assert.equal(injected.maxAdditionalMembers, 10);
  assert.equal(injected.maxSharedVaults, 1);
});

test("lapsed soft-lock works when verification is cleared (expired license path)", () => {
  const expired = {
    deploymentMode: "self_hosted" as const,
    enterpriseModulesEnabled: true,
    enterpriseLicenseVerified: false,
    enterpriseLicenseLapsed: true,
  };
  const options = workspacePlanEntitlementOptions(expired, { planTier: "ENTERPRISE" });
  assert.equal(options.enterpriseModulesActive, false);
  assert.equal(options.enterpriseLicenseLapsed, true);
  assert.equal(isSelfHostedEnterpriseLicenseLapsed(options), true);

  for (const feature of [...ENTERPRISE_MODULE_FEATURES, ...LICENSE_GROWTH_FEATURES]) {
    assert.equal(planFeatureAccess("ENTERPRISE", feature, options), "lapsed", feature);
    assert.equal(planFeatureReadable("ENTERPRISE", feature, options), true, feature);
    const write = workspacePlanFeatureWriteDecision(expired, { planTier: "ENTERPRISE" }, feature);
    assert.equal(write.allowed, false, feature);
    if (!write.allowed) {
      assert.equal(write.code, PLAN_LICENSE_LAPSED, feature);
      assert.equal(write.status, 402, feature);
    }
  }

  const neverVerified = {
    deploymentMode: "self_hosted" as const,
    enterpriseModulesEnabled: true,
    enterpriseLicenseVerified: false,
    enterpriseLicenseLapsed: false,
  };
  const off = workspacePlanFeatureWriteDecision(
    neverVerified,
    { planTier: "ENTERPRISE" },
    "customWorkspaceRoles",
  );
  assert.equal(off.allowed, false);
  if (!off.allowed) {
    assert.equal(off.code, "PLAN_FEATURE_REQUIRED");
    assert.equal(off.status, 403);
  }
});
