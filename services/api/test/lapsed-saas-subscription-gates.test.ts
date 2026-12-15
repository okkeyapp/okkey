/**
 * SaaS subscription lapse: paid features and growth soft-lock with PLAN_LICENSE_LAPSED (402).
 * Existing objects stay readable and deletable. Catalog plan_tier quotas stay in place
 * (no Free-quota 403 for excess seats/vaults — growth returns 402 instead).
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  LICENSE_GROWTH_FEATURES,
  PLAN_LICENSE_LAPSED,
  PLAN_LICENSE_LAPSED_STATUS,
  SAAS_PAID_FEATURES,
  getPlanQuotaLimits,
  planFeatureAccess,
  planFeatureReadable,
  planFeatureWriteDecision,
} from "@okkey/types";

import { evaluateSharedVaultItemWriteGate } from "../src/sync/shared-vault-item-write-gate.ts";
import {
  WorkspaceMembersService,
  WorkspaceMembersServiceError,
} from "../src/workspace-members/service.ts";
import {
  WorkspaceSharedVaultsService,
  WorkspaceSharedVaultsServiceError,
} from "../src/workspace-shared-vaults/service.ts";
import { entitlementConfig } from "./entitlement-config.ts";

const workspace = {
  id: "1000000000000000100",
  name: "WS",
  ownerId: "1000000000000000001",
  planTier: "TEAM",
  planCustomOverride: false,
  planFeatureOverrides: {},
  createdAt: "",
  updatedAt: "",
};

const sharedVault = {
  id: "1000000000000000005",
  workspaceId: workspace.id,
  name: "Shared",
  description: "",
  icon: "",
  isPersonal: false,
  ownerId: workspace.ownerId,
  cryptoVersion: 2,
  createdAt: "",
  updatedAt: "",
};

const lapsedSaas = {
  deploymentMode: "saas" as const,
  enterpriseModulesActive: true,
  enterpriseLicenseLapsed: true,
};

const lapsedConfig = entitlementConfig({
  deploymentMode: "saas",
  hostedDeploymentConfirmed: true,
  enterpriseModulesEnabled: true,
  enterpriseLicenseVerified: true,
  enterpriseLicenseLapsed: true,
});

test("SaaS lapsed: each paid feature group is readable and write-denied with PLAN_LICENSE_LAPSED", () => {
  for (const feature of SAAS_PAID_FEATURES) {
    assert.equal(planFeatureAccess("TEAM", feature, lapsedSaas), "lapsed", feature);
    assert.equal(planFeatureReadable("TEAM", feature, lapsedSaas), true, feature);
    const write = planFeatureWriteDecision("TEAM", feature, lapsedSaas);
    assert.equal(write.allowed, false, feature);
    if (!write.allowed) {
      assert.equal(write.code, PLAN_LICENSE_LAPSED, feature);
      assert.equal(write.status, PLAN_LICENSE_LAPSED_STATUS, feature);
    }
  }
  assert.equal(planFeatureWriteDecision("TEAM", "capsules", lapsedSaas).allowed, true);
});

test("SaaS lapsed: growth features soft-lock; TEAM quotas stay (no Free-quota fallback)", () => {
  for (const feature of LICENSE_GROWTH_FEATURES) {
    assert.equal(planFeatureAccess("TEAM", feature, lapsedSaas), "lapsed", feature);
    const write = planFeatureWriteDecision("TEAM", feature, lapsedSaas);
    assert.equal(write.allowed, false, feature);
    if (!write.allowed) {
      assert.equal(write.code, PLAN_LICENSE_LAPSED, feature);
    }
  }
  const limits = getPlanQuotaLimits("TEAM", lapsedSaas);
  assert.equal(limits.maxAdditionalMembers, 25);
  assert.equal(limits.maxSharedVaults, 5);
});

test("SaaS lapsed: shared vault ITEM_CREATE/content UPDATE → 402; soft-delete/DELETE/PURGE allowed", () => {
  for (const eventType of ["ITEM_CREATE", "ITEM_UPDATE"] as const) {
    const decision = evaluateSharedVaultItemWriteGate({
      vault: sharedVault,
      workspace,
      config: lapsedConfig,
      eventType,
    });
    assert.equal(decision.ok, false, eventType);
    if (!decision.ok) {
      assert.equal(decision.code, PLAN_LICENSE_LAPSED, eventType);
      assert.equal(decision.statusCode, PLAN_LICENSE_LAPSED_STATUS, eventType);
    }
  }
  assert.equal(
    evaluateSharedVaultItemWriteGate({
      vault: sharedVault,
      workspace,
      config: lapsedConfig,
      eventType: "ITEM_UPDATE",
      itemSoftDeleted: true,
      alreadySoftDeleted: false,
    }).ok,
    true,
  );
  assert.equal(
    evaluateSharedVaultItemWriteGate({
      vault: sharedVault,
      workspace,
      config: lapsedConfig,
      eventType: "ITEM_DELETE",
    }).ok,
    true,
  );
  assert.equal(
    evaluateSharedVaultItemWriteGate({
      vault: sharedVault,
      workspace,
      config: lapsedConfig,
      eventType: "ITEM_PURGE",
    }).ok,
    true,
  );
});

test("SaaS lapsed: createSharedVault returns PLAN_LICENSE_LAPSED", async () => {
  const service = new WorkspaceSharedVaultsService({
    vaults: {
      findById: async () => null,
      listAccessibleByWorkspace: async () => [],
      listByWorkspace: async () => [],
      canReadVault: async () => false,
      canManageVaultSettings: async () => false,
      create: async () => {
        throw new Error("not used");
      },
      updateMetadata: async () => null,
      deleteById: async () => false,
    },
    workspaces: {
      findById: async () => workspace,
      hasAccess: async () => true,
      listAccessibleByUser: async () => [],
    },
    db: {
      query: async () => [],
      transaction: async <T>(fn: (tx: { query: () => Promise<unknown[]> }) => Promise<T>) =>
        fn({ query: async () => [] }),
    },
    config: lapsedConfig,
  });

  await assert.rejects(
    () =>
      service.createSharedVault(workspace.id, workspace.ownerId, {
        name: "Shared",
        encryptedPayload: { v: 1, alg: "none", ciphertext: "" },
        members: [
          {
            userId: workspace.ownerId,
            profileId: "1000000000000000001",
            encryptedVaultKey: { v: 1, alg: "none", ciphertext: "" },
          },
        ],
      }),
    (error: unknown) => {
      assert.ok(error instanceof WorkspaceSharedVaultsServiceError);
      assert.equal(error.code, PLAN_LICENSE_LAPSED);
      assert.equal(error.statusCode, PLAN_LICENSE_LAPSED_STATUS);
      return true;
    },
  );
});

test("SaaS lapsed: createInvitations returns PLAN_LICENSE_LAPSED (not PLAN_QUOTA_EXCEEDED)", async () => {
  const service = new WorkspaceMembersService({
    db: { query: async () => [] } as never,
    workspaces: {
      findById: async () => workspace,
      hasAccess: async () => true,
    },
    vaultService: {
      getVaultAccess: async () => ({ members: [], invitations: [] }),
      updateVaultAccess: async () => {},
    },
    publicAppBaseUrl: "http://localhost:5173",
    config: lapsedConfig,
  });

  await assert.rejects(
    () =>
      service.createInvitations(workspace.id, workspace.ownerId, [
        { email: "a@example.com", roleId: "1000000000000000001" },
      ]),
    (error: unknown) => {
      assert.ok(error instanceof WorkspaceMembersServiceError);
      assert.equal(error.code, PLAN_LICENSE_LAPSED);
      assert.equal(error.statusCode, PLAN_LICENSE_LAPSED_STATUS);
      assert.notEqual(error.code, "PLAN_QUOTA_EXCEEDED");
      return true;
    },
  );
});
