import assert from "node:assert/strict";
import test from "node:test";
import { hashSetupCode } from "../src/setup/codes.ts";
import { SetupError, SetupService } from "../src/setup/service.ts";
import type { RegistrationMode, ServerInstanceSettingsRow } from "../src/setup/types.ts";

class InMemoryRedis {
  private readonly values = new Map<string, string>();

  async setWithTtl(key: string, value: string, _ttlSeconds: number): Promise<void> {
    this.values.set(key, value);
  }

  async setIfNotExistsWithTtl(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    if (this.values.has(key)) {
      return false;
    }
    await this.setWithTtl(key, value, ttlSeconds);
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

  async expire(_key: string, _seconds: number): Promise<boolean> {
    return true;
  }

  async ttl(key: string): Promise<number> {
    return this.values.has(key) ? 60 : -2;
  }
}

class MemoryInstanceStore {
  row: ServerInstanceSettingsRow = {
    registrationMode: "invite_only",
    setupCompletedAt: null,
    workspaceId: null,
    updatedAt: new Date().toISOString(),
  };

  async read() {
    return this.row;
  }

  async writeRegistrationMode(mode: RegistrationMode) {
    if (mode === "open") {
      throw new Error("open registration is not available on self-hosted instances");
    }
    this.row = { ...this.row, registrationMode: mode, updatedAt: new Date().toISOString() };
    return this.row;
  }

  async markSetupCompleted(completedAt: string) {
    this.row = {
      ...this.row,
      setupCompletedAt: this.row.setupCompletedAt ?? completedAt,
      registrationMode: "invite_only",
      updatedAt: new Date().toISOString(),
    };
    return this.row;
  }

  async markSetupCompletedWithWorkspace(completedAt: string, workspaceId: string) {
    this.row = {
      ...this.row,
      setupCompletedAt: this.row.setupCompletedAt ?? completedAt,
      workspaceId: this.row.workspaceId ?? workspaceId,
      registrationMode: "invite_only",
      updatedAt: new Date().toISOString(),
    };
    return this.row;
  }
}

type InvitationRow = {
  id: string;
  workspace_id: string;
  email: string;
  role_id: string;
  invited_by_user_id: string;
  token_hash: string;
  status: string;
  expires_at: string;
  delivery_status: string;
  delivery_method: string;
};

class MemoryPostgres {
  recoveryExported = true;
  /** When false, recovery wrap SELECT returns no rows (enroll never completed). */
  recoveryWrapPresent = true;
  userIds: string[] = ["user-1"];
  roles: Array<{ id: string; builtin_key: string }> = [
    { id: "role-admin", builtin_key: "admin" },
    { id: "role-user", builtin_key: "user" },
  ];
  invitations: InvitationRow[] = [];
  workspaceUpdates: Array<{ name: string; tile_color: string; workspace_id: string }> = [];
  setupCompletedAt: string | null = null;
  instanceWorkspaceId: string | null = null;
  failOnInviteInsert = false;
  ownerWorkspaceId = "ws-1";
  ownerVaultId = "vault-1";
  ownerDeviceId = "device-1";
  deletedUserIds: string[] = [];
  deletedWorkspaceOwnerIds: string[] = [];

  private async handleQuery<T extends Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
  ): Promise<T[]> {
    const normalized = sql.replace(/\s+/g, " ").trim().toLowerCase();

    if (normalized.includes("select count(*)::text as count from users")) {
      return [{ count: String(this.userIds.length) }] as T[];
    }

    if (
      normalized.includes("from users") &&
      normalized.includes("where id =") &&
      !normalized.includes("delete")
    ) {
      const id = String(params[0]);
      return (this.userIds.includes(id) ? [{ id }] : []) as T[];
    }

    if (normalized.includes("from user_vault_recovery_wrap")) {
      if (!this.recoveryWrapPresent) {
        return [] as T[];
      }
      return (
        this.recoveryExported
          ? [{ exported_at: new Date().toISOString() }]
          : [{ exported_at: null }]
      ) as T[];
    }

    if (normalized.includes("update server_instance_settings") && normalized.includes("workspace_id = null")) {
      this.instanceWorkspaceId = null;
      return [] as T[];
    }

    if (normalized.startsWith("delete from workspaces")) {
      this.deletedWorkspaceOwnerIds.push(String(params[0]));
      this.ownerWorkspaceId = "";
      return [] as T[];
    }

    if (normalized.startsWith("delete from users")) {
      const id = String(params[0]);
      this.deletedUserIds.push(id);
      this.userIds = this.userIds.filter((row) => row !== id);
      return [] as T[];
    }

    if (normalized.includes("from workspaces") && normalized.includes("owner_id")) {
      return this.ownerWorkspaceId ? ([{ id: this.ownerWorkspaceId }] as T[]) : ([] as T[]);
    }

    if (normalized.includes("from vaults") && normalized.includes("is_personal")) {
      return [{ id: this.ownerVaultId }] as T[];
    }

    if (normalized.includes("from devices") && normalized.includes("user_id")) {
      return [{ id: this.ownerDeviceId }] as T[];
    }

    if (normalized.includes("update workspaces") && normalized.includes("tile_color")) {
      this.workspaceUpdates.push({
        name: String(params[0]),
        tile_color: String(params[1]),
        workspace_id: String(params[2]),
      });
      return [] as T[];
    }

    if (normalized.includes("from roles") && normalized.includes("builtin_key")) {
      return this.roles as unknown as T[];
    }

    if (
      normalized.includes("from workspace_invitations") &&
      normalized.includes("lower(email)") &&
      normalized.includes("status = 'pending'")
    ) {
      const workspaceId = String(params[0]);
      const email = String(params[1]);
      const existing = this.invitations.find(
        (row) =>
          row.workspace_id === workspaceId &&
          row.email === email &&
          row.status === "pending",
      );
      return (existing ? [{ id: existing.id }] : []) as T[];
    }

    if (normalized.includes("insert into workspace_invitations")) {
      if (this.failOnInviteInsert) {
        throw new Error("invite insert failed");
      }
      this.invitations.push({
        id: String(params[0]),
        workspace_id: String(params[1]),
        email: String(params[2]),
        role_id: String(params[3]),
        invited_by_user_id: String(params[4]),
        token_hash: String(params[5]),
        status: "pending",
        expires_at: String(params[6]),
        delivery_status: "pending",
        delivery_method: "email",
      });
      return [] as T[];
    }

    if (normalized.includes("update server_instance_settings") && normalized.includes("setup_completed_at")) {
      this.setupCompletedAt = this.setupCompletedAt ?? String(params[0]);
      if (params[1] != null) {
        this.instanceWorkspaceId = this.instanceWorkspaceId ?? String(params[1]);
      }
      return [
        {
          setup_completed_at: this.setupCompletedAt,
          workspace_id: this.instanceWorkspaceId,
        },
      ] as T[];
    }

    if (normalized.includes("insert into workspace_member_item_category_preferences")) {
      return [] as T[];
    }

    return [] as T[];
  }

  async query<T extends Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.handleQuery<T>(sql, params);
  }

  async transaction<T>(
    fn: (tx: {
      query<R extends Record<string, unknown>>(sql: string, params?: unknown[]): Promise<R[]>;
    }) => Promise<T>,
  ): Promise<T> {
    const snapshot = {
      invitations: this.invitations.map((row) => ({ ...row })),
      workspaceUpdates: this.workspaceUpdates.map((row) => ({ ...row })),
      setupCompletedAt: this.setupCompletedAt,
      instanceWorkspaceId: this.instanceWorkspaceId,
      userIds: [...this.userIds],
      ownerWorkspaceId: this.ownerWorkspaceId,
      deletedUserIds: [...this.deletedUserIds],
      deletedWorkspaceOwnerIds: [...this.deletedWorkspaceOwnerIds],
    };
    try {
      return await fn({
        query: async <R extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
          this.handleQuery<R>(sql, params),
      });
    } catch (error) {
      this.invitations = snapshot.invitations;
      this.workspaceUpdates = snapshot.workspaceUpdates;
      this.setupCompletedAt = snapshot.setupCompletedAt;
      this.instanceWorkspaceId = snapshot.instanceWorkspaceId;
      this.userIds = snapshot.userIds;
      this.ownerWorkspaceId = snapshot.ownerWorkspaceId;
      this.deletedUserIds = snapshot.deletedUserIds;
      this.deletedWorkspaceOwnerIds = snapshot.deletedWorkspaceOwnerIds;
      throw error;
    }
  }
}

function createService(overrides: {
  redis?: InMemoryRedis;
  hasAnyUsers?: boolean;
  findByEmail?: () => Promise<{ id: string; email: string } | null>;
  /** Mutable catalog synced with MemoryPostgres deletes for replace-incomplete-owner tests. */
  catalogUser?: { id: string; email: string } | null;
  setupCodePlaintext?: string;
  postgres?: MemoryPostgres;
  smtpActive?: boolean;
  deliverPendingInvitationEmails?: () => Promise<{ delivered: number }>;
  logger?: { info: (...args: unknown[]) => void; warn: (...args: unknown[]) => void };
  generateSetupCode?: () => string;
} = {}) {
  const redis = overrides.redis ?? new InMemoryRedis();
  const instanceSettings = new MemoryInstanceStore();
  const postgres = overrides.postgres ?? new MemoryPostgres();
  const deliverCalls: Array<{ delivered: number }> = [];
  const sessionCreates: Array<{ userId: string; deviceId: string | null | undefined }> = [];
  const catalog = {
    user:
      overrides.catalogUser !== undefined
        ? overrides.catalogUser
        : overrides.hasAnyUsers
          ? { id: "user-1", email: "owner@example.com" }
          : null,
  };
  const deliverPendingInvitationEmails =
    overrides.deliverPendingInvitationEmails ??
    (async () => {
      const result = { delivered: 0 };
      deliverCalls.push(result);
      return result;
    });
  const service = new SetupService({
    redis,
    users: {
      hasAnyUsers: async () => {
        if (overrides.catalogUser !== undefined || postgres.deletedUserIds.length > 0) {
          return catalog.user !== null && postgres.userIds.length > 0;
        }
        return overrides.hasAnyUsers ?? false;
      },
      findByEmail:
        overrides.findByEmail ??
        (async (email: string) => {
          if (catalog.user && catalog.user.email === email && postgres.userIds.includes(catalog.user.id)) {
            return catalog.user;
          }
          return null;
        }),
    },
    instanceSettings,
    mailSettings: {
      getPublicSettings: async () => ({
        smtpHost: "",
        smtpPort: 587,
        smtpTlsMode: "starttls",
        smtpUsername: "",
        emailFrom: "",
        publicAppUrl: "https://app.example",
        passwordSet: false,
        passwordUnreadable: false,
        smtpActive: overrides.smtpActive ?? false,
        smtpVerifiedAt: null,
      }),
      updateForSetup: async () => {
        throw new Error("not used");
      },
      sendTestEmailForSetup: async () => {
        throw new Error("not used");
      },
      skipMailForSetup: async () => {
        throw new Error("not used");
      },
      updatePublicAppUrlPreservingVerification: async () => {
        throw new Error("not used");
      },
    },
    authService: {
      claimEmptyCatalogBootstrap: async () => true,
      createRegistrationAuthStateForTrustedEmail: async () => "auth-state-1",
    },
    sessionService: {
      createSession: async (userId, opts) => {
        sessionCreates.push({ userId, deviceId: opts?.deviceId });
        return {
          accessToken: "full-token",
          expiresAt: new Date().toISOString(),
          scope: null,
        };
      },
    },
    workspaceSettings: {
      updateSettings: async () => {
        throw new Error("not used");
      },
    },
    workspaceMembers: {
      createInvitations: async () => ({ created: [], deliveryStatus: "pending" as const }),
      hasPendingInvitationForEmail: async () => false,
      deliverPendingInvitationEmails,
    },
    postgres,
    config: {
      deploymentMode: "self_hosted",
      nodeEnv: "test",
      registrationAuthStateTtlSeconds: 3600,
      sessionTtlSeconds: 3600,
      setupCodeMaxAttempts: 3,
      setupCodePlaintext: overrides.setupCodePlaintext ?? "aaaa-bbbb-cccc-dddd",
    },
    logger: overrides.logger as never,
    generateSetupCode: overrides.generateSetupCode,
    generateSessionId: () => "setup-session-1",
  });
  return { service, redis, instanceSettings, postgres, deliverCalls, sessionCreates };
}

async function seedReadyToFinish(
  overrides: {
    postgres?: MemoryPostgres;
    smtpActive?: boolean;
    deliverPendingInvitationEmails?: () => Promise<{ delivered: number }>;
    logger?: { info: (...args: unknown[]) => void; warn: (...args: unknown[]) => void };
  } = {},
) {
  const seeded = createService({
    setupCodePlaintext: "aaaa-bbbb-cccc-dddd",
    postgres: overrides.postgres,
    smtpActive: overrides.smtpActive,
    deliverPendingInvitationEmails: overrides.deliverPendingInvitationEmails,
    logger: overrides.logger,
  });
  await seeded.service.ensureBootstrapCode();
  const verified = await seeded.service.verifyCode("aaaa-bbbb-cccc-dddd");
  const sessionRaw = await seeded.redis.get(`setup:session:${verified.setupToken}`);
  assert.ok(sessionRaw);
  const session = JSON.parse(sessionRaw) as {
    id: string;
    createdAt: string;
    ownerEmail?: string;
    authStateId?: string;
  };
  session.ownerEmail = "owner@example.com";
  session.authStateId = "auth-state-finish";
  await seeded.redis.setWithTtl(`setup:session:${verified.setupToken}`, JSON.stringify(session), 3600);
  await seeded.redis.setWithTtl(
    "registration:result:auth-state-finish",
    JSON.stringify({
      userId: "user-1",
      workspaceId: "ws-1",
      vaultId: "vault-1",
      deviceId: "device-1",
    }),
    3600,
  );
  return {
    ...seeded,
    setupToken: verified.setupToken,
  };
}

test("ensureBootstrapCode mints hash from plaintext env without logging plaintext via hash lookup", async () => {
  const { service, redis } = createService({ setupCodePlaintext: "1111-2222-3333-4444" });
  await service.ensureBootstrapCode();
  const hash = await redis.get("setup:code:hash");
  assert.equal(hash, hashSetupCode("1111-2222-3333-4444"));
});

test("verifyCode is one-time-session gated with attempt limit", async () => {
  const { service } = createService({ setupCodePlaintext: "abcd-ef01-2345-6789" });
  await service.ensureBootstrapCode();

  await assert.rejects(
    () => service.verifyCode("wrong-code"),
    (error: unknown) => error instanceof SetupError && error.code === "SETUP_CODE_INVALID",
  );
  await assert.rejects(
    () => service.verifyCode("wrong-code-2"),
    (error: unknown) => error instanceof SetupError && error.code === "SETUP_CODE_INVALID",
  );
  await assert.rejects(
    () => service.verifyCode("wrong-code-3"),
    (error: unknown) => error instanceof SetupError && error.code === "SETUP_CODE_LOCKED",
  );

  const { service: okService } = createService({ setupCodePlaintext: "abcd-ef01-2345-6789" });
  await okService.ensureBootstrapCode();
  const verified = await okService.verifyCode("abcd-ef01-2345-6789");
  assert.ok(verified.setupToken);
  assert.ok(verified.expiresAt);
});

test("getStatus stays required until setup_completed_at even when users already exist", async () => {
  const { service } = createService();
  assert.deepEqual(await service.getStatus(), { required: false, deploymentMode: "self_hosted" });
  await service.ensureBootstrapCode();
  assert.deepEqual(await service.getStatus(), { required: true, deploymentMode: "self_hosted" });

  // Owner row may exist after a failed finish / closed tab — wizard must stay reachable.
  const { service: populated, instanceSettings } = createService({ hasAnyUsers: true });
  await populated.ensureBootstrapCode();
  assert.deepEqual(await populated.getStatus(), { required: true, deploymentMode: "self_hosted" });

  await instanceSettings.markSetupCompleted(new Date().toISOString());
  assert.deepEqual(await populated.getStatus(), { required: false, deploymentMode: "self_hosted" });
});

test("verifyCode stays available while setup is incomplete even if users exist", async () => {
  const fixture = createService({
    hasAnyUsers: true,
    setupCodePlaintext: "abcd-ef01-2345-6789",
  });
  await fixture.service.ensureBootstrapCode();
  const verified = await fixture.service.verifyCode("abcd-ef01-2345-6789");
  assert.ok(verified.setupToken);
  assert.equal(await fixture.redis.get(`setup:session:${verified.setupToken}`) !== null, true);

  await fixture.instanceSettings.markSetupCompleted(new Date().toISOString());
  await assert.rejects(
    () => fixture.service.verifyCode("abcd-ef01-2345-6789"),
    (error: unknown) => error instanceof SetupError && error.code === "SETUP_NOT_REQUIRED",
  );
});

test("ensureBootstrapCode remints after attempt lockout and logs operator unlock hint", async () => {
  const infoLogs: Array<{ message: string; extra?: Record<string, unknown> }> = [];
  const { service, redis } = createService({
    // Empty plaintext so ensureBootstrapCode mints via generateSetupCode.
    setupCodePlaintext: "",
    generateSetupCode: () => "zzzz-yyyy-xxxx-wwww",
    logger: {
      info: (message: string, extra?: Record<string, unknown>) => {
        infoLogs.push({ message, extra });
      },
      warn: () => undefined,
    },
  });
  // Force lockout state with a stale hash present.
  await redis.setWithTtl("setup:code:hash", hashSetupCode("stale-code-value-here"), 3600);
  await redis.setWithTtl("setup:code:attempts", "10", 3600);

  await service.ensureBootstrapCode();

  const hash = await redis.get("setup:code:hash");
  assert.equal(hash, hashSetupCode("zzzz-yyyy-xxxx-wwww"));
  assert.equal(await redis.get("setup:code:attempts"), "0");
  assert.ok(
    infoLogs.some(
      (entry) =>
        entry.extra?.event === "setup_code_lockout_cleared" &&
        String(entry.extra.hint).includes("restart the API"),
    ),
  );
  assert.ok(
    infoLogs.some(
      (entry) =>
        entry.extra?.event === "setup_code_minted" &&
        entry.extra?.setup_code === "zzzz-yyyy-xxxx-wwww" &&
        String(entry.extra.unlock_hint).includes("restart the API"),
    ),
  );
});

test("requireSession stays valid after owner user exists until setup is marked complete", async () => {
  const empty = createService({ setupCodePlaintext: "aaaa-bbbb-cccc-dddd" });
  await empty.service.ensureBootstrapCode();
  const verified = await empty.service.verifyCode("aaaa-bbbb-cccc-dddd");

  const midWizard = createService({
    redis: empty.redis,
    hasAnyUsers: true,
    setupCodePlaintext: "aaaa-bbbb-cccc-dddd",
  });
  const session = await midWizard.service.requireSession(verified.setupToken);
  assert.equal(session.id, verified.setupToken);

  await midWizard.instanceSettings.markSetupCompleted(new Date().toISOString());
  await assert.rejects(
    () => midWizard.service.requireSession(verified.setupToken),
    (error: unknown) => error instanceof SetupError && error.code === "SETUP_NOT_REQUIRED",
  );
});

test("finish with invites creates pending invitations for the requested builtin roles", async () => {
  const fixture = await seedReadyToFinish();
  const result = await fixture.service.finish(fixture.setupToken, {
    workspaceName: "Acme",
    tileColor: "#112233",
    invitations: [
      { email: "admin@example.com", roleBuiltinId: "admin" },
      { email: "member@example.com", roleBuiltinId: "user" },
    ],
  });

  assert.equal(result.signInRequired, false);
  assert.equal(result.accessToken, "full-token");
  assert.equal(result.workspaceId, "ws-1");
  assert.equal(fixture.sessionCreates.length, 1);
  assert.equal(fixture.sessionCreates[0]?.userId, "user-1");
  assert.equal(fixture.postgres.workspaceUpdates.length, 1);
  assert.equal(fixture.postgres.workspaceUpdates[0]?.name, "Acme");
  assert.equal(fixture.postgres.invitations.length, 2);
  assert.equal(fixture.postgres.invitations[0]?.email, "admin@example.com");
  assert.equal(fixture.postgres.invitations[0]?.role_id, "role-admin");
  assert.equal(fixture.postgres.invitations[0]?.delivery_status, "pending");
  assert.equal(fixture.postgres.invitations[0]?.delivery_method, "email");
  assert.equal(fixture.postgres.invitations[0]?.status, "pending");
  assert.equal(fixture.postgres.invitations[1]?.email, "member@example.com");
  assert.equal(fixture.postgres.invitations[1]?.role_id, "role-user");
  assert.equal(fixture.postgres.invitations[1]?.delivery_status, "pending");
  assert.ok(fixture.instanceSettings.row.setupCompletedAt);
  assert.equal(fixture.instanceSettings.row.workspaceId, "ws-1");
  assert.equal(fixture.postgres.instanceWorkspaceId, "ws-1");
  assert.equal(fixture.instanceSettings.row.registrationMode, "invite_only");
  // Mail inactive (default): invitations stay pending and delivery is not attempted.
  assert.equal(fixture.deliverCalls.length, 0);
  // Unit fixture keeps hasAnyUsers=false; after consume the setup code hash is gone.
  assert.deepEqual(await fixture.service.getStatus(), {
    required: false,
    deploymentMode: "self_hosted",
  });
});

test("finish with inactive SMTP keeps wizard invitees pending without sending mail", async () => {
  const infoEvents: Array<{ message: string; fields?: Record<string, unknown> }> = [];
  const fixture = await seedReadyToFinish({
    // Wizard "Skip for now" / SMTP not active — same gate as getPublicSettings().smtpActive.
    smtpActive: false,
    logger: {
      info: (message: unknown, fields?: unknown) => {
        infoEvents.push({
          message: String(message),
          fields: fields && typeof fields === "object" ? (fields as Record<string, unknown>) : undefined,
        });
      },
      warn: () => {},
    },
  });

  await fixture.service.finish(fixture.setupToken, {
    workspaceName: "Skipped Mail Co",
    invitations: [
      { email: "teammate@example.com", roleBuiltinId: "user" },
      { email: "teammate@example.com", roleBuiltinId: "user" }, // deduped
    ],
  });

  assert.equal(fixture.postgres.invitations.length, 1);
  assert.equal(fixture.postgres.invitations[0]?.email, "teammate@example.com");
  assert.equal(fixture.postgres.invitations[0]?.delivery_status, "pending");
  assert.equal(fixture.postgres.invitations[0]?.delivery_method, "email");
  assert.equal(fixture.postgres.invitations[0]?.status, "pending");
  assert.ok(fixture.postgres.invitations[0]?.token_hash);
  assert.match(fixture.postgres.invitations[0]?.token_hash ?? "", /^[a-f0-9]{64}$/);
  assert.equal(fixture.deliverCalls.length, 0);
  assert.ok(
    infoEvents.some((entry) => entry.fields?.event === "setup_invites_pending_delivery"),
    "expected pending-delivery log when mail is inactive",
  );
  // Must not leak invite secrets into structured logs.
  for (const entry of infoEvents) {
    const serialized = JSON.stringify(entry);
    assert.equal(serialized.includes(fixture.postgres.invitations[0]?.token_hash ?? "nope"), false);
  }
});

test("resume finish completes setup without minting a session or registration:result cache", async () => {
  const postgres = new MemoryPostgres();
  const fixture = createService({
    hasAnyUsers: true,
    setupCodePlaintext: "aaaa-bbbb-cccc-dddd",
    postgres,
    findByEmail: async () => ({ id: "user-1", email: "owner@example.com" }),
  });
  await fixture.service.ensureBootstrapCode();
  const verified = await fixture.service.verifyCode("aaaa-bbbb-cccc-dddd");
  const begun = await fixture.service.beginRegistration(verified.setupToken, "owner@example.com");
  assert.equal(begun.alreadyRegistered, true);
  assert.equal(begun.authStateId, undefined);

  const sessionRaw = await fixture.redis.get(`setup:session:${verified.setupToken}`);
  assert.ok(sessionRaw);
  const session = JSON.parse(sessionRaw) as {
    resumeOwner?: { userId: string };
    authStateId?: string;
  };
  assert.equal(session.resumeOwner?.userId, "user-1");
  assert.equal(session.authStateId, undefined);
  // Must not write a registration result cache for resume.
  const keys = ["registration:result:setup-resume:user-1", "registration:result:auth-state-1"];
  for (const key of keys) {
    assert.equal(await fixture.redis.get(key), null);
  }
  assert.equal(await fixture.redis.get(`registration:result:${begun.authStateId ?? ""}`), null);

  const result = await fixture.service.finish(verified.setupToken, {
    workspaceName: "Resumed",
    tileColor: "#abcdef",
    invitations: [{ email: "member@example.com", roleBuiltinId: "user" }],
  });

  assert.equal(result.signInRequired, true);
  assert.equal(result.accessToken, null);
  assert.equal(result.tokenType, null);
  assert.equal(result.expiresAt, null);
  assert.equal(fixture.sessionCreates.length, 0);
  assert.equal(fixture.postgres.invitations.length, 1);
  assert.equal(fixture.postgres.workspaceUpdates[0]?.name, "Resumed");
  assert.ok(fixture.instanceSettings.row.setupCompletedAt);
  assert.equal(await fixture.redis.get("setup:code:hash"), null);
  assert.equal(await fixture.redis.get(`setup:session:${verified.setupToken}`), null);
  assert.deepEqual(await fixture.service.getStatus(), {
    required: false,
    deploymentMode: "self_hosted",
  });
});

test("beginRegistration replaces sole incomplete owner when recovery was never exported", async () => {
  const postgres = new MemoryPostgres();
  postgres.recoveryExported = false;
  const fixture = createService({
    hasAnyUsers: true,
    setupCodePlaintext: "aaaa-bbbb-cccc-dddd",
    postgres,
  });
  await fixture.service.ensureBootstrapCode();
  const verified = await fixture.service.verifyCode("aaaa-bbbb-cccc-dddd");

  const begun = await fixture.service.beginRegistration(verified.setupToken, "owner@example.com");
  assert.equal(begun.alreadyRegistered, undefined);
  assert.equal(begun.authStateId, "auth-state-1");
  assert.deepEqual(fixture.postgres.deletedUserIds, ["user-1"]);
  assert.deepEqual(fixture.postgres.deletedWorkspaceOwnerIds, ["user-1"]);
  assert.deepEqual(fixture.postgres.userIds, []);

  const sessionRaw = await fixture.redis.get(`setup:session:${verified.setupToken}`);
  assert.ok(sessionRaw);
  const session = JSON.parse(sessionRaw) as {
    authStateId?: string;
    resumeOwner?: unknown;
    ownerEmail?: string;
  };
  assert.equal(session.authStateId, "auth-state-1");
  assert.equal(session.resumeOwner, undefined);
  assert.equal(session.ownerEmail, "owner@example.com");
});

test("beginRegistration replaces sole incomplete owner when recovery wrap is missing", async () => {
  const postgres = new MemoryPostgres();
  postgres.recoveryWrapPresent = false;
  const fixture = createService({
    hasAnyUsers: true,
    setupCodePlaintext: "aaaa-bbbb-cccc-dddd",
    postgres,
  });
  await fixture.service.ensureBootstrapCode();
  const verified = await fixture.service.verifyCode("aaaa-bbbb-cccc-dddd");
  const begun = await fixture.service.beginRegistration(verified.setupToken, "owner@example.com");
  assert.equal(begun.authStateId, "auth-state-1");
  assert.deepEqual(fixture.postgres.deletedUserIds, ["user-1"]);
});

test("beginRegistration refuses to replace incomplete owner when other users exist", async () => {
  const postgres = new MemoryPostgres();
  postgres.recoveryExported = false;
  postgres.userIds = ["user-1", "user-2"];
  const fixture = createService({
    hasAnyUsers: true,
    setupCodePlaintext: "aaaa-bbbb-cccc-dddd",
    postgres,
    findByEmail: async () => ({ id: "user-1", email: "owner@example.com" }),
  });
  await fixture.service.ensureBootstrapCode();
  const verified = await fixture.service.verifyCode("aaaa-bbbb-cccc-dddd");
  await assert.rejects(
    () => fixture.service.beginRegistration(verified.setupToken, "owner@example.com"),
    (error: unknown) => error instanceof SetupError && error.code === "EMAIL_TAKEN",
  );
  assert.deepEqual(fixture.postgres.deletedUserIds, []);
  assert.deepEqual(fixture.postgres.userIds, ["user-1", "user-2"]);
});

test("beginRegistration refuses to replace owner after setup is completed", async () => {
  const postgres = new MemoryPostgres();
  postgres.recoveryExported = false;
  const fixture = createService({
    hasAnyUsers: true,
    setupCodePlaintext: "aaaa-bbbb-cccc-dddd",
    postgres,
    findByEmail: async () => ({ id: "user-1", email: "owner@example.com" }),
  });
  await fixture.instanceSettings.markSetupCompleted(new Date().toISOString());
  await fixture.service.ensureBootstrapCode();
  // Setup completed → verifyCode itself is rejected; beginRegistration requires a session,
  // so assert EMAIL_TAKEN via a pre-seeded session against a completed instance.
  const open = createService({
    redis: fixture.redis,
    hasAnyUsers: true,
    setupCodePlaintext: "aaaa-bbbb-cccc-dddd",
    postgres,
    findByEmail: async () => ({ id: "user-1", email: "owner@example.com" }),
  });
  await open.service.ensureBootstrapCode();
  const verified = await open.service.verifyCode("aaaa-bbbb-cccc-dddd");
  await open.instanceSettings.markSetupCompleted(new Date().toISOString());
  await assert.rejects(
    () => open.service.beginRegistration(verified.setupToken, "owner@example.com"),
    (error: unknown) =>
      error instanceof SetupError &&
      (error.code === "SETUP_NOT_REQUIRED" || error.code === "EMAIL_TAKEN"),
  );
  assert.deepEqual(postgres.deletedUserIds, []);
});

test("finish delivers pending invitation emails when SMTP is active", async () => {
  let deliveredCalls = 0;
  const fixture = await seedReadyToFinish({
    smtpActive: true,
    deliverPendingInvitationEmails: async () => {
      deliveredCalls += 1;
      return { delivered: 2 };
    },
  });
  await fixture.service.finish(fixture.setupToken, {
    workspaceName: "Acme",
    invitations: [
      { email: "admin@example.com", roleBuiltinId: "admin" },
      { email: "member@example.com", roleBuiltinId: "user" },
    ],
  });

  assert.equal(fixture.postgres.invitations.length, 2);
  assert.equal(fixture.postgres.invitations[0]?.delivery_status, "pending");
  assert.equal(fixture.postgres.invitations[1]?.delivery_status, "pending");
  // Rows are inserted pending; active SMTP flushes them via deliverPendingInvitationEmails.
  assert.equal(deliveredCalls, 1);
  assert.ok(fixture.instanceSettings.row.setupCompletedAt);
});

test("finish rejects when the recovery key has not been exported", async () => {
  const postgres = new MemoryPostgres();
  postgres.recoveryExported = false;
  const fixture = await seedReadyToFinish({ postgres });

  await assert.rejects(
    () =>
      fixture.service.finish(fixture.setupToken, {
        workspaceName: "Acme",
        invitations: [],
      }),
    (error: unknown) =>
      error instanceof SetupError && error.code === "SETUP_RECOVERY_REQUIRED",
  );

  assert.equal(fixture.postgres.setupCompletedAt, null);
  assert.equal(fixture.instanceSettings.row.setupCompletedAt, null);
  assert.equal(fixture.postgres.workspaceUpdates.length, 0);
});

test("finish rolls back when invitation insert fails and leaves setup still required", async () => {
  const postgres = new MemoryPostgres();
  postgres.failOnInviteInsert = true;
  const fixture = await seedReadyToFinish({ postgres });

  await assert.rejects(
    () =>
      fixture.service.finish(fixture.setupToken, {
        workspaceName: "Acme",
        invitations: [{ email: "member@example.com", roleBuiltinId: "user" }],
      }),
    (error: unknown) => error instanceof Error && /invite insert failed/.test(error.message),
  );

  assert.equal(fixture.postgres.invitations.length, 0);
  assert.equal(fixture.postgres.workspaceUpdates.length, 0);
  assert.equal(fixture.postgres.setupCompletedAt, null);
  assert.equal(fixture.instanceSettings.row.setupCompletedAt, null);
  assert.deepEqual(await fixture.service.getStatus(), {
    required: true,
    deploymentMode: "self_hosted",
  });
  // Setup session must still be usable for a retry.
  const session = await fixture.service.requireSession(fixture.setupToken);
  assert.equal(session.id, fixture.setupToken);
});

test("listSmtpProviderTemplates exposes autofill hosts for known providers", () => {
  const { service } = createService();
  const templates = service.listSmtpProviderTemplates();
  assert.ok(templates.some((t) => t.id === "custom"));
  const gmail = templates.find((t) => t.id === "gmail");
  assert.ok(gmail);
  assert.equal(gmail.smtp_host, "smtp.gmail.com");
  assert.equal(gmail.smtp_port, 587);
  assert.equal(gmail.smtp_tls_mode, "starttls");
  assert.equal(gmail.username_hint, "you@gmail.com");
  assert.equal(gmail.default_username, null);
  const sendgrid = templates.find((t) => t.id === "sendgrid");
  assert.ok(sendgrid);
  assert.equal(sendgrid.smtp_host, "smtp.sendgrid.net");
  assert.equal(sendgrid.username_hint, null);
  assert.equal(sendgrid.default_username, "apikey");
  const postmark = templates.find((t) => t.id === "postmark");
  assert.ok(postmark);
  assert.equal(postmark.smtp_host, "smtp.postmarkapp.com");
  assert.equal(postmark.smtp_port, 587);
  assert.equal(postmark.smtp_tls_mode, "starttls");
});

test("skipMail leaves SMTP inactive and marks the setup session", async () => {
  let skipCalls = 0;
  const fixture = createService({ setupCodePlaintext: "aaaa-bbbb-cccc-dddd" });
  // Replace mail deps with tracking stubs after construction via prototype-safe patch.
  const mail = {
    getPublicSettings: async () => ({
      smtpHost: "smtp.example",
      smtpPort: 587,
      smtpTlsMode: "starttls" as const,
      smtpUsername: "u",
      emailFrom: "from@example.com",
      publicAppUrl: "https://app.example",
      passwordSet: true,
      passwordUnreadable: false,
      smtpActive: false,
      smtpVerifiedAt: null as string | null,
    }),
    updateForSetup: async () => {
      throw new Error("not used");
    },
    sendTestEmailForSetup: async () => {
      throw new Error("not used");
    },
    skipMailForSetup: async () => {
      skipCalls += 1;
      return {
        smtpHost: "smtp.example",
        smtpPort: 587,
        smtpTlsMode: "starttls" as const,
        smtpUsername: "u",
        emailFrom: "from@example.com",
        publicAppUrl: "https://app.example",
        passwordSet: true,
        passwordUnreadable: false,
        smtpActive: false,
        smtpVerifiedAt: null,
      };
    },
    updatePublicAppUrlPreservingVerification: async () => {
      throw new Error("not used");
    },
  };
  (fixture.service as unknown as { mailSettings: typeof mail }).mailSettings = mail;

  await fixture.service.ensureBootstrapCode();
  const verified = await fixture.service.verifyCode("aaaa-bbbb-cccc-dddd");
  const result = await fixture.service.skipMail(verified.setupToken);
  assert.equal(skipCalls, 1);
  assert.equal(result.smtpActive, false);
  assert.equal(result.smtpVerifiedAt, null);

  const sessionRaw = await fixture.redis.get(`setup:session:${verified.setupToken}`);
  assert.ok(sessionRaw);
  const session = JSON.parse(sessionRaw) as { mailSkipped?: boolean };
  assert.equal(session.mailSkipped, true);
});

test("sendTestEmail activates mail via sendTestEmailForSetup", async () => {
  let testCalls = 0;
  const fixture = createService({ setupCodePlaintext: "aaaa-bbbb-cccc-dddd" });
  const mail = {
    getPublicSettings: async () => ({
      smtpHost: "",
      smtpPort: 587,
      smtpTlsMode: "starttls" as const,
      smtpUsername: "",
      emailFrom: "",
      publicAppUrl: "https://app.example",
      passwordSet: false,
      passwordUnreadable: false,
      smtpActive: false,
      smtpVerifiedAt: null as string | null,
    }),
    updateForSetup: async () => {
      throw new Error("not used");
    },
    sendTestEmailForSetup: async () => {
      testCalls += 1;
      return {
        smtpHost: "smtp.gmail.com",
        smtpPort: 587,
        smtpTlsMode: "starttls" as const,
        smtpUsername: "you@gmail.com",
        emailFrom: "you@gmail.com",
        publicAppUrl: "https://app.example",
        passwordSet: true,
        passwordUnreadable: false,
        smtpActive: true,
        smtpVerifiedAt: new Date().toISOString(),
      };
    },
    skipMailForSetup: async () => {
      throw new Error("not used");
    },
    updatePublicAppUrlPreservingVerification: async () => {
      throw new Error("not used");
    },
  };
  (fixture.service as unknown as { mailSettings: typeof mail }).mailSettings = mail;

  await fixture.service.ensureBootstrapCode();
  const verified = await fixture.service.verifyCode("aaaa-bbbb-cccc-dddd");
  const result = await fixture.service.sendTestEmail(
    verified.setupToken,
    {
      smtpHost: "smtp.gmail.com",
      smtpPort: 587,
      smtpTlsMode: "starttls",
      emailFrom: "you@gmail.com",
      password: "app-password",
    },
    "you@gmail.com",
  );
  assert.equal(testCalls, 1);
  assert.equal(result.smtpActive, true);
  assert.ok(result.smtpVerifiedAt);
});
