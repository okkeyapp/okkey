import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { test } from "node:test";

import {
  createFullAccessProfilePermissions,
  createSimpleProfilePermissions,
  type ProfilePermissions,
} from "@okkey/types";

import {
  DEFAULT_JSON_BODY_MAX_BYTES,
  HttpApp,
  json,
  readJsonBodyLimited,
  rethrowIfRequestBodyTooLarge,
} from "../src/http.ts";
import { SYNC_EVENTS_BATCH_JSON_BODY_MAX_BYTES } from "../src/request-body-limits.ts";
import { createVaultProfileWriteGuardMiddleware } from "../src/vault-profile-write-guard/middleware.ts";
import type { VaultProfileWriteGuardRepository } from "../src/vault-profile-write-guard/repository.ts";
import { VaultProfileWriteGuardService } from "../src/vault-profile-write-guard/service.ts";

const VAULT_ID = "1000000000000000001";
const OWN_ITEM_ID = "1000000000000000002";
const OTHER_ITEM_ID = "1000000000000000003";
const NEW_ITEM_ID = "1000000000000000004";
const USER_ID = "2000000000000000001";
const OTHER_USER_ID = "2000000000000000002";

function mockReq(options: {
  method: string;
  url: string;
  body?: unknown;
  headers?: Record<string, string>;
}): IncomingMessage {
  const req = new EventEmitter() as IncomingMessage & {
    method: string;
    url: string;
    headers: Record<string, string>;
    body?: unknown;
  };
  req.method = options.method;
  req.url = options.url;
  req.headers = options.headers ?? {};
  if (options.body !== undefined) {
    req.body = options.body;
  }
  return req;
}

function mockRes(): ServerResponse & { statusCode: number; body: string } {
  const res = {
    statusCode: 200,
    body: "",
    writableEnded: false,
    headers: {} as Record<string, string>,
    setHeader(name: string, value: string) {
      this.headers[name] = value;
    },
    end(chunk?: string) {
      this.writableEnded = true;
      if (chunk) {
        this.body = chunk;
      }
    },
  };
  return res as unknown as ServerResponse & { statusCode: number; body: string };
}

function ownScopePermissions(): ProfilePermissions {
  const permissions = createFullAccessProfilePermissions();
  return {
    ...permissions,
    entries: { ...permissions.entries, put: 2, delete: 2 },
  };
}

function buildService(options: {
  permissions: ProfilePermissions;
  isPersonal?: boolean;
  creators?: Record<string, string>;
}): VaultProfileWriteGuardService {
  const repo: VaultProfileWriteGuardRepository = {
    findVaultProfile: async () => ({
      vaultId: VAULT_ID,
      workspaceId: "ws-1",
      isPersonal: options.isPersonal ?? false,
      permissionsJson: options.permissions,
      hasProfileAssignment: true,
    }),
    findItemCreatorUserId: async (_vaultId, itemId) => options.creators?.[itemId] ?? null,
  };
  return new VaultProfileWriteGuardService(repo, {
    canManageVaultSettings: async () => false,
    canReadVault: async () => true,
  });
}

function event(eventType: string, referencedItemId: string, extra: Record<string, unknown> = {}) {
  return {
    eventType,
    encryptedBlob: { crypto_version: 2, payload: "x" },
    baseVersion: 0,
    referencedItemId,
    ...extra,
  };
}

async function runBatch(
  service: VaultProfileWriteGuardService,
  body: unknown,
  headers?: Record<string, string>,
): Promise<{
  res: ReturnType<typeof mockRes>;
  handlerReached: boolean;
  handlerBody: unknown;
}> {
  const app = new HttpApp();
  app.use(createVaultProfileWriteGuardMiddleware(service, async () => USER_ID));
  const state = { handlerReached: false, handlerBody: undefined as unknown };
  app.route("POST", "/vaults/:vaultId/events/batch", async (ctx) => {
    state.handlerReached = true;
    // Mirrors the real batch route.
    try {
      state.handlerBody = await readJsonBodyLimited<unknown>(
        ctx.req,
        SYNC_EVENTS_BATCH_JSON_BODY_MAX_BYTES,
      );
    } catch (error) {
      rethrowIfRequestBodyTooLarge(error);
      json(ctx.res, 400, { error: "invalid json" });
      return;
    }
    json(ctx.res, 201, { ok: true });
  });
  const req = mockReq({
    method: "POST",
    url: `/vaults/${VAULT_ID}/events/batch`,
    body,
    headers,
  });
  const res = mockRes();
  await app.handler()(req, res);
  return { res, handlerReached: state.handlerReached, handlerBody: state.handlerBody };
}

function errorCode(res: { body: string }): string {
  return (JSON.parse(res.body) as { error: string }).error;
}

test("batch: read-only participant is denied for ITEM_UPDATE", async () => {
  const service = buildService({
    permissions: createSimpleProfilePermissions(),
    creators: { [OWN_ITEM_ID]: USER_ID },
  });
  const { res, handlerReached } = await runBatch(service, {
    events: [event("ITEM_UPDATE", OWN_ITEM_ID)],
  });
  assert.equal(handlerReached, false);
  assert.equal(res.statusCode, 403);
  assert.equal(errorCode(res), "PROFILE_PERMISSION_DENIED");
});

test("batch: read-only participant is denied for ITEM_CREATE and ITEM_DELETE", async () => {
  const service = buildService({
    permissions: createSimpleProfilePermissions(),
    creators: { [OWN_ITEM_ID]: USER_ID },
  });
  for (const events of [
    [event("ITEM_CREATE", NEW_ITEM_ID)],
    [event("ITEM_DELETE", OWN_ITEM_ID)],
  ]) {
    const { res, handlerReached } = await runBatch(service, { events });
    assert.equal(handlerReached, false);
    assert.equal(res.statusCode, 403);
    assert.equal(errorCode(res), "PROFILE_PERMISSION_DENIED");
  }
});

test("batch: own-scope participant cannot update or delete another user's item", async () => {
  const service = buildService({
    permissions: ownScopePermissions(),
    creators: { [OWN_ITEM_ID]: USER_ID, [OTHER_ITEM_ID]: OTHER_USER_ID },
  });
  for (const events of [
    [event("ITEM_UPDATE", OTHER_ITEM_ID)],
    [event("ITEM_DELETE", OTHER_ITEM_ID)],
  ]) {
    const { res, handlerReached } = await runBatch(service, { events });
    assert.equal(handlerReached, false);
    assert.equal(res.statusCode, 403);
    assert.equal(errorCode(res), "PROFILE_PERMISSION_DENIED");
  }
});

test("batch: own-scope participant can update an item they created", async () => {
  const service = buildService({
    permissions: ownScopePermissions(),
    creators: { [OWN_ITEM_ID]: USER_ID, [OTHER_ITEM_ID]: OTHER_USER_ID },
  });
  const { res, handlerReached } = await runBatch(service, {
    events: [event("ITEM_UPDATE", OWN_ITEM_ID)],
  });
  assert.equal(handlerReached, true);
  assert.equal(res.statusCode, 201);
});

test("batch: mixed allowed and denied events are rejected entirely", async () => {
  const service = buildService({
    permissions: ownScopePermissions(),
    creators: { [OWN_ITEM_ID]: USER_ID, [OTHER_ITEM_ID]: OTHER_USER_ID },
  });
  const { res, handlerReached } = await runBatch(service, {
    events: [event("ITEM_UPDATE", OWN_ITEM_ID), event("ITEM_UPDATE", OTHER_ITEM_ID)],
  });
  assert.equal(handlerReached, false);
  assert.equal(res.statusCode, 403);
  assert.equal(errorCode(res), "PROFILE_PERMISSION_DENIED");
});

test("batch: an event without eventType cannot skip checks for other events", async () => {
  const service = buildService({
    permissions: createSimpleProfilePermissions(),
    creators: { [OWN_ITEM_ID]: USER_ID },
  });
  const { res, handlerReached } = await runBatch(service, {
    events: [{ referencedItemId: OWN_ITEM_ID }, event("ITEM_UPDATE", OWN_ITEM_ID)],
  });
  assert.equal(handlerReached, false);
  assert.equal(res.statusCode, 403);
});

test("batch: full write participant passes through and handler can read the body", async () => {
  const service = buildService({
    permissions: createFullAccessProfilePermissions(),
    creators: { [OWN_ITEM_ID]: OTHER_USER_ID },
  });
  const body = {
    events: [event("ITEM_CREATE", NEW_ITEM_ID), event("ITEM_UPDATE", OWN_ITEM_ID)],
  };
  const { res, handlerReached, handlerBody } = await runBatch(service, body);
  assert.equal(handlerReached, true);
  assert.equal(res.statusCode, 201);
  assert.deepEqual(handlerBody, body);
});

test("batch: item created earlier in the same batch can be updated by its creator", async () => {
  const service = buildService({ permissions: ownScopePermissions() });
  const { res, handlerReached } = await runBatch(service, {
    events: [event("ITEM_CREATE", NEW_ITEM_ID), event("ITEM_UPDATE", NEW_ITEM_ID)],
  });
  assert.equal(handlerReached, true);
  assert.equal(res.statusCode, 201);
});

test("batch: malformed events pass through to the handler", async () => {
  const service = buildService({ permissions: createSimpleProfilePermissions() });
  for (const body of [{ events: [] }, { events: "x" }, { events: [1] }, {}]) {
    const { handlerReached } = await runBatch(service, body);
    assert.equal(handlerReached, true);
  }
});

test("batch: personal vault passes through", async () => {
  const service = buildService({
    permissions: createSimpleProfilePermissions(),
    isPersonal: true,
  });
  const { res, handlerReached } = await runBatch(service, {
    events: [event("ITEM_UPDATE", OWN_ITEM_ID)],
  });
  assert.equal(handlerReached, true);
  assert.equal(res.statusCode, 201);
});

test("batch: body larger than the batch limit is answered with 413 and never reaches the handler", async () => {
  const service = buildService({ permissions: createFullAccessProfilePermissions() });
  // No body is buffered: the declared Content-Length alone exceeds the limit.
  const { res, handlerReached } = await runBatch(service, undefined, {
    "content-length": String(SYNC_EVENTS_BATCH_JSON_BODY_MAX_BYTES + 1),
  });
  assert.equal(handlerReached, false);
  assert.equal(res.statusCode, 413);
  assert.equal(errorCode(res), "PAYLOAD_TOO_LARGE");
});

test("batch: valid body above the default JSON limit but within the batch limit is accepted", async () => {
  const service = buildService({
    permissions: createFullAccessProfilePermissions(),
    creators: { [OWN_ITEM_ID]: OTHER_USER_ID },
  });
  const body = {
    events: [
      event("ITEM_CREATE", NEW_ITEM_ID, {
        encryptedBlob: { crypto_version: 2, payload: "x".repeat(DEFAULT_JSON_BODY_MAX_BYTES + 1024) },
      }),
    ],
  };
  assert.ok(Buffer.byteLength(JSON.stringify(body)) > DEFAULT_JSON_BODY_MAX_BYTES);
  assert.ok(Buffer.byteLength(JSON.stringify(body)) <= SYNC_EVENTS_BATCH_JSON_BODY_MAX_BYTES);
  const { res, handlerReached, handlerBody } = await runBatch(service, body);
  assert.equal(handlerReached, true);
  assert.equal(res.statusCode, 201);
  assert.deepEqual(handlerBody, body);
});
