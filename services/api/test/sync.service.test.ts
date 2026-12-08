import test from "node:test";
import assert from "node:assert/strict";
import { SyncService, SyncServiceError } from "../src/sync/service.ts";
import { CryptoDowngradeInvariantError, VersionConflictError } from "../src/storage/errors.ts";
import { createTestApiConfig } from "./test-api-config.ts";
import { testEntityId } from "./test-entity-id.ts";

const TEST_ITEM_ID = testEntityId();

function mkBlob(payload = "x", cryptoVersion = 2) {
  return {
    crypto_version: cryptoVersion,
    algorithm: "opaque",
    payload: Buffer.from(payload).toString("base64"),
    meta: {},
  };
}

test("listEvents returns mapped events for readable vault", async () => {
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000002",
        workspaceId: "1000000000000000001",
        name: "Vault",
        isPersonal: false,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    events: {
      listAfterVersion: async () => [
        {
          id: "e1",
          vaultId: "1000000000000000002",
          actorId: "1000000000000000003",
          eventType: "ITEM_CREATE",
          encryptedPayload: new Uint8Array([1, 2, 3]),
          payloadSchemaVersion: 1,
          idempotencyKey: null,
          clientCreatedAt: null,
          referencedItemId: null,
          itemSoftDeleted: null,
          version: 1,
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      hasItemCreateEvent: async () => true,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async () => {
        throw new Error("not used");
      },
    },
  });

  const events = await service.listEvents("1000000000000000002", "1000000000000000003", 0);
  assert.equal(events[0].referencedItemId, null);
  assert.equal(events.length, 1);
  assert.equal(events[0].encryptedPayload, Buffer.from([1, 2, 3]).toString("base64"));
});

test("appendEvent validates event type", async () => {
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000002",
        workspaceId: "1000000000000000001",
        name: "Vault",
        isPersonal: false,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => true,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async () => {
        throw new Error("not used");
      },
    },
  });

  await assert.rejects(
    () =>
      service.appendEvent("1000000000000000002", "1000000000000000003", {
        eventType: "BAD_TYPE",
        encryptedBlob: mkBlob("x"),
        baseVersion: 0,
        referencedItemId: TEST_ITEM_ID,
      }),
    (error: unknown) =>
      error instanceof SyncServiceError &&
      error.code === "SYNC_INVALID_EVENT_TYPE",
  );
});

test("appendEvent maps version conflict", async () => {
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000002",
        workspaceId: "1000000000000000001",
        name: "Vault",
        isPersonal: false,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => true,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async () => {
        throw new VersionConflictError(1, 5);
      },
    },
  });

  await assert.rejects(
    () =>
      service.appendEvent("1000000000000000002", "1000000000000000003", {
        eventType: "ITEM_UPDATE",
        encryptedBlob: mkBlob("x"),
        baseVersion: 1,
        referencedItemId: TEST_ITEM_ID,
      }),
    (error: unknown) =>
      error instanceof SyncServiceError &&
      error.code === "VERSION_MISMATCH" &&
      error.details?.code === "VERSION_MISMATCH" &&
      error.details?.expectedBaseVersion === 1 &&
      error.details?.latestVersion === 5,
  );
});

test("appendEvent rejects FOLDER_CREATE on vault stream", async () => {
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000002",
        workspaceId: "1000000000000000001",
        name: "Vault",
        isPersonal: false,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => true,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async () => {
        throw new Error("not used");
      },
    },
  });

  await assert.rejects(
    () =>
      service.appendEvent("1000000000000000002", "1000000000000000003", {
        eventType: "FOLDER_CREATE",
        encryptedBlob: mkBlob("x"),
        baseVersion: 0,
        referencedItemId: TEST_ITEM_ID,
        idempotencyKey: "1156820912149001",
      }),
    (error: unknown) =>
      error instanceof SyncServiceError &&
      error.code === "SYNC_INVALID_EVENT_TYPE",
  );
});

test("appendEvent requires idempotencyKey for ITEM_CREATE", async () => {
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000002",
        workspaceId: "1000000000000000001",
        name: "Vault",
        isPersonal: true,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => false,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async () => {
        throw new Error("not used");
      },
    },
  });

  await assert.rejects(
    () =>
      service.appendEvent("1000000000000000002", "1000000000000000003", {
        eventType: "ITEM_CREATE",
        encryptedBlob: mkBlob("x"),
        baseVersion: 0,
        referencedItemId: TEST_ITEM_ID,
      }),
    (error: unknown) =>
      error instanceof SyncServiceError &&
      error.code === "SYNC_BAD_REQUEST",
  );
});

test("appendEvent rejects ITEM_CREATE in shared vault without sharedVaults plan", async () => {
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000004",
        workspaceId: "1000000000000000001",
        name: "Shared",
        isPersonal: false,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    workspaces: {
      findById: async () => ({
        id: "1000000000000000001",
        name: "Workspace",
        ownerId: "1000000000000000003",
        planTier: "FREE",
        planCustomOverride: true,
        planFeatureOverrides: { sharedVaults: false },
        createdAt: "",
        updatedAt: "",
      }),
    },
    config: {
      deploymentMode: "saas",
      enterpriseModulesEnabled: false,
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => false,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async () => {
        throw new Error("not used");
      },
    },
  });

  await assert.rejects(
    () =>
      service.appendEvent("1000000000000000004", "1000000000000000003", {
        eventType: "ITEM_CREATE",
        encryptedBlob: mkBlob("x"),
        baseVersion: 0,
        referencedItemId: TEST_ITEM_ID,
        idempotencyKey: "idem-1",
      }),
    (error: unknown) =>
      error instanceof SyncServiceError &&
      error.code === "PLAN_FEATURE_REQUIRED" &&
      error.statusCode === 403,
  );
});

test("TSK-436: SyncService reads license and rollout flags live after construction", async () => {
  const config = createTestApiConfig({
    deploymentMode: "self_hosted",
    enterpriseModulesEnabled: true,
    enterpriseLicenseVerified: false,
    cryptoRolloutEnabled: true,
  });
  const itemId = testEntityId();
  let appended = 0;
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000004",
        workspaceId: "1000000000000000001",
        name: "Shared",
        isPersonal: false,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    workspaces: {
      findById: async () => ({
        id: "1000000000000000001",
        name: "Workspace",
        ownerId: "1000000000000000003",
        planTier: "FREE",
        planCustomOverride: false,
        planFeatureOverrides: {},
        createdAt: "",
        updatedAt: "",
      }),
    },
    users: {
      findById: async () => ({
        id: "1000000000000000003",
        email: "u1@okkey.local",
        publicKey: "cHVibGljLWtleQ==",
        publicPqKey: "cHEta2V5",
        locale: "en",
        createdAt: "",
        updatedAt: "",
      }),
    },
    config,
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => false,
      findByIdempotencyKey: async () => null,
      append: async () => {
        appended += 1;
        return {
          id: `e-${appended}`,
          vaultId: "1000000000000000004",
          actorId: "1000000000000000003",
          eventType: "ITEM_CREATE",
          encryptedPayload: new Uint8Array([1]),
          payloadSchemaVersion: 1,
          idempotencyKey: `idem-${appended}`,
          clientCreatedAt: null,
          referencedItemId: itemId,
          itemSoftDeleted: null,
          version: appended,
          createdAt: "2026-01-01T00:00:00.000Z",
        };
      },
    },
  });

  // License confirmed after construction on the shared config object.
  config.enterpriseLicenseVerified = true;
  const created = await service.appendEvent("1000000000000000004", "1000000000000000003", {
    eventType: "ITEM_CREATE",
    encryptedBlob: mkBlob("x"),
    baseVersion: 0,
    referencedItemId: itemId,
    idempotencyKey: testEntityId(),
  });
  assert.equal(created.eventType, "ITEM_CREATE");

  // A post-startup flag flip on the shared object must be visible (no construction snapshot).
  config.cryptoRolloutEnabled = false;
  await assert.rejects(
    () =>
      service.appendEvent("1000000000000000004", "1000000000000000003", {
        eventType: "ITEM_CREATE",
        encryptedBlob: mkBlob("y"),
        baseVersion: 1,
        referencedItemId: testEntityId(),
        idempotencyKey: testEntityId(),
      }),
    (error: unknown) =>
      error instanceof SyncServiceError &&
      error.code === "CRYPTO_ROLLOUT_PAUSED" &&
      error.statusCode === 503,
  );
});

test("appendEvent rejects ITEM_UPDATE when ITEM_CREATE is missing", async () => {
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000002",
        workspaceId: "1000000000000000001",
        name: "Vault",
        isPersonal: false,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => false,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async () => {
        throw new Error("not used");
      },
      deleteByVaultAndReferencedItemId: async () => {},
      deleteByVaultAndReferencedItemIdExcept: async () => {},
    },
  });

  await assert.rejects(
    () =>
      service.appendEvent("1000000000000000002", "1000000000000000003", {
        eventType: "ITEM_UPDATE",
        encryptedBlob: mkBlob("x"),
        baseVersion: 1,
        referencedItemId: TEST_ITEM_ID,
        itemSoftDeleted: false,
      }),
    (error: unknown) =>
      error instanceof SyncServiceError &&
      error.code === "SYNC_ITEM_NOT_FOUND" &&
      error.statusCode === 404,
  );
});

test("appendEvent allows ITEM_UPDATE in shared vault without sharedVaults plan", async () => {
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000004",
        workspaceId: "1000000000000000001",
        name: "Shared",
        isPersonal: false,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    workspaces: {
      findById: async () => ({
        id: "1000000000000000001",
        name: "Workspace",
        ownerId: "1000000000000000003",
        planTier: "FREE",
        planCustomOverride: true,
        planFeatureOverrides: { sharedVaults: false },
        createdAt: "",
        updatedAt: "",
      }),
    },
    config: {
      deploymentMode: "saas",
      enterpriseModulesEnabled: false,
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => true,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async () => ({
        id: "e1",
        vaultId: "1000000000000000004",
        actorId: "1000000000000000003",
        eventType: "ITEM_UPDATE",
        encryptedPayload: new Uint8Array([1]),
        payloadSchemaVersion: 1,
        idempotencyKey: null,
        clientCreatedAt: null,
        referencedItemId: null,
        itemSoftDeleted: null,
        version: 2,
        createdAt: "2026-01-01T00:00:00.000Z",
      }),
      deleteByVaultAndReferencedItemId: async () => {},
      deleteByVaultAndReferencedItemIdExcept: async () => {},
    },
  });

  const event = await service.appendEvent("1000000000000000004", "1000000000000000003", {
    eventType: "ITEM_UPDATE",
    encryptedBlob: mkBlob("x"),
    baseVersion: 1,
    referencedItemId: TEST_ITEM_ID,
  });
  assert.equal(event.eventType, "ITEM_UPDATE");
  assert.equal(event.version, 2);
});

test("appendEvent persists itemSoftDeleted=true for ITEM_DELETE", async () => {
  let capturedSoft: boolean | null | undefined;
  let softDeleteUpserts = 0;
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000004",
        workspaceId: "1000000000000000001",
        name: "Shared",
        isPersonal: false,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => true,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async (input) => {
        capturedSoft = input.itemSoftDeleted ?? null;
        return {
          id: "e-del",
          vaultId: "1000000000000000004",
          actorId: "1000000000000000003",
          eventType: "ITEM_DELETE",
          encryptedPayload: input.encryptedPayload,
          payloadSchemaVersion: input.payloadSchemaVersion ?? 2,
          idempotencyKey: null,
          clientCreatedAt: null,
          referencedItemId: input.referencedItemId ?? null,
          itemSoftDeleted: input.itemSoftDeleted ?? null,
          version: 2,
          createdAt: "2026-01-01T00:00:00.000Z",
        };
      },
      deleteByVaultAndReferencedItemId: async () => 0,
      deleteByVaultAndReferencedItemIdExcept: async () => 0,
    },
    softDeletes: {
      upsert: async () => {
        softDeleteUpserts += 1;
      },
      remove: async () => {},
      exists: async () => false,
    },
  });

  const event = await service.appendEvent("1000000000000000004", "1000000000000000003", {
    eventType: "ITEM_DELETE",
    encryptedBlob: mkBlob("x"),
    baseVersion: 1,
    referencedItemId: TEST_ITEM_ID,
  });
  assert.equal(capturedSoft, true);
  assert.equal(event.itemSoftDeleted, true);
  assert.equal(softDeleteUpserts, 1);
});

test("appendEvent persists itemSoftDeleted=true for soft-delete ITEM_UPDATE on shared vault", async () => {
  let capturedSoft: boolean | null | undefined;
  let softDeleteUpserts = 0;
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000004",
        workspaceId: "1000000000000000001",
        name: "Shared",
        isPersonal: false,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => true,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async (input) => {
        capturedSoft = input.itemSoftDeleted ?? null;
        return {
          id: "e-soft",
          vaultId: "1000000000000000004",
          actorId: "1000000000000000003",
          eventType: "ITEM_UPDATE",
          encryptedPayload: input.encryptedPayload,
          payloadSchemaVersion: input.payloadSchemaVersion ?? 2,
          idempotencyKey: null,
          clientCreatedAt: null,
          referencedItemId: input.referencedItemId ?? null,
          itemSoftDeleted: input.itemSoftDeleted ?? null,
          version: 2,
          createdAt: "2026-01-01T00:00:00.000Z",
        };
      },
      deleteByVaultAndReferencedItemId: async () => 0,
      deleteByVaultAndReferencedItemIdExcept: async () => 0,
    },
    softDeletes: {
      upsert: async () => {
        softDeleteUpserts += 1;
      },
      remove: async () => {},
      exists: async () => false,
    },
  });

  const event = await service.appendEvent("1000000000000000004", "1000000000000000003", {
    eventType: "ITEM_UPDATE",
    encryptedBlob: mkBlob("x"),
    baseVersion: 1,
    referencedItemId: TEST_ITEM_ID,
    itemSoftDeleted: true,
    itemDeletedAtMs: 1_700_000_000_000,
  });
  assert.equal(capturedSoft, true);
  assert.equal(event.itemSoftDeleted, true);
  assert.equal(softDeleteUpserts, 1);
});

test("appendEvent does not upsert softDeletes when idempotent row lacks soft-delete mark", async () => {
  let softDeleteUpserts = 0;
  const existing = {
    id: "e-old",
    vaultId: "1000000000000000004",
    actorId: "1000000000000000003",
    eventType: "ITEM_UPDATE",
    encryptedPayload: new Uint8Array([1]),
    payloadSchemaVersion: 2,
    idempotencyKey: testEntityId(),
    clientCreatedAt: null,
    referencedItemId: TEST_ITEM_ID,
    itemSoftDeleted: false,
    version: 2,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000004",
        workspaceId: "1000000000000000001",
        name: "Shared",
        isPersonal: false,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => true,
      findByIdempotencyKey: async () => existing,
      findItemPurgeEvent: async () => null,
      append: async () => existing,
      deleteByVaultAndReferencedItemId: async () => 0,
      deleteByVaultAndReferencedItemIdExcept: async () => 0,
    },
    softDeletes: {
      upsert: async () => {
        softDeleteUpserts += 1;
      },
      remove: async () => {},
      exists: async () => false,
    },
  });

  // Request claims soft-delete, but idempotent append returns a prior non-soft row.
  await service.appendEvent("1000000000000000004", "1000000000000000003", {
    eventType: "ITEM_UPDATE",
    encryptedBlob: mkBlob("x"),
    baseVersion: 1,
    referencedItemId: TEST_ITEM_ID,
    itemSoftDeleted: true,
    itemDeletedAtMs: 1_700_000_000_000,
    idempotencyKey: existing.idempotencyKey!,
  });
  assert.equal(softDeleteUpserts, 0);
});

test("appendEvent persists itemSoftDeleted=false when omitted on ITEM_UPDATE", async () => {
  let capturedSoft: boolean | null | undefined;
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000002",
        workspaceId: "1000000000000000001",
        name: "Vault",
        isPersonal: true,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => true,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async (input) => {
        capturedSoft = input.itemSoftDeleted ?? null;
        return {
          id: "e1",
          vaultId: "1000000000000000002",
          actorId: "1000000000000000003",
          eventType: "ITEM_UPDATE",
          encryptedPayload: input.encryptedPayload,
          payloadSchemaVersion: input.payloadSchemaVersion ?? 2,
          idempotencyKey: null,
          clientCreatedAt: null,
          referencedItemId: input.referencedItemId ?? null,
          itemSoftDeleted: input.itemSoftDeleted ?? null,
          version: 2,
          createdAt: "2026-01-01T00:00:00.000Z",
        };
      },
      deleteByVaultAndReferencedItemId: async () => 0,
      deleteByVaultAndReferencedItemIdExcept: async () => 0,
    },
  });

  const event = await service.appendEvent("1000000000000000002", "1000000000000000003", {
    eventType: "ITEM_UPDATE",
    encryptedBlob: mkBlob("x"),
    baseVersion: 1,
    referencedItemId: TEST_ITEM_ID,
  });
  assert.equal(capturedSoft, false);
  assert.equal(event.itemSoftDeleted, false);
});

test("appendEvent rejects oversized payload", async () => {
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000002",
        workspaceId: "1000000000000000001",
        name: "Vault",
        isPersonal: false,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => true,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async () => {
        throw new Error("not used");
      },
    },
  });

  const big = Buffer.alloc(600 * 1024, 7).toString("base64");
  await assert.rejects(
    () =>
      service.appendEvent("1000000000000000002", "1000000000000000003", {
        eventType: "ITEM_UPDATE",
        encryptedBlob: {
          crypto_version: 2,
          algorithm: "opaque",
          payload: big,
          meta: {},
        },
        baseVersion: 0,
      }),
    (error: unknown) =>
      error instanceof SyncServiceError && error.code === "PAYLOAD_TOO_LARGE",
  );
});

test("appendEvent rejects strip attack: missing crypto_version in encryptedBlob", async () => {
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000002",
        workspaceId: "1000000000000000001",
        name: "Vault",
        isPersonal: false,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => true,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async () => {
        throw new Error("not used");
      },
    },
  });

  const encryptedBlobMissing: unknown = {
    // attacker stripped `crypto_version`
    algorithm: "opaque",
    payload: Buffer.from("x").toString("base64"),
    meta: {},
  };

  await assert.rejects(
    () =>
      service.appendEvent("1000000000000000002", "1000000000000000003", {
        eventType: "ITEM_UPDATE",
        encryptedBlob: encryptedBlobMissing,
        baseVersion: 0,
        referencedItemId: TEST_ITEM_ID,
      }),
    (error: unknown) =>
      error instanceof SyncServiceError && error.code === "SYNC_BAD_REQUEST",
  );
});

test("appendEvent rejects strip attack: legacy encryptedBlob string when legacy is disabled", async () => {
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000002",
        workspaceId: "1000000000000000001",
        name: "Vault",
        isPersonal: false,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => true,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async () => {
        throw new Error("not used");
      },
    },
  });

  await assert.rejects(
    () =>
      service.appendEvent("1000000000000000002", "1000000000000000003", {
        eventType: "ITEM_UPDATE",
        encryptedBlob: Buffer.from("x").toString("base64"),
        baseVersion: 0,
        referencedItemId: TEST_ITEM_ID,
      }),
    (error: unknown) =>
      error instanceof SyncServiceError && error.code === "SYNC_BAD_REQUEST",
  );
});

test("listEvents returns VAULT_NOT_FOUND when vault does not exist", async () => {
  const service = new SyncService({
    vaults: {
      findById: async () => null,
      canReadVault: async () => true,
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => true,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async () => {
        throw new Error("not used");
      },
    },
  });

  await assert.rejects(
    () => service.listEvents("1000000000000000002", "1000000000000000003", 0),
    (error: unknown) =>
      error instanceof SyncServiceError && error.code === "VAULT_NOT_FOUND",
  );
});

test("listEvents returns ACCESS_DENIED when user cannot read vault", async () => {
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000002",
        workspaceId: "1000000000000000001",
        name: "Vault",
        isPersonal: false,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => false,
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => true,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async () => {
        throw new Error("not used");
      },
    },
  });

  await assert.rejects(
    () => service.listEvents("1000000000000000002", "1000000000000000003", 0),
    (error: unknown) =>
      error instanceof SyncServiceError && error.code === "ACCESS_DENIED",
  );
});

test("appendEvent returns VAULT_NOT_FOUND when vault does not exist", async () => {
  const service = new SyncService({
    vaults: {
      findById: async () => null,
      canReadVault: async () => true,
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => true,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async () => {
        throw new Error("not used");
      },
    },
  });

  await assert.rejects(
    () =>
      service.appendEvent("1000000000000000002", "1000000000000000003", {
        eventType: "ITEM_UPDATE",
        encryptedBlob: mkBlob("x"),
        baseVersion: 0,
        referencedItemId: TEST_ITEM_ID,
      }),
    (error: unknown) =>
      error instanceof SyncServiceError && error.code === "VAULT_NOT_FOUND",
  );
});

test("appendEvent returns ACCESS_DENIED when user cannot read vault", async () => {
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000002",
        workspaceId: "1000000000000000001",
        name: "Vault",
        isPersonal: false,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => false,
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => true,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async () => {
        throw new Error("not used");
      },
    },
  });

  await assert.rejects(
    () =>
      service.appendEvent("1000000000000000002", "1000000000000000003", {
        eventType: "ITEM_UPDATE",
        encryptedBlob: mkBlob("x"),
        baseVersion: 0,
        referencedItemId: TEST_ITEM_ID,
      }),
    (error: unknown) =>
      error instanceof SyncServiceError && error.code === "ACCESS_DENIED",
  );
});

test("appendEvent maps CryptoDowngradeInvariantError to CRYPTO_DOWNGRADE_NOT_ALLOWED", async () => {
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000002",
        workspaceId: "1000000000000000001",
        name: "Vault",
        isPersonal: false,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => true,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async () => {
        throw new CryptoDowngradeInvariantError("1000000000000000002", 2, 1);
      },
    },
    config: {
      allowedCryptoProfileVersions: [1, 2],
      deployEnv: "dev",
    },
  });

  await assert.rejects(
    () =>
      service.appendEvent("1000000000000000002", "1000000000000000003", {
        eventType: "ITEM_UPDATE",
        encryptedBlob: mkBlob("x", 1),
        baseVersion: 0,
        referencedItemId: TEST_ITEM_ID,
      }),
    (error: unknown) =>
      error instanceof SyncServiceError &&
      error.code === "CRYPTO_DOWNGRADE_NOT_ALLOWED" &&
      Boolean(error.details && (error.details as { reason?: string }).reason === "downgrade"),
  );
});

test("appendEvent rejects crypto profile v1 with the default allowlist", async () => {
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000002",
        workspaceId: "1000000000000000001",
        name: "Vault",
        isPersonal: false,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    events: {
      listAfterVersion: async () => [],
      append: async () => {
        throw new Error("not used");
      },
    },
  });

  await assert.rejects(
    () =>
      service.appendEvent("1000000000000000002", "1000000000000000003", {
        eventType: "ITEM_UPDATE",
        encryptedBlob: mkBlob("x", 1),
        baseVersion: 0,
        referencedItemId: TEST_ITEM_ID,
      }),
    (error: unknown) =>
      error instanceof SyncServiceError && error.code === "CRYPTO_PROFILE_NOT_ALLOWED",
  );
});

test("appendEvent rejects disallowed crypto profile by policy", async () => {
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000002",
        workspaceId: "1000000000000000001",
        name: "Vault",
        isPersonal: false,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => true,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async () => {
        throw new Error("not used");
      },
    },
    config: {
      allowedCryptoProfileVersions: [2],
    },
  });

  await assert.rejects(
    () =>
      service.appendEvent("1000000000000000002", "1000000000000000003", {
        eventType: "ITEM_UPDATE",
        encryptedBlob: mkBlob("x", 1),
        baseVersion: 0,
        referencedItemId: TEST_ITEM_ID,
      }),
    (error: unknown) =>
      error instanceof SyncServiceError && error.code === "CRYPTO_PROFILE_NOT_ALLOWED",
  );
});

test("appendEvent preserves encryptedBlob crypto_version", async () => {
  let capturedVersion = -1;
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000002",
        workspaceId: "1000000000000000001",
        name: "Vault",
        isPersonal: false,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => true,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async (input) => {
        capturedVersion = input.payloadSchemaVersion;
        return {
          id: "e1",
          vaultId: input.vaultId,
          actorId: input.actorId ?? null,
          eventType: input.eventType,
          encryptedPayload: input.encryptedPayload,
          payloadSchemaVersion: input.payloadSchemaVersion,
          idempotencyKey: input.idempotencyKey ?? null,
          clientCreatedAt: input.clientCreatedAt ?? null,
          referencedItemId: input.referencedItemId ?? null,
          itemSoftDeleted: null,
          version: 1,
          createdAt: "2026-01-01T00:00:00.000Z",
        };
      },
    },
    config: {
      allowedCryptoProfileVersions: [2],
    },
  });

  await service.appendEvent("1000000000000000002", "1000000000000000003", {
    eventType: "ITEM_UPDATE",
    encryptedBlob: mkBlob("x", 2),
    baseVersion: 0,
    referencedItemId: TEST_ITEM_ID,
  });
  assert.equal(capturedVersion, 2);
});

test("appendEvent strict mode rejects actor without PQ capability", async () => {
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000002",
        workspaceId: "1000000000000000001",
        name: "Vault",
        isPersonal: false,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    users: {
      findById: async () => ({
        id: "1000000000000000003",
        email: "u1@okkey.local",
        publicKey: "pk",
        publicPqKey: null,
        locale: "en",
        createdAt: "",
        updatedAt: "",
      }),
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => true,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async () => {
        throw new Error("not used");
      },
    },
    config: {
      allowedCryptoProfileVersions: [2],
      deployEnv: "dev",
      cryptoRolloutMode: "strict",
    },
  });

  await assert.rejects(
    () =>
      service.appendEvent("1000000000000000002", "1000000000000000003", {
        eventType: "ITEM_UPDATE",
        encryptedBlob: mkBlob("x", 2),
        baseVersion: 0,
        referencedItemId: TEST_ITEM_ID,
      }),
    (error: unknown) =>
      error instanceof SyncServiceError && error.code === "CRYPTO_CAPABILITY_REQUIRED",
  );
});

test("appendEvent compat mode allows actor without PQ capability", async () => {
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000002",
        workspaceId: "1000000000000000001",
        name: "Vault",
        isPersonal: false,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    users: {
      findById: async () => ({
        id: "1000000000000000003",
        email: "u1@okkey.local",
        publicKey: "pk",
        publicPqKey: null,
        locale: "en",
        createdAt: "",
        updatedAt: "",
      }),
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => true,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async (input) => ({
        id: "e1",
        vaultId: input.vaultId,
        actorId: input.actorId ?? null,
        eventType: input.eventType,
        encryptedPayload: input.encryptedPayload,
        payloadSchemaVersion: input.payloadSchemaVersion,
        idempotencyKey: input.idempotencyKey ?? null,
        clientCreatedAt: input.clientCreatedAt ?? null,
        referencedItemId: input.referencedItemId ?? null,
        itemSoftDeleted: null,
        version: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
      }),
    },
    config: {
      allowedCryptoProfileVersions: [2],
      deployEnv: "dev",
      cryptoRolloutMode: "compat",
    },
  });

  const result = await service.appendEvent("1000000000000000002", "1000000000000000003", {
    eventType: "ITEM_UPDATE",
    encryptedBlob: mkBlob("x", 2),
    baseVersion: 0,
    referencedItemId: TEST_ITEM_ID,
  });
  assert.equal(result.eventType, "ITEM_UPDATE");
  assert.equal(result.referencedItemId, TEST_ITEM_ID);
});

test("appendEvent strict mode requires signature for VAULT_SHARE", async () => {
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000002",
        workspaceId: "1000000000000000001",
        name: "Vault",
        isPersonal: false,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    users: {
      findById: async () => ({
        id: "1000000000000000003",
        email: "u1@okkey.local",
        publicKey: "cHVibGljLWtleQ==",
        publicPqKey: "cHEta2V5",
        locale: "en",
        createdAt: "",
        updatedAt: "",
      }),
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => true,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async () => {
        throw new Error("not used");
      },
    },
    config: {
      allowedCryptoProfileVersions: [2],
      deployEnv: "dev",
      cryptoRolloutMode: "strict",
    },
  });

  await assert.rejects(
    () =>
      service.appendEvent("1000000000000000002", "1000000000000000003", {
        eventType: "VAULT_SHARE",
        encryptedBlob: mkBlob("x", 2),
        baseVersion: 0,
        referencedItemId: TEST_ITEM_ID,
      }),
    (error: unknown) =>
      error instanceof SyncServiceError && error.code === "SIGNATURE_REQUIRED",
  );
});

test("appendEvent rejects malformed signature envelope when provided", async () => {
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000002",
        workspaceId: "1000000000000000001",
        name: "Vault",
        isPersonal: false,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    users: {
      findById: async () => ({
        id: "1000000000000000003",
        email: "u1@okkey.local",
        publicKey: "cHVibGljLWtleQ==",
        publicPqKey: "cHEta2V5",
        locale: "en",
        createdAt: "",
        updatedAt: "",
      }),
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => true,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async () => {
        throw new Error("not used");
      },
    },
    config: {
      allowedCryptoProfileVersions: [2],
      deployEnv: "dev",
      cryptoRolloutMode: "compat",
    },
  });

  await assert.rejects(
    () =>
      service.appendEvent("1000000000000000002", "1000000000000000003", {
        eventType: "VAULT_SHARE",
        encryptedBlob: mkBlob("x", 2),
        signature: {
          version: 1,
          algorithm: "hybrid_ed25519_pq_bind_v1",
          key_id: "k1",
          context: "vault.rotate",
          signer_pq_public_key: "cHEta2V5",
          payload_hash: "aGFzaA==",
          signature: "c2ln",
          created_at: "2026-01-01T00:00:00.000Z",
        },
        baseVersion: 0,
        referencedItemId: TEST_ITEM_ID,
      }),
    (error: unknown) =>
      error instanceof SyncServiceError && error.code === "SIGNATURE_INVALID",
  );
});

test("appendEvent rejects duplicate ITEM_CREATE for the same referencedItemId", async () => {
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000002",
        workspaceId: "1000000000000000001",
        name: "Vault",
        isPersonal: true,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => true,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async () => {
        throw new Error("append must not be called");
      },
    },
  });

  await assert.rejects(
    () =>
      service.appendEvent("1000000000000000002", "1000000000000000003", {
        eventType: "ITEM_CREATE",
        encryptedBlob: mkBlob("x"),
        baseVersion: 0,
        idempotencyKey: testEntityId(),
        referencedItemId: TEST_ITEM_ID,
      }),
    (error: unknown) =>
      error instanceof SyncServiceError &&
      error.code === "SYNC_ITEM_ALREADY_EXISTS" &&
      error.statusCode === 409,
  );
});

test("appendEvent returns existing ITEM_CREATE on matching idempotency retry", async () => {
  const idempotencyKey = testEntityId();
  const existing = {
    id: "e1",
    vaultId: "1000000000000000002",
    actorId: "1000000000000000003",
    eventType: "ITEM_CREATE",
    encryptedPayload: new Uint8Array([1, 2, 3]),
    payloadSchemaVersion: 2,
    idempotencyKey,
    clientCreatedAt: null,
    referencedItemId: TEST_ITEM_ID,
    itemSoftDeleted: null,
    version: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000002",
        workspaceId: "1000000000000000001",
        name: "Vault",
        isPersonal: true,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => true,
      findByIdempotencyKey: async () => existing,
      findItemPurgeEvent: async () => null,
      append: async () => {
        throw new Error("append must not be called for idempotent retry");
      },
    },
  });

  const result = await service.appendEvent("1000000000000000002", "1000000000000000003", {
    eventType: "ITEM_CREATE",
    encryptedBlob: mkBlob("x"),
    baseVersion: 0,
    idempotencyKey,
    referencedItemId: TEST_ITEM_ID,
  });
  assert.equal(result.id, "e1");
  assert.equal(result.version, 1);
  assert.equal(result.referencedItemId, TEST_ITEM_ID);
});

test("appendEvents retries the same idempotency keys without a second insert", async () => {
  const vaultId = "1000000000000000002";
  const userId = "1000000000000000003";
  const itemId = testEntityId();
  const idempotencyKey = testEntityId();
  const stored: Array<{
    id: string;
    vaultId: string;
    actorId: string | null;
    eventType: string;
    encryptedPayload: Uint8Array;
    payloadSchemaVersion: number;
    idempotencyKey: string | null;
    clientCreatedAt: string | null;
    referencedItemId: string | null;
    itemSoftDeleted: boolean | null;
    version: number;
    createdAt: string;
  }> = [];
  let insertCalls = 0;
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: vaultId,
        workspaceId: "1000000000000000001",
        name: "Vault",
        isPersonal: true,
        ownerId: userId,
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async (_vault, referencedItemId) =>
        stored.some(
          (row) => row.referencedItemId === referencedItemId && row.eventType === "ITEM_CREATE",
        ),
      findByIdempotencyKey: async (_vault, key) =>
        stored.find((row) => row.idempotencyKey === key) ?? null,
      findItemPurgeEvent: async () => null,
      append: async () => {
        throw new Error("single append must not be used");
      },
      appendBatch: async (inputs) =>
        inputs.map((input) => {
          const existing = stored.find((row) => row.idempotencyKey === input.idempotencyKey);
          if (existing) return existing;
          insertCalls += 1;
          const row = {
            id: `e${stored.length + 1}`,
            vaultId: input.vaultId,
            actorId: input.actorId ?? null,
            eventType: input.eventType,
            encryptedPayload: input.encryptedPayload,
            payloadSchemaVersion: input.payloadSchemaVersion ?? 2,
            idempotencyKey: input.idempotencyKey ?? null,
            clientCreatedAt: input.clientCreatedAt ?? null,
            referencedItemId: input.referencedItemId ?? null,
            itemSoftDeleted: input.itemSoftDeleted ?? false,
            version: stored.length + 1,
            createdAt: "2026-01-01T00:00:00.000Z",
          };
          stored.push(row);
          return row;
        }),
    },
  });

  const input = {
    eventType: "ITEM_CREATE",
    encryptedBlob: mkBlob("batch"),
    baseVersion: 0,
    idempotencyKey,
    referencedItemId: itemId,
  };
  const first = await service.appendEvents(vaultId, userId, [input]);
  const second = await service.appendEvents(vaultId, userId, [{ ...input, baseVersion: 99 }]);
  assert.equal(insertCalls, 1);
  assert.equal(stored.length, 1);
  assert.equal(second[0]?.id, first[0]?.id);
  assert.equal(second[0]?.version, first[0]?.version);
});

test("appendEvents maps a batch version conflict to 409", async () => {
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000002",
        workspaceId: "1000000000000000001",
        name: "Vault",
        isPersonal: true,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => false,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async () => {
        throw new Error("not used");
      },
      appendBatch: async () => {
        throw new VersionConflictError(0, 4);
      },
    },
  });

  await assert.rejects(
    () =>
      service.appendEvents("1000000000000000002", "1000000000000000003", [
        {
          eventType: "ITEM_CREATE",
          encryptedBlob: mkBlob("x"),
          baseVersion: 0,
          idempotencyKey: testEntityId(),
          referencedItemId: testEntityId(),
        },
      ]),
    (error: unknown) =>
      error instanceof SyncServiceError &&
      error.code === "VERSION_MISMATCH" &&
      error.statusCode === 409,
  );
});

test("appendEvent ITEM_PURGE rejects when item is not in trash", async () => {
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000004",
        workspaceId: "1000000000000000001",
        name: "Shared",
        isPersonal: false,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => true,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async () => {
        throw new Error("should not append");
      },
      deleteByVaultAndReferencedItemId: async () => 0,
      deleteByVaultAndReferencedItemIdExcept: async () => 0,
    },
    softDeletes: {
      upsert: async () => {},
      remove: async () => {},
      exists: async () => false,
    },
  });

  await assert.rejects(
    () =>
      service.appendEvent("1000000000000000004", "1000000000000000003", {
        eventType: "ITEM_PURGE",
        encryptedBlob: mkBlob("x"),
        baseVersion: 1,
        idempotencyKey: testEntityId(),
        referencedItemId: TEST_ITEM_ID,
      }),
    (error: unknown) =>
      error instanceof SyncServiceError &&
      error.code === "SYNC_ITEM_NOT_IN_TRASH" &&
      error.statusCode === 409,
  );
});

test("appendEvent ITEM_PURGE keeps tombstone and purges prior history", async () => {
  let exceptCalls = 0;
  let softDeleteRemoves = 0;
  let purgedKeepId = "";
  const purgeKey = testEntityId();
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000004",
        workspaceId: "1000000000000000001",
        name: "Shared",
        isPersonal: false,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => true,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async (input) => ({
        id: "e-purge",
        vaultId: "1000000000000000004",
        actorId: "1000000000000000003",
        eventType: "ITEM_PURGE",
        encryptedPayload: input.encryptedPayload,
        payloadSchemaVersion: input.payloadSchemaVersion ?? 2,
        idempotencyKey: input.idempotencyKey ?? null,
        clientCreatedAt: null,
        referencedItemId: input.referencedItemId ?? null,
        itemSoftDeleted: input.itemSoftDeleted ?? null,
        version: 3,
        createdAt: "2026-01-01T00:00:00.000Z",
      }),
      deleteByVaultAndReferencedItemId: async () => 0,
      deleteByVaultAndReferencedItemIdExcept: async (_vaultId, _itemId, keepEventId) => {
        exceptCalls += 1;
        purgedKeepId = keepEventId;
        return 2;
      },
    },
    softDeletes: {
      upsert: async () => {},
      remove: async () => {
        softDeleteRemoves += 1;
      },
      exists: async () => true,
    },
  });

  const event = await service.appendEvent("1000000000000000004", "1000000000000000003", {
    eventType: "ITEM_PURGE",
    encryptedBlob: mkBlob("x"),
    baseVersion: 2,
    idempotencyKey: purgeKey,
    referencedItemId: TEST_ITEM_ID,
  });
  assert.equal(event.eventType, "ITEM_PURGE");
  assert.equal(event.itemSoftDeleted, false);
  assert.equal(exceptCalls, 1);
  assert.equal(purgedKeepId, "e-purge");
  assert.equal(softDeleteRemoves, 1);
});

test("appendEvent ITEM_PURGE rejects when ITEM_CREATE is missing", async () => {
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000004",
        workspaceId: "1000000000000000001",
        name: "Shared",
        isPersonal: false,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => false,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async () => {
        throw new Error("should not append");
      },
      deleteByVaultAndReferencedItemId: async () => 0,
      deleteByVaultAndReferencedItemIdExcept: async () => 0,
    },
    softDeletes: {
      upsert: async () => {},
      remove: async () => {},
      exists: async () => true,
    },
  });

  await assert.rejects(
    () =>
      service.appendEvent("1000000000000000004", "1000000000000000003", {
        eventType: "ITEM_PURGE",
        encryptedBlob: mkBlob("x"),
        baseVersion: 1,
        idempotencyKey: testEntityId(),
        referencedItemId: TEST_ITEM_ID,
      }),
    (error: unknown) =>
      error instanceof SyncServiceError &&
      error.code === "SYNC_ITEM_NOT_FOUND" &&
      error.statusCode === 404,
  );
});

test("appendEvent ITEM_PURGE is idempotent when tombstone already exists", async () => {
  const existing = {
    id: "e-purge-existing",
    vaultId: "1000000000000000004",
    actorId: "1000000000000000003",
    eventType: "ITEM_PURGE",
    encryptedPayload: new Uint8Array([1]),
    payloadSchemaVersion: 2,
    idempotencyKey: testEntityId(),
    clientCreatedAt: null,
    referencedItemId: TEST_ITEM_ID,
    itemSoftDeleted: false,
    version: 9,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  let appendCalls = 0;
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000004",
        workspaceId: "1000000000000000001",
        name: "Shared",
        isPersonal: false,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => false,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => existing,
      append: async () => {
        appendCalls += 1;
        throw new Error("should not append");
      },
      deleteByVaultAndReferencedItemIdExcept: async () => 0,
    },
    softDeletes: {
      upsert: async () => {},
      remove: async () => {},
      exists: async () => false,
    },
  });

  const event = await service.appendEvent("1000000000000000004", "1000000000000000003", {
    eventType: "ITEM_PURGE",
    encryptedBlob: mkBlob("retry"),
    baseVersion: 8,
    idempotencyKey: testEntityId(),
    referencedItemId: TEST_ITEM_ID,
  });
  assert.equal(event.id, "e-purge-existing");
  assert.equal(event.version, 9);
  assert.equal(appendCalls, 0);
});

test("appendEvents dedupes duplicate ITEM_PURGE for the same item in one batch", async () => {
  const itemId = TEST_ITEM_ID;
  let insertCalls = 0;
  let exceptCalls = 0;
  const service = new SyncService({
    vaults: {
      findById: async () => ({
        id: "1000000000000000004",
        workspaceId: "1000000000000000001",
        name: "Shared",
        isPersonal: false,
        ownerId: "1000000000000000003",
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => true,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async () => {
        throw new Error("single append must not be used");
      },
      appendBatch: async (inputs) => {
        insertCalls += inputs.length;
        return inputs.map((input, index) => ({
          id: `e-purge-${index}`,
          vaultId: input.vaultId,
          actorId: input.actorId ?? null,
          eventType: input.eventType,
          encryptedPayload: input.encryptedPayload,
          payloadSchemaVersion: input.payloadSchemaVersion ?? 2,
          idempotencyKey: input.idempotencyKey ?? null,
          clientCreatedAt: input.clientCreatedAt ?? null,
          referencedItemId: input.referencedItemId ?? null,
          itemSoftDeleted: input.itemSoftDeleted ?? false,
          version: 10 + index,
          createdAt: "2026-01-01T00:00:00.000Z",
        }));
      },
      deleteByVaultAndReferencedItemIdExcept: async () => {
        exceptCalls += 1;
        return 1;
      },
    },
    softDeletes: {
      upsert: async () => {},
      remove: async () => {},
      exists: async () => true,
    },
  });

  const results = await service.appendEvents("1000000000000000004", "1000000000000000003", [
    {
      eventType: "ITEM_PURGE",
      encryptedBlob: mkBlob("a"),
      baseVersion: 9,
      idempotencyKey: testEntityId(),
      referencedItemId: itemId,
    },
    {
      eventType: "ITEM_PURGE",
      encryptedBlob: mkBlob("b"),
      baseVersion: 10,
      idempotencyKey: testEntityId(),
      referencedItemId: itemId,
    },
  ]);
  assert.equal(insertCalls, 1);
  assert.equal(exceptCalls, 1);
  assert.equal(results.length, 2);
  assert.equal(results[0]!.id, results[1]!.id);
  assert.equal(results[0]!.eventType, "ITEM_PURGE");
});
