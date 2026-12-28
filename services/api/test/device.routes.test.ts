import test from "node:test";
import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createApiApp } from "../src/app.ts";
import type { ApiConfig } from "../src/config.ts";
import { createTestApiConfig } from "./test-api-config.ts";
import {
  DeviceServiceError,
  type DeviceService,
  type RegisterDeviceInput,
} from "../src/device/service.ts";
import type { SessionService } from "../src/session/service.ts";

const DEVICE_A = "1234567890123456789";
const DEVICE_B = "1234567890123456790";

class MockResponse {
  statusCode = 200;
  writableEnded = false;
  body = "";
  private readonly headers = new Map<string, string>();

  setHeader(name: string, value: string): void {
    this.headers.set(name.toLowerCase(), value);
  }

  end(chunk?: string): void {
    if (chunk) {
      this.body += chunk;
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

const config: ApiConfig = createTestApiConfig();

function createDeviceServiceStub(overrides?: Partial<DeviceService>): DeviceService {
  return {
    registerDevice: async () => ({
      deviceId: "d1",
      status: "pending_approval",
    }),
    listDevices: async () => ({
      devices: [],
      pending: [],
      blocked: [],
    }),
    renameDevice: async () => ({
      deviceId: "d1",
      deviceName: "Renamed",
    }),
    revokeDevice: async () => ({
      deviceId: "d1",
      status: "revoked",
    }),
    approveDevice: async () => ({
      deviceId: "d1",
      status: "trusted",
    }),
    rejectDevice: async () => ({
      deviceId: "d1",
      status: "revoked",
    }),
    blockDevice: async () => ({
      deviceId: "d1",
      status: "blocked",
      blockedUntil: null,
    }),
    unblockDevice: async () => ({
      deviceId: "d1",
      status: "revoked",
    }),
    isSessionDeviceTrusted: async () => true,
    ...(overrides ?? {}),
  } as unknown as DeviceService;
}

function createSessionServiceStub(
  overrides?: Partial<SessionService>,
): SessionService {
  return {
    hashAccessToken: (token: string) => `hash:${token}`,
    mintAccessToken: () => "token",
    createSession: async () => ({
      accessToken: "token",
      expiresAt: new Date().toISOString(),
      scope: null,
    }),
    resolveAccessToken: async () => null,
    bindAccessTokenDevice: async () => {},
    revokeSessionsForDevice: async () => {},
    revokeAccessToken: async () => false,
    ...(overrides ?? {}),
  } as SessionService;
}

async function dispatch(input: {
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
  deviceService?: DeviceService;
  sessionService?: SessionService;
}) {
  const app = createApiApp(config, loggerStub(), {
    deviceService: input.deviceService ?? createDeviceServiceStub(),
    ...(input.sessionService ? { sessionService: input.sessionService } : {}),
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

function registerBody() {
  return {
    device_public_key: Buffer.from("pk").toString("base64"),
    device_share: Buffer.alloc(32, 5).toString("base64"),
    device_fingerprint: "a".repeat(64),
    device_name: "MacBook Pro",
    platform: "desktop",
    os_name: "macOS",
    os_version: "14.5",
    app_version: "1.0.0",
    client_type: "desktop",
  };
}

test("POST /devices/register requires x-user-id", async () => {
  const res = await dispatch({
    method: "POST",
    url: "/devices/register",
    body: registerBody(),
  });

  assert.equal(res.statusCode, 401);
  const payload = JSON.parse(res.body) as { error: string };
  assert.equal(payload.error, "AUTH_REQUIRED");
});

test("POST /devices/register validates required fields", async () => {
  const res = await dispatch({
    method: "POST",
    url: "/devices/register",
    headers: { "x-user-id": "u1" },
    body: { device_name: "Device" },
  });

  assert.equal(res.statusCode, 400);
  const payload = JSON.parse(res.body) as { error: string };
  assert.equal(payload.error, "DEVICE_BAD_REQUEST");
});

test("POST /devices/register returns trusted", async () => {
  const res = await dispatch({
    method: "POST",
    url: "/devices/register",
    headers: { "x-user-id": "u1", "x-forwarded-for": "10.0.0.1" },
    body: registerBody(),
    deviceService: createDeviceServiceStub({
      registerDevice: async () => ({ deviceId: "d1", status: "trusted" }),
    }),
  });

  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body) as { status: string; device_id: string };
  assert.equal(payload.status, "trusted");
  assert.equal(payload.device_id, "d1");
});

test("POST /devices/register returns pending_approval", async () => {
  const res = await dispatch({
    method: "POST",
    url: "/devices/register",
    headers: { "x-user-id": "u1", "x-forwarded-for": "10.0.0.1" },
    body: registerBody(),
    deviceService: createDeviceServiceStub({
      registerDevice: async () => ({ deviceId: "d2", status: "pending_approval" }),
    }),
  });

  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body) as { status: string; device_id: string };
  assert.equal(payload.status, "pending_approval");
  assert.equal(payload.device_id, "d2");
});

test("POST /devices/register forwards body locale for approval email", async () => {
  let capturedLocale: string | undefined;
  const res = await dispatch({
    method: "POST",
    url: "/devices/register",
    headers: {
      "x-user-id": "u1",
      "x-forwarded-for": "10.0.0.1",
      "accept-language": "ru-RU",
    },
    body: { ...registerBody(), locale: "en" },
    deviceService: createDeviceServiceStub({
      registerDevice: async (_userId, _ip, input) => {
        capturedLocale = input.locale;
        return { deviceId: "d3", status: "pending_approval" };
      },
    }),
  });

  assert.equal(res.statusCode, 200);
  assert.equal(capturedLocale, "en");
});

test("POST /devices/register maps service error codes", async () => {
  const res = await dispatch({
    method: "POST",
    url: "/devices/register",
    headers: { "x-user-id": "u1", "x-forwarded-for": "10.0.0.1" },
    body: registerBody(),
    deviceService: createDeviceServiceStub({
      registerDevice: async () => {
        throw new DeviceServiceError(
          "DEVICE_INVALID_PUBLIC_KEY",
          400,
          "invalid device_public_key",
        );
      },
    }),
  });

  assert.equal(res.statusCode, 400);
  const payload = JSON.parse(res.body) as { error: string };
  assert.equal(payload.error, "DEVICE_INVALID_PUBLIC_KEY");
});

test("POST /devices/register returns 409 when trusted fingerprint keys differ", async () => {
  let bound = false;
  const res = await dispatch({
    method: "POST",
    url: "/devices/register",
    headers: {
      authorization: "Bearer tok-conflict",
      "x-user-id": "u1",
      "x-forwarded-for": "10.0.0.1",
    },
    body: registerBody(),
    deviceService: createDeviceServiceStub({
      registerDevice: async () => {
        throw new DeviceServiceError(
          "DEVICE_FINGERPRINT_ALREADY_TRUSTED",
          409,
          "trusted device keys cannot be replaced",
          { device_id: "d-existing" },
        );
      },
    }),
    sessionService: createSessionServiceStub({
      resolveAccessToken: async () => ({
        userId: "u1",
        deviceId: null,
        scope: null,
        tokenHash: "hash:tok-conflict",
      }),
      bindAccessTokenDevice: async () => {
        bound = true;
        return true;
      },
    }),
  });

  assert.equal(res.statusCode, 409);
  const payload = JSON.parse(res.body) as {
    error: string;
    details?: Record<string, unknown>;
  };
  assert.equal(payload.error, "DEVICE_FINGERPRINT_ALREADY_TRUSTED");
  assert.deepEqual(payload.details, { device_id: "d-existing" });
  assert.equal(bound, false);
});

test("POST /devices/register returns DEVICE_PENDING_LIMIT", async () => {
  let bound = false;
  const res = await dispatch({
    method: "POST",
    url: "/devices/register",
    headers: {
      authorization: "Bearer tok-limit",
      "x-user-id": "u1",
      "x-forwarded-for": "10.0.0.1",
    },
    body: registerBody(),
    deviceService: createDeviceServiceStub({
      registerDevice: async () => {
        throw new DeviceServiceError(
          "DEVICE_PENDING_LIMIT",
          409,
          "pending device limit reached",
          { limit: 20 },
        );
      },
    }),
    sessionService: createSessionServiceStub({
      resolveAccessToken: async () => ({
        userId: "u1",
        deviceId: null,
        scope: null,
        tokenHash: "hash:tok-limit",
      }),
      bindAccessTokenDevice: async () => {
        bound = true;
        return true;
      },
    }),
  });

  assert.equal(res.statusCode, 409);
  const payload = JSON.parse(res.body) as {
    error: string;
    message: string;
    requestId: string;
    details: { limit: number };
  };
  assert.equal(payload.error, "DEVICE_PENDING_LIMIT");
  assert.equal(payload.message, "pending device limit reached");
  assert.equal(payload.details.limit, 20);
  assert.equal(typeof payload.requestId, "string");
  assert.ok(payload.requestId.length > 0);
  assert.equal(bound, false);
});

test("POST /devices/register forwards the caller token hash", async () => {
  let seenHash: string | undefined;
  let seenSessionId: string | undefined;
  const res = await dispatch({
    method: "POST",
    url: "/devices/register",
    headers: {
      authorization: "Bearer tok-register",
      "x-user-id": "u1",
    },
    body: {
      ...registerBody(),
      metadata: { recovery_pending: true },
    },
    deviceService: createDeviceServiceStub({
      registerDevice: async (_userId, _ip, input) => {
        seenHash = input.preserveSessionTokenHash;
        seenSessionId = input.creatingSessionId;
        return { deviceId: "d-pending", status: "pending_approval", created: true };
      },
    }),
    sessionService: createSessionServiceStub({
      resolveAccessToken: async () => ({
        userId: "u1",
        deviceId: null,
        scope: null,
        tokenHash: "hash:tok-register",
        sessionId: "1000000000000000001",
      }),
    }),
  });
  assert.equal(res.statusCode, 200);
  assert.equal(seenHash, "hash:tok-register");
  assert.equal(seenSessionId, "1000000000000000001");
});

test("POST /devices/:id/approve requires trusted approver headers", async () => {
  const res = await dispatch({
    method: "POST",
    url: "/devices/1000000000000000001/approve",
    headers: { "x-user-id": "u1" },
  });

  assert.equal(res.statusCode, 403);
  const payload = JSON.parse(res.body) as { error: string };
  assert.equal(payload.error, "DEVICE_APPROVAL_ACCESS_DENIED");
});

test("POST /devices/:id/approve returns trusted status", async () => {
  const res = await dispatch({
    method: "POST",
    url: "/devices/1000000000000000001/approve",
    headers: { "x-user-id": "u1", "x-device-id": "d-trusted" },
    deviceService: createDeviceServiceStub({
      approveDevice: async () => ({ deviceId: "d-pending", status: "trusted" }),
    }),
  });

  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body) as { status: string; device_id: string };
  assert.equal(payload.status, "trusted");
  assert.equal(payload.device_id, "d-pending");
});

test("POST /devices/:id/reject returns revoked status", async () => {
  const res = await dispatch({
    method: "POST",
    url: "/devices/1000000000000000001/reject",
    headers: { "x-user-id": "u1", "x-device-id": "d-trusted" },
    body: { reason: "unknown login" },
    deviceService: createDeviceServiceStub({
      rejectDevice: async () => ({ deviceId: "d-pending", status: "revoked" }),
    }),
  });

  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body) as { status: string; device_id: string };
  assert.equal(payload.status, "revoked");
  assert.equal(payload.device_id, "d-pending");
});

test("device approval routes map DEVICE_APPROVAL_EXPIRED", async () => {
  const res = await dispatch({
    method: "POST",
    url: "/devices/1000000000000000001/approve",
    headers: { "x-user-id": "u1", "x-device-id": "d-trusted" },
    deviceService: createDeviceServiceStub({
      approveDevice: async () => {
        throw new DeviceServiceError(
          "DEVICE_APPROVAL_EXPIRED",
          410,
          "device approval challenge expired",
        );
      },
    }),
  });

  assert.equal(res.statusCode, 410);
  const payload = JSON.parse(res.body) as { error: string };
  assert.equal(payload.error, "DEVICE_APPROVAL_EXPIRED");
});

test("GET /devices requires auth and returns list payload", async () => {
  const unauthorized = await dispatch({
    method: "GET",
    url: "/devices",
  });
  assert.equal(unauthorized.statusCode, 401);

  let seenFingerprint: string | null | undefined;
  const res = await dispatch({
    method: "GET",
    url: "/devices",
    headers: {
      "x-user-id": "u1",
      "x-device-fingerprint": "a".repeat(64),
    },
    deviceService: createDeviceServiceStub({
      listDevices: async (_userId, fingerprint) => {
        seenFingerprint = fingerprint;
        return {
          devices: [
            {
              deviceId: "d-trusted",
              deviceName: "Mac",
              deviceFingerprint: "a".repeat(64),
              status: "trusted",
              platform: "desktop",
              osName: "macOS",
              osVersion: "14",
              appVersion: "1.0.0",
              clientType: "web",
              ipAddress: "10.0.0.1",
              country: "Singapore",
              city: "Singapore",
              createdAt: "2026-01-01T00:00:00.000Z",
              lastSeenAt: "2026-01-01T00:00:00.000Z",
              approvedAt: "2026-01-01T00:00:00.000Z",
              isCurrent: true,
              approvalExpiresAt: null,
              blockedUntil: null,
            },
          ],
          pending: [
            {
              deviceId: "d-pending",
              deviceName: "Windows 11",
              deviceFingerprint: "b".repeat(64),
              status: "pending_approval",
              platform: "desktop",
              osName: "Windows",
              osVersion: "11",
              appVersion: "1.0.0",
              clientType: "desktop",
              ipAddress: "82.123.321.44",
              country: null,
              city: null,
              createdAt: "2026-01-01T00:00:00.000Z",
              lastSeenAt: null,
              approvedAt: null,
              isCurrent: false,
              approvalExpiresAt: "2026-01-01T00:01:00.000Z",
              blockedUntil: null,
            },
          ],
          blocked: [],
        };
      },
    }),
  });

  assert.equal(res.statusCode, 200);
  assert.equal(seenFingerprint, "a".repeat(64));
  const payload = JSON.parse(res.body) as {
    devices: Array<{ device_id: string; is_current: boolean; country: string | null }>;
    pending: Array<{ device_id: string; status: string; approval_expires_at: string }>;
  };
  assert.equal(payload.devices[0]?.device_id, "d-trusted");
  assert.equal(payload.devices[0]?.is_current, true);
  assert.equal(payload.devices[0]?.country, "Singapore");
  assert.equal(payload.pending[0]?.status, "pending_approval");
  assert.equal(payload.pending[0]?.approval_expires_at, "2026-01-01T00:01:00.000Z");
});

test("GET /devices accepts device_fingerprint query when header is absent", async () => {
  let seenFingerprint: string | null | undefined;
  const res = await dispatch({
    method: "GET",
    url: `/devices?device_fingerprint=${"a".repeat(64)}`,
    headers: {
      "x-user-id": "u1",
    },
    deviceService: createDeviceServiceStub({
      listDevices: async (_userId, fingerprint) => {
        seenFingerprint = fingerprint;
        return { devices: [], pending: [], blocked: [] };
      },
    }),
  });

  assert.equal(res.statusCode, 200);
  assert.equal(seenFingerprint, "a".repeat(64));
});

test("PATCH /devices/:id renames device", async () => {
  const res = await dispatch({
    method: "PATCH",
    url: "/devices/1000000000000000002",
    headers: { "x-user-id": "u1" },
    body: { device_name: "Office laptop" },
    deviceService: createDeviceServiceStub({
      renameDevice: async () => ({ deviceId: "d1", deviceName: "Office laptop" }),
    }),
  });
  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body) as { device_id: string; device_name: string };
  assert.equal(payload.device_name, "Office laptop");
});

test("POST /devices/:id/revoke revokes owned device", async () => {
  const res = await dispatch({
    method: "POST",
    url: `/devices/${DEVICE_A}/revoke`,
    headers: { "x-user-id": "u1" },
    body: { reason: "not now" },
    deviceService: createDeviceServiceStub({
      revokeDevice: async () => ({ deviceId: DEVICE_A, status: "revoked" }),
    }),
  });
  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body) as { device_id: string; status: string };
  assert.equal(payload.status, "revoked");
});

test("POST /devices/:id/revoke rejects invalid device id with 400", async () => {
  let revoked = false;
  const res = await dispatch({
    method: "POST",
    url: "/devices/abc/revoke",
    headers: { "x-user-id": "u1" },
    body: {},
    deviceService: createDeviceServiceStub({
      revokeDevice: async () => {
        revoked = true;
        return { deviceId: "abc", status: "revoked" };
      },
    }),
  });
  assert.equal(res.statusCode, 400);
  const payload = JSON.parse(res.body) as { error: string };
  assert.equal(payload.error, "INVALID_DEVICE_ID");
  assert.equal(revoked, false);
});

test("POST /devices/:id/revoke rejects oversized device id with 400", async () => {
  const huge = "9".repeat(20);
  const res = await dispatch({
    method: "POST",
    url: `/devices/${huge}/revoke`,
    headers: { "x-user-id": "u1" },
    body: {},
  });
  assert.equal(res.statusCode, 400);
  const payload = JSON.parse(res.body) as { error: string };
  assert.equal(payload.error, "INVALID_DEVICE_ID");
});

test("POST /devices/:id/revoke rejects revoking the caller device via header", async () => {
  let revoked = false;
  const res = await dispatch({
    method: "POST",
    url: `/devices/${DEVICE_A}/revoke`,
    headers: { "x-user-id": "u1", "x-device-id": DEVICE_A },
    body: {},
    deviceService: createDeviceServiceStub({
      revokeDevice: async () => {
        revoked = true;
        return { deviceId: DEVICE_A, status: "revoked" };
      },
    }),
  });
  assert.equal(res.statusCode, 403);
  const payload = JSON.parse(res.body) as { error: string };
  assert.equal(payload.error, "DEVICE_REVOKE_CURRENT_FORBIDDEN");
  assert.equal(revoked, false);
});

test("POST /devices/:id/revoke rejects revoking the session-bound device without header", async () => {
  let revoked = false;
  const res = await dispatch({
    method: "POST",
    url: `/devices/${DEVICE_A}/revoke`,
    headers: { authorization: "Bearer tok-1" },
    body: {},
    deviceService: createDeviceServiceStub({
      revokeDevice: async () => {
        revoked = true;
        return { deviceId: DEVICE_A, status: "revoked" };
      },
    }),
    sessionService: createSessionServiceStub({
      resolveAccessToken: async () => ({
        userId: "u1",
        deviceId: DEVICE_A,
        scope: null,
        tokenHash: "hash:tok-1",
      }),
    }),
  });
  assert.equal(res.statusCode, 403);
  const payload = JSON.parse(res.body) as { error: string };
  assert.equal(payload.error, "DEVICE_REVOKE_CURRENT_FORBIDDEN");
  assert.equal(revoked, false);
});

test("POST /devices/:id/revoke with sign_out ends the server session", async () => {
  const revokedDevices: string[] = [];
  const revokedSessionDevices: string[] = [];
  const revokedTokens: string[] = [];
  const res = await dispatch({
    method: "POST",
    url: `/devices/${DEVICE_A}/revoke`,
    headers: { authorization: "Bearer tok-signout" },
    body: { sign_out: true, reason: "signed out from extension" },
    deviceService: createDeviceServiceStub({
      revokeDevice: async (_userId, deviceId) => {
        revokedDevices.push(deviceId);
        return { deviceId, status: "revoked" };
      },
    }),
    sessionService: createSessionServiceStub({
      resolveAccessToken: async () => ({
        userId: "u1",
        deviceId: DEVICE_A,
        scope: null,
        tokenHash: "hash:tok-signout",
      }),
      revokeSessionsForDevice: async (_userId, deviceId) => {
        revokedSessionDevices.push(deviceId);
      },
      revokeAccessToken: async (token) => {
        revokedTokens.push(token);
        return true;
      },
    }),
  });
  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body) as { device_id: string; status: string };
  assert.equal(payload.device_id, DEVICE_A);
  assert.equal(payload.status, "revoked");
  assert.deepEqual(revokedDevices, [DEVICE_A]);
  assert.deepEqual(revokedSessionDevices, [DEVICE_A]);
  assert.deepEqual(revokedTokens, ["tok-signout"]);
});

test("POST /devices/:id/revoke of another device ends that device sessions", async () => {
  const revokedSessionDevices: string[] = [];
  const res = await dispatch({
    method: "POST",
    url: `/devices/${DEVICE_B}/revoke`,
    headers: { authorization: "Bearer tok-1" },
    body: { reason: "not now" },
    deviceService: createDeviceServiceStub({
      revokeDevice: async () => ({ deviceId: DEVICE_B, status: "revoked" }),
    }),
    sessionService: createSessionServiceStub({
      resolveAccessToken: async () => ({
        userId: "u1",
        deviceId: DEVICE_A,
        scope: null,
        tokenHash: "hash:tok-1",
      }),
      revokeSessionsForDevice: async (_userId, deviceId) => {
        revokedSessionDevices.push(deviceId);
      },
    }),
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(revokedSessionDevices, [DEVICE_B]);
});

test("POST /devices/:id/revoke with sign_out on another device keeps the caller session", async () => {
  const revokedSessionDevices: string[] = [];
  const revokedTokens: string[] = [];
  const res = await dispatch({
    method: "POST",
    url: `/devices/${DEVICE_B}/revoke`,
    headers: { authorization: "Bearer tok-approver" },
    body: { sign_out: true, reason: "not now" },
    deviceService: createDeviceServiceStub({
      revokeDevice: async () => ({ deviceId: DEVICE_B, status: "revoked" }),
    }),
    sessionService: createSessionServiceStub({
      resolveAccessToken: async () => ({
        userId: "u1",
        deviceId: DEVICE_A,
        scope: null,
        tokenHash: "hash:tok-approver",
      }),
      revokeSessionsForDevice: async (_userId, deviceId) => {
        revokedSessionDevices.push(deviceId);
      },
      revokeAccessToken: async (token) => {
        revokedTokens.push(token);
        return true;
      },
    }),
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(revokedSessionDevices, [DEVICE_B]);
  assert.deepEqual(revokedTokens, []);
});

test("POST /devices/:id/revoke still revokes a different device when caller header is set", async () => {
  const res = await dispatch({
    method: "POST",
    url: `/devices/${DEVICE_B}/revoke`,
    headers: { "x-user-id": "u1", "x-device-id": DEVICE_A },
    body: { reason: "not now" },
    deviceService: createDeviceServiceStub({
      revokeDevice: async () => ({ deviceId: DEVICE_B, status: "revoked" }),
    }),
  });
  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body) as { device_id: string; status: string };
  assert.equal(payload.device_id, DEVICE_B);
  assert.equal(payload.status, "revoked");
});

test("POST /devices/:id/bind-session rejects non-string share proof fields", async () => {
  const share = await dispatch({
    method: "POST",
    url: `/devices/${DEVICE_A}/bind-session`,
    headers: { authorization: "Bearer tok-1" },
    body: { challenge_id: "ch", share_proof: 1, new_device_public_key: "abc" },
  });
  assert.equal(share.statusCode, 400);
  assert.equal(JSON.parse(share.body).error, "DEVICE_BAD_REQUEST");

  const publicKey = await dispatch({
    method: "POST",
    url: `/devices/${DEVICE_A}/bind-session`,
    headers: { authorization: "Bearer tok-1" },
    body: { challenge_id: "ch", share_proof: "abc", new_device_public_key: { bad: true } },
  });
  assert.equal(publicKey.statusCode, 400);
  assert.equal(JSON.parse(publicKey.body).error, "DEVICE_BAD_REQUEST");
});

test("GET /devices returns no device rows for an unbound bearer even with a guessed fingerprint", async () => {
  const fingerprint = "web_app-chrome-linux-unknown";
  const res = await dispatch({
    method: "GET",
    url: `/devices?device_fingerprint=${encodeURIComponent(fingerprint)}`,
    headers: { authorization: "Bearer tok-unbound" },
    sessionService: createSessionServiceStub({
      resolveAccessToken: async () => ({
        userId: "u1",
        deviceId: null,
        scope: null,
        tokenHash: "hash:tok-unbound",
      }),
    }),
    deviceService: createDeviceServiceStub({
      listDevices: async () => ({
        devices: [
          {
            deviceId: "d-mine",
            deviceName: "This browser",
            deviceFingerprint: fingerprint,
            status: "trusted",
            platform: "web",
            osName: "Linux",
            osVersion: "unknown",
            appVersion: "web",
            clientType: "chrome",
            userAgent: "Mozilla/5.0 Chrome",
            ipAddress: "127.0.0.1",
            country: "SG",
            city: "Singapore",
            createdAt: "2026-01-01T00:00:00.000Z",
            lastSeenAt: "2026-01-02T00:00:00.000Z",
            approvedAt: "2026-01-01T00:00:00.000Z",
            isCurrent: true,
            approvalExpiresAt: null,
            blockedUntil: null,
          },
          {
            deviceId: "d-other",
            deviceName: "Work laptop",
            deviceFingerprint: "b".repeat(64),
            status: "trusted",
            platform: "web",
            osName: "macOS",
            osVersion: "14",
            appVersion: "web",
            clientType: "chrome",
            userAgent: "ua",
            ipAddress: "10.0.0.8",
            country: null,
            city: null,
            createdAt: "2026-01-01T00:00:00.000Z",
            lastSeenAt: null,
            approvedAt: null,
            isCurrent: false,
            approvalExpiresAt: null,
            blockedUntil: null,
          },
        ],
        pending: [
          {
            deviceId: "d-pending",
            deviceName: "Pending phone",
            deviceFingerprint: fingerprint,
            status: "pending_approval",
            platform: "web",
            osName: "Android",
            osVersion: "14",
            appVersion: "web",
            clientType: "chrome",
            userAgent: "ua",
            ipAddress: "10.0.0.9",
            country: null,
            city: null,
            createdAt: "2026-01-01T00:00:00.000Z",
            lastSeenAt: null,
            approvedAt: null,
            isCurrent: false,
            approvalExpiresAt: "2026-01-01T01:00:00.000Z",
            blockedUntil: null,
          },
        ],
        blocked: [
          {
            deviceId: "d-blocked",
            deviceName: "Blocked tablet",
            deviceFingerprint: fingerprint,
            status: "blocked",
            platform: "web",
            osName: "iOS",
            osVersion: "17",
            appVersion: "web",
            clientType: "safari",
            userAgent: "ua",
            ipAddress: "10.0.0.10",
            country: null,
            city: null,
            createdAt: "2026-01-01T00:00:00.000Z",
            lastSeenAt: null,
            approvedAt: null,
            isCurrent: false,
            approvalExpiresAt: null,
            blockedUntil: null,
          },
        ],
      }),
    }),
  });
  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body) as {
    devices: unknown[];
    pending: unknown[];
    blocked: unknown[];
  };
  assert.deepEqual(payload.devices, []);
  assert.deepEqual(payload.pending, []);
  assert.deepEqual(payload.blocked, []);
  assert.equal(res.body.includes("d-mine"), false);
  assert.equal(res.body.includes("127.0.0.1"), false);
  assert.equal(res.body.includes("Mozilla/5.0 Chrome"), false);
});

test("GET /devices for a trusted bound session still returns the full device list", async () => {
  const fingerprint = "web_app-chrome-linux-unknown";
  const res = await dispatch({
    method: "GET",
    url: `/devices?device_fingerprint=${encodeURIComponent(fingerprint)}`,
    headers: { authorization: "Bearer tok-bound" },
    sessionService: createSessionServiceStub({
      resolveAccessToken: async () => ({
        userId: "u1",
        deviceId: "d-mine",
        scope: null,
        tokenHash: "hash:tok-bound",
      }),
    }),
    deviceService: createDeviceServiceStub({
      listDevices: async () => ({
        devices: [
          {
            deviceId: "d-mine",
            deviceName: "This browser",
            deviceFingerprint: fingerprint,
            status: "trusted",
            platform: "web",
            osName: "Linux",
            osVersion: "unknown",
            appVersion: "web",
            clientType: "chrome",
            userAgent: "Mozilla/5.0 Chrome",
            ipAddress: "127.0.0.1",
            country: null,
            city: null,
            createdAt: "2026-01-01T00:00:00.000Z",
            lastSeenAt: null,
            approvedAt: null,
            isCurrent: true,
            approvalExpiresAt: null,
            blockedUntil: null,
          },
          {
            deviceId: "d-other",
            deviceName: "Work laptop",
            deviceFingerprint: "b".repeat(64),
            status: "trusted",
            platform: "web",
            osName: "macOS",
            osVersion: "14",
            appVersion: "web",
            clientType: "chrome",
            userAgent: "ua",
            ipAddress: "10.0.0.8",
            country: null,
            city: null,
            createdAt: "2026-01-01T00:00:00.000Z",
            lastSeenAt: null,
            approvedAt: null,
            isCurrent: false,
            approvalExpiresAt: null,
            blockedUntil: null,
          },
        ],
        pending: [],
        blocked: [],
      }),
    }),
  });
  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body) as { devices: Array<{ device_id: string }> };
  assert.deepEqual(
    payload.devices.map((device) => device.device_id),
    ["d-mine", "d-other"],
  );
});

test("GET /devices for a non-trusted bound session returns only that device", async () => {
  const trustedFingerprint = "a".repeat(64);
  const pendingFingerprint = "b".repeat(64);
  const row = (
    deviceId: string,
    fingerprint: string,
    status: "trusted" | "pending_approval" | "blocked",
  ) => ({
    deviceId,
    deviceName: deviceId,
    deviceFingerprint: fingerprint,
    status,
    platform: "web",
    osName: "macOS",
    osVersion: "14",
    appVersion: "web",
    clientType: "chrome",
    userAgent: "ua",
    ipAddress: "127.0.0.1",
    country: null,
    city: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    lastSeenAt: null,
    approvedAt: null,
    isCurrent: false,
    approvalExpiresAt: null,
    blockedUntil: null,
  });
  const listed = {
    devices: [row("d-trusted", trustedFingerprint, "trusted")],
    pending: [row("d-pending", pendingFingerprint, "pending_approval")],
    blocked: [row("d-blocked", "c".repeat(64), "blocked")],
  };

  async function listAs(deviceId: string) {
    const res = await dispatch({
      method: "GET",
      url: `/devices?device_fingerprint=${trustedFingerprint}`,
      headers: { authorization: "Bearer tok-bound" },
      sessionService: createSessionServiceStub({
        resolveAccessToken: async () => ({
          userId: "u1",
          deviceId,
          scope: null,
          tokenHash: "hash:tok-bound",
        }),
      }),
      deviceService: createDeviceServiceStub({
        listDevices: async () => listed,
      }),
    });
    assert.equal(res.statusCode, 200);
    return JSON.parse(res.body) as {
      devices: Array<{ device_id: string; device_fingerprint: string }>;
      pending: Array<{ device_id: string; device_fingerprint: string }>;
      blocked: Array<{ device_id: string; device_fingerprint: string }>;
    };
  }

  const pending = await listAs("d-pending");
  assert.deepEqual(
    pending.devices.map((device) => device.device_id),
    ["d-trusted"],
  );
  assert.equal(pending.devices[0]?.device_fingerprint, "");
  assert.deepEqual(
    pending.pending.map((device) => device.device_id),
    ["d-pending"],
  );
  assert.equal(pending.pending[0]?.device_fingerprint, pendingFingerprint);
  assert.deepEqual(pending.blocked, []);
  assert.equal(JSON.stringify(pending).includes(trustedFingerprint), false);

  const blocked = await listAs("d-blocked");
  assert.deepEqual(blocked.devices, []);
  assert.deepEqual(blocked.pending, []);
  assert.deepEqual(
    blocked.blocked.map((device) => device.device_id),
    ["d-blocked"],
  );

  const revoked = await listAs("d-revoked");
  assert.deepEqual(revoked.devices, []);
  assert.deepEqual(revoked.pending, []);
  assert.deepEqual(revoked.blocked, []);

  const trusted = await listAs("d-trusted");
  assert.deepEqual(
    trusted.devices.map((device) => device.device_id),
    ["d-trusted"],
  );
  assert.deepEqual(
    trusted.pending.map((device) => device.device_id),
    ["d-pending"],
  );
});

test("GET /devices approver view excludes extension devices but trusted sessions still see them", async () => {
  const row = (
    deviceId: string,
    status: "trusted" | "pending_approval",
    overrides: { deviceFingerprint?: string; appVersion?: string; clientType?: string } = {},
  ) => ({
    deviceId,
    deviceName: deviceId,
    deviceFingerprint: overrides.deviceFingerprint ?? "a".repeat(64),
    status,
    platform: "web",
    osName: "macOS",
    osVersion: "14",
    appVersion: overrides.appVersion ?? "web",
    clientType: overrides.clientType ?? "chrome",
    userAgent: "ua",
    ipAddress: "127.0.0.1",
    country: null,
    city: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    lastSeenAt: null,
    approvedAt: null,
    isCurrent: false,
    approvalExpiresAt: null,
    blockedUntil: null,
  });
  const listed = {
    devices: [
      row("d-web", "trusted"),
      // Renamed extension, browser client type, detected by the stored fingerprint.
      row("d-ext-fp", "trusted", { deviceFingerprint: "extension-chrome-macos-abc" }),
      // Detected by app_version only.
      row("d-ext-ver", "trusted", { appVersion: "extension", clientType: "firefox" }),
      // Detected by client_type only.
      row("d-ext-type", "trusted", { clientType: "extension" }),
    ],
    pending: [row("d-pending", "pending_approval", { deviceFingerprint: "b".repeat(64) })],
    blocked: [],
  };

  async function listAs(deviceId: string) {
    const res = await dispatch({
      method: "GET",
      url: `/devices?device_fingerprint=${"a".repeat(64)}`,
      headers: { authorization: "Bearer tok-bound" },
      sessionService: createSessionServiceStub({
        resolveAccessToken: async () => ({
          userId: "u1",
          deviceId,
          scope: null,
          tokenHash: "hash:tok-bound",
        }),
      }),
      deviceService: createDeviceServiceStub({ listDevices: async () => listed }),
    });
    assert.equal(res.statusCode, 200);
    return JSON.parse(res.body) as {
      devices: Array<{ device_id: string; device_fingerprint: string }>;
    };
  }

  const pending = await listAs("d-pending");
  assert.deepEqual(
    pending.devices.map((device) => device.device_id),
    ["d-web"],
  );
  assert.equal(pending.devices[0]?.device_fingerprint, "");

  const trusted = await listAs("d-web");
  assert.deepEqual(
    trusted.devices.map((device) => device.device_id),
    ["d-web", "d-ext-fp", "d-ext-ver", "d-ext-type"],
  );
});

test("GET /devices approver view is empty when only extension devices are trusted", async () => {
  const res = await dispatch({
    method: "GET",
    url: `/devices?device_fingerprint=${"a".repeat(64)}`,
    headers: { authorization: "Bearer tok-bound" },
    sessionService: createSessionServiceStub({
      resolveAccessToken: async () => ({
        userId: "u1",
        deviceId: "d-pending",
        scope: null,
        tokenHash: "hash:tok-bound",
      }),
    }),
    deviceService: createDeviceServiceStub({
      listDevices: async () => {
        const base = {
          deviceName: "Extension Chrome",
          platform: "web",
          osName: "macOS",
          osVersion: "14",
          userAgent: "ua",
          ipAddress: "127.0.0.1",
          country: null,
          city: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          lastSeenAt: null,
          approvedAt: null,
          isCurrent: false,
          approvalExpiresAt: null,
          blockedUntil: null,
        };
        return {
          devices: [
            {
              ...base,
              deviceId: "d-ext",
              deviceFingerprint: "extension-chrome-macos-abc",
              status: "trusted" as const,
              appVersion: "extension",
              clientType: "chrome",
            },
          ],
          pending: [
            {
              ...base,
              deviceId: "d-pending",
              deviceFingerprint: "b".repeat(64),
              status: "pending_approval" as const,
              appVersion: "web",
              clientType: "chrome",
            },
          ],
          blocked: [],
        };
      },
    }),
  });
  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body) as { devices: unknown[]; pending: unknown[] };
  assert.deepEqual(payload.devices, []);
  assert.equal(payload.pending.length, 1);
});

test("POST /devices/:id/bind-session without a signature is rejected", async () => {
  const res = await dispatch({
    method: "POST",
    url: `/devices/${DEVICE_A}/bind-session`,
    headers: { authorization: "Bearer tok-1", "x-user-id": "u1" },
    body: {},
  });
  assert.equal(res.statusCode, 400);
  const payload = JSON.parse(res.body) as { error: string };
  assert.equal(payload.error, "DEVICE_BAD_REQUEST");
});

test("POST /devices/register does not bind a blocked device", async () => {
  let bound = false;
  const res = await dispatch({
    method: "POST",
    url: "/devices/register",
    headers: { authorization: "Bearer tok-blocked", "x-user-id": "u1" },
    body: registerBody(),
    deviceService: createDeviceServiceStub({
      registerDevice: async () => ({
        deviceId: DEVICE_A,
        status: "blocked",
        blockedUntil: null,
      }),
    }),
    sessionService: createSessionServiceStub({
      resolveAccessToken: async () => ({
        userId: "u1",
        deviceId: null,
        scope: null,
        tokenHash: "hash",
      }),
      bindAccessTokenDevice: async () => {
        bound = true;
        return true;
      },
    }),
  });
  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body) as { status: string };
  assert.equal(payload.status, "blocked");
  assert.equal(bound, false);
});

test("POST /devices/register binds the access-token session to the device", async () => {
  const bound: Array<{ token: string; userId: string; deviceId: string }> = [];
  const res = await dispatch({
    method: "POST",
    url: "/devices/register",
    headers: {
      "x-user-id": "u1",
      authorization: "Bearer tok-register",
      "x-forwarded-for": "10.0.0.1",
    },
    body: registerBody(),
    deviceService: createDeviceServiceStub({
      registerDevice: async () => ({ deviceId: DEVICE_A, status: "trusted", created: true }),
    }),
    sessionService: createSessionServiceStub({
      resolveAccessToken: async () => ({
        userId: "u1",
        deviceId: null,
        scope: null,
        tokenHash: "hash:tok-register",
      }),
      bindAccessTokenDevice: async (token, userId, deviceId) => {
        bound.push({ token, userId, deviceId });
      },
    }),
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(bound, [{ token: "tok-register", userId: "u1", deviceId: DEVICE_A }]);
});

test("POST /devices/register rebinds an unbound session on pending update (reject→retry)", async () => {
  const bound: Array<{ token: string; userId: string; deviceId: string }> = [];
  const res = await dispatch({
    method: "POST",
    url: "/devices/register",
    headers: {
      "x-user-id": "u1",
      authorization: "Bearer tok-retry",
      "x-forwarded-for": "10.0.0.1",
    },
    body: registerBody(),
    deviceService: createDeviceServiceStub({
      // Same pending row after reopenRejected: created stays false.
      registerDevice: async () => ({
        deviceId: DEVICE_A,
        status: "pending_approval",
        created: false,
      }),
    }),
    sessionService: createSessionServiceStub({
      resolveAccessToken: async () => ({
        userId: "u1",
        deviceId: null,
        scope: null,
        tokenHash: "hash:tok-retry",
      }),
      bindAccessTokenDevice: async (token, userId, deviceId) => {
        bound.push({ token, userId, deviceId });
        return true;
      },
    }),
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(bound, [{ token: "tok-retry", userId: "u1", deviceId: DEVICE_A }]);
});

test("POST /devices/register does not rebind a session already bound to another device", async () => {
  let bound = false;
  const res = await dispatch({
    method: "POST",
    url: "/devices/register",
    headers: {
      "x-user-id": "u1",
      authorization: "Bearer tok-other",
      "x-forwarded-for": "10.0.0.1",
    },
    body: registerBody(),
    deviceService: createDeviceServiceStub({
      registerDevice: async () => ({
        deviceId: DEVICE_A,
        status: "pending_approval",
        created: false,
      }),
    }),
    sessionService: createSessionServiceStub({
      resolveAccessToken: async () => ({
        userId: "u1",
        deviceId: DEVICE_B,
        scope: null,
        tokenHash: "hash:tok-other",
      }),
      bindAccessTokenDevice: async () => {
        bound = true;
        return true;
      },
    }),
  });
  assert.equal(res.statusCode, 200);
  assert.equal(bound, false);
});

test("POST /devices/:id/revoke rejects a leading-zero device id without revoking", async () => {
  let revoked = false;
  const res = await dispatch({
    method: "POST",
    url: `/devices/0${DEVICE_A}/revoke`,
    headers: { authorization: "Bearer tok-1" },
    body: {},
    deviceService: createDeviceServiceStub({
      revokeDevice: async () => {
        revoked = true;
        return { deviceId: DEVICE_A, status: "revoked" };
      },
    }),
    sessionService: createSessionServiceStub({
      resolveAccessToken: async () => ({
        userId: "u1",
        deviceId: DEVICE_A,
        scope: null,
        tokenHash: "hash:tok-1",
      }),
    }),
  });
  assert.equal(res.statusCode, 400);
  const payload = JSON.parse(res.body) as { error: string };
  assert.equal(payload.error, "INVALID_DEVICE_ID");
  assert.equal(revoked, false);
});

test("POST /devices/:id/revoke rejects an unbound full session", async () => {
  let revoked = false;
  const res = await dispatch({
    method: "POST",
    url: `/devices/${DEVICE_A}/revoke`,
    headers: { authorization: "Bearer tok-unbound" },
    body: {},
    deviceService: createDeviceServiceStub({
      revokeDevice: async () => {
        revoked = true;
        return { deviceId: DEVICE_A, status: "revoked" };
      },
    }),
    sessionService: createSessionServiceStub({
      resolveAccessToken: async () => ({
        userId: "u1",
        deviceId: null,
        scope: null,
        tokenHash: "hash:tok-unbound",
      }),
    }),
  });
  assert.equal(res.statusCode, 403);
  const payload = JSON.parse(res.body) as { error: string };
  assert.equal(payload.error, "DEVICE_APPROVAL_ACCESS_DENIED");
  assert.equal(revoked, false);
});

test("POST /devices/:id/reject ends sessions bound to the pending device", async () => {
  const ended: string[] = [];
  const res = await dispatch({
    method: "POST",
    url: `/devices/${DEVICE_B}/reject`,
    headers: { "x-user-id": "u1", "x-device-id": DEVICE_A },
    body: { reason: "no" },
    deviceService: createDeviceServiceStub({
      rejectDevice: async () => ({ deviceId: DEVICE_B, status: "revoked" }),
    }),
    sessionService: createSessionServiceStub({
      revokeSessionsForDevice: async (_userId, deviceId) => {
        ended.push(deviceId);
      },
    }),
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(ended, [DEVICE_B]);
});

const NON_BOOLEAN_FLAG_VALUES: unknown[] = ["false", 1, {}, [], "", null];

type RegisterFlagField = "recovery_pending" | "reclaim_sole_trusted" | "claim_after_recovery";

function registerBodyWithFlag(
  field: RegisterFlagField,
  value: unknown,
  place: "metadata" | "top",
): Record<string, unknown> {
  if (place === "metadata") {
    return { ...registerBody(), metadata: { [field]: value } };
  }
  return { ...registerBody(), [field]: value };
}

interface RegisterCapture {
  statusCode: number;
  payload: { error?: string; message?: string; requestId?: string };
  input?: RegisterDeviceInput;
}

async function registerAndCapture(body: unknown): Promise<RegisterCapture> {
  let input: RegisterDeviceInput | undefined;
  const res = await dispatch({
    method: "POST",
    url: "/devices/register",
    headers: { "x-user-id": "u1", authorization: "Bearer tok-capture" },
    body,
    deviceService: createDeviceServiceStub({
      registerDevice: async (_userId, _ip, received) => {
        input = received;
        return { deviceId: "d1", status: "pending_approval" };
      },
    }),
    sessionService: createSessionServiceStub({
      resolveAccessToken: async () => ({
        userId: "u1",
        deviceId: null,
        scope: null,
        tokenHash: "hash:tok-capture",
        sessionId: "1000000000000000001",
      }),
    }),
  });
  return {
    statusCode: res.statusCode,
    payload: JSON.parse(res.body) as RegisterCapture["payload"],
    input,
  };
}

function assertBooleanFlagRejected(result: RegisterCapture, field: RegisterFlagField): void {
  assert.equal(result.statusCode, 400);
  assert.equal(result.payload.error, "DEVICE_BAD_REQUEST");
  assert.equal(result.payload.message, `${field} must be a boolean`);
  assert.equal(typeof result.payload.requestId, "string");
  assert.equal((result.payload.requestId ?? "").length > 0, true);
  assert.deepEqual(Object.keys(result.payload).sort(), ["error", "message", "requestId"]);
  assert.equal(result.input, undefined);
}

test("POST /devices/register rejects non-boolean recovery_pending", async () => {
  for (const value of NON_BOOLEAN_FLAG_VALUES) {
    for (const place of ["metadata", "top"] as const) {
      const result = await registerAndCapture(registerBodyWithFlag("recovery_pending", value, place));
      assertBooleanFlagRejected(result, "recovery_pending");
    }
  }

  const nullDoesNotFallThrough = await registerAndCapture({
    ...registerBody(),
    recovery_pending: true,
    metadata: { recovery_pending: null },
  });
  assertBooleanFlagRejected(nullDoesNotFallThrough, "recovery_pending");

  const invalidAlongsideClaim = await registerAndCapture({
    ...registerBody(),
    metadata: { claim_after_recovery: true, recovery_pending: "false" },
  });
  assertBooleanFlagRejected(invalidAlongsideClaim, "recovery_pending");

  const unauthenticated = await dispatch({
    method: "POST",
    url: "/devices/register",
    body: registerBodyWithFlag("recovery_pending", "false", "metadata"),
  });
  assert.equal(unauthenticated.statusCode, 400);
  const unauthenticatedPayload = JSON.parse(unauthenticated.body) as { error: string; message: string };
  assert.equal(unauthenticatedPayload.error, "DEVICE_BAD_REQUEST");
  assert.equal(unauthenticatedPayload.message, "recovery_pending must be a boolean");
});

test("POST /devices/register keeps recovery_pending true, false, and omitted behaviour", async () => {
  const metadataTrue = await registerAndCapture(
    registerBodyWithFlag("recovery_pending", true, "metadata"),
  );
  assert.equal(metadataTrue.statusCode, 200);
  assert.equal(metadataTrue.input?.recoveryPending, true);
  assert.equal(metadataTrue.input?.claimAfterRecovery, false);
  assert.equal(metadataTrue.input?.reclaimSoleTrusted, false);

  const metadataFalse = await registerAndCapture(
    registerBodyWithFlag("recovery_pending", false, "metadata"),
  );
  assert.equal(metadataFalse.statusCode, 200);
  assert.equal(metadataFalse.input?.recoveryPending, false);

  const topTrue = await registerAndCapture(registerBodyWithFlag("recovery_pending", true, "top"));
  assert.equal(topTrue.statusCode, 200);
  assert.equal(topTrue.input?.recoveryPending, true);

  const topFalse = await registerAndCapture(registerBodyWithFlag("recovery_pending", false, "top"));
  assert.equal(topFalse.statusCode, 200);
  assert.equal(topFalse.input?.recoveryPending, false);

  const omitted = await registerAndCapture(registerBody());
  assert.equal(omitted.statusCode, 200);
  assert.equal(omitted.input?.recoveryPending, false);
  assert.equal(omitted.input?.claimAfterRecovery, false);
  assert.equal(omitted.input?.reclaimSoleTrusted, false);

  const metadataWins = await registerAndCapture({
    ...registerBody(),
    recovery_pending: true,
    metadata: { recovery_pending: false },
  });
  assert.equal(metadataWins.statusCode, 200);
  assert.equal(metadataWins.input?.recoveryPending, false);

  const claimWithoutProof = await registerAndCapture({
    ...registerBody(),
    metadata: { claim_after_recovery: true, recovery_pending: true },
  });
  assert.equal(claimWithoutProof.statusCode, 403);
  assert.equal(claimWithoutProof.payload.error, "RECOVERY_PROOF_REQUIRED");
  assert.equal(claimWithoutProof.input, undefined);

  let provedInput: RegisterDeviceInput | undefined;
  const provedClaim = await dispatch({
    method: "POST",
    url: "/devices/register",
    headers: { authorization: "Bearer proved-token", "x-user-id": "u1" },
    body: {
      ...registerBody(),
      metadata: { claim_after_recovery: true, recovery_pending: true },
    },
    deviceService: createDeviceServiceStub({
      registerDevice: async (_userId, _ip, received) => {
        provedInput = received;
        return { deviceId: "d-proved", status: "pending_approval" };
      },
    }),
    sessionService: createSessionServiceStub({
      resolveAccessToken: async () => ({
        userId: "u1",
        deviceId: "proved-device",
        scope: null,
        tokenHash: "hash",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        recoveryProvedAt: new Date().toISOString(),
        recoveryChallenge: null,
        recoveryChallengeExpiresAt: null,
      }),
    }),
  });
  assert.equal(provedClaim.statusCode, 200);
  assert.equal(provedInput?.claimAfterRecovery, true);
  assert.equal(provedInput?.recoveryPending, false);
  assert.equal(provedInput?.provedDeviceId, "proved-device");
});

test("POST /devices/register rejects non-boolean reclaim_sole_trusted and claim_after_recovery", async () => {
  for (const field of ["reclaim_sole_trusted", "claim_after_recovery"] as const) {
    for (const value of NON_BOOLEAN_FLAG_VALUES) {
      for (const place of ["metadata", "top"] as const) {
        const result = await registerAndCapture(registerBodyWithFlag(field, value, place));
        assertBooleanFlagRejected(result, field);
      }
    }
  }
});

test("POST /devices/register rejects a non-string reclaim link field", async () => {
  const result = await registerAndCapture({
    ...registerBody(),
    metadata: { reclaim_sole_trusted: true, previous_device_id: 1 },
  });
  assert.equal(result.statusCode, 400);
  assert.equal(result.payload.error, "DEVICE_BAD_REQUEST");
  assert.equal(result.payload.message, "previous_device_id must be a string");
  assert.equal(result.input, undefined);
});

test("POST /devices/register forwards reclaim link fields and the bound session device", async () => {
  let input: RegisterDeviceInput | undefined;
  const res = await dispatch({
    method: "POST",
    url: "/devices/register",
    headers: { authorization: "Bearer reclaim-token" },
    body: {
      ...registerBody(),
      metadata: {
        reclaim_sole_trusted: true,
        previous_device_id: "42",
        previous_device_fingerprint: "AB".repeat(32),
      },
    },
    deviceService: createDeviceServiceStub({
      registerDevice: async (_userId, _ip, received) => {
        input = received;
        return { deviceId: "42", status: "trusted", created: true };
      },
    }),
    sessionService: createSessionServiceStub({
      resolveAccessToken: async () => ({
        userId: "u1",
        deviceId: "42",
        scope: null,
        tokenHash: "hash",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        recoveryProvedAt: null,
        recoveryChallenge: null,
        recoveryChallengeExpiresAt: null,
      }),
    }),
  });
  assert.equal(res.statusCode, 200);
  assert.equal(input?.reclaimSoleTrusted, true);
  assert.equal(input?.previousDeviceId, "42");
  assert.equal(input?.previousDeviceFingerprint, "AB".repeat(32));
  assert.equal(input?.sessionDeviceId, "42");
});

test("POST /devices/register keeps reclaim and claim boolean behaviour", async () => {
  const reclaimTrue = await registerAndCapture(
    registerBodyWithFlag("reclaim_sole_trusted", true, "metadata"),
  );
  assert.equal(reclaimTrue.statusCode, 200);
  assert.equal(reclaimTrue.input?.reclaimSoleTrusted, true);
  assert.equal(reclaimTrue.input?.recoveryPending, false);

  const reclaimFalse = await registerAndCapture(
    registerBodyWithFlag("reclaim_sole_trusted", false, "metadata"),
  );
  assert.equal(reclaimFalse.statusCode, 200);
  assert.equal(reclaimFalse.input?.reclaimSoleTrusted, false);

  const reclaimOmitted = await registerAndCapture(registerBody());
  assert.equal(reclaimOmitted.statusCode, 200);
  assert.equal(reclaimOmitted.input?.reclaimSoleTrusted, false);

  const claimFalse = await registerAndCapture(
    registerBodyWithFlag("claim_after_recovery", false, "metadata"),
  );
  assert.equal(claimFalse.statusCode, 200);
  assert.equal(claimFalse.input?.claimAfterRecovery, false);
  assert.equal(claimFalse.input?.recoveryPending, false);

  const claimOmitted = await registerAndCapture(registerBody());
  assert.equal(claimOmitted.input?.claimAfterRecovery, false);
});

test("POST /devices/:id/block ends sessions bound to the pending device", async () => {
  const ended: string[] = [];
  const res = await dispatch({
    method: "POST",
    url: `/devices/${DEVICE_B}/block`,
    headers: { "x-user-id": "u1", "x-device-id": DEVICE_A },
    body: { duration: "forever" },
    deviceService: createDeviceServiceStub({
      blockDevice: async () => ({
        deviceId: DEVICE_B,
        status: "blocked",
        blockedUntil: null,
      }),
    }),
    sessionService: createSessionServiceStub({
      revokeSessionsForDevice: async (_userId, deviceId) => {
        ended.push(deviceId);
      },
    }),
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(ended, [DEVICE_B]);
});

test("POST /devices/:id/block rejects the removed 1w duration", async () => {
  const res = await dispatch({
    method: "POST",
    url: `/devices/${DEVICE_B}/block`,
    headers: { "x-user-id": "u1", "x-device-id": DEVICE_A },
    body: { duration: "1w" },
  });
  assert.equal(res.statusCode, 400);
  const payload = JSON.parse(res.body) as { message?: string };
  assert.match(payload.message ?? "", /1h, 1d, forever/);
});

test("GET /devices/:id/share-delivery returns 200 with null when nothing is waiting", async () => {
  const res = await dispatch({
    method: "GET",
    url: `/devices/${DEVICE_A}/share-delivery`,
    headers: { "x-user-id": "u1", "x-device-id": DEVICE_A },
    deviceService: createDeviceServiceStub({
      readShareDelivery: async () => null,
    }),
  });

  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body) as {
    share_delivery_envelope: string | null;
    expires_at: string | null;
  };
  assert.equal(payload.share_delivery_envelope, null);
  assert.equal(payload.expires_at, null);
});

test("GET /devices/:id/share-delivery returns the envelope when present", async () => {
  const envelope = Buffer.from("sealed-share");
  const res = await dispatch({
    method: "GET",
    url: `/devices/${DEVICE_A}/share-delivery`,
    headers: { "x-user-id": "u1", "x-device-id": DEVICE_A },
    deviceService: createDeviceServiceStub({
      readShareDelivery: async () => ({
        envelope: Uint8Array.from(envelope),
        expiresAt: "2099-01-01T00:00:00.000Z",
      }),
    }),
  });

  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body) as {
    share_delivery_envelope: string | null;
    expires_at: string | null;
  };
  assert.equal(payload.share_delivery_envelope, envelope.toString("base64"));
  assert.equal(payload.expires_at, "2099-01-01T00:00:00.000Z");
});

test("GET /devices/:id/share-delivery rejects a different caller device", async () => {
  const res = await dispatch({
    method: "GET",
    url: `/devices/${DEVICE_A}/share-delivery`,
    headers: { "x-user-id": "u1", "x-device-id": DEVICE_B },
    deviceService: createDeviceServiceStub({
      readShareDelivery: async () => null,
    }),
  });

  assert.equal(res.statusCode, 403);
  const payload = JSON.parse(res.body) as { error: string };
  assert.equal(payload.error, "DEVICE_SHARE_DELIVERY_FORBIDDEN");
});
