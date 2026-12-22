import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomBytes } from "node:crypto";

import { AuthError, AuthService } from "../src/auth/service.ts";
import { DeviceService } from "../src/device/service.ts";
import { encodeSplitKeyShareBFrame } from "@okkey/crypto";
import { hybridDeviceShareB64 } from "./hybrid-share-fixture.ts";
import {
  buildAuditEvent,
  findForbiddenAuditField,
  type AuditEvent,
  type AuditEventEmitter,
} from "../src/plugins/audit-events.ts";
import { TwoFactorError, TwoFactorService } from "../src/two-factor/service.ts";
import { createTestApiConfig } from "./test-api-config.ts";
import { deriveAes256KeyFromSessionSecret, sealSecret } from "../src/crypto/server-aes.ts";
import { base32Encode } from "../src/crypto/totp-rfc6238.ts";
import { createHmac } from "node:crypto";

class RecordingAuditEmitter implements AuditEventEmitter {
  readonly events: AuditEvent[] = [];
  emit(event: AuditEvent): void {
    this.events.push(event);
  }
}

class InMemoryRedis {
  private readonly values = new Map<string, string>();
  private readonly expirations = new Map<string, number>();
  private nowMs = Date.now();

  setNow(ms: number): void {
    this.nowMs = ms;
  }

  now(): Date {
    return new Date(this.nowMs);
  }

  async setWithTtl(key: string, value: string, ttlSeconds: number): Promise<void> {
    this.values.set(key, value);
    this.expirations.set(key, this.nowMs + ttlSeconds * 1000);
  }

  async setIfNotExistsWithTtl(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    this.purgeIfExpired(key);
    if (this.values.has(key)) {
      return false;
    }
    await this.setWithTtl(key, value, ttlSeconds);
    return true;
  }

  async get(key: string): Promise<string | null> {
    this.purgeIfExpired(key);
    return this.values.get(key) ?? null;
  }

  async del(key: string): Promise<number> {
    const existed = this.values.delete(key);
    this.expirations.delete(key);
    return existed ? 1 : 0;
  }

  async incr(key: string): Promise<number> {
    this.purgeIfExpired(key);
    const next = Number(this.values.get(key) ?? "0") + 1;
    this.values.set(key, String(next));
    return next;
  }

  async expire(key: string, seconds: number): Promise<boolean> {
    this.expirations.set(key, this.nowMs + seconds * 1000);
    return true;
  }

  async ttl(key: string): Promise<number> {
    this.purgeIfExpired(key);
    if (!this.values.has(key)) {
      return -2;
    }
    const expiresAt = this.expirations.get(key);
    if (expiresAt === undefined) {
      return -1;
    }
    return Math.max(0, Math.ceil((expiresAt - this.nowMs) / 1000));
  }

  private purgeIfExpired(key: string): void {
    const expiresAt = this.expirations.get(key);
    if (expiresAt !== undefined && this.nowMs > expiresAt) {
      this.values.delete(key);
      this.expirations.delete(key);
    }
  }
}

function assertSafe(event: AuditEvent): void {
  assert.equal(findForbiddenAuditField(event), null);
  assert.equal("password" in event, false);
  assert.equal("code" in event, false);
  assert.equal("token" in event, false);
}

test("auth: failed master-password login emits auth.login failure", async () => {
  const audit = new RecordingAuditEmitter();
  const redis = new InMemoryRedis();
  const config = createTestApiConfig({
    deploymentMode: "self_hosted",
    emailProvider: "logger",
  });
  const service = new AuthService({
    redis,
    users: {
      findByEmail: async () => null,
      isTwoFactorEnabled: async () => false,
      hasAnyUsers: async () => true,
      findLoginVerifierByEmail: async () => ({
        userId: "u-fail",
        verifier: new Uint8Array(32).fill(9),
        salt: new Uint8Array(16).fill(1),
      }),
    },
    emailTemplates: { sendAuthEmailCode: async () => undefined },
    config,
    resolveEmailDeliverable: async () => false,
    auditEvents: audit,
    now: () => redis.now(),
    generateId: () => "id-1",
    generateAuthStateId: () => "auth-1",
  });

  await assert.rejects(
    () =>
      service.loginWithMasterPasswordProof({
        email: "user@example.com",
        loginKey: new Uint8Array(32).fill(2),
        requestIp: "198.51.100.7",
        client: "test-client",
      }),
    (error: unknown) => error instanceof AuthError && error.code === "AUTH_LOGIN_FAILED",
  );

  assert.equal(audit.events.length, 1);
  assert.equal(audit.events[0]?.type, "auth.login");
  assert.equal(audit.events[0]?.result, "failure");
  assert.equal(audit.events[0]?.actorId, "u-fail");
  assert.equal(audit.events[0]?.ip, "198.51.100.7");
  assert.equal(audit.events[0]?.client, "test-client");
  assertSafe(audit.events[0]!);
});

test("auth: invalid email code emits auth.login failure", async () => {
  const audit = new RecordingAuditEmitter();
  const redis = new InMemoryRedis();
  redis.setNow(Date.UTC(2026, 0, 1, 12, 0, 0));
  const config = createTestApiConfig();
  const service = new AuthService({
    redis,
    users: {
      findByEmail: async () => ({
        id: "u1",
        email: "user@example.com",
        publicKey: "pk",
        locale: null,
        createdAt: redis.now().toISOString(),
        updatedAt: redis.now().toISOString(),
      }),
      isTwoFactorEnabled: async () => false,
      hasAnyUsers: async () => true,
    },
    emailTemplates: { sendAuthEmailCode: async () => undefined },
    config,
    resolveEmailDeliverable: async () => true,
    auditEvents: audit,
    now: () => redis.now(),
    generateCode: () => "123456",
    generateId: () => "challenge-1",
    generateAuthStateId: () => "auth-1",
  });

  const started = await service.startEmailLogin({
    email: "user@example.com",
    requestIp: "127.0.0.1",
  });
  await assert.rejects(
    () =>
      service.confirmEmailCode({
        challengeId: started.challengeId,
        code: "000000",
        requestIp: "203.0.113.9",
        client: "mail-client",
      }),
    (error: unknown) => error instanceof AuthError && error.code === "AUTH_CODE_INVALID",
  );

  assert.equal(audit.events.length, 1);
  assert.equal(audit.events[0]?.type, "auth.login");
  assert.equal(audit.events[0]?.result, "failure");
  assert.equal(audit.events[0]?.actorId, "u1");
  assertSafe(audit.events[0]!);
});

function hotp(secret: Buffer, counter: number): string {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", secret).update(buf).digest();
  const offset = digest[digest.length - 1]! & 0xf;
  const code =
    ((digest[offset]! & 0x7f) << 24) |
    ((digest[offset + 1]! & 0xff) << 16) |
    ((digest[offset + 2]! & 0xff) << 8) |
    (digest[offset + 3]! & 0xff);
  return String(code % 1_000_000).padStart(6, "0");
}

test("two-factor: invalid code emits auth.two_factor failure; success emits auth.login", async () => {
  const audit = new RecordingAuditEmitter();
  const redis = new InMemoryRedis();
  const config = createTestApiConfig({ sessionSecret: "s".repeat(64) });
  const secret = Buffer.from(randomBytes(20));
  const aesKey = deriveAes256KeyFromSessionSecret(config.sessionSecret);
  const sealed = sealSecret(aesKey, secret);

  const authStates = new Map<string, {
    id: string;
    email: string;
    userId: string | null;
    createdAt: string;
    pendingTwoFactor?: boolean;
  }>();
  authStates.set("auth-2fa", {
    id: "auth-2fa",
    email: "user@example.com",
    userId: "u-2fa",
    createdAt: new Date().toISOString(),
    pendingTwoFactor: true,
  });
  authStates.set("auth-ok", {
    id: "auth-ok",
    email: "user@example.com",
    userId: "u-ok",
    createdAt: new Date().toISOString(),
  });

  const twoFactor = new TwoFactorService({
    redis,
    twoFactorRepo: {
      getEncryptedTotpSecret: async () => sealed,
      countUnusedBackupCodes: async () => 0,
      consumeBackupCode: async () => false,
      getLatestBackupCodesCreatedAt: async () => null,
      getBackupCodesExportedAt: async () => null,
    } as never,
    users: {
      findById: async () => null,
      isTwoFactorEnabled: async () => true,
      setTwoFactorEnabled: async () => undefined,
    },
    authService: {
      readAuthState: async (id) => authStates.get(id) ?? null,
      removeAuthState: async (id) => {
        authStates.delete(id);
      },
    },
    sessionService: {
      createSession: async (userId: string) => ({
        accessToken: "token",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        userId,
        tokenType: "Bearer" as const,
      }),
    } as never,
    config,
    auditEvents: audit,
  });

  await assert.rejects(
    () =>
      twoFactor.verifyTwoFactorAndCreateSession({
        authStateId: "auth-2fa",
        code: "000000",
        requestIp: "192.0.2.10",
        client: "2fa-client",
      }),
    (error: unknown) => error instanceof TwoFactorError && error.code === "TWO_FACTOR_INVALID_CODE",
  );
  assert.equal(audit.events.length, 1);
  assert.equal(audit.events[0]?.type, "auth.two_factor");
  assert.equal(audit.events[0]?.result, "failure");
  assert.equal(audit.events[0]?.actorId, "u-2fa");
  assertSafe(audit.events[0]!);

  const boot = await twoFactor.bootstrapSessionAfterEmail({
    authStateId: "auth-ok",
    requestIp: "192.0.2.11",
    client: "boot-client",
  });
  assert.equal(boot.userId, "u-ok");
  assert.equal(audit.events.length, 2);
  assert.equal(audit.events[1]?.type, "auth.login");
  assert.equal(audit.events[1]?.result, "success");
  assert.equal(audit.events[1]?.actorId, "u-ok");
  assertSafe(audit.events[1]!);

  // Successful TOTP verify also emits auth.login (not a second two_factor event).
  authStates.set("auth-2fa-ok", {
    id: "auth-2fa-ok",
    email: "user@example.com",
    userId: "u-2fa",
    createdAt: new Date().toISOString(),
    pendingTwoFactor: true,
  });
  const unixSeconds = Math.floor(Date.now() / 1000);
  const code = hotp(secret, Math.floor(unixSeconds / 30));
  // Silence unused base32 helper import intent — keep secret opaque in events only.
  assert.equal(typeof base32Encode(secret), "string");
  await twoFactor.verifyTwoFactorAndCreateSession({
    authStateId: "auth-2fa-ok",
    code,
    requestIp: "192.0.2.12",
  });
  assert.equal(audit.events.at(-1)?.type, "auth.login");
  assert.equal(audit.events.at(-1)?.result, "success");
  assert.equal(
    audit.events.filter((event) => event.type === "auth.two_factor").length,
    1,
  );
});

function framedShare(recipientFill: number, envelopeFill: number): Uint8Array {
  const envelope = new Uint8Array(1148 + 48);
  envelope[0] = 1;
  envelope[1] = 1;
  envelope[2] = 1;
  envelope[3] = 0;
  envelope[4] = envelopeFill & 0xff;
  return encodeSplitKeyShareBFrame({
    ed25519PublicKey: new Uint8Array(32).fill(recipientFill & 0xff),
    mlkemEncapsulationKey: new Uint8Array(1184).fill(recipientFill & 0xff),
    envelope,
  });
}

test("device: approve and reject emit one success event each", async () => {
  const audit = new RecordingAuditEmitter();
  const pendingShare = framedShare(3, 7);
  const approvalShare = framedShare(3, 8);
  const service = new DeviceService({
    devices: {
      registerOrUpdate: async () => {
        throw new Error("unused");
      },
      reclaimSoleTrusted: async () => null,
      claimTrustedAfterRecovery: async () => {
        throw new Error("unused");
      },
      isTrustedDevice: async () => true,
      resolveApproval: async (input) => ({
        kind: input.action === "approve" ? "approved" : "rejected",
        device: {
          id: input.deviceId,
          userId: input.userId,
          deviceFingerprint: "f".repeat(64),
          deviceName: "Phone",
          devicePublicKey: Buffer.from("pk").toString("base64"),
          deviceShare: approvalShare,
          platform: "mobile",
          osName: "iOS",
          osVersion: "18",
          appVersion: "1.0.0",
          clientType: "mobile",
          userAgent: "ua",
          ipFirst: "127.0.0.1",
          ipLast: "127.0.0.1",
          status: input.action === "approve" ? "trusted" : "revoked",
          createdAt: "2026-01-01T00:00:00.000Z",
          lastSeenAt: null,
          approvedBy: null,
          approvedAt: null,
          rejectedAt: null,
          rejectionReason: null,
          revokedAt: null,
          blockedUntil: null,
        },
      }),
      listByUser: async () => [],
      renameDevice: async () => null,
      revokeOwned: async () => null,
      blockPending: async () => null,
      unblockDevice: async () => null,
      clearExpiredBlocks: async () => undefined,
      findOwnedDeviceAuth: async () => ({
        id: "pending1",
        status: "pending",
        devicePublicKey: Buffer.from("pk").toString("base64"),
        deviceShare: pendingShare,
        deviceFingerprint: "f".repeat(64),
      }),
      listDeviceShares: async () => [pendingShare],
    },
    config: { deviceApprovalTtlSeconds: 60, publicAppBaseUrl: "https://app.test" },
    auditEvents: audit,
  });

  const approved = await service.approveDevice(
    "u1",
    "trusted1",
    "pending1",
    undefined,
    approvalShare,
  );
  assert.equal(approved.status, "trusted");
  assert.equal(audit.events.length, 1);
  assert.equal(audit.events[0]?.type, "device.approved");
  assert.equal(audit.events[0]?.result, "success");
  assert.equal(audit.events[0]?.target?.id, "pending1");
  assertSafe(audit.events[0]!);

  const rejected = await service.rejectDevice("u1", "trusted1", "pending2", "nope");
  assert.equal(rejected.status, "revoked");
  assert.equal(audit.events.length, 2);
  assert.equal(audit.events[1]?.type, "device.rejected");
  assert.equal(audit.events[1]?.result, "success");
  assertSafe(audit.events[1]!);
});

test("workspace members: invite, role change, and remove emit one event each", async () => {
  const { WorkspaceMembersService } = await import("../src/workspace-members/service.ts");
  const { entitlementConfig } = await import("./entitlement-config.ts");
  const WORKSPACE_ID = "1000000000000000100";
  const ROLE_ID = "1000000000000000001";
  const MEMBER_ID = "1000000000000000002";
  const NEW_ROLE_ID = "1000000000000000005";

  function ownerAwareQuery(
    extras: (sql: string, params?: unknown[]) => unknown[] | undefined = () => undefined,
  ) {
    return async (sql: string, params?: unknown[]) => {
      const extra = extras(sql, params);
      if (extra !== undefined) {
        return extra;
      }
      if (sql.includes("SELECT owner_id FROM workspaces")) {
        return [{ owner_id: "u1" }];
      }
      if (sql.includes("SELECT id, email, first_name, last_name FROM users")) {
        return [{ id: "u1", email: "admin@example.com", first_name: "Ada", last_name: "Lovelace" }];
      }
      if (
        sql.includes("FROM roles") &&
        sql.includes("builtin_key") &&
        sql.includes("SELECT id") &&
        !sql.includes("INSERT")
      ) {
        if (sql.includes("builtin_key, name") || sql.includes("SELECT id, builtin_key, name")) {
          return [{ id: ROLE_ID, builtin_key: "admin", name: "Admin" }];
        }
        return [{ id: ROLE_ID }];
      }
      if (sql.includes("SELECT EXISTS")) {
        return [{ ok: false }];
      }
      if (sql.includes("FROM workspace_members") && sql.includes("SELECT id") && !sql.includes("INSERT")) {
        return [{ id: "m1" }];
      }
      if (sql.includes("FROM workspace_invitations") && sql.includes("SELECT id") && !sql.includes("INSERT")) {
        return [];
      }
      return [];
    };
  }

  const inviteAudit = new RecordingAuditEmitter();
  const inviteService = new WorkspaceMembersService({
    deploymentMode: "saas",
    db: { query: ownerAwareQuery() } as never,
    workspaces: {
      findById: async () => ({
        id: WORKSPACE_ID,
        name: "WS",
        ownerId: "u1",
        planTier: "ENTERPRISE",
        createdAt: "",
        updatedAt: "",
      }),
      hasAccess: async () => true,
    },
    publicAppBaseUrl: "http://localhost:5173",
    emailTemplates: { sendWorkspaceInvite: async () => undefined },
    resolveOutboundMailActive: async () => false,
    config: entitlementConfig(),
    auditEvents: inviteAudit,
  });
  const invited = await inviteService.createInvitations(WORKSPACE_ID, "u1", [
    { email: "new@example.com", roleId: ROLE_ID },
  ]);
  assert.equal(invited.created.length, 1);
  assert.equal(inviteAudit.events.length, 1);
  assert.equal(inviteAudit.events[0]?.type, "workspace.member.invited");
  assert.equal(inviteAudit.events[0]?.target?.id, invited.created[0]?.invitationId);
  assert.equal(inviteAudit.events[0]?.workspaceId, WORKSPACE_ID);
  assertSafe(inviteAudit.events[0]!);

  const roleAudit = new RecordingAuditEmitter();
  const roleService = new WorkspaceMembersService({
    deploymentMode: "saas",
    db: {
      query: ownerAwareQuery((sql) => {
        if (sql.includes("FROM roles") && sql.includes("builtin_key")) {
          return [{ id: NEW_ROLE_ID, builtin_key: "user", name: "User" }];
        }
        if (sql.includes("SELECT id, role_id, invited_by_user_id FROM workspace_members")) {
          return [{ id: "m2", role_id: ROLE_ID, invited_by_user_id: "u1" }];
        }
        if (sql.includes("UPDATE workspace_members")) {
          return [];
        }
        return undefined;
      }),
    } as never,
    workspaces: {
      findById: async () => ({
        id: WORKSPACE_ID,
        name: "WS",
        ownerId: "u1",
        planTier: "ENTERPRISE",
        createdAt: "",
        updatedAt: "",
      }),
      hasAccess: async () => true,
    },
    publicAppBaseUrl: "http://localhost:5173",
    config: entitlementConfig(),
    auditEvents: roleAudit,
  });
  await roleService.updateMemberRole(WORKSPACE_ID, "u1", MEMBER_ID, NEW_ROLE_ID);
  assert.equal(roleAudit.events.length, 1);
  assert.equal(roleAudit.events[0]?.type, "workspace.member.role_changed");
  assert.equal(roleAudit.events[0]?.target?.id, MEMBER_ID);
  assert.equal(roleAudit.events[0]?.workspaceId, WORKSPACE_ID);
  assertSafe(roleAudit.events[0]!);

  const removeAudit = new RecordingAuditEmitter();
  const removeService = new WorkspaceMembersService({
    deploymentMode: "saas",
    db: {
      query: ownerAwareQuery((sql) => {
        if (sql.includes("SELECT id, invited_by_user_id FROM workspace_members")) {
          return [{ id: "m2", invited_by_user_id: "u1" }];
        }
        if (sql.includes("DELETE FROM") || sql.startsWith("DELETE")) {
          return [];
        }
        return undefined;
      }),
    } as never,
    workspaces: {
      findById: async () => ({
        id: WORKSPACE_ID,
        name: "WS",
        ownerId: "u1",
        planTier: "ENTERPRISE",
        createdAt: "",
        updatedAt: "",
      }),
      hasAccess: async () => true,
    },
    publicAppBaseUrl: "http://localhost:5173",
    config: entitlementConfig(),
    auditEvents: removeAudit,
  });
  await removeService.removeMember(WORKSPACE_ID, "u1", MEMBER_ID);
  assert.equal(removeAudit.events.length, 1);
  assert.equal(removeAudit.events[0]?.type, "workspace.member.removed");
  assert.equal(removeAudit.events[0]?.target?.id, MEMBER_ID);
  assert.equal(removeAudit.events[0]?.workspaceId, WORKSPACE_ID);
  assertSafe(removeAudit.events[0]!);

  for (const type of ["vault.access.granted", "vault.access.revoked"] as const) {
    assertSafe(
      buildAuditEvent({
        type,
        actorId: "u1",
        target: { id: "1000000000000000500", type: "vault" },
        result: "success",
      }),
    );
  }
  const tokenHash = createHash("sha256").update("raw-token").digest("hex");
  assert.equal(inviteAudit.events[0]?.target?.id.includes(tokenHash), false);
  assert.equal(typeof hybridDeviceShareB64, "function");
});
