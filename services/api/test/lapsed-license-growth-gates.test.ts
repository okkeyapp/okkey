/**
 * License / SaaS subscription lapse soft-locks shared-vault item create/update,
 * new shared vaults, and new member seats with PLAN_LICENSE_LAPSED (402).
 * Shared-vault item delete stays allowed after lapse.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { PLAN_LICENSE_LAPSED, PLAN_LICENSE_LAPSED_STATUS } from "@okkey/types";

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
  planTier: "ENTERPRISE",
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

const personalVault = {
  ...sharedVault,
  id: "1000000000000000006",
  name: "Personal",
  isPersonal: true,
};

const lapsedConfig = entitlementConfig({
  deploymentMode: "self_hosted",
  enterpriseModulesEnabled: true,
  enterpriseLicenseVerified: false,
  enterpriseLicenseLapsed: true,
});

const activeConfig = entitlementConfig({
  deploymentMode: "self_hosted",
  enterpriseModulesEnabled: true,
  enterpriseLicenseVerified: true,
  enterpriseLicenseLapsed: false,
});

test("lapsed: shared vault ITEM_CREATE/content UPDATE return PLAN_LICENSE_LAPSED; soft-delete/DELETE/PURGE allowed", () => {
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

test("lapsed: personal vault item writes stay allowed", () => {
  for (const eventType of ["ITEM_CREATE", "ITEM_UPDATE", "ITEM_DELETE"] as const) {
    const decision = evaluateSharedVaultItemWriteGate({
      vault: personalVault,
      workspace,
      config: lapsedConfig,
      eventType,
    });
    assert.equal(decision.ok, true, eventType);
  }
});

test("active license: shared vault UPDATE/DELETE stay allowed; CREATE follows feature", () => {
  assert.equal(
    evaluateSharedVaultItemWriteGate({
      vault: sharedVault,
      workspace,
      config: activeConfig,
      eventType: "ITEM_UPDATE",
    }).ok,
    true,
  );
  assert.equal(
    evaluateSharedVaultItemWriteGate({
      vault: sharedVault,
      workspace,
      config: activeConfig,
      eventType: "ITEM_DELETE",
    }).ok,
    true,
  );
  assert.equal(
    evaluateSharedVaultItemWriteGate({
      vault: sharedVault,
      workspace,
      config: activeConfig,
      eventType: "ITEM_CREATE",
    }).ok,
    true,
  );
});

test("lapsed: createSharedVault returns PLAN_LICENSE_LAPSED", async () => {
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

test("active license: createSharedVault is not blocked by PLAN_LICENSE_LAPSED", async () => {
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
    config: activeConfig,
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
      assert.notEqual(error.code, PLAN_LICENSE_LAPSED);
      return true;
    },
  );
});

test("lapsed: createInvitations returns PLAN_LICENSE_LAPSED", async () => {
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
      return true;
    },
  );
});

test("active license: createInvitations is not blocked by PLAN_LICENSE_LAPSED", async () => {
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
    config: activeConfig,
  });

  await assert.rejects(
    () =>
      service.createInvitations(workspace.id, workspace.ownerId, [
        { email: "a@example.com", roleId: "1000000000000000001" },
      ]),
    (error: unknown) => {
      assert.ok(error instanceof WorkspaceMembersServiceError);
      assert.notEqual(error.code, PLAN_LICENSE_LAPSED);
      return true;
    },
  );
});
