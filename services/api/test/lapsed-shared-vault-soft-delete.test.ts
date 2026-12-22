/**
 * After a license / SaaS subscription lapse, soft-delete must use ITEM_DELETE
 * (tombstone). Any ITEM_UPDATE — including itemSoftDeleted=true with a new blob —
 * returns 402 PLAN_LICENSE_LAPSED so content cannot be smuggled behind a soft-delete flag.
 * ITEM_PURGE (permanent delete from Recently deleted) stays allowed.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { PLAN_LICENSE_LAPSED, PLAN_LICENSE_LAPSED_STATUS } from "@okkey/types";

import { SyncService, SyncServiceError } from "../src/sync/service.ts";
import { evaluateSharedVaultItemWriteGate } from "../src/sync/shared-vault-item-write-gate.ts";
import { createTestApiConfig } from "./test-api-config.ts";

const WORKSPACE_ID = "1000000000000000100";
const SHARED_VAULT_ID = "1000000000000000005";
const MEMBER_USER_ID = "1000000000000000002";
const ITEM_ID = "1000000000000000201";

function mkBlob(payload = "x", cryptoVersion = 2) {
  return {
    crypto_version: cryptoVersion,
    algorithm: "opaque",
    payload: Buffer.from(payload).toString("base64"),
    meta: {},
  };
}

const sharedVault = {
  id: SHARED_VAULT_ID,
  workspaceId: WORKSPACE_ID,
  name: "Shared",
  description: "",
  icon: "",
  isPersonal: false,
  ownerId: MEMBER_USER_ID,
  cryptoVersion: 2,
  createdAt: "",
  updatedAt: "",
};

const workspace = {
  id: WORKSPACE_ID,
  name: "WS",
  ownerId: MEMBER_USER_ID,
  planTier: "ENTERPRISE",
  planCustomOverride: false,
  planFeatureOverrides: {},
  createdAt: "",
  updatedAt: "",
};

const lapsedRuntime = {
  deploymentMode: "self_hosted" as const,
  enterpriseModulesEnabled: true,
  enterpriseLicenseVerified: false,
  enterpriseLicenseLapsed: true,
};

function isLapseError(error: unknown): boolean {
  return (
    error instanceof SyncServiceError &&
    error.code === PLAN_LICENSE_LAPSED &&
    error.statusCode === PLAN_LICENSE_LAPSED_STATUS
  );
}

test("gate: ITEM_UPDATE with itemSoftDeleted=true is rejected after lapse (no content smuggle)", () => {
  const decision = evaluateSharedVaultItemWriteGate({
    vault: sharedVault,
    workspace,
    config: lapsedRuntime,
    eventType: "ITEM_UPDATE",
    itemSoftDeleted: true,
    alreadySoftDeleted: false,
  });
  assert.equal(decision.ok, false);
  if (!decision.ok) {
    assert.equal(decision.code, PLAN_LICENSE_LAPSED);
    assert.equal(decision.statusCode, PLAN_LICENSE_LAPSED_STATUS);
  }
});

test("gate: restore ITEM_UPDATE (itemSoftDeleted=false) is blocked as edit after lapse", () => {
  const decision = evaluateSharedVaultItemWriteGate({
    vault: sharedVault,
    workspace,
    config: lapsedRuntime,
    eventType: "ITEM_UPDATE",
    itemSoftDeleted: false,
    alreadySoftDeleted: true,
  });
  assert.equal(decision.ok, false);
  if (!decision.ok) {
    assert.equal(decision.code, PLAN_LICENSE_LAPSED);
  }
});

test("gate: ITEM_DELETE stays allowed after lapse (web soft-delete path)", () => {
  assert.equal(
    evaluateSharedVaultItemWriteGate({
      vault: sharedVault,
      workspace,
      config: lapsedRuntime,
      eventType: "ITEM_DELETE",
    }).ok,
    true,
  );
});

test("gate: ITEM_PURGE stays allowed after lapse", () => {
  assert.equal(
    evaluateSharedVaultItemWriteGate({
      vault: sharedVault,
      workspace,
      config: lapsedRuntime,
      eventType: "ITEM_PURGE",
    }).ok,
    true,
  );
});

function createLapsedSyncService(options?: { alreadySoftDeleted?: boolean }) {
  const softDeleted = new Set<string>(
    options?.alreadySoftDeleted === true ? [ITEM_ID] : [],
  );
  let appendCalled = false;
  let appendedEventType: string | null = null;
  let appendedPayload: string | null = null;
  const service = new SyncService({
    vaults: {
      findById: async () => sharedVault,
      canReadVault: async () => true,
    },
    workspaces: {
      findById: async () => workspace,
    },
    users: {
      findById: async () => ({
        id: MEMBER_USER_ID,
        email: "member@okkey.local",
        publicKey: "cHVibGljLWtleQ==",
        publicPqKey: "cHEta2V5",
        locale: "en",
        createdAt: "",
        updatedAt: "",
      }),
    },
    config: createTestApiConfig({
      deploymentMode: "self_hosted",
      enterpriseModulesEnabled: true,
      enterpriseLicenseVerified: false,
      enterpriseLicenseLapsed: true,
    }),
    softDeletes: {
      exists: async (_vaultId, itemId) => softDeleted.has(itemId),
      upsert: async ({ itemId }) => {
        softDeleted.add(itemId);
      },
      remove: async (_vaultId, itemId) => {
        softDeleted.delete(itemId);
      },
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async () => true,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      deleteByVaultAndReferencedItemIdExcept: async () => 0,
      append: async (input) => {
        appendCalled = true;
        appendedEventType = input.eventType;
        appendedPayload =
          typeof input.encryptedBlob?.payload === "string"
            ? input.encryptedBlob.payload
            : null;
        return {
          id: "1000000000000000299",
          vaultId: SHARED_VAULT_ID,
          actorId: MEMBER_USER_ID,
          eventType: input.eventType,
          encryptedPayload: new Uint8Array([1]),
          payloadSchemaVersion: 2,
          idempotencyKey: null,
          clientCreatedAt: null,
          referencedItemId: ITEM_ID,
          itemSoftDeleted: input.itemSoftDeleted ?? null,
          version: 2,
          createdAt: "2026-01-01T00:00:00.000Z",
        };
      },
    },
  });
  return {
    service,
    wasAppendCalled: () => appendCalled,
    appendedEventType: () => appendedEventType,
    appendedPayload: () => appendedPayload,
    softDeleted,
  };
}

test("SyncService lapsed: ITEM_UPDATE with itemSoftDeleted=true and new blob returns 402", async () => {
  const { service, wasAppendCalled } = createLapsedSyncService();

  await assert.rejects(
    () =>
      service.appendEvent(SHARED_VAULT_ID, MEMBER_USER_ID, {
        eventType: "ITEM_UPDATE",
        encryptedBlob: mkBlob("smuggle-edit"),
        baseVersion: 1,
        referencedItemId: ITEM_ID,
        itemSoftDeleted: true,
        itemDeletedAtMs: Date.now(),
      }),
    (error: unknown) => isLapseError(error),
  );
  assert.equal(wasAppendCalled(), false);
});

test("SyncService lapsed: content ITEM_UPDATE without soft-delete is rejected", async () => {
  const { service, wasAppendCalled } = createLapsedSyncService();

  await assert.rejects(
    () =>
      service.appendEvent(SHARED_VAULT_ID, MEMBER_USER_ID, {
        eventType: "ITEM_UPDATE",
        encryptedBlob: mkBlob("edit"),
        baseVersion: 1,
        referencedItemId: ITEM_ID,
      }),
    (error: unknown) => isLapseError(error),
  );
  assert.equal(wasAppendCalled(), false);
});

test("SyncService lapsed: restore ITEM_UPDATE is rejected as edit", async () => {
  const { service, wasAppendCalled } = createLapsedSyncService({ alreadySoftDeleted: true });

  await assert.rejects(
    () =>
      service.appendEvent(SHARED_VAULT_ID, MEMBER_USER_ID, {
        eventType: "ITEM_UPDATE",
        encryptedBlob: mkBlob("restore"),
        baseVersion: 1,
        referencedItemId: ITEM_ID,
        itemSoftDeleted: false,
      }),
    (error: unknown) => isLapseError(error),
  );
  assert.equal(wasAppendCalled(), false);
});

test("SyncService lapsed: ITEM_DELETE soft-delete succeeds (web Recently deleted path)", async () => {
  const { service, wasAppendCalled, appendedEventType, softDeleted } = createLapsedSyncService();

  const event = await service.appendEvent(SHARED_VAULT_ID, MEMBER_USER_ID, {
    eventType: "ITEM_DELETE",
    encryptedBlob: mkBlob("tombstone"),
    baseVersion: 1,
    referencedItemId: ITEM_ID,
    itemSoftDeleted: true,
    itemDeletedAtMs: Date.now(),
  });

  assert.equal(wasAppendCalled(), true);
  assert.equal(appendedEventType(), "ITEM_DELETE");
  assert.equal(event.itemSoftDeleted, true);
  assert.equal(softDeleted.has(ITEM_ID), true);
});

test("SyncService lapsed: ITEM_PURGE of a trashed item succeeds", async () => {
  const { service, wasAppendCalled, appendedEventType } = createLapsedSyncService({
    alreadySoftDeleted: true,
  });

  await service.appendEvent(SHARED_VAULT_ID, MEMBER_USER_ID, {
    eventType: "ITEM_PURGE",
    encryptedBlob: mkBlob("purge"),
    baseVersion: 1,
    referencedItemId: ITEM_ID,
    idempotencyKey: "1000000000000000301",
  });

  assert.equal(wasAppendCalled(), true);
  assert.equal(appendedEventType(), "ITEM_PURGE");
});
