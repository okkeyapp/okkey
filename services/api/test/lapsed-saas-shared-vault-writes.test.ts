/**
 * Read-only mode for shared vaults after a SaaS subscription lapse.
 * Metadata updates, access grants, permission changes, and direct shares return
 * 402 PLAN_LICENSE_LAPSED. Reads, deletes, and access revocation stay allowed.
 * Personal vaults, active SaaS plans, and licensed self-hosted instances are unchanged.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { PLAN_LICENSE_LAPSED, PLAN_LICENSE_LAPSED_STATUS } from "@okkey/types";

import type { PlanEntitlementRuntimeConfig } from "../src/plan-entitlements.ts";
import type { QueryExecutor } from "../src/storage/postgres.ts";
import { VaultService, VaultServiceError } from "../src/vault/service.ts";
import { VaultSharingService, VaultSharingServiceError } from "../src/vault-sharing/service.ts";
import {
  WorkspaceMembersService,
  WorkspaceMembersServiceError,
} from "../src/workspace-members/service.ts";
import {
  WorkspaceSharedVaultsService,
  WorkspaceSharedVaultsServiceError,
  type VaultAccessUpdateInput,
} from "../src/workspace-shared-vaults/service.ts";
import { entitlementConfig } from "./entitlement-config.ts";

const actorId = "1000000000000000001";
const granteeId = "1000000000000000002";
const profileId = "1000000000000000003";
const workspaceId = "1000000000000000004";
const sharedVaultId = "1000000000000000005";
const personalVaultId = "1000000000000000006";
const invitationId = "1000000000000000007";

const VALID_PK = Buffer.alloc(32, 1).toString("base64");
const VALID_PQ = Buffer.alloc(1184, 2).toString("base64");

const lapsedSaas = entitlementConfig({
  deploymentMode: "saas",
  hostedDeploymentConfirmed: true,
  enterpriseModulesEnabled: true,
  enterpriseLicenseVerified: true,
  enterpriseLicenseLapsed: true,
});

const activeSaas = entitlementConfig({ deploymentMode: "saas" });

const licensedSelfHosted = entitlementConfig({
  deploymentMode: "self_hosted",
  enterpriseModulesEnabled: true,
  enterpriseLicenseVerified: true,
});

const notLapsedConfigs: Array<[string, PlanEntitlementRuntimeConfig]> = [
  ["active SaaS", activeSaas],
  ["licensed self-hosted", licensedSelfHosted],
];

function workspaceRow() {
  return {
    id: workspaceId,
    name: "WS",
    ownerId: actorId,
    planTier: "TEAM",
    planCustomOverride: false,
    planFeatureOverrides: {},
    createdAt: "",
    updatedAt: "",
  };
}

function vaultRow(isPersonal: boolean) {
  return {
    id: isPersonal ? personalVaultId : sharedVaultId,
    workspaceId,
    name: isPersonal ? "Personal" : "Shared",
    description: "",
    icon: "",
    isPersonal,
    ownerId: actorId,
    cryptoVersion: 2,
    createdAt: "",
    updatedAt: "",
  };
}

function vaultKeyWrap(recipientUserId: string) {
  return {
    crypto_version: 2,
    algorithm: "opaque",
    payload: Buffer.from(`wrap-${recipientUserId}`).toString("base64"),
    meta: {
      entity: "vault_key_wrap",
      key_wrap_scheme: "hybrid_ecc_pq_v1",
      recipient_user_id: recipientUserId,
    },
  };
}

function eventPayload() {
  return {
    crypto_version: 2,
    algorithm: "opaque",
    payload: Buffer.from("event").toString("base64"),
    meta: { entity: "vault_event_payload" },
  };
}

function isLicenseLapsed(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    "statusCode" in error &&
    error.code === PLAN_LICENSE_LAPSED &&
    error.statusCode === PLAN_LICENSE_LAPSED_STATUS
  );
}

// ---------------------------------------------------------------------------
// PATCH /vaults/:vaultId (VaultService)
// ---------------------------------------------------------------------------

function vaultService(config: PlanEntitlementRuntimeConfig) {
  let metadataUpdates = 0;
  let deletes = 0;
  const service = new VaultService({
    vaults: {
      findById: async (id: string) => vaultRow(id === personalVaultId),
      listAccessibleByWorkspace: async () => [vaultRow(false)],
      listByWorkspace: async () => [vaultRow(false), vaultRow(true)],
      canReadVault: async () => true,
      canManageVaultSettings: async () => true,
      updateMetadata: async (id: string, input: { name?: string }) => {
        metadataUpdates += 1;
        return { ...vaultRow(id === personalVaultId), name: input.name ?? "" };
      },
      deleteById: async () => {
        deletes += 1;
        return true;
      },
    },
    workspaces: {
      findById: async () => workspaceRow() as never,
      hasAccess: async () => true,
      listAccessibleByUser: async () => [],
    },
    config,
  });
  return {
    service,
    metadataUpdates: () => metadataUpdates,
    deletes: () => deletes,
  };
}

test("VaultService.updateVault rejects shared vault metadata with PLAN_LICENSE_LAPSED on lapsed SaaS", async () => {
  const harness = vaultService(lapsedSaas);
  await assert.rejects(
    () => harness.service.updateVault(sharedVaultId, actorId, { name: "Renamed" }),
    (error: unknown) => {
      assert.ok(error instanceof VaultServiceError);
      return isLicenseLapsed(error);
    },
  );
  assert.equal(harness.metadataUpdates(), 0);
});

test("VaultService.updateVault keeps personal vault metadata editable on lapsed SaaS", async () => {
  const harness = vaultService(lapsedSaas);
  const updated = await harness.service.updateVault(personalVaultId, actorId, { name: "Renamed" });
  assert.equal(updated.name, "Renamed");
  assert.equal(harness.metadataUpdates(), 1);
});

test("VaultService keeps shared vault read and delete on lapsed SaaS", async () => {
  const harness = vaultService(lapsedSaas);
  const vault = await harness.service.getVault(sharedVaultId, actorId);
  assert.equal(vault.id, sharedVaultId);
  const listed = await harness.service.listWorkspaceVaults(workspaceId, actorId);
  assert.ok(listed.some((entry) => entry.id === sharedVaultId));
  await harness.service.deleteVault(sharedVaultId, actorId);
  assert.equal(harness.deletes(), 1);
});

for (const [label, config] of notLapsedConfigs) {
  test(`VaultService.updateVault still updates shared vault metadata on ${label}`, async () => {
    const harness = vaultService(config);
    const updated = await harness.service.updateVault(sharedVaultId, actorId, { name: "Renamed" });
    assert.equal(updated.name, "Renamed");
    assert.equal(harness.metadataUpdates(), 1);
  });
}

// ---------------------------------------------------------------------------
// WorkspaceSharedVaultsService: PATCH /vaults/:vaultId and PUT /vaults/:vaultId/access
// ---------------------------------------------------------------------------

type SharedVaultsHarness = {
  service: WorkspaceSharedVaultsService;
  writes: string[];
  revokes: string[];
  metadataUpdates: () => number;
  deletes: () => number;
};

function sharedVaultsService(
  config: PlanEntitlementRuntimeConfig,
  builtinKey: string | null = "extended",
): SharedVaultsHarness {
  const writes: string[] = [];
  const revokes: string[] = [];
  let metadataUpdates = 0;
  let deletes = 0;
  const query = async (sql: string): Promise<unknown[]> => {
    if (/^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql)) {
      writes.push(sql.trim().split(/\s+/).slice(0, 3).join(" "));
      return [];
    }
    if (sql.includes("SELECT owner_id FROM workspaces")) {
      return [{ owner_id: actorId }];
    }
    if (sql.includes("SELECT EXISTS")) {
      return [{ ok: true }];
    }
    if (sql.includes("public_pq_key")) {
      return [{ public_key: VALID_PK, public_pq_key: VALID_PQ }];
    }
    if (sql.includes("FROM profiles")) {
      return [{ id: profileId, builtin_key: builtinKey }];
    }
    if (sql.includes("FROM workspace_invitations")) {
      return [{ id: invitationId, status: "pending" }];
    }
    return [];
  };
  const db = {
    query,
    transaction: async <T>(fn: (tx: { query: typeof query }) => Promise<T>) => fn({ query }),
  };
  const service = new WorkspaceSharedVaultsService({
    vaults: {
      findById: async (id: string) => vaultRow(id === personalVaultId),
      listAccessibleByWorkspace: async () => [vaultRow(false)],
      listByWorkspace: async () => [vaultRow(false), vaultRow(true)],
      canReadVault: async () => true,
      canManageVaultSettings: async () => true,
      create: async () => {
        throw new Error("not used");
      },
      updateMetadata: async (id: string, input: { name?: string }) => {
        metadataUpdates += 1;
        return { ...vaultRow(id === personalVaultId), name: input.name ?? "" };
      },
      deleteById: async () => {
        deletes += 1;
        return true;
      },
    },
    workspaces: {
      findById: async () => workspaceRow() as never,
      hasAccess: async () => true,
      listAccessibleByUser: async () => [],
    },
    db: db as never,
    vaultSharing: {
      shareVault: async () => {
        throw new Error("not used");
      },
      revokeVaultAccess: async (_vaultId: string, _actorId: string, input: { recipientUserId: string }) => {
        revokes.push(input.recipientUserId);
      },
    },
    config,
  });
  return {
    service,
    writes,
    revokes,
    metadataUpdates: () => metadataUpdates,
    deletes: () => deletes,
  };
}

function accessUpdate(overrides: Partial<VaultAccessUpdateInput>): VaultAccessUpdateInput {
  return {
    grants: [],
    profileUpdates: [],
    revokes: [],
    baseVersion: 1,
    ...overrides,
  };
}

const grantRequest = accessUpdate({
  grants: [{ userId: granteeId, profileId, encryptedVaultKey: vaultKeyWrap(granteeId) }],
});
const profileUpdateRequest = accessUpdate({
  profileUpdates: [{ userId: granteeId, profileId }],
});
const invitationGrantRequest = accessUpdate({
  invitationUpdates: [{ invitationId, profileId }],
});
const memberRevokeRequest = accessUpdate({
  revokes: [{ userId: granteeId }],
  rotatedVaultKeys: [{ userId: actorId, encryptedVaultKey: vaultKeyWrap(actorId) }],
  encryptedPayload: eventPayload(),
});
const invitationRevokeRequest = accessUpdate({
  invitationUpdates: [{ invitationId, profileId: null }],
});

test("WorkspaceSharedVaultsService.updateVault rejects shared vault metadata on lapsed SaaS", async () => {
  const harness = sharedVaultsService(lapsedSaas);
  await assert.rejects(
    () => harness.service.updateVault(sharedVaultId, actorId, { name: "Renamed" }),
    (error: unknown) => {
      assert.ok(error instanceof WorkspaceSharedVaultsServiceError);
      return isLicenseLapsed(error);
    },
  );
  assert.equal(harness.metadataUpdates(), 0);
});

test("WorkspaceSharedVaultsService.updateVault keeps personal vault metadata editable on lapsed SaaS", async () => {
  const harness = sharedVaultsService(lapsedSaas);
  const updated = await harness.service.updateVault(personalVaultId, actorId, { name: "Renamed" });
  assert.equal(updated.name, "Renamed");
  assert.equal(harness.metadataUpdates(), 1);
});

test("WorkspaceSharedVaultsService keeps shared vault read and delete on lapsed SaaS", async () => {
  const harness = sharedVaultsService(lapsedSaas);
  const vault = await harness.service.getVault(sharedVaultId, actorId);
  assert.equal(vault.id, sharedVaultId);
  const access = await harness.service.getVaultAccess(sharedVaultId, actorId);
  assert.ok(Array.isArray(access.members));
  assert.ok(Array.isArray(access.invitations));
  await harness.service.deleteVault(sharedVaultId, actorId);
  assert.equal(harness.deletes(), 1);
});

for (const [label, config] of notLapsedConfigs) {
  test(`WorkspaceSharedVaultsService.updateVault still updates shared vault metadata on ${label}`, async () => {
    const harness = sharedVaultsService(config);
    const updated = await harness.service.updateVault(sharedVaultId, actorId, { name: "Renamed" });
    assert.equal(updated.name, "Renamed");
    assert.equal(harness.metadataUpdates(), 1);
  });
}

for (const builtinKey of ["extended", "simple"] as const) {
  test(`updateVaultAccess rejects a new grant with the built-in ${builtinKey} profile on lapsed SaaS`, async () => {
    const harness = sharedVaultsService(lapsedSaas, builtinKey);
    await assert.rejects(
      () => harness.service.updateVaultAccess(sharedVaultId, actorId, grantRequest),
      (error: unknown) => {
        assert.ok(error instanceof WorkspaceSharedVaultsServiceError);
        return isLicenseLapsed(error);
      },
    );
    assert.deepEqual(harness.writes, []);
  });

  test(`updateVaultAccess rejects a profile update to the built-in ${builtinKey} profile on lapsed SaaS`, async () => {
    const harness = sharedVaultsService(lapsedSaas, builtinKey);
    await assert.rejects(
      () => harness.service.updateVaultAccess(sharedVaultId, actorId, profileUpdateRequest),
      isLicenseLapsed,
    );
    assert.deepEqual(harness.writes, []);
  });
}

test("updateVaultAccess rejects granting invitation access on lapsed SaaS", async () => {
  const harness = sharedVaultsService(lapsedSaas);
  await assert.rejects(
    () => harness.service.updateVaultAccess(sharedVaultId, actorId, invitationGrantRequest),
    isLicenseLapsed,
  );
  assert.deepEqual(harness.writes, []);
});

test("updateVaultAccess rejects a revoke bundled with a grant on lapsed SaaS", async () => {
  const harness = sharedVaultsService(lapsedSaas);
  await assert.rejects(
    () =>
      harness.service.updateVaultAccess(sharedVaultId, actorId, {
        ...memberRevokeRequest,
        grants: grantRequest.grants,
      }),
    isLicenseLapsed,
  );
  assert.deepEqual(harness.revokes, []);
  assert.deepEqual(harness.writes, []);
});

test("updateVaultAccess still revokes member access with rotated keys on lapsed SaaS", async () => {
  const harness = sharedVaultsService(lapsedSaas);
  await harness.service.updateVaultAccess(sharedVaultId, actorId, memberRevokeRequest);
  assert.deepEqual(harness.revokes, [granteeId]);
  assert.ok(harness.writes.some((entry) => entry.startsWith("DELETE FROM vault_profiles")));
});

test("updateVaultAccess still removes invitation access on lapsed SaaS", async () => {
  const harness = sharedVaultsService(lapsedSaas);
  await harness.service.updateVaultAccess(sharedVaultId, actorId, invitationRevokeRequest);
  assert.ok(
    harness.writes.some((entry) => entry.startsWith("DELETE FROM workspace_invitation_vault_access")),
  );
});

for (const [label, config] of notLapsedConfigs) {
  test(`updateVaultAccess still grants and changes access on ${label}`, async () => {
    const grant = sharedVaultsService(config);
    await grant.service.updateVaultAccess(sharedVaultId, actorId, grantRequest);
    assert.ok(grant.writes.some((entry) => entry.startsWith("INSERT INTO vault_members")));
    assert.ok(grant.writes.some((entry) => entry.startsWith("INSERT INTO vault_keys")));

    const profile = sharedVaultsService(config, "simple");
    await profile.service.updateVaultAccess(sharedVaultId, actorId, profileUpdateRequest);
    assert.ok(profile.writes.some((entry) => entry.startsWith("INSERT INTO vault_profiles")));

    const invitation = sharedVaultsService(config);
    await invitation.service.updateVaultAccess(sharedVaultId, actorId, invitationGrantRequest);
    assert.ok(
      invitation.writes.some((entry) =>
        entry.startsWith("INSERT INTO workspace_invitation_vault_access"),
      ),
    );

    const revoke = sharedVaultsService(config);
    await revoke.service.updateVaultAccess(sharedVaultId, actorId, memberRevokeRequest);
    assert.deepEqual(revoke.revokes, [granteeId]);
  });
}

// ---------------------------------------------------------------------------
// Member / invitation vault access (WorkspaceMembersService)
// ---------------------------------------------------------------------------

function membersService(config: PlanEntitlementRuntimeConfig, currentProfileId: string | null) {
  const accessUpdates: VaultAccessUpdateInput[] = [];
  const invitationWrites: string[] = [];
  const service = new WorkspaceMembersService({
    db: {
      query: async (sql: string) => {
        if (sql.includes("SELECT owner_id FROM workspaces")) {
          return [{ owner_id: actorId }];
        }
        if (/^\s*(INSERT|DELETE)\b/i.test(sql) && sql.includes("workspace_invitation_vault_access")) {
          invitationWrites.push(sql.trim().split(/\s+/)[0]!);
          return [];
        }
        if (sql.includes("FROM workspace_invitations")) {
          return [{ id: invitationId, status: "pending", invited_by_user_id: actorId }];
        }
        if (sql.includes("FROM workspace_members")) {
          return [{ id: "1000000000000000008", invited_by_user_id: actorId }];
        }
        if (sql.includes("is_personal")) {
          return [{ id: sharedVaultId, is_personal: false }];
        }
        if (sql.includes("FROM vault_profiles")) {
          return currentProfileId ? [{ profile_id: currentProfileId }] : [];
        }
        if (sql.includes("public_pq_key")) {
          return [{ public_key: VALID_PK, public_pq_key: VALID_PQ }];
        }
        if (sql.includes("FROM profiles")) {
          return [{ id: profileId, builtin_key: "extended" }];
        }
        return [];
      },
    } as never,
    workspaces: {
      findById: async () => workspaceRow() as never,
      hasAccess: async () => true,
    },
    vaultService: {
      getVaultAccess: async () => ({ members: [], invitations: [], latestVersion: 0 }),
      updateVaultAccess: async (_vaultId: string, _actorId: string, input: VaultAccessUpdateInput) => {
        accessUpdates.push(input);
      },
    },
    publicAppBaseUrl: "http://localhost:5173",
    emailTemplates: { sendWorkspaceInvite: async () => {} },
    deploymentMode: config.deploymentMode,
    config,
  });
  return { service, accessUpdates, invitationWrites };
}

test("updateMemberVaultAccess still revokes shared vault access on lapsed SaaS", async () => {
  const harness = membersService(lapsedSaas, profileId);
  await harness.service.updateMemberVaultAccess(workspaceId, actorId, granteeId, [
    {
      vaultId: sharedVaultId,
      profileId: null,
      rotatedVaultKeys: [{ userId: actorId, encryptedVaultKey: vaultKeyWrap(actorId) }],
      encryptedPayload: eventPayload(),
      baseVersion: 3,
    },
  ]);
  assert.equal(harness.accessUpdates.length, 1);
  assert.deepEqual(harness.accessUpdates[0]?.revokes, [{ userId: granteeId }]);
});

test("updateMemberVaultAccess rejects granting shared vault access on lapsed SaaS", async () => {
  const harness = membersService(lapsedSaas, null);
  await assert.rejects(
    () =>
      harness.service.updateMemberVaultAccess(workspaceId, actorId, granteeId, [
        { vaultId: sharedVaultId, profileId, encryptedVaultKey: vaultKeyWrap(granteeId) },
      ]),
    (error: unknown) => {
      assert.ok(error instanceof WorkspaceMembersServiceError);
      return isLicenseLapsed(error);
    },
  );
  assert.equal(harness.accessUpdates.length, 0);
});

test("updateInvitationVaultAccess still removes invitation access on lapsed SaaS", async () => {
  const harness = membersService(lapsedSaas, null);
  await harness.service.updateInvitationVaultAccess(workspaceId, actorId, invitationId, [
    { vaultId: sharedVaultId, profileId: null },
  ]);
  assert.deepEqual(harness.invitationWrites, ["DELETE"]);
});

test("updateInvitationVaultAccess rejects granting invitation access on lapsed SaaS", async () => {
  const harness = membersService(lapsedSaas, null);
  await assert.rejects(
    () =>
      harness.service.updateInvitationVaultAccess(workspaceId, actorId, invitationId, [
        { vaultId: sharedVaultId, profileId },
      ]),
    isLicenseLapsed,
  );
  assert.deepEqual(harness.invitationWrites, []);
});

for (const [label, config] of notLapsedConfigs) {
  test(`member and invitation vault access grants still work on ${label}`, async () => {
    const member = membersService(config, null);
    await member.service.updateMemberVaultAccess(workspaceId, actorId, granteeId, [
      { vaultId: sharedVaultId, profileId, encryptedVaultKey: vaultKeyWrap(granteeId) },
    ]);
    assert.equal(member.accessUpdates.length, 1);

    const invitation = membersService(config, null);
    await invitation.service.updateInvitationVaultAccess(workspaceId, actorId, invitationId, [
      { vaultId: sharedVaultId, profileId },
    ]);
    assert.deepEqual(invitation.invitationWrites, ["INSERT"]);
  });
}

// ---------------------------------------------------------------------------
// POST / PATCH / DELETE /vaults/:vaultId/shares (VaultSharingService)
// ---------------------------------------------------------------------------

function sharingDb(activeUserIds: string[]): QueryExecutor & {
  transaction<T>(fn: (tx: QueryExecutor) => Promise<T>): Promise<T>;
} {
  const answer = (sql: string, params?: unknown[]): unknown[] => {
    if (sql.includes("workspace_owner_id")) {
      return [
        {
          vault_id: sharedVaultId,
          workspace_id: workspaceId,
          workspace_owner_id: actorId,
          vault_owner_id: actorId,
          role: "owner",
        },
      ];
    }
    if (sql.includes("AS can_access")) {
      return [{ can_access: true }];
    }
    if (sql.includes("SELECT id, public_pq_key")) {
      const ids = Array.isArray(params?.[0]) ? (params[0] as string[]) : activeUserIds;
      return ids.map((id) => ({ id, public_pq_key: VALID_PQ }));
    }
    if (sql.includes("public_pq_key")) {
      return [{ public_key: VALID_PK, public_pq_key: VALID_PQ }];
    }
    if (sql.includes("crypto_version") && sql.includes("FROM vaults")) {
      return [{ id: sharedVaultId, crypto_version: 2, event_version: 0 }];
    }
    if (sql.includes("SELECT event_version FROM vaults")) {
      return [{ event_version: 0 }];
    }
    if (sql.includes("SELECT id FROM vaults")) {
      return [{ id: sharedVaultId }];
    }
    if (sql.includes("SELECT id FROM vault_members")) {
      return [{ id: "membership" }];
    }
    if (sql.includes("SELECT DISTINCT user_id")) {
      return activeUserIds.map((user_id) => ({ user_id }));
    }
    if (sql.includes("COALESCE(MAX(version)")) {
      return [{ current_version: 0 }];
    }
    if (sql.includes("MAX(payload_schema_version)")) {
      return [{ m: 2 }];
    }
    if (/^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql)) {
      return [];
    }
    throw new Error(`unexpected sql: ${sql}`);
  };
  const executor: QueryExecutor & {
    transaction<T>(fn: (tx: QueryExecutor) => Promise<T>): Promise<T>;
  } = {
    async query<T>(sql: string, params?: unknown[]): Promise<T[]> {
      return answer(sql, params) as T[];
    },
    async transaction<T>(fn: (tx: QueryExecutor) => Promise<T>): Promise<T> {
      return fn(executor);
    },
  };
  return executor;
}

function sharingService(
  config: PlanEntitlementRuntimeConfig | null,
  activeUserIds: string[],
  isPersonal = false,
) {
  let workspaceLookups = 0;
  const service = new VaultSharingService({
    db: sharingDb(activeUserIds),
    vaults: {
      findById: async () => vaultRow(isPersonal),
      canReadVault: async () => true,
    },
    config: { cryptoRolloutMode: "compat" },
    ...(config
      ? {
          planEntitlements: {
            config,
            workspaces: {
              findById: async () => {
                workspaceLookups += 1;
                return workspaceRow() as never;
              },
            },
          },
        }
      : {}),
  });
  return { service, workspaceLookups: () => workspaceLookups };
}

function shareInput() {
  return {
    recipientUserId: granteeId,
    encryptedVaultKey: vaultKeyWrap(granteeId),
    encryptedPayload: eventPayload(),
    baseVersion: 0,
  };
}

function roleInput() {
  return {
    memberId: granteeId,
    newRole: "admin",
    rotatedVaultKeys: [actorId, granteeId].map((userId) => ({
      userId,
      encryptedVaultKey: vaultKeyWrap(userId),
    })),
    encryptedPayload: eventPayload(),
    baseVersion: 0,
  };
}

function revokeInput() {
  return {
    recipientUserId: granteeId,
    rotatedVaultKeys: [{ userId: actorId, encryptedVaultKey: vaultKeyWrap(actorId) }],
    encryptedPayload: eventPayload(),
    baseVersion: 0,
  };
}

test("VaultSharingService.shareVault rejects a shared vault grant on lapsed SaaS", async () => {
  const { service } = sharingService(lapsedSaas, [actorId]);
  await assert.rejects(
    () => service.shareVault(sharedVaultId, actorId, shareInput()),
    (error: unknown) => {
      assert.ok(error instanceof VaultSharingServiceError);
      return isLicenseLapsed(error);
    },
  );
});

test("VaultSharingService.updateVaultMemberRole rejects a role change on lapsed SaaS", async () => {
  const { service } = sharingService(lapsedSaas, [actorId, granteeId]);
  await assert.rejects(
    () => service.updateVaultMemberRole(sharedVaultId, actorId, roleInput()),
    (error: unknown) => {
      assert.ok(error instanceof VaultSharingServiceError);
      return isLicenseLapsed(error);
    },
  );
});

test("VaultSharingService.revokeVaultAccess still revokes access on lapsed SaaS", async () => {
  const { service, workspaceLookups } = sharingService(lapsedSaas, [actorId]);
  await service.revokeVaultAccess(sharedVaultId, actorId, revokeInput());
  assert.equal(workspaceLookups(), 0);
});

test("VaultSharingService does not gate personal vault shares on lapsed SaaS", async () => {
  const { service, workspaceLookups } = sharingService(lapsedSaas, [actorId], true);
  await service.shareVault(personalVaultId, actorId, shareInput());
  assert.equal(workspaceLookups(), 0);
});

for (const [label, config] of notLapsedConfigs) {
  test(`VaultSharingService still shares and changes roles on ${label}`, async () => {
    const share = sharingService(config, [actorId]);
    await share.service.shareVault(sharedVaultId, actorId, shareInput());
    assert.equal(share.workspaceLookups(), 1);

    const role = sharingService(config, [actorId, granteeId]);
    await role.service.updateVaultMemberRole(sharedVaultId, actorId, roleInput());
    assert.equal(role.workspaceLookups(), 1);

    const revoke = sharingService(config, [actorId]);
    await revoke.service.revokeVaultAccess(sharedVaultId, actorId, revokeInput());
  });
}
