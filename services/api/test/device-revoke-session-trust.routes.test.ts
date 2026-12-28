import test from "node:test";
import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createApiApp } from "../src/app.ts";
import type { ApiConfig } from "../src/config.ts";
import { createTestApiConfig } from "./test-api-config.ts";
import type { DeviceService } from "../src/device/service.ts";
import type { SessionService } from "../src/session/service.ts";

const DEVICE_PENDING = "1234567890123456789";
const DEVICE_TRUSTED = "1234567890123456790";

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

const logger = {
  info(_message: string, _extra?: Record<string, unknown>) {},
  warn(_message: string, _extra?: Record<string, unknown>) {},
  error(_message: string, _extra?: Record<string, unknown>) {},
};

const config: ApiConfig = createTestApiConfig();

type Calls = {
  revokedDevices: string[];
  revokedSessionDevices: string[];
  revokedTokens: string[];
};

async function revoke(input: {
  targetDeviceId: string;
  sessionDeviceId: string | null;
  trustedDeviceIds: string[];
  body?: Record<string, unknown>;
  extraHeaders?: Record<string, string>;
}): Promise<{ res: MockResponse; calls: Calls }> {
  const calls: Calls = { revokedDevices: [], revokedSessionDevices: [], revokedTokens: [] };
  const deviceService = {
    isSessionDeviceTrusted: async (_userId: string, deviceId: string) =>
      input.trustedDeviceIds.includes(deviceId),
    revokeDevice: async (_userId: string, deviceId: string) => {
      calls.revokedDevices.push(deviceId);
      return { deviceId, status: "revoked" };
    },
  } as unknown as DeviceService;
  const sessionService = {
    resolveAccessToken: async () => ({
      userId: "u1",
      deviceId: input.sessionDeviceId,
      scope: null,
      tokenHash: "hash:tok",
    }),
    revokeSessionsForDevice: async (_userId: string, deviceId: string) => {
      calls.revokedSessionDevices.push(deviceId);
    },
    revokeAccessToken: async (token: string) => {
      calls.revokedTokens.push(token);
      return true;
    },
  } as unknown as SessionService;

  const app = createApiApp(config, logger, { deviceService, sessionService });
  const req = {
    method: "POST",
    url: `/devices/${input.targetDeviceId}/revoke`,
    headers: { authorization: "Bearer tok", ...(input.extraHeaders ?? {}) },
    body: input.body ?? {},
  } as IncomingMessage;
  const res = new MockResponse();
  await app.handler()(req, res as unknown as ServerResponse);
  return { res, calls };
}

function errorCode(res: MockResponse): string {
  return (JSON.parse(res.body) as { error: string }).error;
}

function assertNothingRevoked(calls: Calls): void {
  assert.deepEqual(calls.revokedDevices, []);
  assert.deepEqual(calls.revokedSessionDevices, []);
  assert.deepEqual(calls.revokedTokens, []);
}

test("pending session device cannot revoke another device", async () => {
  for (const body of [{}, { sign_out: true }]) {
    const { res, calls } = await revoke({
      targetDeviceId: DEVICE_TRUSTED,
      sessionDeviceId: DEVICE_PENDING,
      trustedDeviceIds: [DEVICE_TRUSTED],
      body,
    });
    assert.equal(res.statusCode, 403);
    assert.equal(errorCode(res), "DEVICE_APPROVAL_ACCESS_DENIED");
    assertNothingRevoked(calls);
  }
});

test("unbound full session with sign_out cannot revoke another device", async () => {
  const { res, calls } = await revoke({
    targetDeviceId: DEVICE_TRUSTED,
    sessionDeviceId: null,
    trustedDeviceIds: [DEVICE_TRUSTED],
    body: { sign_out: true },
  });
  assert.equal(res.statusCode, 403);
  assert.equal(errorCode(res), "DEVICE_APPROVAL_ACCESS_DENIED");
  assertNothingRevoked(calls);
});

test("pending session device can sign itself out with sign_out", async () => {
  const { res, calls } = await revoke({
    targetDeviceId: DEVICE_PENDING,
    sessionDeviceId: DEVICE_PENDING,
    trustedDeviceIds: [],
    body: { sign_out: true },
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(calls.revokedDevices, [DEVICE_PENDING]);
  assert.deepEqual(calls.revokedSessionDevices, [DEVICE_PENDING]);
  assert.deepEqual(calls.revokedTokens, ["tok"]);
});

test("pending session device cannot revoke itself without sign_out", async () => {
  const { res, calls } = await revoke({
    targetDeviceId: DEVICE_PENDING,
    sessionDeviceId: DEVICE_PENDING,
    trustedDeviceIds: [],
    body: {},
  });
  assert.equal(res.statusCode, 403);
  assert.equal(errorCode(res), "DEVICE_APPROVAL_ACCESS_DENIED");
  assertNothingRevoked(calls);
});

test("untrusted session cannot claim another device through X-Device-Id", async () => {
  const { res, calls } = await revoke({
    targetDeviceId: DEVICE_TRUSTED,
    sessionDeviceId: DEVICE_PENDING,
    trustedDeviceIds: [DEVICE_TRUSTED],
    body: { sign_out: true },
    extraHeaders: { "x-device-id": DEVICE_TRUSTED },
  });
  assert.equal(res.statusCode, 403);
  assert.equal(errorCode(res), "DEVICE_APPROVAL_ACCESS_DENIED");
  assertNothingRevoked(calls);
});

test("unbound session cannot claim a device through X-Device-Id", async () => {
  const { res, calls } = await revoke({
    targetDeviceId: DEVICE_TRUSTED,
    sessionDeviceId: null,
    trustedDeviceIds: [DEVICE_TRUSTED],
    body: { sign_out: true },
    extraHeaders: { "x-device-id": DEVICE_TRUSTED },
  });
  assert.equal(res.statusCode, 403);
  assert.equal(errorCode(res), "DEVICE_APPROVAL_ACCESS_DENIED");
  assertNothingRevoked(calls);
});

test("trusted session device revokes another device and keeps its own session", async () => {
  const { res, calls } = await revoke({
    targetDeviceId: DEVICE_PENDING,
    sessionDeviceId: DEVICE_TRUSTED,
    trustedDeviceIds: [DEVICE_TRUSTED],
    body: { sign_out: true },
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(calls.revokedDevices, [DEVICE_PENDING]);
  assert.deepEqual(calls.revokedSessionDevices, [DEVICE_PENDING]);
  assert.deepEqual(calls.revokedTokens, []);
});

test("trusted session device cannot revoke its current device without sign_out", async () => {
  const { res, calls } = await revoke({
    targetDeviceId: DEVICE_TRUSTED,
    sessionDeviceId: DEVICE_TRUSTED,
    trustedDeviceIds: [DEVICE_TRUSTED],
    body: {},
  });
  assert.equal(res.statusCode, 403);
  assert.equal(errorCode(res), "DEVICE_REVOKE_CURRENT_FORBIDDEN");
  assertNothingRevoked(calls);
});
