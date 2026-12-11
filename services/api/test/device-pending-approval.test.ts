import assert from "node:assert/strict";
import test from "node:test";

import {
  DEVICE_PENDING_APPROVAL_HOOK_TIMEOUT_MS,
  evaluateDevicePendingApprovalHooks,
  sanitizeDevicePendingApprovalUserAgent,
  type DevicePendingApprovalContext,
} from "../src/plugins/device-pending-approval.ts";
import type { ApiEnterprisePlugin } from "../src/plugins/types.ts";
import {
  DeviceService,
  type RegisterDeviceInput,
} from "../src/device/service.ts";
import { hybridDeviceShareB64 } from "./hybrid-share-fixture.ts";

const SAMPLE_CTX: DevicePendingApprovalContext = {
  userId: "u1",
  userEmail: "ada@example.com",
  organizationId: "ws-1",
  deviceId: "d-pending",
  deviceType: "desktop",
  deviceName: "MacBook Pro",
  ip: "203.0.113.10",
  userAgent: "OkkeyDesktop/1.0",
};

function createInput(overrides?: Partial<RegisterDeviceInput>): RegisterDeviceInput {
  return {
    deviceFingerprint: "a".repeat(64),
    devicePublicKey: Buffer.from("public-key").toString("base64"),
    deviceShare: hybridDeviceShareB64(5),
    deviceName: "MacBook Pro",
    platform: "desktop",
    osName: "macOS",
    osVersion: "14.5",
    appVersion: "1.0.0",
    clientType: "desktop",
    userAgent: "okkey-desktop/1.0.0",
    ...(overrides ?? {}),
  };
}

function createDeviceRecord(overrides?: Record<string, unknown>) {
  return {
    id: "d1",
    userId: "u1",
    deviceFingerprint: "a".repeat(64),
    deviceName: "MacBook Pro",
    devicePublicKey: Buffer.from("public-key").toString("base64"),
    deviceShare: Uint8Array.from(Buffer.from(hybridDeviceShareB64(5), "base64")),
    platform: "desktop",
    osName: "macOS",
    osVersion: "14.5",
    appVersion: "1.0.0",
    clientType: "desktop",
    userAgent: "ua",
    ipFirst: "127.0.0.1",
    ipLast: "127.0.0.1",
    status: "pending" as const,
    createdAt: "2026-01-01T00:00:00.000Z",
    lastSeenAt: null,
    approvedBy: null,
    approvedAt: null,
    rejectedAt: null,
    rejectionReason: null,
    revokedAt: null,
    blockedUntil: null,
    ...(overrides ?? {}),
  };
}

test("ApiEnterprisePlugin.onDevicePendingApproval is optional and typed", () => {
  const withoutHook: ApiEnterprisePlugin = {
    id: "core-only",
    register() {},
  };
  const withHook: ApiEnterprisePlugin = {
    id: "policy-plugin",
    register() {},
    onDevicePendingApproval(ctx) {
      assert.equal(typeof ctx.userId, "string");
      assert.equal(typeof ctx.deviceId, "string");
      return { approve: true };
    },
  };
  assert.equal(withoutHook.onDevicePendingApproval, undefined);
  assert.equal(typeof withHook.onDevicePendingApproval, "function");
});

test("sanitizeDevicePendingApprovalUserAgent truncates and rejects empty", () => {
  assert.equal(sanitizeDevicePendingApprovalUserAgent(null), null);
  assert.equal(sanitizeDevicePendingApprovalUserAgent("  "), null);
  assert.equal(sanitizeDevicePendingApprovalUserAgent("ok"), "ok");
  const long = "x".repeat(400);
  assert.equal(sanitizeDevicePendingApprovalUserAgent(long)?.length, 256);
});

test("evaluateDevicePendingApprovalHooks: no hooks → not approved", async () => {
  const approved = await evaluateDevicePendingApprovalHooks(SAMPLE_CTX, {
    plugins: [{ id: "no-hook", register() {} } as ApiEnterprisePlugin],
  });
  assert.equal(approved, false);
});

test("evaluateDevicePendingApprovalHooks: approve true wins", async () => {
  const approved = await evaluateDevicePendingApprovalHooks(SAMPLE_CTX, {
    plugins: [
      {
        id: "deny",
        onDevicePendingApproval() {
          return { approve: false };
        },
      },
      {
        id: "allow",
        onDevicePendingApproval() {
          return { approve: true };
        },
      },
    ],
  });
  assert.equal(approved, true);
});

test("evaluateDevicePendingApprovalHooks: false / undefined → not approved", async () => {
  assert.equal(
    await evaluateDevicePendingApprovalHooks(SAMPLE_CTX, {
      plugins: [
        {
          id: "false",
          onDevicePendingApproval() {
            return { approve: false };
          },
        },
      ],
    }),
    false,
  );
  assert.equal(
    await evaluateDevicePendingApprovalHooks(SAMPLE_CTX, {
      plugins: [
        {
          id: "void",
          onDevicePendingApproval() {
            return undefined;
          },
        },
      ],
    }),
    false,
  );
});

test("evaluateDevicePendingApprovalHooks: throw is fail-closed and logged", async () => {
  const warnings: Array<{ message: string; meta?: Record<string, unknown> }> = [];
  const approved = await evaluateDevicePendingApprovalHooks(SAMPLE_CTX, {
    plugins: [
      {
        id: "boom",
        onDevicePendingApproval() {
          throw new Error("secret-bearing plugin error");
        },
      },
      {
        id: "later-allow",
        onDevicePendingApproval() {
          return { approve: true };
        },
      },
    ],
    logger: {
      warn(message, meta) {
        warnings.push({ message, meta: meta as Record<string, unknown> });
      },
    },
  });
  // First hook threw; evaluation continues and a later approve still wins.
  assert.equal(approved, true);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0]?.message, "plugin onDevicePendingApproval failed");
  assert.equal(warnings[0]?.meta?.pluginId, "boom");
  assert.equal(
    JSON.stringify(warnings[0]),
    // Thrown message must not appear in the log payload.
    JSON.stringify(warnings[0]).includes("secret-bearing") ? "leaked" : JSON.stringify(warnings[0]),
  );
  assert.equal(JSON.stringify(warnings[0]).includes("secret-bearing"), false);
});

test("evaluateDevicePendingApprovalHooks: timeout is fail-closed", async () => {
  const warnings: string[] = [];
  const approved = await evaluateDevicePendingApprovalHooks(SAMPLE_CTX, {
    plugins: [
      {
        id: "slow",
        async onDevicePendingApproval() {
          await new Promise((resolve) => setTimeout(resolve, 50));
          return { approve: true };
        },
      },
    ],
    timeoutMs: 5,
    logger: {
      warn(message) {
        warnings.push(message);
      },
    },
  });
  assert.equal(approved, false);
  assert.equal(warnings[0], "plugin onDevicePendingApproval failed");
  assert.ok(DEVICE_PENDING_APPROVAL_HOOK_TIMEOUT_MS >= 1000);
});

test("registerDevice: no hook → device stays pending_approval", async () => {
  let approveCalls = 0;
  const service = new DeviceService({
    devices: {
      registerOrUpdate: async () => ({
        ...createDeviceRecord(),
        sendApprovalEmail: true,
        created: true,
      }),
      reclaimSoleTrusted: async () => null,
      claimTrustedAfterRecovery: async () => createDeviceRecord({ status: "trusted" }),
      isTrustedDevice: async () => true,
      resolveApproval: async () => ({
        kind: "approved",
        device: createDeviceRecord({ status: "trusted" }),
      }),
      listByUser: async () => [],
      renameDevice: async () => null,
      revokeOwned: async () => null,
      blockPending: async () => null,
      unblockDevice: async () => null,
      clearExpiredBlocks: async () => undefined,
      listDeviceShares: async () => [],
      findOwnedDeviceAuth: async () => null,
      approvePendingWithClientShare: async () => {
        approveCalls += 1;
        return "approved";
      },
    },
    config: { deviceApprovalTtlSeconds: 60, publicAppBaseUrl: "https://app.test" },
    pendingApprovalPlugins: [],
  });

  const result = await service.registerDevice("u1", "127.0.0.1", createInput());
  assert.equal(result.status, "pending_approval");
  assert.equal(approveCalls, 0);
});

test("registerDevice: hook approve true → trusted via normal approval write", async () => {
  const audit: Array<{ type: string }> = [];
  let approveInput: { approvalMethod?: string; deviceId?: string } | null = null;
  const service = new DeviceService({
    devices: {
      registerOrUpdate: async () => ({
        ...createDeviceRecord(),
        sendApprovalEmail: true,
        created: true,
      }),
      reclaimSoleTrusted: async () => null,
      claimTrustedAfterRecovery: async () => createDeviceRecord({ status: "trusted" }),
      isTrustedDevice: async () => true,
      resolveApproval: async () => ({
        kind: "approved",
        device: createDeviceRecord({ status: "trusted" }),
      }),
      listByUser: async () => [],
      renameDevice: async () => null,
      revokeOwned: async () => null,
      blockPending: async () => null,
      unblockDevice: async () => null,
      clearExpiredBlocks: async () => undefined,
      listDeviceShares: async () => [],
      findOwnedDeviceAuth: async () => null,
      approvePendingWithClientShare: async (input) => {
        approveInput = {
          approvalMethod: input.approvalMethod,
          deviceId: input.deviceId,
        };
        return "approved";
      },
    },
    config: { deviceApprovalTtlSeconds: 60, publicAppBaseUrl: "https://app.test" },
    users: {
      findById: async () => ({
        id: "u1",
        email: "ada@example.com",
        publicKey: "pk",
        publicPqKey: null,
        locale: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
    },
    resolveOrganizationId: async () => "ws-org-1",
    pendingApprovalPlugins: [
      {
        id: "auto-trust",
        onDevicePendingApproval(ctx) {
          assert.equal(ctx.userId, "u1");
          assert.equal(ctx.userEmail, "ada@example.com");
          assert.equal(ctx.organizationId, "ws-org-1");
          assert.equal(ctx.deviceId, "d1");
          assert.equal(ctx.deviceType, "desktop");
          assert.equal(ctx.ip, "203.0.113.9");
          return { approve: true };
        },
      },
    ],
    auditEvents: {
      emit(event) {
        audit.push({ type: event.type });
      },
    },
  });

  const result = await service.registerDevice("u1", "203.0.113.9", createInput());
  assert.equal(result.status, "trusted");
  assert.equal(approveInput?.approvalMethod, "plugin");
  assert.equal(approveInput?.deviceId, "d1");
  assert.deepEqual(audit, [{ type: "device.approved" }]);
  assert.equal(result.approvalStatusToken, undefined);
});

test("registerDevice: hook throws → device stays pending", async () => {
  let approveCalls = 0;
  const service = new DeviceService({
    devices: {
      registerOrUpdate: async () => ({
        ...createDeviceRecord(),
        sendApprovalEmail: false,
        created: true,
      }),
      reclaimSoleTrusted: async () => null,
      claimTrustedAfterRecovery: async () => createDeviceRecord({ status: "trusted" }),
      isTrustedDevice: async () => true,
      resolveApproval: async () => ({
        kind: "approved",
        device: createDeviceRecord({ status: "trusted" }),
      }),
      listByUser: async () => [],
      renameDevice: async () => null,
      revokeOwned: async () => null,
      blockPending: async () => null,
      unblockDevice: async () => null,
      clearExpiredBlocks: async () => undefined,
      listDeviceShares: async () => [],
      findOwnedDeviceAuth: async () => null,
      approvePendingWithClientShare: async () => {
        approveCalls += 1;
        return "approved";
      },
    },
    config: { deviceApprovalTtlSeconds: 60, publicAppBaseUrl: "https://app.test" },
    pendingApprovalPlugins: [
      {
        id: "boom",
        onDevicePendingApproval() {
          throw new Error("nope");
        },
      },
    ],
    log: { warn() {} },
  });

  const result = await service.registerDevice("u1", "127.0.0.1", createInput());
  assert.equal(result.status, "pending_approval");
  assert.equal(approveCalls, 0);
});

test("registerDevice: hook returns approve false → device stays pending", async () => {
  let approveCalls = 0;
  const service = new DeviceService({
    devices: {
      registerOrUpdate: async () => ({
        ...createDeviceRecord(),
        sendApprovalEmail: false,
        created: true,
      }),
      reclaimSoleTrusted: async () => null,
      claimTrustedAfterRecovery: async () => createDeviceRecord({ status: "trusted" }),
      isTrustedDevice: async () => true,
      resolveApproval: async () => ({
        kind: "approved",
        device: createDeviceRecord({ status: "trusted" }),
      }),
      listByUser: async () => [],
      renameDevice: async () => null,
      revokeOwned: async () => null,
      blockPending: async () => null,
      unblockDevice: async () => null,
      clearExpiredBlocks: async () => undefined,
      listDeviceShares: async () => [],
      findOwnedDeviceAuth: async () => null,
      approvePendingWithClientShare: async () => {
        approveCalls += 1;
        return "approved";
      },
    },
    config: { deviceApprovalTtlSeconds: 60, publicAppBaseUrl: "https://app.test" },
    pendingApprovalPlugins: [
      {
        id: "deny",
        onDevicePendingApproval() {
          return { approve: false };
        },
      },
    ],
  });

  const result = await service.registerDevice("u1", "127.0.0.1", createInput());
  assert.equal(result.status, "pending_approval");
  assert.equal(approveCalls, 0);
});
