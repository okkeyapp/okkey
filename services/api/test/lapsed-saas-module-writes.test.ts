/**
 * Read-only mode for licensed modules after a SaaS subscription lapse:
 * workspace file settings, capsule reactivation, capsule files, and item attachments
 * return 402 PLAN_LICENSE_LAPSED. Reads, deactivation, and deletes stay allowed.
 * Active SaaS plans, licensed self-hosted instances, and SaaS FREE are unchanged.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_WORKSPACE_CAPSULE_POLICIES,
  PLAN_LICENSE_LAPSED,
  PLAN_LICENSE_LAPSED_STATUS,
} from "@okkey/types";

import { AttachmentService } from "../src/attachments/service.ts";
import { CapsuleService } from "../src/capsule/service.ts";
import type { ApiConfig } from "../src/config.ts";
import type { KeyFieldFileStorage } from "../src/storage/key-field-file-storage.ts";
import type { AttachmentsRepository } from "../src/storage/attachments.ts";
import type {
  VaultsRepository,
  WorkspaceRecord,
  WorkspacesRepository,
} from "../src/storage/repositories.ts";
import {
  WorkspaceSettingsService,
  type WorkspaceSettingsPatch,
} from "../src/workspace-settings/service.ts";
import { createTestApiConfig } from "./test-api-config.ts";

const WORKSPACE_ID = "1000000000000000100";
const USER_ID = "1000000000000000001";
const CAPSULE_ID = "1000000000000000009";
const VAULT_ID = "1000000000000000005";
const ITEM_ID = "1000000000000000002";

const lapsedSaas = (): ApiConfig =>
  createTestApiConfig({
    deploymentMode: "saas",
    enterpriseModulesEnabled: true,
    enterpriseLicenseVerified: true,
    enterpriseLicenseLapsed: true,
    allowedCryptoProfileVersions: [2],
  });

const activeSaas = (): ApiConfig =>
  createTestApiConfig({ deploymentMode: "saas", allowedCryptoProfileVersions: [2] });

const licensedSelfHosted = (): ApiConfig =>
  createTestApiConfig({
    deploymentMode: "self_hosted",
    enterpriseModulesEnabled: true,
    enterpriseLicenseVerified: true,
    allowedCryptoProfileVersions: [2],
  });

const notLapsedConfigs: Array<[string, () => ApiConfig]> = [
  ["active SaaS", activeSaas],
  ["licensed self-hosted", licensedSelfHosted],
];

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
// PATCH /workspaces/:workspaceId/settings
// ---------------------------------------------------------------------------

function settingsWorkspace(planTier: string) {
  return {
    id: WORKSPACE_ID,
    name: "Team",
    ownerId: USER_ID,
    planTier,
    planCustomOverride: false,
    planFeatureOverrides: {},
    deletedItemsRetentionDays: 30,
    allowedFileExtensions: ["pdf"],
    maxFileSizeMb: 25,
    filesInItemsEnabled: true,
    capsulePolicies: DEFAULT_WORKSPACE_CAPSULE_POLICIES,
    tileColor: null,
    logoVaultId: null,
    logoAttachmentId: null,
    logoKeyVersion: null,
    logoUpdatedAt: null,
    clientSettingsKeyVersion: null,
    clientSettingsCiphertext: null,
    planChangeRequestSentAt: null,
    createdAt: "",
    updatedAt: "",
  };
}

function settingsService(config: ApiConfig, planTier = "TEAM") {
  const current = settingsWorkspace(planTier);
  const saved: Array<Record<string, unknown>> = [];
  const service = new WorkspaceSettingsService({
    workspaces: {
      findById: async () => current as never,
      hasAccess: async () => true,
      updateGeneralSettings: async (_workspaceId: string, update: Record<string, unknown>) => {
        saved.push(update);
        return { ...current, ...update } as never;
      },
      deleteOwnedWorkspace: async () => false,
    },
    vaults: { findById: async () => null },
    db: { query: async () => [{ owner_id: USER_ID }] } as never,
    config,
  });
  return { service, saved };
}

const fileSettingChanges: Array<[string, WorkspaceSettingsPatch]> = [
  ["allowedFileExtensions", { allowedFileExtensions: ["pdf", "zip"] }],
  ["maxFileSizeMb", { maxFileSizeMb: 50 }],
  ["filesInItemsEnabled", { filesInItemsEnabled: false }],
];

for (const [field, patch] of fileSettingChanges) {
  test(`updateSettings rejects a ${field} change with PLAN_LICENSE_LAPSED on lapsed SaaS`, async () => {
    const { service, saved } = settingsService(lapsedSaas());
    await assert.rejects(() => service.updateSettings(WORKSPACE_ID, USER_ID, patch), isLicenseLapsed);
    assert.equal(saved.length, 0);
  });

  for (const [label, config] of notLapsedConfigs) {
    test(`updateSettings still saves a ${field} change on ${label}`, async () => {
      const { service, saved } = settingsService(config());
      await service.updateSettings(WORKSPACE_ID, USER_ID, patch);
      assert.equal(saved.length, 1);
    });
  }
}

test("updateSettings keeps unchanged file settings and unrelated fields on lapsed SaaS", async () => {
  const { service, saved } = settingsService(lapsedSaas());
  const updated = await service.updateSettings(WORKSPACE_ID, USER_ID, {
    name: "Renamed",
    allowedFileExtensions: ["pdf"],
    maxFileSizeMb: 25,
    filesInItemsEnabled: true,
  });
  assert.equal(updated.name, "Renamed");
  assert.equal(saved.length, 1);
});

test("updateSettings still reads settings on lapsed SaaS", async () => {
  const { service } = settingsService(lapsedSaas());
  const snapshot = await service.getSettings(WORKSPACE_ID, USER_ID);
  assert.deepEqual(snapshot.allowedFileExtensions, ["pdf"]);
  assert.equal(snapshot.maxFileSizeMb, 25);
});

test("updateSettings keeps the SaaS FREE file settings behavior", async () => {
  const { service, saved } = settingsService(activeSaas(), "FREE");
  await service.updateSettings(WORKSPACE_ID, USER_ID, { maxFileSizeMb: 50 });
  assert.equal(saved.length, 1);
});

// ---------------------------------------------------------------------------
// PATCH /capsules/:capsuleId/state, DELETE /capsules/:capsuleId, capsule files
// ---------------------------------------------------------------------------

const blob = {
  crypto_version: 2,
  algorithm: "opaque",
  payload: Buffer.from("cipher").toString("base64"),
  meta: {},
};

const capsuleRow = {
  id: CAPSULE_ID,
  workspace_id: WORKSPACE_ID,
  creator_id: USER_ID,
  type: "text",
  encrypted_payload: Buffer.from("payload"),
  encrypted_metadata: Buffer.from("meta"),
  owner_key_wrap: Buffer.from("wrap"),
  access_policy: {},
  expires_at: null,
  state: "inactive",
  activate_at: null,
  deactivate_at: "2026-01-02T00:00:00.000Z",
  delete_at: null,
  view_limit: 5,
  view_count: 5,
  view_limit_action: "deactivate",
  password_attempt_limit: null,
  approval_required: false,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
};

function capsuleService(config: ApiConfig, planTier = "TEAM") {
  const stateUpdates: string[] = [];
  let deletes = 0;
  const query = async (sql: string, params?: unknown[]): Promise<unknown[]> => {
    if (sql.includes("FROM workspaces")) {
      return [
        {
          exists: true,
          can_access: true,
          plan_tier: planTier,
          plan_custom_override: false,
          plan_feature_overrides: {},
          capsule_policies: {},
        },
      ];
    }
    if (sql.includes("DELETE FROM capsules")) {
      deletes += 1;
      return [{ id: CAPSULE_ID }];
    }
    if (sql.includes("FROM capsule_files")) {
      return [];
    }
    if (sql.includes("UPDATE capsules")) {
      const state = String(params?.[2]);
      stateUpdates.push(state);
      return [{ ...capsuleRow, state, deactivate_at: null, view_count: 0 }];
    }
    if (sql.includes("DELETE FROM capsule_view_requests")) {
      return [];
    }
    if (sql.includes("FROM capsules")) {
      return [capsuleRow];
    }
    throw new Error(`unexpected query: ${sql}`);
  };
  const service = new CapsuleService({
    db: {
      query: query as never,
      transaction: (async <T>(fn: (tx: { query: typeof query }) => Promise<T>) =>
        fn({ query })) as never,
    },
    redis: {
      setIfNotExistsWithTtl: async () => true,
      incr: async () => 1,
      ttl: async () => 60,
      expire: async () => true,
    },
    objectStorage: {
      putObject: async () => {},
      getObject: async () => null,
      deleteObject: async () => {},
    },
    config,
  });
  return { service, stateUpdates, deletes: () => deletes };
}

test("setCapsuleState rejects reactivating a capsule with PLAN_LICENSE_LAPSED on lapsed SaaS", async () => {
  const { service, stateUpdates } = capsuleService(lapsedSaas());
  await assert.rejects(() => service.setCapsuleState(CAPSULE_ID, USER_ID, "active"), isLicenseLapsed);
  assert.deepEqual(stateUpdates, []);
});

test("setCapsuleState still deactivates a capsule on lapsed SaaS", async () => {
  const { service, stateUpdates } = capsuleService(lapsedSaas());
  const updated = await service.setCapsuleState(CAPSULE_ID, USER_ID, "inactive");
  assert.equal(updated.capsuleId, CAPSULE_ID);
  assert.deepEqual(stateUpdates, ["inactive"]);
});

test("deleteCapsule still deletes a capsule on lapsed SaaS", async () => {
  const { service, deletes } = capsuleService(lapsedSaas());
  await service.deleteCapsule(CAPSULE_ID, USER_ID);
  assert.equal(deletes(), 1);
});

test("setCapsuleState hides another creator's capsule before the plan check", async () => {
  const { service, stateUpdates } = capsuleService(lapsedSaas());
  await assert.rejects(
    () => service.setCapsuleState(CAPSULE_ID, "1000000000000000077", "active"),
    (error: unknown) =>
      error instanceof Error && "code" in error && error.code === "CAPSULE_NOT_FOUND",
  );
  assert.deepEqual(stateUpdates, []);
});

for (const [label, config] of notLapsedConfigs) {
  test(`setCapsuleState still reactivates a capsule on ${label}`, async () => {
    const { service, stateUpdates } = capsuleService(config());
    const updated = await service.setCapsuleState(CAPSULE_ID, USER_ID, "active");
    assert.equal(updated.capsuleId, CAPSULE_ID);
    assert.deepEqual(stateUpdates, ["active"]);
  });
}

test("setCapsuleState keeps reactivation on SaaS FREE", async () => {
  const { service, stateUpdates } = capsuleService(activeSaas(), "FREE");
  await service.setCapsuleState(CAPSULE_ID, USER_ID, "active");
  assert.deepEqual(stateUpdates, ["active"]);
});

test("createCapsule rejects capsule files with PLAN_LICENSE_LAPSED on lapsed SaaS", async () => {
  const { service } = capsuleService(lapsedSaas());
  await assert.rejects(
    () =>
      service.createCapsule(WORKSPACE_ID, USER_ID, {
        type: "file",
        encryptedPayload: blob,
        filePayload: blob,
      }),
    isLicenseLapsed,
  );
});

// ---------------------------------------------------------------------------
// Item attachments (POST /vaults/:vaultId/items/:itemId/attachments)
// ---------------------------------------------------------------------------

function attachmentService(config: ApiConfig) {
  let uploads = 0;
  const workspace = {
    ...settingsWorkspace("TEAM"),
    capsulePolicies: DEFAULT_WORKSPACE_CAPSULE_POLICIES,
  } as unknown as WorkspaceRecord;
  const service = new AttachmentService({
    storage: {
      async upload(params: { fileName: string }) {
        uploads += 1;
        return {
          attachmentId: "1000000000000000003",
          storageKey: `attachments/${VAULT_ID}/1000000000000000003`,
          name: params.fileName,
          mimeType: "application/pdf",
          sizeBytes: 3,
        };
      },
      async deleteByStorageKey() {},
    } as unknown as KeyFieldFileStorage,
    attachments: {
      async create(record: { itemId: string }) {
        return {
          id: "1000000000000000003",
          vaultId: VAULT_ID,
          itemId: record.itemId,
          storageKey: `attachments/${VAULT_ID}/1000000000000000003`,
          encryptedKey: Uint8Array.from([4, 5, 6]),
          size: 3,
          purpose: null,
          createdAt: "",
        };
      },
    } as unknown as AttachmentsRepository,
    vaults: {
      async canReadVault() {
        return true;
      },
      async findById() {
        return {
          id: VAULT_ID,
          workspaceId: WORKSPACE_ID,
          name: "Personal",
          description: "",
          icon: "",
          isPersonal: true,
          ownerId: USER_ID,
          cryptoVersion: 2,
          createdAt: "",
          updatedAt: "",
        };
      },
    } as unknown as Pick<VaultsRepository, "canReadVault" | "findById">,
    workspaces: {
      async findById() {
        return workspace;
      },
    } as unknown as Pick<WorkspacesRepository, "findById">,
    events: {
      async hasReferencedItemId() {
        return true;
      },
    },
    softDeletes: {
      async exists() {
        return false;
      },
    },
    templates: {
      async findById() {
        return null;
      },
    },
    config,
    canUpdateWorkspaceBranding: async () => false,
  } as never);
  return { service, uploads: () => uploads };
}

function uploadInput() {
  return {
    vaultId: VAULT_ID,
    itemId: ITEM_ID,
    userId: USER_ID,
    fileName: "report.pdf",
    mimeType: "application/pdf",
    encryptedBody: Uint8Array.from([1, 2, 3]),
    encryptedKey: Uint8Array.from([4, 5, 6]),
    sizeBytes: 3,
  };
}

test("AttachmentService.upload rejects item files with PLAN_LICENSE_LAPSED on lapsed SaaS", async () => {
  const { service, uploads } = attachmentService(lapsedSaas());
  await assert.rejects(() => service.upload(uploadInput()), isLicenseLapsed);
  assert.equal(uploads(), 0);
});

for (const [label, config] of notLapsedConfigs) {
  test(`AttachmentService.upload still stores item files on ${label}`, async () => {
    const { service, uploads } = attachmentService(config());
    await service.upload(uploadInput());
    assert.equal(uploads(), 1);
  });
}
