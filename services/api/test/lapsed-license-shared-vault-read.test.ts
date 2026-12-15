/**
 * When a license / SaaS subscription has lapsed (`enterpriseLicenseLapsed: true`),
 * shared (non-personal) vaults stay readable for existing workspace members while
 * item create/update remain soft-locked with PLAN_LICENSE_LAPSED (402). Item delete stays allowed.
 *
 * Covers SyncService.listEvents / appendEvent and the HTTP GET/POST sync events routes
 * with a real SyncService (same harness style as storage-quota.routes.test.ts).
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { IncomingMessage, ServerResponse } from "node:http";

import {
  PLAN_LICENSE_LAPSED,
  PLAN_LICENSE_LAPSED_STATUS,
} from "../../../packages/types/src/plan-features.ts";

import { createApiApp } from "../src/app.ts";
import { SyncService, SyncServiceError } from "../src/sync/service.ts";
import { createTestApiConfig } from "./test-api-config.ts";

const WORKSPACE_ID = "1000000000000000200";
const SHARED_VAULT_ID = "1000000000000000201";
const MEMBER_USER_ID = "1000000000000000202";
const ITEM_ID = "1000000000000000203";
const EVENT_ID = "1000000000000000204";

class MockResponse {
  statusCode = 200;
  writableEnded = false;
  body = Buffer.alloc(0);

  setHeader(): void {}

  end(chunk?: string | Buffer): void {
    if (chunk) {
      const next = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      this.body = Buffer.concat([this.body, next]);
    }
    this.writableEnded = true;
  }
}

function loggerStub() {
  return {
    info(_message: string, _extra?: Record<string, unknown>) {},
    warn(_message: string, _extra?: Record<string, unknown>) {},
    error(_message: string, _extra?: Record<string, unknown>) {},
  };
}

function mkBlob(payload = "x", cryptoVersion = 2) {
  return {
    crypto_version: cryptoVersion,
    algorithm: "opaque",
    payload: Buffer.from(payload).toString("base64"),
    meta: {},
  };
}

function sharedVaultRecord() {
  return {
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
}

function workspaceRecord() {
  return {
    id: WORKSPACE_ID,
    name: "Workspace",
    ownerId: MEMBER_USER_ID,
    planTier: "ENTERPRISE",
    planCustomOverride: false,
    planFeatureOverrides: {},
    createdAt: "",
    updatedAt: "",
  };
}

function existingEvent() {
  return {
    id: EVENT_ID,
    vaultId: SHARED_VAULT_ID,
    actorId: MEMBER_USER_ID,
    eventType: "ITEM_CREATE" as const,
    encryptedPayload: new Uint8Array([1, 2, 3]),
    payloadSchemaVersion: 2,
    idempotencyKey: null,
    clientCreatedAt: null,
    referencedItemId: ITEM_ID,
    itemSoftDeleted: null,
    version: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

function lapsedConfig() {
  return createTestApiConfig({
    deploymentMode: "self_hosted",
    enterpriseModulesEnabled: true,
    enterpriseLicenseVerified: false,
    enterpriseLicenseLapsed: true,
  });
}

function createLapsedSharedVaultSyncService(options?: {
  listAfterVersion?: () => Promise<ReturnType<typeof existingEvent>[]>;
  appendThrows?: boolean;
}) {
  let appendCalled = false;
  const service = new SyncService({
    vaults: {
      findById: async () => sharedVaultRecord(),
      canReadVault: async () => true,
    },
    workspaces: {
      findById: async () => workspaceRecord(),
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
    config: lapsedConfig(),
    events: {
      listAfterVersion: async () =>
        options?.listAfterVersion ? options.listAfterVersion() : [existingEvent()],
      hasItemCreateEvent: async () => true,
      findByIdempotencyKey: async () => null,
      findItemPurgeEvent: async () => null,
      append: async () => {
        appendCalled = true;
        if (options?.appendThrows !== false) {
          throw new Error("append must not be reached while license is lapsed");
        }
        return {
          ...existingEvent(),
          id: "1000000000000000299",
          version: 2,
          eventType: "ITEM_UPDATE",
        };
      },
    },
  });
  return { service, wasAppendCalled: () => appendCalled };
}

async function dispatch(input: {
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
  syncService: SyncService;
}) {
  const app = createApiApp(lapsedConfig(), loggerStub(), {
    syncService: input.syncService,
  });
  const req = {
    method: input.method,
    url: input.url,
    headers: input.headers ?? {},
    body: input.body,
  } as IncomingMessage;
  const res = new MockResponse();
  await app.handler()(req, res as unknown as ServerResponse);
  return res;
}

function isLapseError(error: unknown): boolean {
  return (
    error instanceof SyncServiceError &&
    error.code === PLAN_LICENSE_LAPSED &&
    error.statusCode === PLAN_LICENSE_LAPSED_STATUS
  );
}

test("lapsed: SyncService.listEvents returns shared vault events for a member (read allowed)", async () => {
  const { service } = createLapsedSharedVaultSyncService();

  const events = await service.listEvents(SHARED_VAULT_ID, MEMBER_USER_ID, 0);

  assert.equal(events.length, 1);
  assert.equal(events[0]?.id, EVENT_ID);
  assert.equal(events[0]?.version, 1);
  assert.equal(events[0]?.vaultId, SHARED_VAULT_ID);
  assert.equal(events[0]?.referencedItemId, ITEM_ID);
  assert.equal(events[0]?.encryptedPayload, Buffer.from([1, 2, 3]).toString("base64"));
});

test("lapsed: SyncService shared vault read succeeds; content UPDATE denied; soft-delete/DELETE not lapsed", async () => {
  const { service, wasAppendCalled } = createLapsedSharedVaultSyncService();

  const events = await service.listEvents(SHARED_VAULT_ID, MEMBER_USER_ID, 0);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.id, EVENT_ID);

  await assert.rejects(
    () =>
      service.appendEvent(SHARED_VAULT_ID, MEMBER_USER_ID, {
        eventType: "ITEM_UPDATE",
        encryptedBlob: mkBlob("ITEM_UPDATE"),
        baseVersion: 1,
        referencedItemId: ITEM_ID,
      }),
    (error: unknown) => isLapseError(error),
    "content ITEM_UPDATE must be rejected with PLAN_LICENSE_LAPSED",
  );
  assert.equal(wasAppendCalled(), false, "storage append must not run for lapsed content UPDATE");

  // Soft-delete ITEM_UPDATE and ITEM_DELETE are allowed after lapse; append may still
  // fail for other reasons (soft-delete plumbing). Soft-lock must not be the cause.
  await assert.rejects(
    () =>
      service.appendEvent(SHARED_VAULT_ID, MEMBER_USER_ID, {
        eventType: "ITEM_UPDATE",
        encryptedBlob: mkBlob("ITEM_UPDATE_SOFT_DELETE"),
        baseVersion: 1,
        referencedItemId: ITEM_ID,
        itemSoftDeleted: true,
        itemDeletedAtMs: Date.now(),
      }),
    (error: unknown) => !isLapseError(error),
    "soft-delete ITEM_UPDATE must not be rejected with PLAN_LICENSE_LAPSED",
  );
  await assert.rejects(
    () =>
      service.appendEvent(SHARED_VAULT_ID, MEMBER_USER_ID, {
        eventType: "ITEM_DELETE",
        encryptedBlob: mkBlob("ITEM_DELETE"),
        baseVersion: 1,
        referencedItemId: ITEM_ID,
        itemDeletedAtMs: Date.now(),
      }),
    (error: unknown) => !isLapseError(error),
    "ITEM_DELETE must not be rejected with PLAN_LICENSE_LAPSED",
  );
});

test("lapsed: GET /vaults/:vaultId/events returns shared vault events (HTTP read path)", async () => {
  const { service } = createLapsedSharedVaultSyncService();

  const res = await dispatch({
    method: "GET",
    url: `/vaults/${SHARED_VAULT_ID}/events?afterVersion=0`,
    headers: { "x-user-id": MEMBER_USER_ID },
    syncService: service,
  });

  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body.toString()) as {
    error?: string;
    events: Array<{ id: string; version: number; vaultId: string }>;
    latestVersion: number;
  };
  assert.notEqual(payload.error, PLAN_LICENSE_LAPSED);
  assert.equal(payload.events.length, 1);
  assert.equal(payload.events[0]?.id, EVENT_ID);
  assert.equal(payload.events[0]?.vaultId, SHARED_VAULT_ID);
  assert.equal(payload.latestVersion, 1);
});

test("lapsed: HTTP shared vault read returns 200 while write returns 402 PLAN_LICENSE_LAPSED", async () => {
  const { service, wasAppendCalled } = createLapsedSharedVaultSyncService();

  const getRes = await dispatch({
    method: "GET",
    url: `/vaults/${SHARED_VAULT_ID}/events?afterVersion=0`,
    headers: { "x-user-id": MEMBER_USER_ID },
    syncService: service,
  });
  assert.equal(getRes.statusCode, 200);
  const getPayload = JSON.parse(getRes.body.toString()) as {
    error?: string;
    events: Array<{ id: string }>;
  };
  assert.equal(getPayload.error, undefined);
  assert.equal(getPayload.events[0]?.id, EVENT_ID);

  const postRes = await dispatch({
    method: "POST",
    url: `/vaults/${SHARED_VAULT_ID}/events`,
    headers: { "x-user-id": MEMBER_USER_ID },
    syncService: service,
    body: {
      eventType: "ITEM_UPDATE",
      encryptedBlob: mkBlob("update"),
      baseVersion: 1,
      referencedItemId: ITEM_ID,
    },
  });
  assert.equal(postRes.statusCode, PLAN_LICENSE_LAPSED_STATUS);
  const postPayload = JSON.parse(postRes.body.toString()) as { error: string };
  assert.equal(postPayload.error, PLAN_LICENSE_LAPSED);
  assert.equal(wasAppendCalled(), false);
});
