import test from "node:test";
import assert from "node:assert/strict";
import { testEntityId } from "./test-entity-id.ts";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { initEntityIdGenerator } from "../src/entity-id.ts";
import { applyMigrations } from "./two-factor-test-helpers.ts";
import { loadConfig } from "../src/config.ts";
import {
  DevicesRepository,
  EventsRepository,
  SessionsRepository,
  TrustedDeviceKeyConflictError,
  UsersRepository,
  VaultsRepository,
  WorkspacesRepository,
} from "../src/storage/repositories.ts";
import { PostgresDatabase } from "../src/storage/postgres.ts";
import { applySqlMigrations } from "../src/storage/migrate.ts";
import { CryptoDowngradeInvariantError, VersionConflictError } from "../src/storage/errors.ts";
import {
  createIntegrationStorage,
  skipIfIntegrationUnavailable,
} from "./integration-env.ts";


const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationPath = path.resolve(__dirname, "../migrations/0001_init.sql");

async function ensureCoreSchema(db: PostgresDatabase): Promise<void> {
  initEntityIdGenerator(1);
  const usersTable = await db.query<{ regclass: string | null }>(
    "SELECT to_regclass('public.users') AS regclass",
  );
  if (usersTable[0]?.regclass) {
    const idColumn = await db.query<{ data_type: string }>(
      `
        SELECT data_type
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'users'
          AND column_name = 'id'
      `,
    );
    if (idColumn[0]?.data_type !== "bigint") {
      await db.query("DROP SCHEMA public CASCADE");
      await db.query("CREATE SCHEMA public");
    }
  }
  const check = await db.query<{ regclass: string | null }>(
    "SELECT to_regclass('public.users') AS regclass",
  );
  if (!check[0]?.regclass) {
    await db.query(readFileSync(migrationPath, "utf8"));
  }
}


test("integration: createStorageLayer ping succeeds with postgres and redis", async (t) => {

  if (await skipIfIntegrationUnavailable(t)) {
    return;
  }
  const config = loadConfig();
  const storage = await createIntegrationStorage(t, config);
  if (!storage) {
    return;
  }
  t.after(async () => {
    await storage.close();
  });

  await storage.ping();
});

test("integration: EventsRepository.append persists event and detects version conflict", async (t) => {

  if (await skipIfIntegrationUnavailable(t)) {
    return;
  }
  const config = loadConfig();
  const db = await PostgresDatabase.connect(config.databaseUrl);
  let userId: string | null = null;
  let workspaceId: string | null = null;
  t.after(async () => {
    if (workspaceId) {
      await db.query("DELETE FROM workspaces WHERE id = $1", [workspaceId]);
    }
    if (userId) {
      await db.query("DELETE FROM users WHERE id = $1", [userId]);
    }
    await db.close();
  });

  await ensureCoreSchema(db);

  const users = new UsersRepository(db);
  const workspaces = new WorkspacesRepository(db);
  const vaults = new VaultsRepository(db);
  const events = new EventsRepository(db);

  const suffix = testEntityId();
  const user = await users.create({
    email: `integration-${suffix}@okkey.local`,
    publicKey: `pk-${suffix}`,
    publicPqKey: `pq-${suffix}`,
    encryptedPrivateKey: new Uint8Array([1, 2, 3]),
    serverKeyShare: new Uint8Array([4, 5, 6]),
    passwordKdfSalt: new Uint8Array(16).fill(1),
    passwordKdfParamsVersion: 1,
  });

  const workspace = await workspaces.create({
    name: `integration-${suffix}`,
    ownerId: user.id,
  });

  const vault = await vaults.create({
    workspaceId: workspace.id,
    name: "Integration Vault",
    isPersonal: false,
    ownerId: user.id,
  });

  assert.equal(vault.cryptoVersion, 2);

  userId = user.id;
  workspaceId = workspace.id;

  const firstEvent = await events.append({
    vaultId: vault.id,
    actorId: user.id,
    eventType: "ITEM_CREATE",
    encryptedPayload: new Uint8Array([10, 11]),
    baseVersion: 0,
  });

  assert.equal(firstEvent.version, 1);

  const vaultAfterEvent = await vaults.findById(vault.id);
  assert.equal(vaultAfterEvent?.cryptoVersion, 2);

  await assert.rejects(
    () =>
      events.append({
        vaultId: vault.id,
        actorId: user.id,
        eventType: "ITEM_UPDATE",
        encryptedPayload: new Uint8Array([12, 13]),
        baseVersion: 1,
        payloadSchemaVersion: 1,
      }),
    (error: unknown) =>
      error instanceof CryptoDowngradeInvariantError &&
      error.establishedMaxVersion === 2 &&
      error.requestedVersion === 1,
  );

  await assert.rejects(
    () =>
      events.append({
        vaultId: vault.id,
        actorId: user.id,
        eventType: "ITEM_UPDATE",
        encryptedPayload: new Uint8Array([12, 13]),
        baseVersion: 0,
      }),
    (error: unknown) =>
      error instanceof VersionConflictError &&
      error.expectedVersion === 0 &&
      error.actualVersion === 1,
  );

  const replay = await events.listAfterVersion(vault.id, 0);
  assert.equal(replay.length, 1);
  assert.equal(replay[0].eventType, "ITEM_CREATE");
  assert.equal(replay[0].version, 1);
});

test("integration: DevicesRepository deduplicates trusted fingerprints without replacing keys", async (t) => {

  if (await skipIfIntegrationUnavailable(t)) {
    return;
  }
  const config = loadConfig();
  const db = await PostgresDatabase.connect(config.databaseUrl);
  let userId: string | null = null;
  t.after(async () => {
    if (userId) {
      await db.query("DELETE FROM users WHERE id = $1", [userId]);
    }
    await db.close();
  });

  await ensureCoreSchema(db);
  await applySqlMigrations(db, {
    logger: {
      info() {},
      warn() {},
      error() {},
    },
  });

  const users = new UsersRepository(db);
  const devices = new DevicesRepository(db);
  const sessions = new SessionsRepository(db);

  const suffix = testEntityId();
  const user = await users.create({
    email: `device-${suffix}@okkey.local`,
    publicKey: `pk-${suffix}`,
    publicPqKey: `pq-${suffix}`,
    encryptedPrivateKey: new Uint8Array([1, 2]),
    serverKeyShare: new Uint8Array([3, 4]),
    passwordKdfSalt: new Uint8Array(16).fill(2),
    passwordKdfParamsVersion: 1,
  });
  userId = user.id;

  const fingerprint = "a".repeat(64);
  const devicePublicKey = Buffer.from("device-public-key").toString("base64");

  const first = await devices.registerOrUpdate({
    userId: user.id,
    deviceFingerprint: fingerprint,
    deviceName: "MacBook Pro",
    devicePublicKey,
    deviceShare: new Uint8Array([1, 2, 3]),
    platform: "desktop",
    osName: "macOS",
    osVersion: "14.5",
    appVersion: "1.0.0",
    clientType: "desktop",
    userAgent: "okkey-desktop/1.0.0",
    requestIp: "10.0.0.1",
    now: "2026-01-01T00:00:00.000Z",
  });

  // First device for a user is auto-trusted when no other trusted device exists.
  assert.equal(first.status, "trusted");

  const second = await devices.registerOrUpdate({
    userId: user.id,
    deviceFingerprint: fingerprint,
    deviceName: "MacBook Pro",
    devicePublicKey,
    deviceShare: new Uint8Array([2, 3, 4]),
    platform: "desktop",
    osName: "macOS",
    osVersion: "14.5",
    appVersion: "1.0.1",
    clientType: "desktop",
    userAgent: "okkey-desktop/1.0.1",
    requestIp: "10.0.0.2",
    now: "2026-01-01T00:01:00.000Z",
  });

  assert.equal(second.id, first.id);
  assert.equal(second.status, "trusted");
  // Matching public key must not replace the stored device share.
  assert.deepEqual(Buffer.from(second.deviceShare), Buffer.from([1, 2, 3]));
  assert.equal(second.appVersion, "1.0.0");
  assert.equal(second.ipLast, "10.0.0.2");
  assert.equal(second.lastSeenAt, "2026-01-01T00:01:00.000Z");

  const countRows = await db.query<{ count: string }>(
    "SELECT COUNT(*)::text AS count FROM devices WHERE user_id = $1",
    [user.id],
  );
  assert.equal(Number(countRows[0].count), 1);

  const unproven = await devices.registerOrUpdate({
    userId: user.id,
    deviceFingerprint: fingerprint,
    deviceName: "Work MacBook",
    devicePublicKey,
    deviceShare: new Uint8Array([3, 4, 5]),
    platform: "desktop",
    osName: "macOS",
    osVersion: "15.0",
    appVersion: "1.1.0",
    clientType: "desktop",
    userAgent: "okkey-desktop/1.1.0",
    requestIp: "10.0.0.3",
    now: "2026-01-01T00:02:00.000Z",
  });

  assert.equal(unproven.status, "trusted");
  assert.equal(unproven.created, false);
  // Matching public key refreshes presence only. Name and app version stay until a signed bind.
  assert.equal(unproven.deviceName, "MacBook Pro");
  assert.equal(unproven.appVersion, "1.0.0");
  assert.equal(unproven.osVersion, "14.5");
  assert.deepEqual(Buffer.from(unproven.deviceShare), Buffer.from([1, 2, 3]));
  assert.equal(unproven.ipLast, "10.0.0.3");
  assert.equal(unproven.lastSeenAt, "2026-01-01T00:02:00.000Z");

  const proven = await devices.updateActiveDeviceMetadata({
    userId: user.id,
    deviceId: first.id,
    deviceName: "Work MacBook",
    osVersion: "15.0",
    appVersion: "1.1.0",
    requestIp: "10.0.0.4",
    now: "2026-01-01T00:03:00.000Z",
  });
  assert.equal(proven?.deviceName, "Work MacBook");
  assert.equal(proven?.appVersion, "1.1.0");
  assert.equal(proven?.osVersion, "15.0");
  assert.equal(proven?.ipLast, "10.0.0.4");
  assert.deepEqual(Buffer.from(proven!.deviceShare), Buffer.from([1, 2, 3]));
  assert.equal(proven?.devicePublicKey, devicePublicKey);

  await assert.rejects(
    () =>
      devices.registerOrUpdate({
        userId: user.id,
        deviceFingerprint: fingerprint,
        deviceName: "Attacker",
        devicePublicKey: Buffer.from("attacker-public-key").toString("base64"),
        deviceShare: new Uint8Array([9, 9, 9]),
        platform: "desktop",
        osName: "macOS",
        osVersion: "14.5",
        appVersion: "9.9.9",
        clientType: "desktop",
        userAgent: "attacker",
        requestIp: "10.0.0.9",
        now: "2026-01-01T00:03:00.000Z",
      }),
    (error: unknown) => error instanceof TrustedDeviceKeyConflictError,
  );

  const afterConflict = await db.query<{
    device_name: string;
    device_public_key: string;
    device_share: Buffer;
  }>("SELECT device_name, device_public_key, device_share FROM devices WHERE id = $1", [
    first.id,
  ]);
  assert.equal(afterConflict[0]?.device_name, "Work MacBook");
  assert.equal(afterConflict[0]?.device_public_key, devicePublicKey);
  assert.deepEqual(Buffer.from(afterConflict[0]!.device_share), Buffer.from([1, 2, 3]));

  const siblingKey = Buffer.from("recovery-pending-public-key").toString("base64");
  const recoverySession = await sessions.createSession({
    userId: user.id,
    tokenHash: `recovery-pending-${suffix}`,
    expiresAtIso: "2099-01-01T00:00:00.000Z",
  });
  const sibling = await devices.registerOrUpdate({
    userId: user.id,
    deviceFingerprint: fingerprint,
    deviceName: "Recovery browser",
    devicePublicKey: siblingKey,
    deviceShare: new Uint8Array(32).fill(7),
    platform: "web",
    osName: "Linux",
    osVersion: "6",
    appVersion: "web",
    clientType: "web_app",
    userAgent: "recovery",
    requestIp: "10.0.0.8",
    now: "2026-01-01T00:04:00.000Z",
    allowPendingAlongsideTrusted: true,
    creatingSessionId: recoverySession.id,
  });
  assert.equal(sibling.status, "pending");
  assert.equal(sibling.created, true);
  assert.notEqual(sibling.id, first.id);
  assert.equal(sibling.devicePublicKey, siblingKey);

  const trustedUntouched = await db.query<{
    device_public_key: string;
    status: string;
  }>("SELECT device_public_key, status FROM devices WHERE id = $1", [first.id]);
  assert.equal(trustedUntouched[0]?.status, "trusted");
  assert.equal(trustedUntouched[0]?.device_public_key, devicePublicKey);

  const retry = await devices.registerOrUpdate({
    userId: user.id,
    deviceFingerprint: fingerprint,
    deviceName: "Recovery browser",
    devicePublicKey: siblingKey,
    deviceShare: new Uint8Array(32).fill(7),
    platform: "web",
    osName: "Linux",
    osVersion: "6",
    appVersion: "web",
    clientType: "web_app",
    userAgent: "recovery",
    requestIp: "10.0.0.8",
    now: "2026-01-01T00:05:00.000Z",
    allowPendingAlongsideTrusted: true,
    creatingSessionId: recoverySession.id,
  });
  assert.equal(retry.id, sibling.id);
  assert.equal(retry.status, "pending");
  assert.equal(retry.created, false);
});

test("integration: DevicesRepository approval transitions are consistent", async (t) => {

  if (await skipIfIntegrationUnavailable(t)) {
    return;
  }
  const config = loadConfig();
  const db = await PostgresDatabase.connect(config.databaseUrl);
  let userId: string | null = null;
  t.after(async () => {
    if (userId) {
      await db.query("DELETE FROM users WHERE id = $1", [userId]);
    }
    await db.close();
  });

  await ensureCoreSchema(db);

  const users = new UsersRepository(db);
  const devices = new DevicesRepository(db);

  const suffix = testEntityId();
  const user = await users.create({
    email: `approval-${suffix}@okkey.local`,
    publicKey: `pk-${suffix}`,
    publicPqKey: `pq-${suffix}`,
    encryptedPrivateKey: new Uint8Array([1, 2]),
    serverKeyShare: new Uint8Array([3, 4]),
    passwordKdfSalt: new Uint8Array(16).fill(3),
    passwordKdfParamsVersion: 1,
  });
  userId = user.id;

  const trustedApprover = await devices.registerOrUpdate({
    userId: user.id,
    deviceFingerprint: "b".repeat(64),
    deviceName: "Trusted device",
    devicePublicKey: Buffer.from("trusted-device").toString("base64"),
    deviceShare: new Uint8Array([7, 8, 9]),
    platform: "desktop",
    osName: "macOS",
    osVersion: "14.5",
    appVersion: "1.0.0",
    clientType: "desktop",
    userAgent: "okkey-desktop/1.0.0",
    requestIp: "10.0.1.1",
    now: "2026-01-01T00:00:00.000Z",
  });
  await db.query("UPDATE devices SET status = 'trusted' WHERE id = $1", [trustedApprover.id]);

  const pending = await devices.registerOrUpdate({
    userId: user.id,
    deviceFingerprint: "c".repeat(64),
    deviceName: "Pending device",
    devicePublicKey: Buffer.from("pending-device").toString("base64"),
    deviceShare: new Uint8Array([1, 2, 3]),
    platform: "desktop",
    osName: "macOS",
    osVersion: "14.5",
    appVersion: "1.0.0",
    clientType: "desktop",
    userAgent: "okkey-desktop/1.0.0",
    requestIp: "10.0.1.2",
    now: "2026-01-01T00:00:10.000Z",
  });

  const replacementShare = new Uint8Array([4, 4, 4]);
  const approved = await devices.resolveApproval({
    deviceId: pending.id,
    userId: user.id,
    action: "approve",
    now: "2026-01-01T00:00:20.000Z",
    expiresAt: "2026-01-01T00:00:00.000Z",
    approvedBy: user.id,
    approverDeviceId: trustedApprover.id,
    deviceShare: replacementShare,
  });

  assert.equal(approved.kind, "approved");
  assert.equal(approved.device?.status, "trusted");
  assert.equal(approved.device?.approvedBy, user.id);
  assert.equal(approved.device?.approvedAt, "2026-01-01T00:00:20.000Z");
  assert.deepEqual(Array.from(approved.device?.deviceShare ?? []), [4, 4, 4]);
  const approverShare = await db.query<{ device_share: Buffer }>(
    "SELECT device_share FROM devices WHERE id = $1",
    [trustedApprover.id],
  );
  assert.deepEqual(Array.from(approverShare[0]?.device_share ?? []), [7, 8, 9]);

  const pendingWithoutShare = await devices.registerOrUpdate({
    userId: user.id,
    deviceFingerprint: "a".repeat(64),
    deviceName: "Pending without share",
    devicePublicKey: Buffer.from("pending-no-share").toString("base64"),
    deviceShare: new Uint8Array([1, 2, 3]),
    platform: "desktop",
    osName: "macOS",
    osVersion: "14.5",
    appVersion: "1.0.0",
    clientType: "desktop",
    userAgent: "okkey-desktop/1.0.0",
    requestIp: "10.0.1.5",
    now: "2026-01-01T00:00:21.000Z",
  });
  const missingShare = await devices.resolveApproval({
    deviceId: pendingWithoutShare.id,
    userId: user.id,
    action: "approve",
    now: "2026-01-01T00:00:22.000Z",
    expiresAt: "2026-01-01T00:00:00.000Z",
    approvedBy: user.id,
    approverDeviceId: trustedApprover.id,
  });
  assert.equal(missingShare.kind, "share_required");
  const unchangedShare = await db.query<{ status: string; device_share: Buffer }>(
    "SELECT status, device_share FROM devices WHERE id = $1",
    [pendingWithoutShare.id],
  );
  assert.equal(unchangedShare[0]?.status, "pending");
  assert.deepEqual(Array.from(unchangedShare[0]?.device_share ?? []), [1, 2, 3]);

  const approveAgain = await devices.resolveApproval({
    deviceId: pending.id,
    userId: user.id,
    action: "approve",
    now: "2026-01-01T00:00:25.000Z",
    expiresAt: "2026-01-01T00:00:00.000Z",
    approvedBy: user.id,
    approverDeviceId: trustedApprover.id,
  });
  assert.equal(approveAgain.kind, "already_trusted");

  const rejectConflict = await devices.resolveApproval({
    deviceId: pending.id,
    userId: user.id,
    action: "reject",
    now: "2026-01-01T00:00:26.000Z",
    expiresAt: "2026-01-01T00:00:00.000Z",
    approvedBy: user.id,
    approverDeviceId: trustedApprover.id,
  });
  assert.equal(rejectConflict.kind, "already_trusted");

  const pendingExpired = await devices.registerOrUpdate({
    userId: user.id,
    deviceFingerprint: "d".repeat(64),
    deviceName: "Expired pending",
    devicePublicKey: Buffer.from("pending-expired").toString("base64"),
    deviceShare: new Uint8Array([1, 2, 3]),
    platform: "desktop",
    osName: "macOS",
    osVersion: "14.5",
    appVersion: "1.0.0",
    clientType: "desktop",
    userAgent: "okkey-desktop/1.0.0",
    requestIp: "10.0.1.3",
    now: "2026-01-01T00:01:00.000Z",
  });
  await db.query("UPDATE devices SET created_at = $2::timestamptz WHERE id = $1", [
    pendingExpired.id,
    "2026-01-01T00:01:00.000Z",
  ]);

  const expired = await devices.resolveApproval({
    deviceId: pendingExpired.id,
    userId: user.id,
    action: "approve",
    now: "2026-01-01T00:10:00.000Z",
    expiresAt: "2026-01-01T00:05:00.000Z",
    approvedBy: user.id,
    approverDeviceId: trustedApprover.id,
  });
  assert.equal(expired.kind, "expired");
  assert.equal(expired.device?.status, "revoked");
  assert.equal(expired.device?.rejectedAt, "2026-01-01T00:10:00.000Z");
  assert.equal(expired.device?.deviceShare, null);
  const expiredShare = await db.query<{ device_share: Buffer | null }>(
    "SELECT device_share FROM devices WHERE id = $1",
    [pendingExpired.id],
  );
  assert.equal(expiredShare[0]?.device_share, null);

  const pendingReject = await devices.registerOrUpdate({
    userId: user.id,
    deviceFingerprint: "e".repeat(64),
    deviceName: "Rejected device",
    devicePublicKey: Buffer.from("pending-reject").toString("base64"),
    deviceShare: new Uint8Array([4, 5, 6]),
    platform: "desktop",
    osName: "macOS",
    osVersion: "14.5",
    appVersion: "1.0.0",
    clientType: "desktop",
    userAgent: "okkey-desktop/1.0.0",
    requestIp: "10.0.1.4",
    now: "2026-01-01T00:03:00.000Z",
  });
  const rejected = await devices.resolveApproval({
    deviceId: pendingReject.id,
    userId: user.id,
    action: "reject",
    now: "2026-01-01T00:03:10.000Z",
    expiresAt: "2026-01-01T00:00:00.000Z",
    approvedBy: user.id,
    approverDeviceId: trustedApprover.id,
    rejectReason: "no",
  });
  assert.equal(rejected.kind, "rejected");
  // Placeholder share stays so passkey approval can read wrap public keys after retry.
  assert.ok(rejected.device?.deviceShare);
  const rejectedShare = await db.query<{ device_share: Buffer | null }>(
    "SELECT device_share FROM devices WHERE id = $1",
    [pendingReject.id],
  );
  assert.ok(rejectedShare[0]?.device_share);

  const revoked = await devices.revokeOwned({
    userId: user.id,
    deviceId: trustedApprover.id,
    now: "2026-01-01T00:04:00.000Z",
    reason: "revoked by user",
  });
  assert.equal(revoked?.status, "revoked");
  assert.equal(revoked?.deviceShare, null);
  const revokedShare = await db.query<{ device_share: Buffer | null }>(
    "SELECT device_share FROM devices WHERE id = $1",
    [trustedApprover.id],
  );
  assert.equal(revokedShare[0]?.device_share, null);
});
