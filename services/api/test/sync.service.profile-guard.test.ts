import assert from "node:assert/strict";
import test from "node:test";

import {
  createFullAccessProfilePermissions,
  createSimpleProfilePermissions,
  type ProfilePermissions,
} from "@okkey/types";

import { SyncService, SyncServiceError } from "../src/sync/service.ts";
import type { VaultProfileWriteGuardRepository } from "../src/vault-profile-write-guard/repository.ts";
import { VaultProfileWriteGuardService } from "../src/vault-profile-write-guard/service.ts";
import { testEntityId } from "./test-entity-id.ts";

const VAULT_ID = "1000000000000000002";
const USER_ID = "1000000000000000003";
const OTHER_USER_ID = "1000000000000000004";

function mkBlob(payload = "x") {
  return {
    crypto_version: 2,
    algorithm: "opaque",
    payload: Buffer.from(payload).toString("base64"),
    meta: {},
  };
}

function ownScopePermissions(): ProfilePermissions {
  const permissions = createFullAccessProfilePermissions();
  return {
    ...permissions,
    entries: { ...permissions.entries, put: 2, delete: 2 },
  };
}

function setup(options: { permissions: ProfilePermissions; creators: Record<string, string> }) {
  const guardRepo: VaultProfileWriteGuardRepository = {
    findVaultProfile: async () => ({
      vaultId: VAULT_ID,
      workspaceId: "1000000000000000001",
      isPersonal: false,
      permissionsJson: options.permissions,
      hasProfileAssignment: true,
    }),
    findItemCreatorUserId: async (_vaultId, itemId) => options.creators[itemId] ?? null,
  };
  const guard = new VaultProfileWriteGuardService(guardRepo, {
    canManageVaultSettings: async () => false,
    canReadVault: async () => true,
  });

  const calls = { appendBatch: 0, append: 0 };
  const stored: Array<Record<string, unknown>> = [];
  const creatorsByItem = new Map<string, string>(Object.entries(options.creators));
  const service = new SyncService({
    vaults: {
      // The plan gate for shared-vault creates is out of scope here; the profile
      // guard uses its own repository above.
      findById: async () => ({
        id: VAULT_ID,
        workspaceId: "1000000000000000001",
        name: "Vault",
        isPersonal: true,
        ownerId: OTHER_USER_ID,
        cryptoVersion: 2,
        createdAt: "",
        updatedAt: "",
      }),
      canReadVault: async () => true,
    },
    events: {
      listAfterVersion: async () => [],
      hasItemCreateEvent: async (_vault, itemId) => creatorsByItem.has(itemId),
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async (input) => {
        calls.append += 1;
        const row = toRow(input, stored.length + 1);
        stored.push(row);
        return row as never;
      },
      appendBatch: async (inputs) => {
        calls.appendBatch += 1;
        return inputs.map((input) => {
          const row = toRow(input, stored.length + 1);
          stored.push(row);
          return row as never;
        });
      },
    },
    vaultProfileWriteGuard: guard,
  });
  return { service, calls, stored };
}

function toRow(
  input: {
    vaultId: string;
    actorId?: string | null;
    eventType: string;
    encryptedPayload: Uint8Array;
    payloadSchemaVersion?: number;
    idempotencyKey?: string;
    referencedItemId?: string | null;
    itemSoftDeleted?: boolean | null;
  },
  version: number,
) {
  return {
    id: `e${version}`,
    vaultId: input.vaultId,
    actorId: input.actorId ?? null,
    eventType: input.eventType,
    encryptedPayload: input.encryptedPayload,
    payloadSchemaVersion: input.payloadSchemaVersion ?? 2,
    idempotencyKey: input.idempotencyKey ?? null,
    clientCreatedAt: null,
    referencedItemId: input.referencedItemId ?? null,
    itemSoftDeleted: input.itemSoftDeleted ?? false,
    version,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

function update(itemId: string) {
  return {
    eventType: "ITEM_UPDATE",
    encryptedBlob: mkBlob("u"),
    baseVersion: 0,
    referencedItemId: itemId,
  };
}

function remove(itemId: string) {
  return {
    eventType: "ITEM_DELETE",
    encryptedBlob: mkBlob("d"),
    baseVersion: 0,
    referencedItemId: itemId,
  };
}

function create(itemId: string) {
  return {
    eventType: "ITEM_CREATE",
    encryptedBlob: mkBlob("c"),
    baseVersion: 0,
    referencedItemId: itemId,
    idempotencyKey: testEntityId(),
  };
}

function isForbidden(error: unknown): boolean {
  return (
    error instanceof SyncServiceError &&
    error.statusCode === 403 &&
    error.code === "PROFILE_PERMISSION_DENIED"
  );
}

test("appendEvents rejects ITEM_UPDATE for a read-only participant", async () => {
  const itemId = testEntityId();
  const { service, calls } = setup({
    permissions: createSimpleProfilePermissions(),
    creators: { [itemId]: USER_ID },
  });
  await assert.rejects(() => service.appendEvents(VAULT_ID, USER_ID, [update(itemId)]), isForbidden);
  assert.equal(calls.appendBatch, 0);
});

test("appendEvents rejects ITEM_CREATE and ITEM_DELETE for a read-only participant", async () => {
  const itemId = testEntityId();
  const { service, calls } = setup({
    permissions: createSimpleProfilePermissions(),
    creators: { [itemId]: USER_ID },
  });
  await assert.rejects(
    () => service.appendEvents(VAULT_ID, USER_ID, [create(testEntityId())]),
    isForbidden,
  );
  await assert.rejects(() => service.appendEvents(VAULT_ID, USER_ID, [remove(itemId)]), isForbidden);
  assert.equal(calls.appendBatch, 0);
});

test("appendEvents rejects own-scope update/delete of another user's item", async () => {
  const itemId = testEntityId();
  const { service, calls, stored } = setup({
    permissions: ownScopePermissions(),
    creators: { [itemId]: OTHER_USER_ID },
  });
  await assert.rejects(() => service.appendEvents(VAULT_ID, USER_ID, [update(itemId)]), isForbidden);
  await assert.rejects(() => service.appendEvents(VAULT_ID, USER_ID, [remove(itemId)]), isForbidden);
  assert.equal(calls.appendBatch, 0);
  assert.equal(stored.length, 0);
});

test("appendEvents rejects a mixed batch entirely and writes nothing", async () => {
  const ownItem = testEntityId();
  const otherItem = testEntityId();
  const { service, calls, stored } = setup({
    permissions: ownScopePermissions(),
    creators: { [ownItem]: USER_ID, [otherItem]: OTHER_USER_ID },
  });
  await assert.rejects(
    () => service.appendEvents(VAULT_ID, USER_ID, [update(ownItem), update(otherItem)]),
    isForbidden,
  );
  assert.equal(calls.appendBatch, 0);
  assert.equal(stored.length, 0);
});

test("appendEvents succeeds for a full write participant", async () => {
  const itemId = testEntityId();
  const { service, calls } = setup({
    permissions: createFullAccessProfilePermissions(),
    creators: { [itemId]: OTHER_USER_ID },
  });
  const result = await service.appendEvents(VAULT_ID, USER_ID, [update(itemId), remove(itemId)]);
  assert.equal(result.length, 2);
  assert.equal(calls.appendBatch, 1);
});

test("appendEvents lets an own-scope user update an item created earlier in the same batch", async () => {
  const newItem = testEntityId();
  const { service, calls } = setup({
    permissions: ownScopePermissions(),
    creators: {},
  });
  const result = await service.appendEvents(VAULT_ID, USER_ID, [create(newItem), update(newItem)]);
  assert.equal(result.length, 2);
  assert.equal(calls.appendBatch, 1);
});

test("appendEvent (single) is checked when the guard is injected", async () => {
  const itemId = testEntityId();
  const denied = setup({
    permissions: createSimpleProfilePermissions(),
    creators: { [itemId]: USER_ID },
  });
  await assert.rejects(() => denied.service.appendEvent(VAULT_ID, USER_ID, update(itemId)), isForbidden);
  assert.equal(denied.calls.append, 0);

  const allowed = setup({
    permissions: createFullAccessProfilePermissions(),
    creators: { [itemId]: USER_ID },
  });
  await allowed.service.appendEvent(VAULT_ID, USER_ID, update(itemId));
  assert.equal(allowed.calls.append, 1);
});
