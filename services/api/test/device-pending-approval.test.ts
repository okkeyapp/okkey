import assert from "node:assert/strict";
import test from "node:test";
import { timingSafeEqual } from "node:crypto";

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
import {
  hybridDeviceShareB64,
  hybridDeviceShareBytes,
  hybridDeviceShareBytesForKeys,
} from "./hybrid-share-fixture.ts";

const PENDING_WRAP_ED = new Uint8Array(32).fill(5);
const PENDING_WRAP_MLKEM = new Uint8Array(1184).fill(5);
const PENDING_PLACEHOLDER = hybridDeviceShareBytesForKeys(PENDING_WRAP_ED, PENDING_WRAP_MLKEM, 5);
const REAL_CLIENT_SHARE = hybridDeviceShareBytesForKeys(PENDING_WRAP_ED, PENDING_WRAP_MLKEM, 9);
const REAL_CLIENT_SHARE_B64 = Buffer.from(REAL_CLIENT_SHARE).toString("base64");
const WRONG_RECIPIENT_SHARE_B64 = Buffer.from(
  hybridDeviceShareBytesForKeys(new Uint8Array(32).fill(7), new Uint8Array(1184).fill(7), 9),
).toString("base64");

const SAMPLE_CTX: DevicePendingApprovalContext = {
  userId: "u1",
  userEmail: "ada@example.com",
  organizationId: "ws-1",
  deviceId: "d-pending",
  deviceType: "desktop",
  deviceName: "MacBook Pro",
  ip: "203.0.113.10",
  userAgent: "OkkeyDesktop/1.0",
  deviceShareWrap: {
    ed25519PublicKeyB64: Buffer.from(PENDING_WRAP_ED).toString("base64"),
    mlkemEncapsulationKeyB64: Buffer.from(PENDING_WRAP_MLKEM).toString("base64"),
  },
};

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && timingSafeEqual(left, right);
}

function createInput(overrides?: Partial<RegisterDeviceInput>): RegisterDeviceInput {
  return {
    deviceFingerprint: "a".repeat(64),
    devicePublicKey: Buffer.from("public-key").toString("base64"),
    deviceShare: Buffer.from(PENDING_PLACEHOLDER).toString("base64"),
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
    deviceShare: Uint8Array.from(PENDING_PLACEHOLDER),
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

function baseDeviceRepo(overrides?: Record<string, unknown>) {
  return {
    registerOrUpdate: async () => ({
      ...createDeviceRecord(),
      sendApprovalEmail: true,
      created: true,
      ...(overrides?.registerOrUpdateResult as object | undefined),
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
    listDeviceShares: async () => [Uint8Array.from(PENDING_PLACEHOLDER)],
    findOwnedDeviceAuth: async () => null,
    approvePendingWithClientShare: async () => "approved" as const,
    ...overrides,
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
      assert.ok(ctx.deviceShareWrap === null || typeof ctx.deviceShareWrap === "object");
      return { approve: true, clientShare: REAL_CLIENT_SHARE_B64 };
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
  const decision = await evaluateDevicePendingApprovalHooks(SAMPLE_CTX, {
    plugins: [{ id: "no-hook", register() {} } as ApiEnterprisePlugin],
  });
  assert.equal(decision, null);
});

test("evaluateDevicePendingApprovalHooks: approve true wins and preserves clientShare", async () => {
  const decision = await evaluateDevicePendingApprovalHooks(SAMPLE_CTX, {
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
          return { approve: true, clientShare: REAL_CLIENT_SHARE_B64 };
        },
      },
    ],
  });
  assert.deepEqual(decision, { approve: true, clientShare: REAL_CLIENT_SHARE_B64 });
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
    null,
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
    null,
  );
});

test("evaluateDevicePendingApprovalHooks: throw is fail-closed and logged", async () => {
  const warnings: Array<{ message: string; meta?: Record<string, unknown> }> = [];
  const decision = await evaluateDevicePendingApprovalHooks(SAMPLE_CTX, {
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
          return { approve: true, clientShare: REAL_CLIENT_SHARE_B64 };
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
  assert.deepEqual(decision, { approve: true, clientShare: REAL_CLIENT_SHARE_B64 });
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0]?.message, "plugin onDevicePendingApproval failed");
  assert.equal(warnings[0]?.meta?.pluginId, "boom");
  assert.equal(JSON.stringify(warnings[0]).includes("secret-bearing"), false);
});

test("evaluateDevicePendingApprovalHooks: timeout is fail-closed", async () => {
  const warnings: string[] = [];
  const decision = await evaluateDevicePendingApprovalHooks(SAMPLE_CTX, {
    plugins: [
      {
        id: "slow",
        async onDevicePendingApproval() {
          await new Promise((resolve) => setTimeout(resolve, 50));
          return { approve: true, clientShare: REAL_CLIENT_SHARE_B64 };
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
  assert.equal(decision, null);
  assert.equal(warnings[0], "plugin onDevicePendingApproval failed");
  assert.ok(DEVICE_PENDING_APPROVAL_HOOK_TIMEOUT_MS >= 1000);
});

test("registerDevice: no hook → device stays pending_approval", async () => {
  let approveCalls = 0;
  const service = new DeviceService({
    devices: baseDeviceRepo({
      approvePendingWithClientShare: async () => {
        approveCalls += 1;
        return "approved";
      },
    }),
    config: { deviceApprovalTtlSeconds: 60, publicAppBaseUrl: "https://app.test" },
    pendingApprovalPlugins: [],
  });

  const result = await service.registerDevice("u1", "127.0.0.1", createInput());
  assert.equal(result.status, "pending_approval");
  assert.equal(approveCalls, 0);
});

test("registerDevice: hook approve true with clientShare → trusted via plugin share", async () => {
  const audit: Array<{ type: string }> = [];
  let approveInput: {
    approvalMethod?: string;
    deviceId?: string;
    deviceShare?: Uint8Array;
  } | null = null;
  const service = new DeviceService({
    devices: baseDeviceRepo({
      approvePendingWithClientShare: async (input: {
        approvalMethod?: string;
        deviceId: string;
        deviceShare: Uint8Array;
      }) => {
        approveInput = {
          approvalMethod: input.approvalMethod,
          deviceId: input.deviceId,
          deviceShare: Uint8Array.from(input.deviceShare),
        };
        return "approved";
      },
    }),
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
          assert.ok(ctx.deviceShareWrap);
          assert.equal(
            ctx.deviceShareWrap.ed25519PublicKeyB64,
            Buffer.from(PENDING_WRAP_ED).toString("base64"),
          );
          return { approve: true, clientShare: REAL_CLIENT_SHARE_B64 };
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
  assert.ok(approveInput?.deviceShare);
  assert.ok(sameBytes(approveInput!.deviceShare!, REAL_CLIENT_SHARE));
  assert.equal(sameBytes(approveInput!.deviceShare!, PENDING_PLACEHOLDER), false);
  assert.deepEqual(audit, [{ type: "device.approved" }]);
  assert.equal(result.approvalStatusToken, undefined);
});

test("registerDevice: approve true without clientShare stays pending (fail closed)", async () => {
  let approveCalls = 0;
  const service = new DeviceService({
    devices: baseDeviceRepo({
      registerOrUpdate: async () => ({
        ...createDeviceRecord(),
        sendApprovalEmail: false,
        created: true,
      }),
      approvePendingWithClientShare: async () => {
        approveCalls += 1;
        return "approved";
      },
    }),
    config: { deviceApprovalTtlSeconds: 60, publicAppBaseUrl: "https://app.test" },
    pendingApprovalPlugins: [
      {
        id: "approve-without-share",
        onDevicePendingApproval() {
          return { approve: true };
        },
      },
    ],
    log: { warn() {} },
  });

  const result = await service.registerDevice("u1", "127.0.0.1", createInput());
  assert.equal(result.status, "pending_approval");
  assert.equal(approveCalls, 0);
});

test("registerDevice: approve true with registration placeholder stays pending", async () => {
  let approveCalls = 0;
  const service = new DeviceService({
    devices: baseDeviceRepo({
      registerOrUpdate: async () => ({
        ...createDeviceRecord(),
        sendApprovalEmail: false,
        created: true,
      }),
      approvePendingWithClientShare: async () => {
        approveCalls += 1;
        return "approved";
      },
    }),
    config: { deviceApprovalTtlSeconds: 60, publicAppBaseUrl: "https://app.test" },
    pendingApprovalPlugins: [
      {
        id: "reuse-placeholder",
        onDevicePendingApproval() {
          return {
            approve: true,
            clientShare: Buffer.from(PENDING_PLACEHOLDER).toString("base64"),
          };
        },
      },
    ],
    log: { warn() {} },
  });

  const result = await service.registerDevice("u1", "127.0.0.1", createInput());
  assert.equal(result.status, "pending_approval");
  assert.equal(approveCalls, 0);
});

test("registerDevice: approve true with wrong wrap recipient stays pending", async () => {
  let approveCalls = 0;
  const service = new DeviceService({
    devices: baseDeviceRepo({
      registerOrUpdate: async () => ({
        ...createDeviceRecord(),
        sendApprovalEmail: false,
        created: true,
      }),
      approvePendingWithClientShare: async () => {
        approveCalls += 1;
        return "approved";
      },
    }),
    config: { deviceApprovalTtlSeconds: 60, publicAppBaseUrl: "https://app.test" },
    pendingApprovalPlugins: [
      {
        id: "wrong-recipient",
        onDevicePendingApproval() {
          return { approve: true, clientShare: WRONG_RECIPIENT_SHARE_B64 };
        },
      },
    ],
    log: { warn() {} },
  });

  const result = await service.registerDevice("u1", "127.0.0.1", createInput());
  assert.equal(result.status, "pending_approval");
  assert.equal(approveCalls, 0);
});

test("registerDevice: hook throws → device stays pending", async () => {
  let approveCalls = 0;
  const service = new DeviceService({
    devices: baseDeviceRepo({
      registerOrUpdate: async () => ({
        ...createDeviceRecord(),
        sendApprovalEmail: false,
        created: true,
      }),
      approvePendingWithClientShare: async () => {
        approveCalls += 1;
        return "approved";
      },
    }),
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
    devices: baseDeviceRepo({
      registerOrUpdate: async () => ({
        ...createDeviceRecord(),
        sendApprovalEmail: false,
        created: true,
      }),
      approvePendingWithClientShare: async () => {
        approveCalls += 1;
        return "approved";
      },
    }),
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

test("plugin approval path stores clientShare that unlock-bootstrap merge would prefer over placeholder", async () => {
  // End-to-end-ish for the Core side of unlock after plugin approval:
  // registration placeholder must not be written as the trusted device_share;
  // the plugin envelope (same wrap keys, new ciphertext) is what mergeDeviceShareFromServer
  // would later pull from GET /account/vault-unlock-bootstrap.
  let trustedShare: Uint8Array | null = null;
  const service = new DeviceService({
    devices: baseDeviceRepo({
      approvePendingWithClientShare: async (input: { deviceShare: Uint8Array }) => {
        trustedShare = Uint8Array.from(input.deviceShare);
        return "approved";
      },
    }),
    config: { deviceApprovalTtlSeconds: 60, publicAppBaseUrl: "https://app.test" },
    pendingApprovalPlugins: [
      {
        id: "deliver-real-share",
        onDevicePendingApproval(ctx) {
          assert.ok(ctx.deviceShareWrap);
          return { approve: true, clientShare: REAL_CLIENT_SHARE_B64 };
        },
      },
    ],
  });

  const registered = await service.registerDevice("u1", "127.0.0.1", createInput());
  assert.equal(registered.status, "trusted");
  assert.ok(trustedShare);
  assert.ok(sameBytes(trustedShare!, REAL_CLIENT_SHARE));
  // Placeholder from POST /devices/register must not become the trusted share.
  assert.equal(sameBytes(trustedShare!, PENDING_PLACEHOLDER), false);
  // Fixtures still look like hybrid frames the unlock path can merge as serverShareB64.
  assert.notEqual(hybridDeviceShareB64(5), REAL_CLIENT_SHARE_B64);
  assert.ok(hybridDeviceShareBytes(5).length > 32);
});
