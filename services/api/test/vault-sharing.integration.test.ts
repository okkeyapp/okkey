import test from "node:test";
import assert from "node:assert/strict";
import { testEntityId } from "./test-entity-id.ts";
import { loadConfig } from "../src/config.ts";
import { VaultSharingService, VaultSharingServiceError } from "../src/vault-sharing/service.ts";
import type { AuditEvent, AuditEventEmitter } from "../src/plugins/audit-events.ts";
import { createIntegrationStorage } from "./integration-env.ts";
import {
  applyMigrations,
  cleanupUserData,
  registerUser,
} from "./two-factor-test-helpers.ts";

class RecordingAuditEmitter implements AuditEventEmitter {
  readonly events: AuditEvent[] = [];
  emit(event: AuditEvent): void {
    this.events.push(event);
  }
}

function mkBlob(input: string, cryptoVersion = 2) {
  return {
    crypto_version: cryptoVersion,
    algorithm: "opaque",
    payload: Buffer.from(input).toString("base64"),
    meta: {},
  };
}

function mkHybridWrapBlob(input: string, recipientUserId: string, cryptoVersion = 2) {
  return {
    crypto_version: cryptoVersion,
    algorithm: "opaque",
    payload: Buffer.from(input).toString("base64"),
    meta: {
      key_wrap_scheme: "hybrid_ecc_pq_v1",
      recipient_user_id: recipientUserId,
    },
  };
}

test("integration: share + revoke vault access with key rotation", async (t) => {
  const config = loadConfig();
  const storage = await createIntegrationStorage(t, config);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);

  const suffix = testEntityId();
  const emailA = `vault-share-a-${suffix}@okkey.local`;
  const emailB = `vault-share-b-${suffix}@okkey.local`;

  t.after(async () => {
    try {
      await cleanupUserData(storage, emailB);
      await cleanupUserData(storage, emailA);
    } finally {
      await storage.close();
    }
  });

  const userA = await registerUser(storage, config, emailA);
  const userB = await registerUser(storage, config, emailB);

  const workspaceRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_id = $1 LIMIT 1",
    [userA.userId],
  );
  const workspaceId = workspaceRows[0]?.id;
  assert.ok(workspaceId);

  const vaultRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM vaults WHERE workspace_id = $1 LIMIT 1",
    [workspaceId],
  );
  const vaultId = vaultRows[0]?.id;
  assert.ok(vaultId);

  await storage.postgres.query(
    `
      INSERT INTO workspace_members (id, workspace_id, user_id) VALUES ($1, $2, $3)
      ON CONFLICT (workspace_id, user_id) DO NOTHING
    `,
    [testEntityId(), workspaceId, userB.userId],
  );

  const audit = new RecordingAuditEmitter();
  const sharing = new VaultSharingService({
    db: storage.postgres,
    vaults: storage.repositories.vaults,
    auditEvents: audit,
  });

  await sharing.shareVault(vaultId, userA.userId, {
    recipientUserId: userB.userId,
    encryptedVaultKey: mkHybridWrapBlob("wrapped-key-b", userB.userId),
    encryptedPayload: mkBlob("vault-share-event"),
    baseVersion: 0,
  });

  assert.equal(audit.events.length, 1);
  assert.equal(audit.events[0]?.type, "vault.access.granted");
  assert.equal(audit.events[0]?.result, "success");
  assert.equal(audit.events[0]?.actorId, userA.userId);
  assert.equal(audit.events[0]?.target?.type, "vault");
  assert.equal(audit.events[0]?.target?.id, vaultId);
  assert.equal(audit.events[0]?.workspaceId, workspaceId);
  assert.equal("password" in (audit.events[0] ?? {}), false);
  assert.equal("encryptedVaultKey" in (audit.events[0] ?? {}), false);

  const canReadAfterShare = await storage.repositories.vaults.canReadVault(vaultId, userB.userId);
  assert.equal(canReadAfterShare, true);

  const bKey = await sharing.getUserVaultKey(vaultId, userB.userId);
  assert.equal(
    Buffer.from(bKey.encryptedVaultKey.payload, "base64").toString("utf8"),
    "wrapped-key-b",
  );

  await sharing.revokeVaultAccess(vaultId, userA.userId, {
    recipientUserId: userB.userId,
    rotatedVaultKeys: [
      {
        userId: userA.userId,
        encryptedVaultKey: mkHybridWrapBlob("wrapped-key-a-rotated", userA.userId),
      },
    ],
    encryptedPayload: mkBlob("vault-key-rotation-event"),
    baseVersion: 1,
  });

  assert.equal(audit.events.length, 2);
  assert.equal(audit.events[1]?.type, "vault.access.revoked");
  assert.equal(audit.events[1]?.result, "success");
  assert.equal(audit.events[1]?.actorId, userA.userId);
  assert.equal(audit.events[1]?.target?.id, vaultId);
  assert.equal(audit.events[1]?.workspaceId, workspaceId);
  assert.equal("encryptedPayload" in (audit.events[1] ?? {}), false);

  const canReadAfterRevoke = await storage.repositories.vaults.canReadVault(vaultId, userB.userId);
  assert.equal(canReadAfterRevoke, false);

  const events = await storage.repositories.events.listAfterVersion(vaultId, 0);
  assert.equal(events.length, 2);
  assert.equal(events[0]?.eventType, "VAULT_SHARE");
  assert.equal(events[1]?.eventType, "VAULT_KEY_ROTATION");
});

test("integration: sharing rejects crypto profile blocked by policy", async (t) => {
  const baseConfig = loadConfig();
  const storage = await createIntegrationStorage(t, baseConfig);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);

  const suffix = testEntityId();
  const emailA = `vault-share-policy-a-${suffix}@okkey.local`;
  const emailB = `vault-share-policy-b-${suffix}@okkey.local`;

  t.after(async () => {
    try {
      await cleanupUserData(storage, emailB);
      await cleanupUserData(storage, emailA);
    } finally {
      await storage.close();
    }
  });

  const userA = await registerUser(storage, baseConfig, emailA);
  const userB = await registerUser(storage, baseConfig, emailB);
  const workspaceRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_id = $1 LIMIT 1",
    [userA.userId],
  );
  const workspaceId = workspaceRows[0]?.id;
  assert.ok(workspaceId);
  const vaultRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM vaults WHERE workspace_id = $1 LIMIT 1",
    [workspaceId],
  );
  const vaultId = vaultRows[0]?.id;
  assert.ok(vaultId);
  await storage.postgres.query(
    `
      INSERT INTO workspace_members (id, workspace_id, user_id) VALUES ($1, $2, $3)
      ON CONFLICT (workspace_id, user_id) DO NOTHING
    `,
    [testEntityId(), workspaceId, userB.userId],
  );

  const sharing = new VaultSharingService({
    db: storage.postgres,
    vaults: storage.repositories.vaults,
    config: {
      allowedCryptoProfileVersions: [2],
    },
  });

  await assert.rejects(
    () =>
      sharing.shareVault(vaultId, userA.userId, {
        recipientUserId: userB.userId,
        encryptedVaultKey: mkBlob("wrapped-key-b", 1),
        encryptedPayload: mkBlob("vault-share-event", 1),
        baseVersion: 0,
      }),
    (err: unknown) =>
      err instanceof VaultSharingServiceError && err.code === "VAULT_KEY_WRAP_INVALID",
  );
});

test("integration: sharing rejects crypto downgrade below vault event stream max", async (t) => {
  const baseConfig = loadConfig();
  const storage = await createIntegrationStorage(t, baseConfig);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);

  const suffix = testEntityId();
  const emailA = `vault-share-down-a-${suffix}@okkey.local`;
  const emailB = `vault-share-down-b-${suffix}@okkey.local`;
  const emailC = `vault-share-down-c-${suffix}@okkey.local`;

  t.after(async () => {
    try {
      await cleanupUserData(storage, emailC);
      await cleanupUserData(storage, emailB);
      await cleanupUserData(storage, emailA);
    } finally {
      await storage.close();
    }
  });

  const userA = await registerUser(storage, baseConfig, emailA);
  const userB = await registerUser(storage, baseConfig, emailB);
  const userC = await registerUser(storage, baseConfig, emailC);

  const workspaceRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_id = $1 LIMIT 1",
    [userA.userId],
  );
  const workspaceId = workspaceRows[0]?.id;
  assert.ok(workspaceId);

  const vaultRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM vaults WHERE workspace_id = $1 LIMIT 1",
    [workspaceId],
  );
  const vaultId = vaultRows[0]?.id;
  assert.ok(vaultId);

  await storage.postgres.query(
    `
      INSERT INTO workspace_members (id, workspace_id, user_id) VALUES ($1, $2, $3), ($4, $2, $5)
      ON CONFLICT (workspace_id, user_id) DO NOTHING
    `,
    [testEntityId(), workspaceId, userB.userId, testEntityId(), userC.userId],
  );

  const sharing = new VaultSharingService({
    db: storage.postgres,
    vaults: storage.repositories.vaults,
    config: {
      allowedCryptoProfileVersions: [1, 2],
      deployEnv: baseConfig.deployEnv,
    },
  });

  await sharing.shareVault(vaultId, userA.userId, {
    recipientUserId: userB.userId,
    encryptedVaultKey: mkHybridWrapBlob("wrapped-key-b", userB.userId, 2),
    encryptedPayload: mkBlob("vault-share-event-v2", 2),
    baseVersion: 0,
  });

  await assert.rejects(
    () =>
      sharing.shareVault(vaultId, userA.userId, {
        recipientUserId: userC.userId,
    encryptedVaultKey: mkHybridWrapBlob("wrapped-key-c", userC.userId, 2),
        encryptedPayload: mkBlob("vault-share-event-v1", 1),
        baseVersion: 1,
      }),
    (err: unknown) =>
      err instanceof VaultSharingServiceError && err.code === "CRYPTO_DOWNGRADE_NOT_ALLOWED",
  );
});

test("integration: sharing requires recipient PQ key (any deployEnv)", async (t) => {
  const baseConfig = loadConfig();
  const storage = await createIntegrationStorage(t, baseConfig);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);

  const suffix = testEntityId();
  const emailA = `vault-share-pq-a-${suffix}@okkey.local`;
  const emailB = `vault-share-pq-b-${suffix}@okkey.local`;

  t.after(async () => {
    try {
      await cleanupUserData(storage, emailB);
      await cleanupUserData(storage, emailA);
    } finally {
      await storage.close();
    }
  });

  const userA = await registerUser(storage, baseConfig, emailA);
  const userB = await registerUser(storage, baseConfig, emailB);
  await storage.postgres.query("UPDATE users SET public_pq_key = NULL WHERE id = $1", [userB.userId]);

  const workspaceRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_id = $1 LIMIT 1",
    [userA.userId],
  );
  const workspaceId = workspaceRows[0]?.id;
  assert.ok(workspaceId);
  const vaultRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM vaults WHERE workspace_id = $1 LIMIT 1",
    [workspaceId],
  );
  const vaultId = vaultRows[0]?.id;
  assert.ok(vaultId);
  await storage.postgres.query(
    `
      INSERT INTO workspace_members (id, workspace_id, user_id) VALUES ($1, $2, $3)
      ON CONFLICT (workspace_id, user_id) DO NOTHING
    `,
    [testEntityId(), workspaceId, userB.userId],
  );

  const sharing = new VaultSharingService({
    db: storage.postgres,
    vaults: storage.repositories.vaults,
    config: {
      allowedCryptoProfileVersions: [2],
      deployEnv: "prod",
    },
  });

  await assert.rejects(
    () =>
      sharing.shareVault(vaultId, userA.userId, {
        recipientUserId: userB.userId,
    encryptedVaultKey: mkHybridWrapBlob("wrapped-key-b", userB.userId),
        encryptedPayload: mkBlob("vault-share-event", 2),
        baseVersion: 0,
      }),
    (err: unknown) =>
      err instanceof VaultSharingServiceError &&
      err.code === "VAULT_SHARE_RECIPIENT_PQ_REQUIRED",
  );
});

test("integration: hybrid wrap policy rejects share for recipient without PQ key (any rollout mode)", async (t) => {
  const baseConfig = loadConfig();
  const storage = await createIntegrationStorage(t, baseConfig);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);

  const suffix = testEntityId();
  const emailA = `vault-share-strict-a-${suffix}@okkey.local`;
  const emailB = `vault-share-strict-b-${suffix}@okkey.local`;

  t.after(async () => {
    try {
      await cleanupUserData(storage, emailB);
      await cleanupUserData(storage, emailA);
    } finally {
      await storage.close();
    }
  });

  const userA = await registerUser(storage, baseConfig, emailA);
  const userB = await registerUser(storage, baseConfig, emailB);
  await storage.postgres.query("UPDATE users SET public_pq_key = NULL WHERE id = $1", [userB.userId]);

  const workspaceRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_id = $1 LIMIT 1",
    [userA.userId],
  );
  const workspaceId = workspaceRows[0]?.id;
  assert.ok(workspaceId);
  const vaultRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM vaults WHERE workspace_id = $1 LIMIT 1",
    [workspaceId],
  );
  const vaultId = vaultRows[0]?.id;
  assert.ok(vaultId);
  await storage.postgres.query(
    `
      INSERT INTO workspace_members (id, workspace_id, user_id) VALUES ($1, $2, $3)
      ON CONFLICT (workspace_id, user_id) DO NOTHING
    `,
    [testEntityId(), workspaceId, userB.userId],
  );

  const sharing = new VaultSharingService({
    db: storage.postgres,
    vaults: storage.repositories.vaults,
    config: {
      allowedCryptoProfileVersions: [2],
      deployEnv: "dev",
      cryptoRolloutMode: "strict",
    },
  });

  await assert.rejects(
    () =>
      sharing.shareVault(vaultId, userA.userId, {
        recipientUserId: userB.userId,
        encryptedVaultKey: mkBlob("wrapped-key-b", 2),
        encryptedPayload: mkBlob("vault-share-event", 2),
        baseVersion: 0,
      }),
    (err: unknown) =>
      err instanceof VaultSharingServiceError &&
      err.code === "VAULT_SHARE_RECIPIENT_PQ_REQUIRED",
  );
});

test("integration: compat rollout cannot weaken hybrid wrap PQ requirement", async (t) => {
  const baseConfig = loadConfig();
  const storage = await createIntegrationStorage(t, baseConfig);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);

  const suffix = testEntityId();
  const emailA = `vault-share-compat-a-${suffix}@okkey.local`;
  const emailB = `vault-share-compat-b-${suffix}@okkey.local`;

  t.after(async () => {
    try {
      await cleanupUserData(storage, emailB);
      await cleanupUserData(storage, emailA);
    } finally {
      await storage.close();
    }
  });

  const userA = await registerUser(storage, baseConfig, emailA);
  const userB = await registerUser(storage, baseConfig, emailB);
  await storage.postgres.query("UPDATE users SET public_pq_key = NULL WHERE id = $1", [userB.userId]);

  const workspaceRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_id = $1 LIMIT 1",
    [userA.userId],
  );
  const workspaceId = workspaceRows[0]?.id;
  assert.ok(workspaceId);
  const vaultRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM vaults WHERE workspace_id = $1 LIMIT 1",
    [workspaceId],
  );
  const vaultId = vaultRows[0]?.id;
  assert.ok(vaultId);
  await storage.postgres.query(
    `
      INSERT INTO workspace_members (id, workspace_id, user_id) VALUES ($1, $2, $3)
      ON CONFLICT (workspace_id, user_id) DO NOTHING
    `,
    [testEntityId(), workspaceId, userB.userId],
  );

  const sharing = new VaultSharingService({
    db: storage.postgres,
    vaults: storage.repositories.vaults,
    config: {
      allowedCryptoProfileVersions: [2],
      deployEnv: "dev",
      cryptoRolloutMode: "compat",
    },
  });

  await assert.rejects(
    () =>
      sharing.shareVault(vaultId, userA.userId, {
        recipientUserId: userB.userId,
    encryptedVaultKey: mkHybridWrapBlob("wrapped-key-b", userB.userId, 2),
        encryptedPayload: mkBlob("vault-share-event", 2),
        baseVersion: 0,
      }),
    (err: unknown) =>
      err instanceof VaultSharingServiceError &&
      err.code === "VAULT_SHARE_RECIPIENT_PQ_REQUIRED",
  );
});

test("integration: sharing requires hybrid key_wrap_scheme metadata (any deployEnv)", async (t) => {
  const baseConfig = loadConfig();
  const storage = await createIntegrationStorage(t, baseConfig);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);

  const suffix = testEntityId();
  const emailA = `vault-share-wrap-a-${suffix}@okkey.local`;
  const emailB = `vault-share-wrap-b-${suffix}@okkey.local`;

  t.after(async () => {
    try {
      await cleanupUserData(storage, emailB);
      await cleanupUserData(storage, emailA);
    } finally {
      await storage.close();
    }
  });

  const userA = await registerUser(storage, baseConfig, emailA);
  const userB = await registerUser(storage, baseConfig, emailB);

  const workspaceRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_id = $1 LIMIT 1",
    [userA.userId],
  );
  const workspaceId = workspaceRows[0]?.id;
  assert.ok(workspaceId);
  const vaultRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM vaults WHERE workspace_id = $1 LIMIT 1",
    [workspaceId],
  );
  const vaultId = vaultRows[0]?.id;
  assert.ok(vaultId);
  await storage.postgres.query(
    `
      INSERT INTO workspace_members (id, workspace_id, user_id) VALUES ($1, $2, $3)
      ON CONFLICT (workspace_id, user_id) DO NOTHING
    `,
    [testEntityId(), workspaceId, userB.userId],
  );

  const sharing = new VaultSharingService({
    db: storage.postgres,
    vaults: storage.repositories.vaults,
    config: {
      allowedCryptoProfileVersions: [2],
      deployEnv: "prod",
    },
  });

  await assert.rejects(
    () =>
      sharing.shareVault(vaultId, userA.userId, {
        recipientUserId: userB.userId,
        encryptedVaultKey: mkBlob("wrapped-key-b", 2),
        encryptedPayload: mkBlob("vault-share-event", 2),
        baseVersion: 0,
      }),
    (err: unknown) =>
      err instanceof VaultSharingServiceError &&
      err.code === "VAULT_KEY_WRAP_INVALID",
  );
});

test("integration: sharing rejects spoofed recipient_user_id in wrap meta", async (t) => {
  const baseConfig = loadConfig();
  const storage = await createIntegrationStorage(t, baseConfig);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);

  const suffix = testEntityId();
  const emailA = `vault-share-wrong-recipient-a-${suffix}@okkey.local`;
  const emailB = `vault-share-wrong-recipient-b-${suffix}@okkey.local`;

  t.after(async () => {
    try {
      await cleanupUserData(storage, emailB);
      await cleanupUserData(storage, emailA);
    } finally {
      await storage.close();
    }
  });

  const userA = await registerUser(storage, baseConfig, emailA);
  const userB = await registerUser(storage, baseConfig, emailB);
  const workspaceRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_id = $1 LIMIT 1",
    [userA.userId],
  );
  const workspaceId = workspaceRows[0]?.id;
  assert.ok(workspaceId);
  const vaultRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM vaults WHERE workspace_id = $1 LIMIT 1",
    [workspaceId],
  );
  const vaultId = vaultRows[0]?.id;
  assert.ok(vaultId);
  await storage.postgres.query(
    `
      INSERT INTO workspace_members (id, workspace_id, user_id) VALUES ($1, $2, $3)
      ON CONFLICT (workspace_id, user_id) DO NOTHING
    `,
    [testEntityId(), workspaceId, userB.userId],
  );

  const sharing = new VaultSharingService({
    db: storage.postgres,
    vaults: storage.repositories.vaults,
    config: {
      allowedCryptoProfileVersions: [2],
      deployEnv: "prod",
    },
  });

  await assert.rejects(
    () =>
      sharing.shareVault(vaultId, userA.userId, {
        recipientUserId: userB.userId,
        encryptedVaultKey: {
          ...mkHybridWrapBlob("wrapped-key-b", userB.userId),
          meta: {
            key_wrap_scheme: "hybrid_ecc_pq_v1",
            recipient_user_id: userA.userId,
          },
        },
        encryptedPayload: mkBlob("vault-share-event", 2),
        baseVersion: 0,
      }),
    (err: unknown) =>
      err instanceof VaultSharingServiceError && err.code === "VAULT_KEY_WRAP_INVALID",
  );

  const keyRows = await storage.postgres.query<{ encrypted_vault_key: Buffer }>(
    "SELECT encrypted_vault_key FROM vault_keys WHERE vault_id = $1 AND user_id = $2",
    [vaultId, userB.userId],
  );
  assert.equal(keyRows.length, 0);
});

test("integration: sharing rejects wrap missing recipient_user_id", async (t) => {
  const baseConfig = loadConfig();
  const storage = await createIntegrationStorage(t, baseConfig);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);

  const suffix = testEntityId();
  const emailA = `vault-share-missing-recipient-a-${suffix}@okkey.local`;
  const emailB = `vault-share-missing-recipient-b-${suffix}@okkey.local`;

  t.after(async () => {
    try {
      await cleanupUserData(storage, emailB);
      await cleanupUserData(storage, emailA);
    } finally {
      await storage.close();
    }
  });

  const userA = await registerUser(storage, baseConfig, emailA);
  const userB = await registerUser(storage, baseConfig, emailB);
  const workspaceRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_id = $1 LIMIT 1",
    [userA.userId],
  );
  const workspaceId = workspaceRows[0]?.id;
  assert.ok(workspaceId);
  const vaultRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM vaults WHERE workspace_id = $1 LIMIT 1",
    [workspaceId],
  );
  const vaultId = vaultRows[0]?.id;
  assert.ok(vaultId);
  await storage.postgres.query(
    `
      INSERT INTO workspace_members (id, workspace_id, user_id) VALUES ($1, $2, $3)
      ON CONFLICT (workspace_id, user_id) DO NOTHING
    `,
    [testEntityId(), workspaceId, userB.userId],
  );

  const sharing = new VaultSharingService({
    db: storage.postgres,
    vaults: storage.repositories.vaults,
    config: {
      allowedCryptoProfileVersions: [2],
      deployEnv: "dev",
    },
  });

  await assert.rejects(
    () =>
      sharing.shareVault(vaultId, userA.userId, {
        recipientUserId: userB.userId,
        encryptedVaultKey: {
          crypto_version: 2,
          algorithm: "opaque",
          payload: Buffer.from("wrapped-key-b").toString("base64"),
          meta: {
            key_wrap_scheme: "hybrid_ecc_pq_v1",
          },
        },
        encryptedPayload: mkBlob("vault-share-event", 2),
        baseVersion: 0,
      }),
    (err: unknown) =>
      err instanceof VaultSharingServiceError && err.code === "VAULT_KEY_WRAP_INVALID",
  );
});

test("integration: rotateVaultKey rejects spoofed recipient_user_id in wrap meta", async (t) => {
  const baseConfig = loadConfig();
  const storage = await createIntegrationStorage(t, baseConfig);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);

  const suffix = testEntityId();
  const email = `rotate-spoof-recipient-${suffix}@okkey.local`;

  t.after(async () => {
    try {
      await cleanupUserData(storage, email);
    } finally {
      await storage.close();
    }
  });

  const userA = await registerUser(storage, baseConfig, email);
  const workspaceRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_id = $1 LIMIT 1",
    [userA.userId],
  );
  const workspaceId = workspaceRows[0]?.id;
  assert.ok(workspaceId);
  const vaultRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM vaults WHERE workspace_id = $1 LIMIT 1",
    [workspaceId],
  );
  const vaultId = vaultRows[0]?.id;
  assert.ok(vaultId);

  const sharing = new VaultSharingService({
    db: storage.postgres,
    vaults: storage.repositories.vaults,
    config: { allowedCryptoProfileVersions: [2], deployEnv: "stage" },
  });

  await assert.rejects(
    () =>
      sharing.rotateVaultKey(vaultId, userA.userId, {
        rotatedVaultKeys: [
          {
            userId: userA.userId,
            encryptedVaultKey: {
              crypto_version: 2,
              algorithm: "opaque",
              payload: Buffer.from("wrapped-a").toString("base64"),
              meta: {
                key_wrap_scheme: "hybrid_ecc_pq_v1",
                recipient_user_id: testEntityId(),
              },
            },
          },
        ],
        encryptedPayload: mkBlob("rotation-event"),
        baseVersion: 0,
      }),
    (err: unknown) =>
      err instanceof VaultSharingServiceError && err.code === "VAULT_KEY_WRAP_INVALID",
  );
});

test("integration: sharing rejects corrupted envelope payload", async (t) => {
  const baseConfig = loadConfig();
  const storage = await createIntegrationStorage(t, baseConfig);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);

  const suffix = testEntityId();
  const emailA = `vault-share-corrupt-a-${suffix}@okkey.local`;
  const emailB = `vault-share-corrupt-b-${suffix}@okkey.local`;

  t.after(async () => {
    try {
      await cleanupUserData(storage, emailB);
      await cleanupUserData(storage, emailA);
    } finally {
      await storage.close();
    }
  });

  const userA = await registerUser(storage, baseConfig, emailA);
  const userB = await registerUser(storage, baseConfig, emailB);
  const workspaceRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_id = $1 LIMIT 1",
    [userA.userId],
  );
  const workspaceId = workspaceRows[0]?.id;
  assert.ok(workspaceId);
  const vaultRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM vaults WHERE workspace_id = $1 LIMIT 1",
    [workspaceId],
  );
  const vaultId = vaultRows[0]?.id;
  assert.ok(vaultId);
  await storage.postgres.query(
    `
      INSERT INTO workspace_members (id, workspace_id, user_id) VALUES ($1, $2, $3)
      ON CONFLICT (workspace_id, user_id) DO NOTHING
    `,
    [testEntityId(), workspaceId, userB.userId],
  );

  const sharing = new VaultSharingService({
    db: storage.postgres,
    vaults: storage.repositories.vaults,
  });

  await assert.rejects(
    () =>
      sharing.shareVault(vaultId, userA.userId, {
        recipientUserId: userB.userId,
        encryptedVaultKey: {
          crypto_version: 2,
          algorithm: "opaque",
          payload: "%%%NOT_BASE64%%%",
          meta: {
            key_wrap_scheme: "hybrid_ecc_pq_v1",
          },
        },
        encryptedPayload: mkBlob("vault-share-event", 2),
        baseVersion: 0,
      }),
    (err: unknown) =>
      err instanceof VaultSharingServiceError &&
      err.code === "VAULT_KEY_WRAP_INVALID",
  );
});

// ─── 6.10 PQ-aware key rotation tests ────────────────────────────────────────

test("integration: rotateVaultKey (standalone manual rotation)", async (t) => {
  const config = loadConfig();
  const storage = await createIntegrationStorage(t, config);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);

  const suffix = testEntityId();
  const emailA = `rotate-a-${suffix}@okkey.local`;
  const emailB = `rotate-b-${suffix}@okkey.local`;

  t.after(async () => {
    try {
      await cleanupUserData(storage, emailB);
      await cleanupUserData(storage, emailA);
    } finally {
      await storage.close();
    }
  });

  const userA = await registerUser(storage, config, emailA);
  const userB = await registerUser(storage, config, emailB);

  const workspaceRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_id = $1 LIMIT 1",
    [userA.userId],
  );
  const workspaceId = workspaceRows[0]?.id;
  assert.ok(workspaceId);

  const vaultRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM vaults WHERE workspace_id = $1 LIMIT 1",
    [workspaceId],
  );
  const vaultId = vaultRows[0]?.id;
  assert.ok(vaultId);

  await storage.postgres.query(
    `INSERT INTO workspace_members (id, workspace_id, user_id) VALUES ($1, $2, $3)
     ON CONFLICT (workspace_id, user_id) DO NOTHING`,
    [testEntityId(), workspaceId, userB.userId],
  );

  const sharing = new VaultSharingService({
    db: storage.postgres,
    vaults: storage.repositories.vaults,
  });

  await sharing.shareVault(vaultId, userA.userId, {
    recipientUserId: userB.userId,
    encryptedVaultKey: mkHybridWrapBlob("wrapped-key-b-v1", userB.userId),
    encryptedPayload: mkBlob("vault-share-event"),
    baseVersion: 0,
  });

  await sharing.rotateVaultKey(vaultId, userA.userId, {
    rotatedVaultKeys: [
      { userId: userA.userId, encryptedVaultKey: mkHybridWrapBlob("wrapped-key-a-rotated", userA.userId) },
      { userId: userB.userId, encryptedVaultKey: mkHybridWrapBlob("wrapped-key-b-rotated", userB.userId) },
    ],
    encryptedPayload: mkBlob("rotation-event"),
    baseVersion: 1,
    reason: "manual",
  });

  const keyA = await sharing.getUserVaultKey(vaultId, userA.userId);
  assert.equal(
    Buffer.from(keyA.encryptedVaultKey.payload, "base64").toString("utf8"),
    "wrapped-key-a-rotated",
  );

  const keyB = await sharing.getUserVaultKey(vaultId, userB.userId);
  assert.equal(
    Buffer.from(keyB.encryptedVaultKey.payload, "base64").toString("utf8"),
    "wrapped-key-b-rotated",
  );

  const events = await storage.repositories.events.listAfterVersion(vaultId, 0);
  assert.equal(events.length, 2);
  assert.equal(events[0]?.eventType, "VAULT_SHARE");
  assert.equal(events[1]?.eventType, "VAULT_KEY_ROTATION");
});

test("integration: rotateVaultKey rejects missing recipient in rotatedVaultKeys", async (t) => {
  const config = loadConfig();
  const storage = await createIntegrationStorage(t, config);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);

  const suffix = testEntityId();
  const emailA = `rotate-miss-a-${suffix}@okkey.local`;
  const emailB = `rotate-miss-b-${suffix}@okkey.local`;

  t.after(async () => {
    try {
      await cleanupUserData(storage, emailB);
      await cleanupUserData(storage, emailA);
    } finally {
      await storage.close();
    }
  });

  const userA = await registerUser(storage, config, emailA);
  const userB = await registerUser(storage, config, emailB);

  const workspaceRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_id = $1 LIMIT 1",
    [userA.userId],
  );
  const workspaceId = workspaceRows[0]?.id;
  assert.ok(workspaceId);
  const vaultRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM vaults WHERE workspace_id = $1 LIMIT 1",
    [workspaceId],
  );
  const vaultId = vaultRows[0]?.id;
  assert.ok(vaultId);

  await storage.postgres.query(
    `INSERT INTO workspace_members (id, workspace_id, user_id) VALUES ($1, $2, $3)
     ON CONFLICT (workspace_id, user_id) DO NOTHING`,
    [testEntityId(), workspaceId, userB.userId],
  );

  const sharing = new VaultSharingService({
    db: storage.postgres,
    vaults: storage.repositories.vaults,
  });

  await sharing.shareVault(vaultId, userA.userId, {
    recipientUserId: userB.userId,
    encryptedVaultKey: mkHybridWrapBlob("wrapped-key-b-v1", userB.userId),
    encryptedPayload: mkBlob("vault-share-event"),
    baseVersion: 0,
  });

  await assert.rejects(
    () =>
      sharing.rotateVaultKey(vaultId, userA.userId, {
        rotatedVaultKeys: [
          { userId: userA.userId, encryptedVaultKey: mkHybridWrapBlob("wrapped-key-a-rotated", userA.userId) },
        ],
        encryptedPayload: mkBlob("rotation-event"),
        baseVersion: 1,
      }),
    (err: unknown) =>
      err instanceof VaultSharingServiceError && err.code === "VAULT_KEY_WRAP_INVALID",
  );
});

test("integration: rotateVaultKey rejects unknown recipient in rotatedVaultKeys", async (t) => {
  const config = loadConfig();
  const storage = await createIntegrationStorage(t, config);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);

  const suffix = testEntityId();
  const email = `rotate-unknown-${suffix}@okkey.local`;
  const emailOther = `rotate-unknown-other-${suffix}@okkey.local`;

  t.after(async () => {
    try {
      await cleanupUserData(storage, emailOther);
      await cleanupUserData(storage, email);
    } finally {
      await storage.close();
    }
  });

  const userA = await registerUser(storage, config, email);
  // Registered (has PQ) but not a vault member — passes wrap policy, fails active-set check.
  const userOther = await registerUser(storage, config, emailOther);
  const workspaceRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_id = $1 LIMIT 1",
    [userA.userId],
  );
  const workspaceId = workspaceRows[0]?.id;
  assert.ok(workspaceId);
  const vaultRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM vaults WHERE workspace_id = $1 LIMIT 1",
    [workspaceId],
  );
  const vaultId = vaultRows[0]?.id;
  assert.ok(vaultId);

  const sharing = new VaultSharingService({
    db: storage.postgres,
    vaults: storage.repositories.vaults,
  });

  await assert.rejects(
    () =>
      sharing.rotateVaultKey(vaultId, userA.userId, {
        rotatedVaultKeys: [
          { userId: userA.userId, encryptedVaultKey: mkHybridWrapBlob("wrapped-key-a-rotated", userA.userId) },
          {
            userId: userOther.userId,
            encryptedVaultKey: mkHybridWrapBlob("wrapped-key-unknown", userOther.userId),
          },
        ],
        encryptedPayload: mkBlob("rotation-event"),
        baseVersion: 0,
      }),
    (err: unknown) =>
      err instanceof VaultSharingServiceError && err.code === "VAULT_KEY_WRAP_INVALID",
  );
});

test("integration: updateVaultMemberRole changes role and rotates keys", async (t) => {
  const config = loadConfig();
  const storage = await createIntegrationStorage(t, config);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);

  const suffix = testEntityId();
  const emailA = `role-upd-a-${suffix}@okkey.local`;
  const emailB = `role-upd-b-${suffix}@okkey.local`;

  t.after(async () => {
    try {
      await cleanupUserData(storage, emailB);
      await cleanupUserData(storage, emailA);
    } finally {
      await storage.close();
    }
  });

  const userA = await registerUser(storage, config, emailA);
  const userB = await registerUser(storage, config, emailB);

  const workspaceRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_id = $1 LIMIT 1",
    [userA.userId],
  );
  const workspaceId = workspaceRows[0]?.id;
  assert.ok(workspaceId);
  const vaultRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM vaults WHERE workspace_id = $1 LIMIT 1",
    [workspaceId],
  );
  const vaultId = vaultRows[0]?.id;
  assert.ok(vaultId);

  await storage.postgres.query(
    `INSERT INTO workspace_members (id, workspace_id, user_id) VALUES ($1, $2, $3)
     ON CONFLICT (workspace_id, user_id) DO NOTHING`,
    [testEntityId(), workspaceId, userB.userId],
  );

  const sharing = new VaultSharingService({
    db: storage.postgres,
    vaults: storage.repositories.vaults,
  });

  await sharing.shareVault(vaultId, userA.userId, {
    recipientUserId: userB.userId,
    encryptedVaultKey: mkHybridWrapBlob("wrapped-key-b-v1", userB.userId),
    encryptedPayload: mkBlob("vault-share-event"),
    baseVersion: 0,
    role: "member",
  });

  await sharing.updateVaultMemberRole(vaultId, userA.userId, {
    memberId: userB.userId,
    newRole: "admin",
    rotatedVaultKeys: [
      { userId: userA.userId, encryptedVaultKey: mkHybridWrapBlob("wrapped-key-a-after-role-change", userA.userId) },
      { userId: userB.userId, encryptedVaultKey: mkHybridWrapBlob("wrapped-key-b-after-role-change", userB.userId) },
    ],
    encryptedPayload: mkBlob("role-rotation-event"),
    baseVersion: 1,
  });

  const memberRows = await storage.postgres.query<{ role: string }>(
    "SELECT role FROM vault_members WHERE vault_id = $1 AND user_id = $2",
    [vaultId, userB.userId],
  );
  assert.equal(memberRows[0]?.role, "admin");

  const keyA = await sharing.getUserVaultKey(vaultId, userA.userId);
  assert.equal(
    Buffer.from(keyA.encryptedVaultKey.payload, "base64").toString("utf8"),
    "wrapped-key-a-after-role-change",
  );
  const keyB = await sharing.getUserVaultKey(vaultId, userB.userId);
  assert.equal(
    Buffer.from(keyB.encryptedVaultKey.payload, "base64").toString("utf8"),
    "wrapped-key-b-after-role-change",
  );

  const events = await storage.repositories.events.listAfterVersion(vaultId, 0);
  assert.equal(events.length, 2);
  assert.equal(events[0]?.eventType, "VAULT_SHARE");
  assert.equal(events[1]?.eventType, "VAULT_KEY_ROTATION");
});

test("integration: updateVaultMemberRole rejects non-member", async (t) => {
  const config = loadConfig();
  const storage = await createIntegrationStorage(t, config);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);

  const suffix = testEntityId();
  const email = `role-nonmember-${suffix}@okkey.local`;

  t.after(async () => {
    try {
      await cleanupUserData(storage, email);
    } finally {
      await storage.close();
    }
  });

  const userA = await registerUser(storage, config, email);
  const workspaceRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_id = $1 LIMIT 1",
    [userA.userId],
  );
  const workspaceId = workspaceRows[0]?.id;
  assert.ok(workspaceId);
  const vaultRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM vaults WHERE workspace_id = $1 LIMIT 1",
    [workspaceId],
  );
  const vaultId = vaultRows[0]?.id;
  assert.ok(vaultId);

  const sharing = new VaultSharingService({
    db: storage.postgres,
    vaults: storage.repositories.vaults,
  });

  await assert.rejects(
    () =>
      sharing.updateVaultMemberRole(vaultId, userA.userId, {
        memberId: testEntityId(),
        newRole: "admin",
        rotatedVaultKeys: [
          { userId: userA.userId, encryptedVaultKey: mkHybridWrapBlob("wrapped-key-a", userA.userId) },
        ],
        encryptedPayload: mkBlob("role-rotation-event"),
        baseVersion: 0,
      }),
    (err: unknown) =>
      err instanceof VaultSharingServiceError && err.code === "MEMBERSHIP_CONFLICT",
  );
});

test("security: revoked user cannot read vault key after subsequent rotateVaultKey", async (t) => {
  const config = loadConfig();
  const storage = await createIntegrationStorage(t, config);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);

  const suffix = testEntityId();
  const emailA = `sec-rot-a-${suffix}@okkey.local`;
  const emailB = `sec-rot-b-${suffix}@okkey.local`;

  t.after(async () => {
    try {
      await cleanupUserData(storage, emailB);
      await cleanupUserData(storage, emailA);
    } finally {
      await storage.close();
    }
  });

  const userA = await registerUser(storage, config, emailA);
  const userB = await registerUser(storage, config, emailB);

  const workspaceRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_id = $1 LIMIT 1",
    [userA.userId],
  );
  const workspaceId = workspaceRows[0]?.id;
  assert.ok(workspaceId);
  const vaultRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM vaults WHERE workspace_id = $1 LIMIT 1",
    [workspaceId],
  );
  const vaultId = vaultRows[0]?.id;
  assert.ok(vaultId);

  await storage.postgres.query(
    `INSERT INTO workspace_members (id, workspace_id, user_id) VALUES ($1, $2, $3)
     ON CONFLICT (workspace_id, user_id) DO NOTHING`,
    [testEntityId(), workspaceId, userB.userId],
  );

  const sharing = new VaultSharingService({
    db: storage.postgres,
    vaults: storage.repositories.vaults,
  });

  await sharing.shareVault(vaultId, userA.userId, {
    recipientUserId: userB.userId,
    encryptedVaultKey: mkHybridWrapBlob("wrapped-key-b", userB.userId),
    encryptedPayload: mkBlob("share-event"),
    baseVersion: 0,
  });

  await sharing.revokeVaultAccess(vaultId, userA.userId, {
    recipientUserId: userB.userId,
    rotatedVaultKeys: [
      { userId: userA.userId, encryptedVaultKey: mkHybridWrapBlob("wrapped-key-a-rotated", userA.userId) },
    ],
    encryptedPayload: mkBlob("revoke-event"),
    baseVersion: 1,
  });

  await sharing.rotateVaultKey(vaultId, userA.userId, {
    rotatedVaultKeys: [
      { userId: userA.userId, encryptedVaultKey: mkHybridWrapBlob("wrapped-key-a-incident", userA.userId) },
    ],
    encryptedPayload: mkBlob("incident-rotation-event"),
    baseVersion: 2,
    reason: "security_incident",
  });

  await assert.rejects(
    () => sharing.getUserVaultKey(vaultId, userB.userId),
    (err: unknown) =>
      err instanceof VaultSharingServiceError &&
      (err.code === "VAULT_KEY_NOT_FOUND" || err.code === "ACCESS_DENIED"),
  );

  const keyA = await sharing.getUserVaultKey(vaultId, userA.userId);
  assert.equal(
    Buffer.from(keyA.encryptedVaultKey.payload, "base64").toString("utf8"),
    "wrapped-key-a-incident",
  );
});

test("security: rotateVaultKey does not leave stale wrapped keys in vault_keys", async (t) => {
  const config = loadConfig();
  const storage = await createIntegrationStorage(t, config);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);

  const suffix = testEntityId();
  const emailA = `stale-rot-a-${suffix}@okkey.local`;
  const emailB = `stale-rot-b-${suffix}@okkey.local`;

  t.after(async () => {
    try {
      await cleanupUserData(storage, emailB);
      await cleanupUserData(storage, emailA);
    } finally {
      await storage.close();
    }
  });

  const userA = await registerUser(storage, config, emailA);
  const userB = await registerUser(storage, config, emailB);

  const workspaceRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_id = $1 LIMIT 1",
    [userA.userId],
  );
  const workspaceId = workspaceRows[0]?.id;
  assert.ok(workspaceId);
  const vaultRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM vaults WHERE workspace_id = $1 LIMIT 1",
    [workspaceId],
  );
  const vaultId = vaultRows[0]?.id;
  assert.ok(vaultId);

  await storage.postgres.query(
    `INSERT INTO workspace_members (id, workspace_id, user_id) VALUES ($1, $2, $3)
     ON CONFLICT (workspace_id, user_id) DO NOTHING`,
    [testEntityId(), workspaceId, userB.userId],
  );

  const sharing = new VaultSharingService({
    db: storage.postgres,
    vaults: storage.repositories.vaults,
  });

  await sharing.shareVault(vaultId, userA.userId, {
    recipientUserId: userB.userId,
    encryptedVaultKey: mkHybridWrapBlob("wrapped-b-old", userB.userId),
    encryptedPayload: mkBlob("share-event"),
    baseVersion: 0,
  });

  await sharing.rotateVaultKey(vaultId, userA.userId, {
    rotatedVaultKeys: [
      { userId: userA.userId, encryptedVaultKey: mkHybridWrapBlob("wrapped-a-new", userA.userId) },
      { userId: userB.userId, encryptedVaultKey: mkHybridWrapBlob("wrapped-b-new", userB.userId) },
    ],
    encryptedPayload: mkBlob("rotation-event"),
    baseVersion: 1,
  });

  const keyRows = await storage.postgres.query<{ user_id: string }>(
    "SELECT user_id FROM vault_keys WHERE vault_id = $1 ORDER BY user_id",
    [vaultId],
  );
  assert.equal(keyRows.length, 2);

  const kA = await sharing.getUserVaultKey(vaultId, userA.userId);
  assert.equal(
    Buffer.from(kA.encryptedVaultKey.payload, "base64").toString("utf8"),
    "wrapped-a-new",
  );
  const kB = await sharing.getUserVaultKey(vaultId, userB.userId);
  assert.equal(
    Buffer.from(kB.encryptedVaultKey.payload, "base64").toString("utf8"),
    "wrapped-b-new",
  );
});

test("concurrency: parallel rotateVaultKey calls with same baseVersion → second gets VERSION_MISMATCH", async (t) => {
  const config = loadConfig();
  const storage = await createIntegrationStorage(t, config);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);

  const suffix = testEntityId();
  const email = `concurrent-rot-${suffix}@okkey.local`;

  t.after(async () => {
    try {
      await cleanupUserData(storage, email);
    } finally {
      await storage.close();
    }
  });

  const userA = await registerUser(storage, config, email);
  const workspaceRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_id = $1 LIMIT 1",
    [userA.userId],
  );
  const workspaceId = workspaceRows[0]?.id;
  assert.ok(workspaceId);
  const vaultRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM vaults WHERE workspace_id = $1 LIMIT 1",
    [workspaceId],
  );
  const vaultId = vaultRows[0]?.id;
  assert.ok(vaultId);

  const sharing = new VaultSharingService({
    db: storage.postgres,
    vaults: storage.repositories.vaults,
  });

  const results = await Promise.allSettled([
    sharing.rotateVaultKey(vaultId, userA.userId, {
      rotatedVaultKeys: [
        {
          userId: userA.userId,
          encryptedVaultKey: mkHybridWrapBlob(`wrapped-a-${testEntityId()}`, userA.userId),
        },
      ],
      encryptedPayload: mkBlob("rotation-event-1"),
      baseVersion: 0,
    }),
    sharing.rotateVaultKey(vaultId, userA.userId, {
      rotatedVaultKeys: [
        {
          userId: userA.userId,
          encryptedVaultKey: mkHybridWrapBlob(`wrapped-a-${testEntityId()}`, userA.userId),
        },
      ],
      encryptedPayload: mkBlob("rotation-event-2"),
      baseVersion: 0,
    }),
  ]);

  const succeeded = results.filter((r) => r.status === "fulfilled");
  const failed = results.filter((r) => r.status === "rejected");

  assert.equal(succeeded.length, 1, "exactly one rotation should succeed");
  assert.equal(failed.length, 1, "exactly one rotation should fail");

  const failedReason = (failed[0] as PromiseRejectedResult).reason;
  assert.ok(
    failedReason instanceof VaultSharingServiceError && failedReason.code === "VERSION_MISMATCH",
    `expected VERSION_MISMATCH, got: ${(failedReason as Error)?.message}`,
  );
});

test("integration: rotateVaultKey idempotent retry is no-op and keeps event log stable", async (t) => {
  const config = loadConfig();
  const storage = await createIntegrationStorage(t, config);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);

  const suffix = testEntityId();
  const emailA = `rot-idem-a-${suffix}@okkey.local`;
  const emailB = `rot-idem-b-${suffix}@okkey.local`;

  t.after(async () => {
    try {
      await cleanupUserData(storage, emailB);
      await cleanupUserData(storage, emailA);
    } finally {
      await storage.close();
    }
  });

  const userA = await registerUser(storage, config, emailA);
  const userB = await registerUser(storage, config, emailB);

  const workspaceRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_id = $1 LIMIT 1",
    [userA.userId],
  );
  const workspaceId = workspaceRows[0]?.id;
  assert.ok(workspaceId);
  const vaultRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM vaults WHERE workspace_id = $1 LIMIT 1",
    [workspaceId],
  );
  const vaultId = vaultRows[0]?.id;
  assert.ok(vaultId);

  await storage.postgres.query(
    `INSERT INTO workspace_members (id, workspace_id, user_id) VALUES ($1, $2, $3)
     ON CONFLICT (workspace_id, user_id) DO NOTHING`,
    [testEntityId(), workspaceId, userB.userId],
  );

  const sharing = new VaultSharingService({
    db: storage.postgres,
    vaults: storage.repositories.vaults,
  });

  await sharing.shareVault(vaultId, userA.userId, {
    recipientUserId: userB.userId,
    encryptedVaultKey: mkHybridWrapBlob("wrapped-key-b-v1", userB.userId),
    encryptedPayload: mkBlob("share-event"),
    baseVersion: 0,
  });

  const idempotencyKey = testEntityId();
  const rotateInput = {
    rotatedVaultKeys: [
      { userId: userA.userId, encryptedVaultKey: mkHybridWrapBlob("wrapped-key-a-v2", userA.userId) },
      { userId: userB.userId, encryptedVaultKey: mkHybridWrapBlob("wrapped-key-b-v2", userB.userId) },
    ],
    encryptedPayload: mkBlob("rotation-event"),
    baseVersion: 1,
    idempotencyKey,
  };

  await sharing.rotateVaultKey(vaultId, userA.userId, rotateInput);
  await sharing.rotateVaultKey(vaultId, userA.userId, rotateInput);

  const keyA = await sharing.getUserVaultKey(vaultId, userA.userId);
  const keyB = await sharing.getUserVaultKey(vaultId, userB.userId);
  assert.equal(Buffer.from(keyA.encryptedVaultKey.payload, "base64").toString("utf8"), "wrapped-key-a-v2");
  assert.equal(Buffer.from(keyB.encryptedVaultKey.payload, "base64").toString("utf8"), "wrapped-key-b-v2");

  const events = await storage.repositories.events.listAfterVersion(vaultId, 0);
  assert.equal(events.length, 2);
  assert.equal(events[1]?.eventType, "VAULT_KEY_ROTATION");
});

test("integration: rotateVaultKey rejects conflicting reuse of idempotencyKey", async (t) => {
  const config = loadConfig();
  const storage = await createIntegrationStorage(t, config);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);

  const suffix = testEntityId();
  const emailA = `rot-idem-conflict-a-${suffix}@okkey.local`;
  const emailB = `rot-idem-conflict-b-${suffix}@okkey.local`;

  t.after(async () => {
    try {
      await cleanupUserData(storage, emailB);
      await cleanupUserData(storage, emailA);
    } finally {
      await storage.close();
    }
  });

  const userA = await registerUser(storage, config, emailA);
  const userB = await registerUser(storage, config, emailB);

  const workspaceRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_id = $1 LIMIT 1",
    [userA.userId],
  );
  const workspaceId = workspaceRows[0]?.id;
  assert.ok(workspaceId);
  const vaultRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM vaults WHERE workspace_id = $1 LIMIT 1",
    [workspaceId],
  );
  const vaultId = vaultRows[0]?.id;
  assert.ok(vaultId);

  await storage.postgres.query(
    `INSERT INTO workspace_members (id, workspace_id, user_id) VALUES ($1, $2, $3)
     ON CONFLICT (workspace_id, user_id) DO NOTHING`,
    [testEntityId(), workspaceId, userB.userId],
  );

  const sharing = new VaultSharingService({
    db: storage.postgres,
    vaults: storage.repositories.vaults,
  });

  await sharing.shareVault(vaultId, userA.userId, {
    recipientUserId: userB.userId,
    encryptedVaultKey: mkHybridWrapBlob("wrapped-key-b-v1", userB.userId),
    encryptedPayload: mkBlob("share-event"),
    baseVersion: 0,
  });

  const idempotencyKey = testEntityId();
  await sharing.rotateVaultKey(vaultId, userA.userId, {
    rotatedVaultKeys: [
      { userId: userA.userId, encryptedVaultKey: mkHybridWrapBlob("wrapped-key-a-v2", userA.userId) },
      { userId: userB.userId, encryptedVaultKey: mkHybridWrapBlob("wrapped-key-b-v2", userB.userId) },
    ],
    encryptedPayload: mkBlob("rotation-event-v2"),
    baseVersion: 1,
    idempotencyKey,
  });

  await assert.rejects(
    () =>
      sharing.rotateVaultKey(vaultId, userA.userId, {
        rotatedVaultKeys: [
          { userId: userA.userId, encryptedVaultKey: mkHybridWrapBlob("wrapped-key-a-v3", userA.userId) },
          { userId: userB.userId, encryptedVaultKey: mkHybridWrapBlob("wrapped-key-b-v3", userB.userId) },
        ],
        encryptedPayload: mkBlob("rotation-event-v3"),
        baseVersion: 2,
        idempotencyKey,
      }),
    (err: unknown) =>
      err instanceof VaultSharingServiceError && err.code === "IDEMPOTENCY_KEY_CONFLICT",
  );

  const keyA = await sharing.getUserVaultKey(vaultId, userA.userId);
  const keyB = await sharing.getUserVaultKey(vaultId, userB.userId);
  assert.equal(Buffer.from(keyA.encryptedVaultKey.payload, "base64").toString("utf8"), "wrapped-key-a-v2");
  assert.equal(Buffer.from(keyB.encryptedVaultKey.payload, "base64").toString("utf8"), "wrapped-key-b-v2");

  const events = await storage.repositories.events.listAfterVersion(vaultId, 0);
  assert.equal(events.length, 2);
});

test("integration: revokeVaultAccess idempotent retry is no-op and keeps event log stable", async (t) => {
  const config = loadConfig();
  const storage = await createIntegrationStorage(t, config);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);

  const suffix = testEntityId();
  const emailA = `revoke-idem-a-${suffix}@okkey.local`;
  const emailB = `revoke-idem-b-${suffix}@okkey.local`;

  t.after(async () => {
    try {
      await cleanupUserData(storage, emailB);
      await cleanupUserData(storage, emailA);
    } finally {
      await storage.close();
    }
  });

  const userA = await registerUser(storage, config, emailA);
  const userB = await registerUser(storage, config, emailB);

  const workspaceRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_id = $1 LIMIT 1",
    [userA.userId],
  );
  const workspaceId = workspaceRows[0]?.id;
  assert.ok(workspaceId);
  const vaultRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM vaults WHERE workspace_id = $1 LIMIT 1",
    [workspaceId],
  );
  const vaultId = vaultRows[0]?.id;
  assert.ok(vaultId);

  await storage.postgres.query(
    `INSERT INTO workspace_members (id, workspace_id, user_id) VALUES ($1, $2, $3)
     ON CONFLICT (workspace_id, user_id) DO NOTHING`,
    [testEntityId(), workspaceId, userB.userId],
  );

  const sharing = new VaultSharingService({
    db: storage.postgres,
    vaults: storage.repositories.vaults,
  });

  await sharing.shareVault(vaultId, userA.userId, {
    recipientUserId: userB.userId,
    encryptedVaultKey: mkHybridWrapBlob("wrapped-key-b-v1", userB.userId),
    encryptedPayload: mkBlob("share-event"),
    baseVersion: 0,
  });

  const idempotencyKey = testEntityId();
  const revokeInput = {
    recipientUserId: userB.userId,
    rotatedVaultKeys: [
      { userId: userA.userId, encryptedVaultKey: mkHybridWrapBlob("wrapped-key-a-after-revoke", userA.userId) },
    ],
    encryptedPayload: mkBlob("revoke-rotation-event"),
    baseVersion: 1,
    idempotencyKey,
  };

  await sharing.revokeVaultAccess(vaultId, userA.userId, revokeInput);
  await sharing.revokeVaultAccess(vaultId, userA.userId, revokeInput);

  await assert.rejects(
    () => sharing.getUserVaultKey(vaultId, userB.userId),
    (err: unknown) =>
      err instanceof VaultSharingServiceError &&
      (err.code === "VAULT_KEY_NOT_FOUND" || err.code === "ACCESS_DENIED"),
  );
  const ownerKey = await sharing.getUserVaultKey(vaultId, userA.userId);
  assert.equal(
    Buffer.from(ownerKey.encryptedVaultKey.payload, "base64").toString("utf8"),
    "wrapped-key-a-after-revoke",
  );

  const events = await storage.repositories.events.listAfterVersion(vaultId, 0);
  assert.equal(events.length, 2);
  assert.equal(events[1]?.eventType, "VAULT_KEY_ROTATION");
});

test("integration: updateVaultMemberRole rejects conflicting reuse of idempotencyKey", async (t) => {
  const config = loadConfig();
  const storage = await createIntegrationStorage(t, config);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);

  const suffix = testEntityId();
  const emailA = `role-idem-conflict-a-${suffix}@okkey.local`;
  const emailB = `role-idem-conflict-b-${suffix}@okkey.local`;

  t.after(async () => {
    try {
      await cleanupUserData(storage, emailB);
      await cleanupUserData(storage, emailA);
    } finally {
      await storage.close();
    }
  });

  const userA = await registerUser(storage, config, emailA);
  const userB = await registerUser(storage, config, emailB);

  const workspaceRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_id = $1 LIMIT 1",
    [userA.userId],
  );
  const workspaceId = workspaceRows[0]?.id;
  assert.ok(workspaceId);
  const vaultRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM vaults WHERE workspace_id = $1 LIMIT 1",
    [workspaceId],
  );
  const vaultId = vaultRows[0]?.id;
  assert.ok(vaultId);

  await storage.postgres.query(
    `INSERT INTO workspace_members (id, workspace_id, user_id) VALUES ($1, $2, $3)
     ON CONFLICT (workspace_id, user_id) DO NOTHING`,
    [testEntityId(), workspaceId, userB.userId],
  );

  const sharing = new VaultSharingService({
    db: storage.postgres,
    vaults: storage.repositories.vaults,
  });

  await sharing.shareVault(vaultId, userA.userId, {
    recipientUserId: userB.userId,
    encryptedVaultKey: mkHybridWrapBlob("wrapped-key-b-v1", userB.userId),
    encryptedPayload: mkBlob("share-event"),
    baseVersion: 0,
    role: "member",
  });

  const idempotencyKey = testEntityId();
  await sharing.updateVaultMemberRole(vaultId, userA.userId, {
    memberId: userB.userId,
    newRole: "admin",
    rotatedVaultKeys: [
      { userId: userA.userId, encryptedVaultKey: mkHybridWrapBlob("wrapped-key-a-v2", userA.userId) },
      { userId: userB.userId, encryptedVaultKey: mkHybridWrapBlob("wrapped-key-b-v2", userB.userId) },
    ],
    encryptedPayload: mkBlob("role-rotation-event-v2"),
    baseVersion: 1,
    idempotencyKey,
  });

  await assert.rejects(
    () =>
      sharing.updateVaultMemberRole(vaultId, userA.userId, {
        memberId: userB.userId,
        newRole: "member",
        rotatedVaultKeys: [
          { userId: userA.userId, encryptedVaultKey: mkHybridWrapBlob("wrapped-key-a-v3", userA.userId) },
          { userId: userB.userId, encryptedVaultKey: mkHybridWrapBlob("wrapped-key-b-v3", userB.userId) },
        ],
        encryptedPayload: mkBlob("role-rotation-event-v3"),
        baseVersion: 2,
        idempotencyKey,
      }),
    (err: unknown) =>
      err instanceof VaultSharingServiceError && err.code === "IDEMPOTENCY_KEY_CONFLICT",
  );

  const memberRows = await storage.postgres.query<{ role: string }>(
    "SELECT role FROM vault_members WHERE vault_id = $1 AND user_id = $2",
    [vaultId, userB.userId],
  );
  assert.equal(memberRows[0]?.role, "admin");

  const keyA = await sharing.getUserVaultKey(vaultId, userA.userId);
  const keyB = await sharing.getUserVaultKey(vaultId, userB.userId);
  assert.equal(Buffer.from(keyA.encryptedVaultKey.payload, "base64").toString("utf8"), "wrapped-key-a-v2");
  assert.equal(Buffer.from(keyB.encryptedVaultKey.payload, "base64").toString("utf8"), "wrapped-key-b-v2");

  const events = await storage.repositories.events.listAfterVersion(vaultId, 0);
  assert.equal(events.length, 2);
  assert.equal(events[1]?.eventType, "VAULT_KEY_ROTATION");
});

test("integration: failed rotation validation leaves keys and events unchanged", async (t) => {
  const config = loadConfig();
  const storage = await createIntegrationStorage(t, config);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);

  const suffix = testEntityId();
  const emailA = `rot-atomic-fail-a-${suffix}@okkey.local`;
  const emailB = `rot-atomic-fail-b-${suffix}@okkey.local`;

  t.after(async () => {
    try {
      await cleanupUserData(storage, emailB);
      await cleanupUserData(storage, emailA);
    } finally {
      await storage.close();
    }
  });

  const userA = await registerUser(storage, config, emailA);
  const userB = await registerUser(storage, config, emailB);

  const workspaceRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_id = $1 LIMIT 1",
    [userA.userId],
  );
  const workspaceId = workspaceRows[0]?.id;
  assert.ok(workspaceId);
  const vaultRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM vaults WHERE workspace_id = $1 LIMIT 1",
    [workspaceId],
  );
  const vaultId = vaultRows[0]?.id;
  assert.ok(vaultId);

  await storage.postgres.query(
    `INSERT INTO workspace_members (id, workspace_id, user_id) VALUES ($1, $2, $3)
     ON CONFLICT (workspace_id, user_id) DO NOTHING`,
    [testEntityId(), workspaceId, userB.userId],
  );

  const sharing = new VaultSharingService({
    db: storage.postgres,
    vaults: storage.repositories.vaults,
  });

  await sharing.shareVault(vaultId, userA.userId, {
    recipientUserId: userB.userId,
    encryptedVaultKey: mkHybridWrapBlob("wrapped-key-b-v1", userB.userId),
    encryptedPayload: mkBlob("share-event"),
    baseVersion: 0,
  });

  await assert.rejects(
    () =>
      sharing.rotateVaultKey(vaultId, userA.userId, {
        rotatedVaultKeys: [
          { userId: userA.userId, encryptedVaultKey: mkHybridWrapBlob("wrapped-key-a-v2", userA.userId) },
        ],
        encryptedPayload: mkBlob("rotation-event-invalid"),
        baseVersion: 1,
      }),
    (err: unknown) =>
      err instanceof VaultSharingServiceError && err.code === "VAULT_KEY_WRAP_INVALID",
  );

  const keyB = await sharing.getUserVaultKey(vaultId, userB.userId);
  assert.equal(Buffer.from(keyB.encryptedVaultKey.payload, "base64").toString("utf8"), "wrapped-key-b-v1");

  const events = await storage.repositories.events.listAfterVersion(vaultId, 0);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.eventType, "VAULT_SHARE");
});

test("integration: rotateVaultKey rejects wrap without hybrid scheme (any deployEnv)", async (t) => {
  const baseConfig = loadConfig();
  const storage = await createIntegrationStorage(t, baseConfig);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);

  const suffix = testEntityId();
  const email = `prod-rotate-scheme-${suffix}@okkey.local`;

  t.after(async () => {
    try {
      await cleanupUserData(storage, email);
    } finally {
      await storage.close();
    }
  });

  const userA = await registerUser(storage, baseConfig, email);
  const workspaceRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_id = $1 LIMIT 1",
    [userA.userId],
  );
  const workspaceId = workspaceRows[0]?.id;
  assert.ok(workspaceId);
  const vaultRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM vaults WHERE workspace_id = $1 LIMIT 1",
    [workspaceId],
  );
  const vaultId = vaultRows[0]?.id;
  assert.ok(vaultId);

  const sharing = new VaultSharingService({
    db: storage.postgres,
    vaults: storage.repositories.vaults,
    config: { allowedCryptoProfileVersions: [2], deployEnv: "prod" },
  });

  // Plain blob without hybrid scheme — must be rejected in every deployEnv
  await assert.rejects(
    () =>
      sharing.rotateVaultKey(vaultId, userA.userId, {
        rotatedVaultKeys: [
          { userId: userA.userId, encryptedVaultKey: mkBlob("wrapped-a", 2) },
        ],
        encryptedPayload: mkBlob("rotation-event"),
        baseVersion: 0,
      }),
    (err: unknown) =>
      err instanceof VaultSharingServiceError && err.code === "VAULT_KEY_WRAP_INVALID",
  );
});

test("integration: rotateVaultKey rejects wrap without recipient PQ key (any deployEnv)", async (t) => {
  const baseConfig = loadConfig();
  const storage = await createIntegrationStorage(t, baseConfig);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);

  const suffix = testEntityId();
  const email = `prod-rotate-pq-${suffix}@okkey.local`;

  t.after(async () => {
    try {
      await cleanupUserData(storage, email);
    } finally {
      await storage.close();
    }
  });

  const userA = await registerUser(storage, baseConfig, email);
  // Remove PQ key to simulate a legacy user
  await storage.postgres.query("UPDATE users SET public_pq_key = NULL WHERE id = $1", [userA.userId]);

  const workspaceRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_id = $1 LIMIT 1",
    [userA.userId],
  );
  const workspaceId = workspaceRows[0]?.id;
  assert.ok(workspaceId);
  const vaultRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM vaults WHERE workspace_id = $1 LIMIT 1",
    [workspaceId],
  );
  const vaultId = vaultRows[0]?.id;
  assert.ok(vaultId);

  const sharing = new VaultSharingService({
    db: storage.postgres,
    vaults: storage.repositories.vaults,
    config: { allowedCryptoProfileVersions: [2], deployEnv: "prod" },
  });

  await assert.rejects(
    () =>
      sharing.rotateVaultKey(vaultId, userA.userId, {
        rotatedVaultKeys: [
          { userId: userA.userId, encryptedVaultKey: mkHybridWrapBlob("wrapped-a", userA.userId) },
        ],
        encryptedPayload: mkBlob("rotation-event"),
        baseVersion: 0,
      }),
    (err: unknown) =>
      err instanceof VaultSharingServiceError &&
      err.code === "VAULT_SHARE_RECIPIENT_PQ_REQUIRED",
  );
});

test("integration: updateVaultMemberRole rejects wrap without hybrid scheme (any deployEnv)", async (t) => {
  const baseConfig = loadConfig();
  const storage = await createIntegrationStorage(t, baseConfig);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);

  const suffix = testEntityId();
  const emailA = `prod-role-scheme-a-${suffix}@okkey.local`;
  const emailB = `prod-role-scheme-b-${suffix}@okkey.local`;

  t.after(async () => {
    try {
      await cleanupUserData(storage, emailB);
      await cleanupUserData(storage, emailA);
    } finally {
      await storage.close();
    }
  });

  const userA = await registerUser(storage, baseConfig, emailA);
  const userB = await registerUser(storage, baseConfig, emailB);

  const workspaceRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_id = $1 LIMIT 1",
    [userA.userId],
  );
  const workspaceId = workspaceRows[0]?.id;
  assert.ok(workspaceId);
  const vaultRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM vaults WHERE workspace_id = $1 LIMIT 1",
    [workspaceId],
  );
  const vaultId = vaultRows[0]?.id;
  assert.ok(vaultId);

  await storage.postgres.query(
    `INSERT INTO workspace_members (id, workspace_id, user_id) VALUES ($1, $2, $3)
     ON CONFLICT (workspace_id, user_id) DO NOTHING`,
    [testEntityId(), workspaceId, userB.userId],
  );

  const sharing = new VaultSharingService({
    db: storage.postgres,
    vaults: storage.repositories.vaults,
    config: { allowedCryptoProfileVersions: [2], deployEnv: "prod" },
  });

  // Set up member with a valid hybrid wrap (policy is env-agnostic)
  const setupSharing = new VaultSharingService({
    db: storage.postgres,
    vaults: storage.repositories.vaults,
    config: { allowedCryptoProfileVersions: [2], deployEnv: "dev" },
  });
  await setupSharing.shareVault(vaultId, userA.userId, {
    recipientUserId: userB.userId,
    encryptedVaultKey: mkHybridWrapBlob("wrapped-b", userB.userId),
    encryptedPayload: mkBlob("share-event"),
    baseVersion: 0,
  });

  // Role update with plain (non-hybrid) wraps must be rejected in every deployEnv
  await assert.rejects(
    () =>
      sharing.updateVaultMemberRole(vaultId, userA.userId, {
        memberId: userB.userId,
        newRole: "admin",
        rotatedVaultKeys: [
          { userId: userA.userId, encryptedVaultKey: mkBlob("wrapped-a", 2) },
          { userId: userB.userId, encryptedVaultKey: mkBlob("wrapped-b", 2) },
        ],
        encryptedPayload: mkBlob("role-rotation-event"),
        baseVersion: 1,
      }),
    (err: unknown) =>
      err instanceof VaultSharingServiceError && err.code === "VAULT_KEY_WRAP_INVALID",
  );
});

test("integration: stage share rejects classical (non-hybrid) vault key wrap", async (t) => {
  const baseConfig = loadConfig();
  const storage = await createIntegrationStorage(t, baseConfig);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);

  const suffix = testEntityId();
  const emailA = `vault-share-stage-wrap-a-${suffix}@okkey.local`;
  const emailB = `vault-share-stage-wrap-b-${suffix}@okkey.local`;

  t.after(async () => {
    try {
      await cleanupUserData(storage, emailB);
      await cleanupUserData(storage, emailA);
    } finally {
      await storage.close();
    }
  });

  const userA = await registerUser(storage, baseConfig, emailA);
  const userB = await registerUser(storage, baseConfig, emailB);

  const workspaceRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_id = $1 LIMIT 1",
    [userA.userId],
  );
  const workspaceId = workspaceRows[0]?.id;
  assert.ok(workspaceId);
  const vaultRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM vaults WHERE workspace_id = $1 LIMIT 1",
    [workspaceId],
  );
  const vaultId = vaultRows[0]?.id;
  assert.ok(vaultId);
  await storage.postgres.query(
    `
      INSERT INTO workspace_members (id, workspace_id, user_id) VALUES ($1, $2, $3)
      ON CONFLICT (workspace_id, user_id) DO NOTHING
    `,
    [testEntityId(), workspaceId, userB.userId],
  );

  const sharing = new VaultSharingService({
    db: storage.postgres,
    vaults: storage.repositories.vaults,
    config: {
      allowedCryptoProfileVersions: [2],
      deployEnv: "stage",
    },
  });

  await assert.rejects(
    () =>
      sharing.shareVault(vaultId, userA.userId, {
        recipientUserId: userB.userId,
        encryptedVaultKey: mkBlob("wrapped-key-b", 2),
        encryptedPayload: mkBlob("vault-share-event", 2),
        baseVersion: 0,
      }),
    (err: unknown) =>
      err instanceof VaultSharingServiceError &&
      err.code === "VAULT_KEY_WRAP_INVALID",
  );
});

test("integration: stage rotateVaultKey rejects non-hybrid key_wrap_scheme", async (t) => {
  const baseConfig = loadConfig();
  const storage = await createIntegrationStorage(t, baseConfig);
  if (!storage) {
    return;
  }
  await applyMigrations(storage);

  const suffix = testEntityId();
  const email = `stage-rotate-scheme-${suffix}@okkey.local`;

  t.after(async () => {
    try {
      await cleanupUserData(storage, email);
    } finally {
      await storage.close();
    }
  });

  const userA = await registerUser(storage, baseConfig, email);
  const workspaceRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE owner_id = $1 LIMIT 1",
    [userA.userId],
  );
  const workspaceId = workspaceRows[0]?.id;
  assert.ok(workspaceId);
  const vaultRows = await storage.postgres.query<{ id: string }>(
    "SELECT id FROM vaults WHERE workspace_id = $1 LIMIT 1",
    [workspaceId],
  );
  const vaultId = vaultRows[0]?.id;
  assert.ok(vaultId);

  const sharing = new VaultSharingService({
    db: storage.postgres,
    vaults: storage.repositories.vaults,
    config: { allowedCryptoProfileVersions: [2], deployEnv: "stage" },
  });

  await assert.rejects(
    () =>
      sharing.rotateVaultKey(vaultId, userA.userId, {
        rotatedVaultKeys: [
          { userId: userA.userId, encryptedVaultKey: mkBlob("wrapped-a", 2) },
        ],
        encryptedPayload: mkBlob("rotation-event"),
        baseVersion: 0,
      }),
    (err: unknown) =>
      err instanceof VaultSharingServiceError && err.code === "VAULT_KEY_WRAP_INVALID",
  );
});
