import assert from "node:assert/strict";
import { createSign, createHash, generateKeyPairSync } from "node:crypto";
import test from "node:test";

import { AuthError, AuthService } from "../src/auth/service.ts";
import { createLoginVerifier } from "../src/crypto/login-verifier.ts";
import {
  buildAuditEvent,
  createAuditEventEmitter,
  findForbiddenAuditField,
  type AuditEvent,
  type AuditEventEmitter,
} from "../src/plugins/audit-events.ts";
import {
  WorkspaceMembersService,
  type WorkspaceMembersServiceDeps,
} from "../src/workspace-members/service.ts";
import { WorkspaceSharedVaultsService } from "../src/workspace-shared-vaults/service.ts";
import { WebAuthnError, WebAuthnService } from "../src/webauthn/service.ts";
import type { WebAuthnCredentialRecord } from "../src/webauthn/repository.ts";
import { createTestApiConfig } from "./test-api-config.ts";
import { entitlementConfig } from "./entitlement-config.ts";

class RecordingAuditEmitter implements AuditEventEmitter {
  readonly events: AuditEvent[] = [];
  emit(event: AuditEvent): void {
    this.events.push(event);
  }
}

function assertSafe(event: AuditEvent): void {
  assert.equal(findForbiddenAuditField(event), null);
  const serialized = JSON.stringify(event);
  for (const needle of ["encryptedVaultKey", "encryptedPayload", "ciphertext", "loginKey"]) {
    assert.equal(serialized.includes(needle), false, `event leaks ${needle}`);
  }
}

const ACTOR_ID = "1000000000000000001";
const GRANTEE_ID = "1000000000000000002";
const PROFILE_ID = "1000000000000000003";
const WORKSPACE_ID = "1000000000000000004";
const VAULT_ID = "1000000000000000005";
const INVITATION_ID = "1000000000000000011";
const ROLE_ID = "1000000000000000012";

const VALID_PK = Buffer.alloc(32, 1).toString("base64");
const VALID_PQ = Buffer.alloc(1184, 2).toString("base64");

function hybridWrap(recipientUserId: string) {
  return {
    crypto_version: 2,
    algorithm: "opaque",
    payload: "Yg==",
    meta: {
      entity: "vault_key_wrap",
      key_wrap_scheme: "hybrid_ecc_pq_v1",
      recipient_user_id: recipientUserId,
    },
  };
}

function payloadBlob() {
  return {
    crypto_version: 2,
    algorithm: "opaque",
    payload: "YQ==",
    meta: { entity: "vault_event_payload" },
  };
}

function workspaceRow() {
  return {
    id: WORKSPACE_ID,
    name: "WS",
    ownerId: ACTOR_ID,
    planTier: "ENTERPRISE" as const,
    createdAt: "",
    updatedAt: "",
  };
}

function sharedVaultRow() {
  return {
    id: VAULT_ID,
    workspaceId: WORKSPACE_ID,
    name: "Shared",
    description: "",
    icon: "",
    isPersonal: false,
    ownerId: ACTOR_ID,
    cryptoVersion: 2,
    createdAt: "",
    updatedAt: "",
  };
}

type Query = (sql: string, params?: unknown[]) => Promise<unknown[]>;

const sharedDbQuery: Query = async (sql) => {
  if (sql.includes("SELECT owner_id FROM workspaces")) {
    return [{ owner_id: ACTOR_ID }];
  }
  if (sql.includes("COUNT") && sql.includes("is_personal")) {
    return [{ count: "0" }];
  }
  if (sql.includes("public_pq_key")) {
    return [{ public_key: VALID_PK, public_pq_key: VALID_PQ }];
  }
  if (sql.includes("FROM profiles")) {
    return [{ id: PROFILE_ID, builtin_key: "extended" }];
  }
  return [];
};

function sharedVaultsService(auditEvents: AuditEventEmitter, extraQuery?: Query) {
  const query: Query = async (sql, params) => {
    const extra = extraQuery ? await extraQuery(sql, params) : undefined;
    return extra ?? sharedDbQuery(sql, params);
  };
  return new WorkspaceSharedVaultsService({
    vaults: {
      findById: async () => sharedVaultRow(),
      listAccessibleByWorkspace: async () => [],
      listByWorkspace: async () => [],
      canReadVault: async () => true,
      canManageVaultSettings: async () => true,
      create: async () => {
        throw new Error("not used");
      },
      updateMetadata: async () => null,
      deleteById: async () => false,
    },
    workspaces: {
      findById: async () => workspaceRow(),
      hasAccess: async () => true,
      listAccessibleByUser: async () => [],
    },
    db: {
      query: query as never,
      transaction: async <T>(fn: (tx: { query: Query }) => Promise<T>) =>
        fn({
          query: async (sql, params) => {
            if (sql.includes("INSERT INTO vaults")) {
              return [
                {
                  id: VAULT_ID,
                  workspace_id: WORKSPACE_ID,
                  name: "Shared",
                  description: "",
                  icon: "",
                  is_personal: false,
                  owner_id: ACTOR_ID,
                  crypto_version: 2,
                  created_at: "",
                  updated_at: "",
                },
              ];
            }
            if (sql.includes("SELECT EXISTS")) {
              return [{ ok: true }];
            }
            if (sql.includes("current_version")) {
              return [{ current_version: 0 }];
            }
            return query(sql, params);
          },
        }) as Promise<T>,
    } as never,
    vaultSharing: {
      shareVault: async () => {},
      revokeVaultAccess: async () => {},
    },
    config: entitlementConfig(),
    auditEvents,
  });
}

function createVaultInput() {
  return {
    name: "Shared",
    encryptedPayload: payloadBlob(),
    members: [{ userId: ACTOR_ID, profileId: PROFILE_ID, encryptedVaultKey: hybridWrap(ACTOR_ID) }],
  };
}

function grantInput() {
  return {
    grants: [
      { userId: GRANTEE_ID, profileId: PROFILE_ID, encryptedVaultKey: hybridWrap(GRANTEE_ID) },
    ],
    profileUpdates: [],
    revokes: [],
    encryptedPayload: payloadBlob(),
    baseVersion: 0,
  };
}

test("buildAuditEvent keeps workspaceId optional and omits it when absent", () => {
  const without = buildAuditEvent({ type: "auth.login", result: "failure" });
  assert.equal("workspaceId" in without, false);
  const blank = buildAuditEvent({ type: "auth.login", result: "failure", workspaceId: "  " });
  assert.equal("workspaceId" in blank, false);
  const withWs = buildAuditEvent({
    type: "vault.access.granted",
    result: "success",
    target: { id: VAULT_ID, type: "vault" },
    workspaceId: ` ${WORKSPACE_ID} `,
  });
  assert.equal(withWs.workspaceId, WORKSPACE_ID);
  assertSafe(withWs);
});

test("shared vaults: createSharedVault emits one vault.access.granted with workspaceId", async () => {
  const audit = new RecordingAuditEmitter();
  const vault = await sharedVaultsService(audit).createSharedVault(
    WORKSPACE_ID,
    ACTOR_ID,
    createVaultInput(),
  );
  assert.equal(vault.id, VAULT_ID);
  assert.equal(audit.events.length, 1);
  const event = audit.events[0]!;
  assert.equal(event.type, "vault.access.granted");
  assert.equal(event.result, "success");
  assert.equal(event.actorId, ACTOR_ID);
  assert.deepEqual(event.target, { id: VAULT_ID, type: "vault" });
  assert.equal(event.workspaceId, WORKSPACE_ID);
  assertSafe(event);
});

test("shared vaults: failed createSharedVault emits no audit event", async () => {
  const audit = new RecordingAuditEmitter();
  const service = sharedVaultsService(audit);
  await assert.rejects(() =>
    service.createSharedVault(WORKSPACE_ID, ACTOR_ID, {
      ...createVaultInput(),
      members: [{ userId: GRANTEE_ID, profileId: PROFILE_ID, encryptedVaultKey: hybridWrap(GRANTEE_ID) }],
    }),
  );
  assert.equal(audit.events.length, 0);
});

test("shared vaults: updateVaultAccess grant emits one granted event with workspaceId", async () => {
  const audit = new RecordingAuditEmitter();
  await sharedVaultsService(audit).updateVaultAccess(VAULT_ID, ACTOR_ID, grantInput());
  assert.equal(audit.events.length, 1);
  const event = audit.events[0]!;
  assert.equal(event.type, "vault.access.granted");
  assert.equal(event.actorId, ACTOR_ID);
  assert.deepEqual(event.target, { id: VAULT_ID, type: "vault" });
  assert.equal(event.workspaceId, WORKSPACE_ID);
  assertSafe(event);
});

test("shared vaults: profile-only update emits granted; empty update and rejected grant emit nothing", async () => {
  const audit = new RecordingAuditEmitter();
  const service = sharedVaultsService(audit);
  await service.updateVaultAccess(VAULT_ID, ACTOR_ID, {
    grants: [],
    profileUpdates: [{ userId: GRANTEE_ID, profileId: PROFILE_ID }],
    revokes: [],
    encryptedPayload: payloadBlob(),
    baseVersion: 0,
  });
  assert.equal(audit.events.length, 1);

  await service.updateVaultAccess(VAULT_ID, ACTOR_ID, {
    grants: [],
    profileUpdates: [],
    revokes: [],
    encryptedPayload: payloadBlob(),
    baseVersion: 0,
  });
  assert.equal(audit.events.length, 1);

  const bad = grantInput();
  bad.grants[0]!.encryptedVaultKey.crypto_version = 1;
  await assert.rejects(() => service.updateVaultAccess(VAULT_ID, ACTOR_ID, bad));
  assert.equal(audit.events.length, 1);
});

test("shared vaults: hook errors and timeouts never fail createSharedVault or updateVaultAccess", async () => {
  const warnings: string[] = [];
  const emitter = createAuditEventEmitter({
    plugins: [
      {
        id: "throws",
        onAuditEvent: () => {
          throw new Error("hook failure with secret-looking text");
        },
      },
      { id: "hangs", onAuditEvent: () => new Promise<void>(() => {}) },
    ],
    logger: { warn: (message) => warnings.push(message) },
    timeoutMs: 20,
  });
  const service = sharedVaultsService(emitter);
  await service.createSharedVault(WORKSPACE_ID, ACTOR_ID, createVaultInput());
  await service.updateVaultAccess(VAULT_ID, ACTOR_ID, grantInput());
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.ok(warnings.length >= 2);
  assert.equal(warnings.some((message) => message.includes("secret")), false);
});

function membersService(
  audit: AuditEventEmitter,
  overrides: Partial<WorkspaceMembersServiceDeps> & { query?: Query } = {},
) {
  const { query: extraQuery, ...rest } = overrides;
  const query: Query = async (sql, params) => {
    const extra = extraQuery ? await extraQuery(sql, params) : undefined;
    if (extra !== undefined) {
      return extra;
    }
    if (sql.includes("SELECT owner_id FROM workspaces")) {
      return [{ owner_id: ACTOR_ID }];
    }
    if (sql.includes("FROM workspace_invitations")) {
      return [{ id: INVITATION_ID, status: "pending", invited_by_user_id: ACTOR_ID }];
    }
    if (sql.includes("FROM workspace_members")) {
      return [{ id: "1000000000000000008", invited_by_user_id: ACTOR_ID }];
    }
    if (sql.includes("is_personal")) {
      return [{ id: VAULT_ID, is_personal: false }];
    }
    if (sql.includes("FROM vault_profiles")) {
      return [];
    }
    return sharedDbQuery(sql, params);
  };
  return new WorkspaceMembersService({
    db: { query } as never,
    workspaces: { findById: async () => workspaceRow(), hasAccess: async () => true },
    publicAppBaseUrl: "http://localhost:5173",
    emailTemplates: { sendWorkspaceInvite: async () => {} },
    deploymentMode: "saas",
    config: entitlementConfig(),
    auditEvents: audit,
    ...rest,
  });
}

test("members: updateInvitationVaultAccess emits granted and revoked with workspaceId", async () => {
  const audit = new RecordingAuditEmitter();
  const service = membersService(audit);
  await service.updateInvitationVaultAccess(WORKSPACE_ID, ACTOR_ID, INVITATION_ID, [
    { vaultId: VAULT_ID, profileId: PROFILE_ID },
    { vaultId: VAULT_ID, profileId: null },
  ]);
  assert.deepEqual(
    audit.events.map((event) => event.type),
    ["vault.access.granted", "vault.access.revoked"],
  );
  for (const event of audit.events) {
    assert.equal(event.workspaceId, WORKSPACE_ID);
    assert.equal(event.actorId, ACTOR_ID);
    assert.deepEqual(event.target, { id: VAULT_ID, type: "vault" });
    assertSafe(event);
  }
});

test("members: updateInvitationVaultAccess with no changes emits nothing", async () => {
  const audit = new RecordingAuditEmitter();
  await membersService(audit).updateInvitationVaultAccess(
    WORKSPACE_ID,
    ACTOR_ID,
    INVITATION_ID,
    [],
  );
  assert.equal(audit.events.length, 0);
});

test("members: updateMemberVaultAccess grant emits exactly one granted event (no duplicates)", async () => {
  const audit = new RecordingAuditEmitter();
  const vaultService = sharedVaultsService(audit);
  const service = membersService(audit, { vaultService });
  await service.updateMemberVaultAccess(WORKSPACE_ID, ACTOR_ID, GRANTEE_ID, [
    {
      vaultId: VAULT_ID,
      profileId: PROFILE_ID,
      encryptedVaultKey: hybridWrap(GRANTEE_ID),
      encryptedPayload: payloadBlob(),
      baseVersion: 0,
    },
  ]);
  assert.equal(audit.events.length, 1);
  assert.equal(audit.events[0]?.type, "vault.access.granted");
  assert.equal(audit.events[0]?.workspaceId, WORKSPACE_ID);
  assert.deepEqual(audit.events[0]?.target, { id: VAULT_ID, type: "vault" });
  assertSafe(audit.events[0]!);
});

test("members: updateMemberVaultAccess revoke is emitted once by the vault-sharing path", async () => {
  const audit = new RecordingAuditEmitter();
  const vaultService = new WorkspaceSharedVaultsService({
    vaults: {
      findById: async () => sharedVaultRow(),
      canReadVault: async () => true,
      canManageVaultSettings: async () => true,
    } as never,
    workspaces: {
      findById: async () => workspaceRow(),
      hasAccess: async () => true,
    } as never,
    db: { query: sharedDbQuery, transaction: async () => undefined } as never,
    vaultSharing: {
      shareVault: async () => {},
      revokeVaultAccess: async (vaultId: string, actorId: string) => {
        audit.emit(
          buildAuditEvent({
            type: "vault.access.revoked",
            actorId,
            target: { id: vaultId, type: "vault" },
            workspaceId: WORKSPACE_ID,
            result: "success",
          }),
        );
      },
    },
    config: entitlementConfig(),
    auditEvents: audit,
  });
  const service = membersService(audit, {
    vaultService,
    query: async (sql) =>
      sql.includes("FROM vault_profiles") && sql.includes("SELECT profile_id")
        ? [{ profile_id: PROFILE_ID }]
        : undefined,
  });
  await service.updateMemberVaultAccess(WORKSPACE_ID, ACTOR_ID, GRANTEE_ID, [
    {
      vaultId: VAULT_ID,
      profileId: null,
      rotatedVaultKeys: [{ userId: ACTOR_ID, encryptedVaultKey: hybridWrap(ACTOR_ID) }],
      encryptedPayload: payloadBlob(),
      baseVersion: 0,
    },
  ]);
  assert.deepEqual(
    audit.events.map((event) => event.type),
    ["vault.access.revoked"],
  );
  assert.equal(audit.events[0]?.workspaceId, WORKSPACE_ID);
});

test("members: role change and removal events carry workspaceId and the removed user id", async () => {
  const MEMBER_ID = "1000000000000000002";
  const NEW_ROLE_ID = "1000000000000000005";
  const audit = new RecordingAuditEmitter();
  const service = membersService(audit, {
    query: async (sql) => {
      if (sql.includes("FROM roles") && sql.includes("builtin_key")) {
        return [{ id: NEW_ROLE_ID, builtin_key: "user", name: "User" }];
      }
      if (sql.includes("SELECT id, role_id, invited_by_user_id FROM workspace_members")) {
        return [{ id: "m2", role_id: ROLE_ID, invited_by_user_id: ACTOR_ID }];
      }
      if (sql.includes("SELECT id, invited_by_user_id FROM workspace_members")) {
        return [{ id: "m2", invited_by_user_id: ACTOR_ID }];
      }
      if (sql.includes("UPDATE workspace_members") || sql.startsWith("DELETE")) {
        return [];
      }
      return undefined;
    },
  });
  await service.updateMemberRole(WORKSPACE_ID, ACTOR_ID, MEMBER_ID, NEW_ROLE_ID);
  await service.removeMember(WORKSPACE_ID, ACTOR_ID, MEMBER_ID);
  assert.deepEqual(
    audit.events.map((event) => event.type),
    ["workspace.member.role_changed", "workspace.member.removed"],
  );
  for (const event of audit.events) {
    assert.equal(event.workspaceId, WORKSPACE_ID);
    assert.deepEqual(event.target, { id: MEMBER_ID, type: "workspace_member" });
    assertSafe(event);
  }
});

test("members: removal succeeds when the audit hook throws or hangs", async () => {
  const emitter = createAuditEventEmitter({
    plugins: [
      {
        id: "throws",
        onAuditEvent: () => {
          throw new Error("boom");
        },
      },
      { id: "hangs", onAuditEvent: () => new Promise<void>(() => {}) },
    ],
    timeoutMs: 20,
  });
  const service = membersService(emitter, {
    query: async (sql) => {
      if (sql.includes("SELECT id, invited_by_user_id FROM workspace_members")) {
        return [{ id: "m2", invited_by_user_id: ACTOR_ID }];
      }
      return undefined;
    },
  });
  await service.removeMember(WORKSPACE_ID, ACTOR_ID, GRANTEE_ID);
});

const LOGIN_KEY = new Uint8Array(32).fill(7);

class MemoryRedis {
  private readonly values = new Map<string, string>();
  async setWithTtl(key: string, value: string): Promise<void> {
    this.values.set(key, value);
  }
  async setIfNotExistsWithTtl(key: string, value: string): Promise<boolean> {
    if (this.values.has(key)) {
      return false;
    }
    this.values.set(key, value);
    return true;
  }
  async get(key: string): Promise<string | null> {
    return this.values.get(key) ?? null;
  }
  async del(key: string): Promise<number> {
    return this.values.delete(key) ? 1 : 0;
  }
  async incr(key: string): Promise<number> {
    const next = Number(this.values.get(key) ?? "0") + 1;
    this.values.set(key, String(next));
    return next;
  }
  async expire(): Promise<boolean> {
    return true;
  }
  async ttl(): Promise<number> {
    return 60;
  }
}

function authServiceFor(audit: AuditEventEmitter, instanceLoginAllowed: boolean) {
  const material = createLoginVerifier(LOGIN_KEY);
  return new AuthService({
    redis: new MemoryRedis(),
    users: {
      findByEmail: async () => null,
      isTwoFactorEnabled: async () => false,
      hasAnyUsers: async () => true,
      findLoginVerifierByEmail: async () => ({
        userId: "u-blocked",
        verifier: material.verifier,
        salt: material.salt,
      }),
    },
    emailTemplates: { sendAuthEmailCode: async () => undefined },
    config: createTestApiConfig({ deploymentMode: "self_hosted", emailProvider: "logger" }),
    resolveEmailDeliverable: async () => false,
    resolveInstanceLoginAllowed: async () => instanceLoginAllowed,
    auditEvents: audit,
  });
}

test("auth: valid password for a blocked account emits one auth.login failure", async () => {
  const audit = new RecordingAuditEmitter();
  await assert.rejects(
    () =>
      authServiceFor(audit, false).loginWithMasterPasswordProof({
        email: "blocked@example.com",
        loginKey: LOGIN_KEY,
        requestIp: "198.51.100.9",
        client: "blocked-client",
      }),
    (error: unknown) => error instanceof AuthError && error.code === "ACCOUNT_BLOCKED",
  );
  assert.equal(audit.events.length, 1);
  const event = audit.events[0]!;
  assert.equal(event.type, "auth.login");
  assert.equal(event.result, "failure");
  assert.equal(event.actorId, "u-blocked");
  assert.deepEqual(event.target, { id: "u-blocked", type: "user" });
  assert.equal(event.ip, "198.51.100.9");
  assert.equal(event.client, "blocked-client");
  assertSafe(event);
});

test("auth: allowed account does not emit a login failure at the instance gate", async () => {
  const audit = new RecordingAuditEmitter();
  const result = await authServiceFor(audit, true).loginWithMasterPasswordProof({
    email: "ok@example.com",
    loginKey: LOGIN_KEY,
    requestIp: "198.51.100.9",
  });
  assert.equal(result.userExists, true);
  assert.equal(audit.events.length, 0);
});

test("auth: blocked account via passkey first factor emits auth.login failure with request context", async () => {
  const audit = new RecordingAuditEmitter();
  await assert.rejects(
    () =>
      authServiceFor(audit, false).createAuthStateForExistingUser({
        email: "blocked@example.com",
        userId: "u-blocked",
        pendingTwoFactor: false,
        requestIp: "203.0.113.4",
        client: "pk-client",
      }),
    (error: unknown) => error instanceof AuthError && error.code === "ACCOUNT_BLOCKED",
  );
  assert.equal(audit.events.length, 1);
  assert.equal(audit.events[0]?.ip, "203.0.113.4");
  assert.equal(audit.events[0]?.client, "pk-client");
});

const RP_ID = "localhost";
const ORIGIN = "http://localhost:5173";
const CREDENTIAL_ID = "cred-1";

function b64url(buffer: Buffer): string {
  return buffer.toString("base64url");
}

function webauthnFixture() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
  const x = Buffer.from(jwk.x, "base64url");
  const y = Buffer.from(jwk.y, "base64url");
  const cosePublicKey = Buffer.concat([
    Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]),
    x,
    Buffer.from([0x22, 0x58, 0x20]),
    y,
  ]);
  const credential: WebAuthnCredentialRecord = {
    id: "row-1",
    userId: "u-pk",
    credentialId: CREDENTIAL_ID,
    publicKey: new Uint8Array(cosePublicKey),
    signCount: 0,
    transports: [],
    authenticatorAttachment: "platform",
    aaguid: null,
    name: "Passkey",
    backedUp: false,
    createdAt: "",
    lastUsedAt: null,
  };
  const challenge = b64url(Buffer.from("challenge-bytes-0123456789abcdef"));

  function assertion(opts: { tamper?: boolean } = {}) {
    const authData = Buffer.concat([
      createHash("sha256").update(RP_ID).digest(),
      Buffer.from([0x01]),
      Buffer.from([0, 0, 0, 1]),
    ]);
    const clientDataJSON = Buffer.from(
      JSON.stringify({ type: "webauthn.get", challenge, origin: ORIGIN }),
    );
    const signer = createSign("sha256");
    signer.update(Buffer.concat([authData, createHash("sha256").update(clientDataJSON).digest()]));
    const signature = signer.sign(privateKey);
    if (opts.tamper) {
      signature[signature.length - 1] = (signature[signature.length - 1]! ^ 0xff) & 0xff;
    }
    return {
      id: CREDENTIAL_ID,
      rawId: CREDENTIAL_ID,
      type: "public-key" as const,
      clientExtensionResults: {},
      response: {
        authenticatorData: b64url(authData),
        clientDataJSON: b64url(clientDataJSON),
        signature: b64url(signature),
      },
    };
  }

  async function setup(audit: AuditEventEmitter, authStateCalls: unknown[] = []) {
    const redis = new MemoryRedis();
    await redis.setWithTtl(
      "webauthn:challenge:ch-1",
      JSON.stringify({
        kind: "authentication",
        challenge,
        userId: null,
        email: null,
        attachment: null,
        createdAt: new Date().toISOString(),
      }),
    );
    const service = new WebAuthnService({
      redis,
      credentials: {
        findByCredentialId: async (id: string) => (id === CREDENTIAL_ID ? credential : null),
        updateSignCount: async () => {},
      } as never,
      users: {
        findById: async () => ({ id: "u-pk", email: "pk@example.com" }),
        isTwoFactorEnabled: async () => false,
      } as never,
      authService: {
        removeAuthState: async () => {},
        createAuthStateForExistingUser: async (params) => {
          authStateCalls.push(params);
          return { authStateId: "auth-pk", nextStep: "device_check" as const };
        },
      },
      config: createTestApiConfig({ webauthnRpId: RP_ID, webauthnOrigins: [ORIGIN] }),
      auditEvents: audit,
    });
    return service;
  }

  return { assertion, setup };
}

test("webauthn: invalid assertion emits one auth.login failure", async () => {
  const audit = new RecordingAuditEmitter();
  const fixture = webauthnFixture();
  const service = await fixture.setup(audit);
  await assert.rejects(
    () =>
      service.authenticationVerify({
        challengeId: "ch-1",
        response: fixture.assertion({ tamper: true }) as never,
        requestIp: "192.0.2.50",
        client: "pk-browser",
      }),
    (error: unknown) =>
      error instanceof WebAuthnError && error.code === "WEBAUTHN_VERIFICATION_FAILED",
  );
  assert.equal(audit.events.length, 1);
  const event = audit.events[0]!;
  assert.equal(event.type, "auth.login");
  assert.equal(event.result, "failure");
  assert.equal(event.actorId, "u-pk");
  assert.deepEqual(event.target, { id: "u-pk", type: "user" });
  assert.equal(event.ip, "192.0.2.50");
  assert.equal(event.client, "pk-browser");
  assertSafe(event);
});

test("webauthn: unknown credential and expired challenge emit failure with null actor", async () => {
  const audit = new RecordingAuditEmitter();
  const fixture = webauthnFixture();
  const service = await fixture.setup(audit);
  await assert.rejects(() =>
    service.authenticationVerify({
      challengeId: "ch-1",
      response: { ...fixture.assertion(), id: "unknown" } as never,
    }),
  );
  await assert.rejects(() =>
    service.authenticationVerify({
      challengeId: "missing",
      response: fixture.assertion() as never,
    }),
  );
  assert.equal(audit.events.length, 2);
  for (const event of audit.events) {
    assert.equal(event.type, "auth.login");
    assert.equal(event.result, "failure");
    assert.equal(event.actorId, null);
    assert.equal(event.target, null);
  }
});

test("webauthn: successful verify emits no duplicate login event and forwards request context", async () => {
  const audit = new RecordingAuditEmitter();
  const calls: unknown[] = [];
  const fixture = webauthnFixture();
  const service = await fixture.setup(audit, calls);
  const result = await service.authenticationVerify({
    challengeId: "ch-1",
    response: fixture.assertion() as never,
    requestIp: "192.0.2.51",
    client: "pk-browser",
  });
  assert.equal(result.authStateId, "auth-pk");
  assert.equal(audit.events.length, 0);
  assert.deepEqual(calls, [
    {
      email: "pk@example.com",
      userId: "u-pk",
      pendingTwoFactor: false,
      requestIp: "192.0.2.51",
      client: "pk-browser",
    },
  ]);
});

test("webauthn: audit hook errors and timeouts do not change the verify failure", async () => {
  const emitter = createAuditEventEmitter({
    plugins: [
      {
        id: "throws",
        onAuditEvent: () => {
          throw new Error("hook failure");
        },
      },
      { id: "hangs", onAuditEvent: () => new Promise<void>(() => {}) },
    ],
    timeoutMs: 20,
  });
  const fixture = webauthnFixture();
  const service = await fixture.setup(emitter);
  await assert.rejects(
    () =>
      service.authenticationVerify({
        challengeId: "ch-1",
        response: fixture.assertion({ tamper: true }) as never,
      }),
    (error: unknown) =>
      error instanceof WebAuthnError && error.code === "WEBAUTHN_VERIFICATION_FAILED",
  );
});
