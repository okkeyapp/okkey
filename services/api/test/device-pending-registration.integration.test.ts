import test from "node:test";
import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import { testEntityId } from "./test-entity-id.ts";
import { createApiApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { DeviceService } from "../src/device/service.ts";
import { SessionService } from "../src/session/service.ts";
import { MAX_PENDING_DEVICES_PER_ACCOUNT } from "../src/storage/repositories.ts";
import { createIntegrationStorage } from "./integration-env.ts";
import { hybridDeviceShareB64 } from "./hybrid-share-fixture.ts";
import {
  applyMigrations,
  cleanupUserData,
  createLoggerStub,
  registerUser,
} from "./two-factor-test-helpers.ts";

class MockResponse {
  statusCode = 200;
  writableEnded = false;
  body = "";

  setHeader(): void {}

  end(chunk?: string): void {
    if (chunk) {
      this.body += chunk;
    }
    this.writableEnded = true;
  }
}

const TRUSTED_FINGERPRINT = "f".repeat(64);

function publicKey(label: string): string {
  return Buffer.from(label).toString("base64");
}

function otherFingerprint(n: number): string {
  return n.toString(16).padStart(64, "a");
}

function registerBody(input: {
  fingerprint: string;
  publicKey: string;
  recoveryPending?: boolean;
}) {
  return {
    device_public_key: input.publicKey,
    device_share: hybridDeviceShareB64(7),
    device_fingerprint: input.fingerprint,
    device_name: "Browser",
    platform: "web",
    os_name: "Linux",
    os_version: "6",
    app_version: "web",
    client_type: "web_app",
    ...(input.recoveryPending ? { metadata: { recovery_pending: true } } : {}),
  };
}

type Handler = ReturnType<ReturnType<typeof createApiApp>["handler"]>;

async function dispatch(
  handler: Handler,
  method: string,
  url: string,
  token: string,
  body?: unknown,
  headers?: Record<string, string>,
): Promise<{ statusCode: number; json: Record<string, unknown> }> {
  const res = new MockResponse();
  await handler(
    {
      method,
      url,
      headers: {
        authorization: `Bearer ${token}`,
        "x-forwarded-for": "203.0.113.10",
        ...(headers ?? {}),
      },
      socket: { remoteAddress: "203.0.113.10" },
      body,
    } as IncomingMessage,
    res as unknown as ServerResponse,
  );
  return {
    statusCode: res.statusCode,
    json: res.body ? (JSON.parse(res.body) as Record<string, unknown>) : {},
  };
}

test("integration: recovery_pending replaces the pending row for the same fingerprint", async (t) => {
  const config = loadConfig();
  const storage = await createIntegrationStorage(t, config);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);
  const email = `pending-replace-${testEntityId()}@okkey.local`;
  const deviceService = new DeviceService({
    devices: storage.repositories.devices,
    config,
    users: storage.repositories.users,
    log: createLoggerStub(),
  });
  const sessionService = new SessionService({
    sessions: storage.repositories.sessions,
    config,
  });
  const handler = createApiApp(config, createLoggerStub(), {
    deviceService,
    sessionService,
  }).handler();

  t.after(async () => {
    try {
      await cleanupUserData(storage, email);
    } finally {
      await storage.close();
    }
  });

  const { userId } = await registerUser(storage, config, email);
  const trustedRows = await storage.postgres.query<{
    id: string;
    device_public_key: string;
  }>(
    `
      SELECT id, device_public_key
      FROM devices
      WHERE user_id = $1 AND status = 'trusted' AND device_fingerprint = $2
    `,
    [userId, TRUSTED_FINGERPRINT],
  );
  const trusted = trustedRows[0];
  assert.ok(trusted);

  const caller = await sessionService.createSession(userId);
  const other = await sessionService.createSession(userId);
  const first = await dispatch(
    handler,
    "POST",
    "/devices/register",
    caller.accessToken,
    registerBody({
      fingerprint: TRUSTED_FINGERPRINT,
      publicKey: publicKey("recovery-key-1"),
      recoveryPending: true,
    }),
  );
  assert.equal(first.statusCode, 200);
  assert.equal(first.json.status, "pending_approval");
  const firstPendingId = String(first.json.device_id);
  assert.notEqual(firstPendingId, trusted.id);

  // Attach another session outside bindDevice so replace cleanup can be asserted.
  // bindDevice itself refuses foreign sessions on a scoped pending recovery row.
  const otherHash = sessionService.hashAccessToken(other.accessToken);
  await storage.postgres.query(
    `
      UPDATE sessions
      SET device_id = $1::bigint
      WHERE token_hash = $2 AND user_id = $3::bigint
    `,
    [firstPendingId, otherHash, userId],
  );

  const second = await dispatch(
    handler,
    "POST",
    "/devices/register",
    caller.accessToken,
    registerBody({
      fingerprint: TRUSTED_FINGERPRINT,
      publicKey: publicKey("recovery-key-2"),
      recoveryPending: true,
    }),
  );
  assert.equal(second.statusCode, 200);
  assert.equal(second.json.status, "pending_approval");
  const secondPendingId = String(second.json.device_id);
  assert.notEqual(secondPendingId, firstPendingId);

  const third = await dispatch(
    handler,
    "POST",
    "/devices/register",
    caller.accessToken,
    registerBody({
      fingerprint: TRUSTED_FINGERPRINT,
      publicKey: publicKey("recovery-key-3"),
      recoveryPending: true,
    }),
  );
  assert.equal(third.statusCode, 200);
  const thirdPendingId = String(third.json.device_id);
  assert.notEqual(thirdPendingId, secondPendingId);

  const sameKey = await dispatch(
    handler,
    "POST",
    "/devices/register",
    caller.accessToken,
    registerBody({
      fingerprint: TRUSTED_FINGERPRINT,
      publicKey: publicKey("recovery-key-3"),
      recoveryPending: true,
    }),
  );
  assert.equal(sameKey.statusCode, 200);
  assert.equal(String(sameKey.json.device_id), thirdPendingId);

  const pending = await storage.postgres.query<{
    id: string;
    device_public_key: string;
    device_fingerprint: string;
  }>(
    `
      SELECT id, device_public_key, device_fingerprint
      FROM devices
      WHERE user_id = $1 AND status = 'pending'
    `,
    [userId],
  );
  assert.equal(pending.length, 1);
  assert.equal(pending[0]?.id, thirdPendingId);
  assert.equal(pending[0]?.device_fingerprint, TRUSTED_FINGERPRINT);
  assert.equal(pending[0]?.device_public_key, publicKey("recovery-key-3"));

  const trustedAfter = await storage.postgres.query<{ device_public_key: string }>(
    "SELECT device_public_key FROM devices WHERE id = $1",
    [trusted.id],
  );
  assert.equal(trustedAfter[0]?.device_public_key, trusted.device_public_key);

  const sessions = await storage.postgres.query<{ token_hash: string; device_id: string | null }>(
    "SELECT token_hash, device_id::text AS device_id FROM sessions WHERE user_id = $1",
    [userId],
  );
  const callerHash = sessionService.hashAccessToken(caller.accessToken);
  assert.equal(
    sessions.some((row) => row.token_hash === otherHash),
    false,
  );
  const callerRow = sessions.find((row) => row.token_hash === callerHash);
  assert.ok(callerRow);
  assert.equal(callerRow.device_id, thirdPendingId);

  const trustedSession = await sessionService.createSession(userId, { deviceId: trusted.id });
  const listed = await dispatch(handler, "GET", "/devices", trustedSession.accessToken);
  assert.equal(listed.statusCode, 200);
  const pendingList = listed.json.pending as Array<{ device_id: string; device_fingerprint: string }>;
  assert.equal(pendingList.length, 1);
  assert.equal(pendingList[0]?.device_id, thirdPendingId);
  assert.equal(pendingList[0]?.device_fingerprint, TRUSTED_FINGERPRINT);
});

test("integration: another session cannot attach to a pending recovery binding", async (t) => {
  const config = loadConfig();
  const storage = await createIntegrationStorage(t, config);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);
  const email = `pending-session-scope-${testEntityId()}@okkey.local`;
  const deviceService = new DeviceService({
    devices: storage.repositories.devices,
    config,
    users: storage.repositories.users,
    log: createLoggerStub(),
  });
  const sessionService = new SessionService({
    sessions: storage.repositories.sessions,
    config,
  });
  const handler = createApiApp(config, createLoggerStub(), {
    deviceService,
    sessionService,
  }).handler();

  t.after(async () => {
    try {
      await cleanupUserData(storage, email);
    } finally {
      await storage.close();
    }
  });

  const { userId } = await registerUser(storage, config, email);
  const trustedRows = await storage.postgres.query<{ id: string }>(
    `
      SELECT id
      FROM devices
      WHERE user_id = $1 AND status = 'trusted' AND device_fingerprint = $2
    `,
    [userId, TRUSTED_FINGERPRINT],
  );
  assert.ok(trustedRows[0]);

  const sessionA = await sessionService.createSession(userId);
  const sessionB = await sessionService.createSession(userId);
  const recoveryKey = publicKey("recovery-shared-key");

  const createdByA = await dispatch(
    handler,
    "POST",
    "/devices/register",
    sessionA.accessToken,
    registerBody({
      fingerprint: TRUSTED_FINGERPRINT,
      publicKey: recoveryKey,
      recoveryPending: true,
    }),
  );
  assert.equal(createdByA.statusCode, 200);
  assert.equal(createdByA.json.status, "pending_approval");
  const pendingId = String(createdByA.json.device_id);

  const owner = await storage.postgres.query<{
    creating_session_id: string | null;
    device_id: string | null;
  }>(
    `
      SELECT d.creating_session_id::text AS creating_session_id,
             s.device_id::text AS device_id
      FROM devices d
      JOIN sessions s ON s.token_hash = $1
      WHERE d.id = $2::bigint
    `,
    [sessionService.hashAccessToken(sessionA.accessToken), pendingId],
  );
  assert.ok(owner[0]?.creating_session_id);
  assert.equal(owner[0]?.device_id, pendingId);

  const reusedByB = await dispatch(
    handler,
    "POST",
    "/devices/register",
    sessionB.accessToken,
    registerBody({
      fingerprint: TRUSTED_FINGERPRINT,
      publicKey: recoveryKey,
      recoveryPending: true,
    }),
  );
  assert.equal(reusedByB.statusCode, 409);
  assert.equal(reusedByB.json.error, "DEVICE_PENDING_SESSION_MISMATCH");

  const boundByB = await storage.repositories.sessions.bindDevice({
    tokenHash: sessionService.hashAccessToken(sessionB.accessToken),
    userId,
    deviceId: pendingId,
  });
  assert.equal(boundByB, false);

  const afterB = await storage.postgres.query<{
    id: string;
    creating_session_id: string | null;
    device_id: string | null;
  }>(
    `
      SELECT d.id::text AS id,
             d.creating_session_id::text AS creating_session_id,
             s.device_id::text AS device_id
      FROM devices d
      LEFT JOIN sessions s ON s.token_hash = $1
      WHERE d.id = $2::bigint AND d.status = 'pending'
    `,
    [sessionService.hashAccessToken(sessionB.accessToken), pendingId],
  );
  assert.equal(afterB.length, 1);
  assert.equal(afterB[0]?.id, pendingId);
  assert.equal(afterB[0]?.creating_session_id, owner[0]?.creating_session_id);
  assert.equal(afterB[0]?.device_id, null);

  const sameSessionRetry = await dispatch(
    handler,
    "POST",
    "/devices/register",
    sessionA.accessToken,
    registerBody({
      fingerprint: TRUSTED_FINGERPRINT,
      publicKey: recoveryKey,
      recoveryPending: true,
    }),
  );
  assert.equal(sameSessionRetry.statusCode, 200);
  assert.equal(sameSessionRetry.json.status, "pending_approval");
  assert.equal(String(sameSessionRetry.json.device_id), pendingId);
});

test("integration: pending device cap returns DEVICE_PENDING_LIMIT", async (t) => {
  const config = loadConfig();
  const storage = await createIntegrationStorage(t, config);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);
  const email = `pending-limit-${testEntityId()}@okkey.local`;
  const deviceService = new DeviceService({
    devices: storage.repositories.devices,
    config,
    users: storage.repositories.users,
    log: createLoggerStub(),
  });
  const sessionService = new SessionService({
    sessions: storage.repositories.sessions,
    config,
  });
  const handler = createApiApp(config, createLoggerStub(), {
    deviceService,
    sessionService,
  }).handler();

  t.after(async () => {
    try {
      await cleanupUserData(storage, email);
    } finally {
      await storage.close();
    }
  });

  const { userId } = await registerUser(storage, config, email);
  const caller = await sessionService.createSession(userId);

  const first = await dispatch(
    handler,
    "POST",
    "/devices/register",
    caller.accessToken,
    registerBody({
      fingerprint: TRUSTED_FINGERPRINT,
      publicKey: publicKey("recovery-key-1"),
      recoveryPending: true,
    }),
  );
  assert.equal(first.statusCode, 200);
  const firstPendingId = String(first.json.device_id);

  for (let n = 1; n < MAX_PENDING_DEVICES_PER_ACCOUNT; n += 1) {
    const created = await dispatch(
      handler,
      "POST",
      "/devices/register",
      caller.accessToken,
      registerBody({
        fingerprint: otherFingerprint(n),
        publicKey: publicKey(`pending-key-${n}`),
      }),
    );
    assert.equal(created.statusCode, 200, `pending slot ${n}`);
    assert.equal(created.json.status, "pending_approval");
  }

  const overflow = await dispatch(
    handler,
    "POST",
    "/devices/register",
    caller.accessToken,
    registerBody({
      fingerprint: otherFingerprint(MAX_PENDING_DEVICES_PER_ACCOUNT + 1),
      publicKey: publicKey("pending-overflow"),
    }),
  );
  assert.equal(overflow.statusCode, 409);
  assert.equal(overflow.json.error, "DEVICE_PENDING_LIMIT");
  assert.equal(overflow.json.message, "pending device limit reached");
  assert.deepEqual(overflow.json.details, { limit: MAX_PENDING_DEVICES_PER_ACCOUNT });
  assert.equal(typeof overflow.json.requestId, "string");
  assert.ok(String(overflow.json.requestId).length > 0);

  const recoveryOverflow = await dispatch(
    handler,
    "POST",
    "/devices/register",
    caller.accessToken,
    registerBody({
      fingerprint: "c".repeat(64),
      publicKey: publicKey("recovery-overflow"),
      recoveryPending: true,
    }),
  );
  assert.equal(recoveryOverflow.statusCode, 409);
  assert.equal(recoveryOverflow.json.error, "DEVICE_PENDING_LIMIT");
  assert.equal(recoveryOverflow.json.message, "pending device limit reached");

  const replaced = await dispatch(
    handler,
    "POST",
    "/devices/register",
    caller.accessToken,
    registerBody({
      fingerprint: TRUSTED_FINGERPRINT,
      publicKey: publicKey("recovery-key-2"),
      recoveryPending: true,
    }),
  );
  assert.equal(replaced.statusCode, 200);
  assert.equal(replaced.json.status, "pending_approval");
  assert.notEqual(String(replaced.json.device_id), firstPendingId);

  const pending = await storage.postgres.query<{
    id: string;
    device_fingerprint: string;
    device_public_key: string;
  }>(
    `
      SELECT id, device_fingerprint, device_public_key
      FROM devices
      WHERE user_id = $1 AND status = 'pending'
    `,
    [userId],
  );
  assert.equal(pending.length, MAX_PENDING_DEVICES_PER_ACCOUNT);
  const forFingerprint = pending.filter((row) => row.device_fingerprint === TRUSTED_FINGERPRINT);
  assert.equal(forFingerprint.length, 1);
  assert.equal(forFingerprint[0]?.id, String(replaced.json.device_id));
  assert.equal(forFingerprint[0]?.device_public_key, publicKey("recovery-key-2"));
});

test("integration: raw device share is rejected and a rejected device clears its share", async (t) => {
  const config = loadConfig();
  const storage = await createIntegrationStorage(t, config);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);
  const email = `share-reject-${testEntityId()}@okkey.local`;
  const deviceService = new DeviceService({
    devices: storage.repositories.devices,
    config,
    users: storage.repositories.users,
    log: createLoggerStub(),
  });
  const sessionService = new SessionService({
    sessions: storage.repositories.sessions,
    config,
  });
  const handler = createApiApp(config, createLoggerStub(), {
    deviceService,
    sessionService,
  }).handler();

  t.after(async () => {
    try {
      await cleanupUserData(storage, email);
    } finally {
      await storage.close();
    }
  });

  const { userId } = await registerUser(storage, config, email);
  const trustedRows = await storage.postgres.query<{ id: string }>(
    `SELECT id FROM devices WHERE user_id = $1::bigint AND status = 'trusted'`,
    [userId],
  );
  const trusted = trustedRows[0];
  assert.ok(trusted);
  const approver = await sessionService.createSession(userId);
  const bound = await storage.repositories.sessions.bindDevice({
    tokenHash: sessionService.hashAccessToken(approver.accessToken),
    userId,
    deviceId: trusted.id,
  });
  assert.equal(bound, true);

  const raw = await dispatch(handler, "POST", "/devices/register", approver.accessToken, {
    ...registerBody({
      fingerprint: otherFingerprint(1),
      publicKey: publicKey("raw-share"),
    }),
    device_share: Buffer.alloc(32, 7).toString("base64"),
  });
  assert.equal(raw.statusCode, 400);
  assert.equal(raw.json.error, "DEVICE_BAD_REQUEST");
  assert.match(String(raw.json.message ?? ""), /hybrid X25519\+ML-KEM share envelope/u);

  const pendingSession = await sessionService.createSession(userId);
  const registered = await dispatch(
    handler,
    "POST",
    "/devices/register",
    pendingSession.accessToken,
    registerBody({
      fingerprint: otherFingerprint(2),
      publicKey: publicKey("wrapped-share"),
    }),
  );
  assert.equal(registered.statusCode, 200);
  const pendingId = String(registered.json.device_id);
  const rejected = await dispatch(
    handler,
    "POST",
    `/devices/${pendingId}/reject`,
    approver.accessToken,
    { reason: "not this device" },
    { "x-device-id": trusted.id },
  );
  assert.equal(rejected.statusCode, 200);
  assert.equal(rejected.json.status, "revoked");
  const rows = await storage.postgres.query<{ device_share: Buffer | null }>(
    `SELECT device_share FROM devices WHERE id = $1::bigint`,
    [pendingId],
  );
  // Placeholder share is kept so a later passkey approve can read wrap public keys.
  assert.ok(rows[0]?.device_share);
});
