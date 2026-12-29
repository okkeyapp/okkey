import { createHash } from "node:crypto";
import { generateEntityId, isEntityId } from "../entity-id.ts";
import type { QueryExecutor } from "../storage/postgres.ts";
import { CryptoDowngradeInvariantError } from "../storage/errors.ts";
import type { VaultsRepository, WorkspacesRepository } from "../storage/repositories.ts";
import type { ApiConfig } from "../config.ts";
import {
  workspacePlanFeatureWriteDecision,
  type PlanEntitlementRuntimeConfig,
} from "../plan-entitlements.ts";
import {
  CRYPTO_CAPABILITY_REQUIRED,
  CRYPTO_CAPABILITY_REQUIRED_STATUS_CODE,
  buildCapabilityPolicyDetails,
  evaluateCapabilityDecision,
} from "../crypto/capability-policy.ts";
import {
  CRYPTO_DOWNGRADE_NOT_ALLOWED,
  CRYPTO_DOWNGRADE_STATUS_CODE,
  assertPayloadSchemaMonotonic,
  assertVaultCryptoFloor,
  buildCryptoDowngradeDetails,
} from "../crypto/downgrade.ts";
import { getCryptoRolloutGateViolation } from "../crypto/rollout-gates.ts";
import type { Logger } from "../logger.ts";
import { logCryptoPolicyViolation } from "../crypto/policy-log.ts";
import {
  getCryptoWritePolicyViolation,
} from "../crypto/policy.ts";
import {
  assertHybridVaultKeyWrapPolicy as assertHybridVaultKeyWrapPolicyShared,
  VaultKeyWrapPolicyError,
} from "../crypto/vault-key-wrap-policy.ts";
import {
  incrementCryptoMetric,
  recordCapabilityDecision,
  recordCryptoOperationOutcome,
  startCryptoOperationTimer,
} from "../observability/crypto-rollout.ts";
import {
  decodeEncryptedBlobFromStorage,
  mergeEncryptedBlobMeta,
  parseEncryptedBlobInput,
  serializeEncryptedBlobToStorage,
  type EncryptedBlob,
} from "../crypto/encrypted-blob.ts";
import {
  SIGNATURE_INVALID,
  SIGNATURE_STATUS_CODE,
} from "../crypto/hybrid-signature.ts";
import {
  enforceOperationSignature,
  OperationSignatureError,
} from "../crypto/signature-requirement.ts";
import { buildAuditEvent, type AuditEventEmitter } from "../plugins/audit-events.ts";

export class VaultSharingServiceError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: string,
    statusCode: number,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export interface VaultShareListEntry {
  userId: string;
  email: string;
  publicKey: string;
  publicPqKey: string | null;
  publicX25519Key?: string | null;
  publicX25519KeySignature?: string | null;
  role: string | null;
  encryptedVaultKey: EncryptedBlob | null;
}

export interface ShareVaultInput {
  recipientUserId: string;
  encryptedVaultKey: unknown;
  encryptedPayload: unknown;
  signature?: unknown;
  baseVersion: number;
  idempotencyKey?: string;
  clientCreatedAt?: string;
  role?: string;
}

export interface RevokeVaultInput {
  recipientUserId: string;
  rotatedVaultKeys: Array<{ userId: string; encryptedVaultKey: unknown }>;
  encryptedPayload: unknown;
  signature?: unknown;
  baseVersion: number;
  idempotencyKey?: string;
  clientCreatedAt?: string;
}

export interface RotateVaultKeyInput {
  rotatedVaultKeys: Array<{ userId: string; encryptedVaultKey: unknown }>;
  encryptedPayload: unknown;
  signature?: unknown;
  baseVersion: number;
  idempotencyKey?: string;
  clientCreatedAt?: string;
  reason?: "security_incident" | "manual";
}

export interface UpdateVaultMemberRoleInput {
  memberId: string;
  newRole: string;
  rotatedVaultKeys: Array<{ userId: string; encryptedVaultKey: unknown }>;
  encryptedPayload: unknown;
  signature?: unknown;
  baseVersion: number;
  idempotencyKey?: string;
  clientCreatedAt?: string;
}

/** Non-secret crypto / rollout fields used by vault sharing (never credentials). */
export type VaultSharingRuntimeConfig = Pick<
  ApiConfig,
  | "allowedCryptoProfileVersions"
  | "deployEnv"
  | "cryptoRolloutMode"
  | "cryptoRolloutEnabled"
  | "cryptoRolloutState"
  | "cryptoRolloutStopWritePaths"
>;

/**
 * Copy only vault-sharing fields by name.
 * Never spread a full {@link ApiConfig} — that would retain secret keys at runtime.
 */
export function pickVaultSharingRuntimeConfig(
  config?: Partial<VaultSharingRuntimeConfig> | null,
): VaultSharingRuntimeConfig {
  return {
    allowedCryptoProfileVersions: config?.allowedCryptoProfileVersions
      ? [...config.allowedCryptoProfileVersions]
      : [2],
    deployEnv: config?.deployEnv ?? "dev",
    cryptoRolloutMode: config?.cryptoRolloutMode ?? "compat",
    cryptoRolloutEnabled: config?.cryptoRolloutEnabled ?? true,
    cryptoRolloutState: config?.cryptoRolloutState ?? "resume",
    cryptoRolloutStopWritePaths: config?.cryptoRolloutStopWritePaths
      ? [...config.cryptoRolloutStopWritePaths]
      : [],
  };
}

export interface VaultSharingServiceDeps {
  db: QueryExecutor & {
    transaction<T>(fn: (tx: QueryExecutor) => Promise<T>): Promise<T>;
  };
  vaults: Pick<VaultsRepository, "findById" | "canReadVault">;
  config?: Partial<VaultSharingRuntimeConfig>;
  /**
   * Shared-vault plan gate for share grants and role changes. Hold the live config
   * object: license flags are mutated after construction by the plugin hooks.
   * Revocation and key rotation are never gated.
   */
  planEntitlements?: {
    config: PlanEntitlementRuntimeConfig;
    workspaces: Pick<WorkspacesRepository, "findById">;
  };
  log?: Logger;
  /** Optional security audit hook (enterprise plugin). */
  auditEvents?: AuditEventEmitter;
}

interface VaultAclMeta {
  vaultId: string;
  workspaceId: string;
  workspaceOwnerId: string;
  vaultOwnerId: string | null;
  vaultCryptoVersion: number;
  vaultIsPersonal: boolean;
}

function normalizeWireUserId(raw: string): string {
  return String(raw).trim();
}

const SHARE_MANAGER_ROLES = new Set(["owner", "admin"]);
const ROTATION_REQUEST_FINGERPRINT_META_KEY = "rotation_request_fingerprint";

export class VaultSharingService {
  private readonly db: VaultSharingServiceDeps["db"];
  private readonly vaults: VaultSharingServiceDeps["vaults"];
  private readonly auditEvents?: AuditEventEmitter;
  private readonly config: VaultSharingRuntimeConfig;
  private readonly planEntitlements: VaultSharingServiceDeps["planEntitlements"];
  private readonly log: Logger | undefined;

  constructor(deps: VaultSharingServiceDeps) {
    this.db = deps.db;
    this.vaults = deps.vaults;
    this.config = pickVaultSharingRuntimeConfig(deps.config);
    this.planEntitlements = deps.planEntitlements;
    this.log = deps.log;
    this.auditEvents = deps.auditEvents;
  }

  async getUserVaultKey(
    vaultId: string,
    userId: string,
  ): Promise<{
    encryptedVaultKey: EncryptedBlob;
    publicKey?: string;
    publicPqKey?: string | null;
    publicX25519Key?: string | null;
    publicX25519KeySignature?: string | null;
  }> {
    if (!isEntityId(vaultId.trim())) {
      throw new VaultSharingServiceError("INVALID_VAULT_ID", 400, "vaultId must be a snowflake entity id");
    }
    await this.ensureVaultReadable(vaultId, userId);
    const rows = await this.db.query<{ encrypted_vault_key: Buffer }>(
      "SELECT encrypted_vault_key FROM vault_keys WHERE vault_id = $1 AND user_id = $2",
      [vaultId, userId],
    );
    if (!rows[0]) {
      throw new VaultSharingServiceError("VAULT_KEY_NOT_FOUND", 404, "vault key not found");
    }
    const identity = await this.db.query<{
      public_key: string;
      public_pq_key: string | null;
      public_x25519_key: string | null;
      public_x25519_key_sig: string | null;
    }>(
      `
        SELECT public_key, public_pq_key, public_x25519_key, public_x25519_key_sig
        FROM users
        WHERE id = $1::bigint
      `,
      [userId],
    );
    const row = identity[0];
    return {
      encryptedVaultKey: decodeEncryptedBlobFromStorage(Uint8Array.from(rows[0].encrypted_vault_key)),
      publicKey: row?.public_key,
      publicPqKey: row?.public_pq_key ?? null,
      publicX25519Key:
        row?.public_x25519_key && row.public_x25519_key_sig ? row.public_x25519_key : null,
      publicX25519KeySignature:
        row?.public_x25519_key && row.public_x25519_key_sig ? row.public_x25519_key_sig : null,
    };
  }

  /**
   * Replace the caller's own vault key wrap (lazy upgrade to a newer ecc_mode).
   * Does not change membership or rotate keys for other recipients.
   */
  async replaceOwnVaultKeyWrap(
    vaultId: string,
    userId: string,
    encryptedVaultKey: unknown,
  ): Promise<void> {
    if (!isEntityId(vaultId.trim())) {
      throw new VaultSharingServiceError("INVALID_VAULT_ID", 400, "vaultId must be a snowflake entity id");
    }
    await this.ensureVaultReadable(vaultId, userId);
    const existing = await this.db.query<{ id: string }>(
      "SELECT id FROM vault_keys WHERE vault_id = $1 AND user_id = $2",
      [vaultId, userId],
    );
    if (!existing[0]) {
      throw new VaultSharingServiceError("VAULT_KEY_NOT_FOUND", 404, "vault key not found");
    }
    const pqRows = await this.db.query<{ public_pq_key: string | null }>(
      "SELECT public_pq_key FROM users WHERE id = $1::bigint",
      [userId],
    );
    const raw = parseBlobOrThrow(encryptedVaultKey, "encryptedVaultKey");
    this.assertHybridVaultKeyWrapPolicy(raw, userId, pqRows[0]?.public_pq_key ?? null);
    const stamped = this.stampVaultKeyWrapRecipient(raw, userId);
    await this.db.query(
      `
        UPDATE vault_keys
        SET encrypted_vault_key = $3,
            created_at = now()
        WHERE vault_id = $1 AND user_id = $2
      `,
      [vaultId, userId, Buffer.from(serializeEncryptedBlobToStorage(stamped))],
    );
  }

  async listVaultShares(vaultId: string, actorId: string): Promise<VaultShareListEntry[]> {
    await this.ensureCanManageShares(vaultId, actorId);
    const rows = await this.db.query<{
      user_id: string;
      email: string;
      public_key: string;
      public_pq_key: string | null;
      public_x25519_key: string | null;
      public_x25519_key_sig: string | null;
      role: string | null;
      encrypted_vault_key: Buffer | null;
    }>(
      `
        SELECT
          u.id AS user_id,
          u.email,
          u.public_key,
          u.public_pq_key,
          u.public_x25519_key,
          u.public_x25519_key_sig,
          vm.role,
          vk.encrypted_vault_key
        FROM vault_members vm
        INNER JOIN users u
          ON u.id = vm.user_id
        LEFT JOIN vault_keys vk
          ON vk.vault_id = vm.vault_id
         AND vk.user_id = vm.user_id
        WHERE vm.vault_id = $1
        ORDER BY vm.created_at ASC
      `,
      [vaultId],
    );
    return rows.map((row) => ({
      userId: row.user_id,
      email: row.email,
      publicKey: row.public_key,
      publicPqKey: row.public_pq_key,
      publicX25519Key:
        row.public_x25519_key && row.public_x25519_key_sig ? row.public_x25519_key : null,
      publicX25519KeySignature:
        row.public_x25519_key && row.public_x25519_key_sig ? row.public_x25519_key_sig : null,
      role: row.role,
      encryptedVaultKey: row.encrypted_vault_key
        ? decodeEncryptedBlobFromStorage(Uint8Array.from(row.encrypted_vault_key))
        : null,
    }));
  }

  async shareVault(vaultId: string, actorId: string, input: ShareVaultInput): Promise<void> {
    const operation = "vault.share";
    const stopTimer = startCryptoOperationTimer(this.log, {
      operation,
      deployEnv: this.config.deployEnv,
      rolloutMode: this.config.cryptoRolloutMode,
    });
    const rolloutGateViolation = getCryptoRolloutGateViolation(this.config, operation);
    if (rolloutGateViolation) {
      recordCryptoOperationOutcome(this.log, {
        operation,
        deployEnv: this.config.deployEnv,
        rolloutMode: this.config.cryptoRolloutMode,
        outcome: "blocked",
        code: rolloutGateViolation.code,
      });
      stopTimer();
      throw new VaultSharingServiceError(
        rolloutGateViolation.code,
        rolloutGateViolation.statusCode,
        rolloutGateViolation.message,
        rolloutGateViolation.details,
      );
    }
    try {
    const acl = await this.ensureCanManageShares(vaultId, actorId);
    await this.assertSharedVaultWritable(acl);
    const recipientUserId = normalizeWireUserId(input.recipientUserId);
    if (!isEntityId(recipientUserId)) {
      throw new VaultSharingServiceError(
        "VAULT_SHARE_INVALID_RECIPIENT",
        400,
        "recipientUserId must be entity id",
      );
    }
    const wsOwner = normalizeWireUserId(acl.workspaceOwnerId);
    const vaultOwnerNorm = acl.vaultOwnerId != null ? normalizeWireUserId(acl.vaultOwnerId) : null;
    if (recipientUserId === wsOwner || recipientUserId === vaultOwnerNorm) {
      throw new VaultSharingServiceError(
        "VAULT_SHARE_INVALID_RECIPIENT",
        400,
        "recipient already has implicit access",
      );
    }
    const wrappedKeyBlob = parseBlobOrThrow(
      input.encryptedVaultKey,
      "encryptedVaultKey",
    );
    const payloadBlob = parseBlobOrThrow(
      input.encryptedPayload,
      "encryptedPayload",
    );
    const normalizedPayloadBlob = mergeEncryptedBlobMeta(payloadBlob, {
      entity: "vault_event_payload",
      event_type: "VAULT_SHARE",
    });
    await this.enforceCriticalSignature({
      phase: "presented",
      vaultId,
      actorId,
      operation: "vault.share",
      eventType: "VAULT_SHARE",
      signature: input.signature,
      blob: normalizedPayloadBlob,
    });
    await this.ensureRecipientInWorkspace(acl.workspaceId, recipientUserId);
    const recipientPqKey = await this.getUserPublicPqKey(recipientUserId);
    // Assert client-declared wrap meta before stamping recipient_user_id for storage.
    this.assertHybridVaultKeyWrapPolicy(
      wrappedKeyBlob,
      recipientUserId,
      recipientPqKey,
    );
    const normalizedWrappedKeyBlob = this.stampVaultKeyWrapRecipient(
      wrappedKeyBlob,
      recipientUserId,
    );
    this.assertRecipientCapabilityForWrite(recipientUserId, recipientPqKey, "vault.share");

    this.assertEncryptedBlobsMeetVaultFloor(vaultId, acl.vaultCryptoVersion, [
      normalizedWrappedKeyBlob,
      normalizedPayloadBlob,
    ]);

    await this.enforceCriticalSignature({
      phase: "finalize",
      vaultId,
      actorId,
      operation: "vault.share",
      eventType: "VAULT_SHARE",
      signature: input.signature,
      blob: normalizedPayloadBlob,
    });

    await this.db.transaction(async (tx) => {
      await tx.query(
        `
          INSERT INTO vault_members (id, vault_id, user_id, role)
          VALUES ($1, $2, $3, $4)
          ON CONFLICT (vault_id, user_id)
          DO UPDATE SET role = EXCLUDED.role
        `,
        [generateEntityId(), vaultId, recipientUserId, input.role ?? "member"],
      );
      await tx.query(
        `
          INSERT INTO vault_keys (id, vault_id, user_id, encrypted_vault_key)
          VALUES ($1, $2, $3, $4)
          ON CONFLICT (vault_id, user_id)
          DO UPDATE SET encrypted_vault_key = EXCLUDED.encrypted_vault_key,
                        created_at = now()
        `,
        [generateEntityId(), vaultId, recipientUserId, Buffer.from(serializeEncryptedBlobToStorage(normalizedWrappedKeyBlob))],
      );
      await this.appendVaultEventTx(tx, vaultId, actorId, "VAULT_SHARE", normalizedPayloadBlob, input);
    });
      this.auditEvents?.emit(
        buildAuditEvent({
          type: "vault.access.granted",
          actorId,
          target: { id: vaultId, type: "vault" },
          result: "success",
        }),
      );
      recordCryptoOperationOutcome(this.log, {
        operation,
        deployEnv: this.config.deployEnv,
        rolloutMode: this.config.cryptoRolloutMode,
        outcome: "success",
      });
    } catch (error) {
      recordCryptoOperationOutcome(this.log, {
        operation,
        deployEnv: this.config.deployEnv,
        rolloutMode: this.config.cryptoRolloutMode,
        outcome: "error",
        code: error instanceof VaultSharingServiceError ? error.code : "UNEXPECTED",
      });
      throw error;
    } finally {
      stopTimer();
    }
  }

  async revokeVaultAccess(vaultId: string, actorId: string, input: RevokeVaultInput): Promise<void> {
    const operation = "vault.revoke";
    const stopTimer = startCryptoOperationTimer(this.log, {
      operation,
      deployEnv: this.config.deployEnv,
      rolloutMode: this.config.cryptoRolloutMode,
    });
    const rolloutGateViolation = getCryptoRolloutGateViolation(this.config, operation);
    if (rolloutGateViolation) {
      recordCryptoOperationOutcome(this.log, {
        operation,
        deployEnv: this.config.deployEnv,
        rolloutMode: this.config.cryptoRolloutMode,
        outcome: "blocked",
        code: rolloutGateViolation.code,
      });
      stopTimer();
      throw new VaultSharingServiceError(
        rolloutGateViolation.code,
        rolloutGateViolation.statusCode,
        rolloutGateViolation.message,
        rolloutGateViolation.details,
      );
    }
    try {
    const acl = await this.ensureCanManageShares(vaultId, actorId);
    const recipientUserId = normalizeWireUserId(input.recipientUserId);
    const wsOwner = normalizeWireUserId(acl.workspaceOwnerId);
    const vaultOwnerNorm = acl.vaultOwnerId != null ? normalizeWireUserId(acl.vaultOwnerId) : null;
    if (recipientUserId === wsOwner || recipientUserId === vaultOwnerNorm) {
      throw new VaultSharingServiceError(
        "VAULT_SHARE_FORBIDDEN",
        403,
        "cannot revoke implicit owner access",
      );
    }
    let payloadBlob = mergeEncryptedBlobMeta(
      parseBlobOrThrow(input.encryptedPayload, "encryptedPayload"),
      {
        entity: "vault_event_payload",
        event_type: "VAULT_KEY_ROTATION",
      },
    );
    const { rotatedMap, normalizedRotatedVaultKeys } =
      await this.parseAssertAndStampRotatedVaultKeys(input.rotatedVaultKeys);
    await this.enforceCriticalSignature({
      phase: "presented",
      vaultId,
      actorId,
      operation: "vault.revoke",
      eventType: "VAULT_KEY_ROTATION",
      signature: input.signature,
      blob: payloadBlob,
    });

    this.assertEncryptedBlobsMeetVaultFloor(vaultId, acl.vaultCryptoVersion, [
      payloadBlob,
      ...rotatedMap.values(),
    ]);

    const requestFingerprint = buildRotationRequestFingerprint({
      operation: "revoke_access",
      recipientUserId,
      payloadBlob,
      rotatedMap,
    });
    payloadBlob = mergeEncryptedBlobMeta(payloadBlob, {
      [ROTATION_REQUEST_FINGERPRINT_META_KEY]: requestFingerprint,
    });

    await this.enforceCriticalSignature({
      phase: "finalize",
      vaultId,
      actorId,
      operation: "vault.revoke",
      eventType: "VAULT_KEY_ROTATION",
      signature: input.signature,
      blob: payloadBlob,
    });

    let revoked = false;
    await this.db.transaction(async (tx) => {
      const rotationGuard = await this.guardRotationAtomicityTx(
        tx,
        vaultId,
        input.baseVersion,
        input.idempotencyKey,
        requestFingerprint,
      );
      if (rotationGuard === "duplicate") {
        return;
      }

      const membership = await tx.query<{ id: string }>(
        "SELECT id FROM vault_members WHERE vault_id = $1 AND user_id = $2::bigint",
        [vaultId, recipientUserId],
      );
      if (!membership[0]) {
        throw new VaultSharingServiceError("MEMBERSHIP_CONFLICT", 409, "recipient is not a vault member");
      }

      await tx.query("DELETE FROM vault_members WHERE vault_id = $1 AND user_id = $2::bigint", [
        vaultId,
        recipientUserId,
      ]);
      await tx.query("DELETE FROM vault_keys WHERE vault_id = $1 AND user_id = $2::bigint", [
        vaultId,
        recipientUserId,
      ]);

      const activeRecipients = await this.listActiveRecipients(tx, vaultId);
      const activeSet = new Set(activeRecipients);
      const activeRecipientPqKeys = await this.getUserPublicPqKeys(activeRecipients);
      for (const userId of activeSet) {
        if (!rotatedMap.has(userId)) {
          throw new VaultSharingServiceError(
            "VAULT_KEY_WRAP_INVALID",
            400,
            "rotatedVaultKeys must include all active recipients",
          );
        }
      }
      for (const userId of rotatedMap.keys()) {
        if (!activeSet.has(userId)) {
          throw new VaultSharingServiceError(
            "VAULT_KEY_WRAP_INVALID",
            400,
            "rotatedVaultKeys contains unknown recipient",
          );
        }
      }

      for (const userId of activeSet) {
        this.assertRecipientCapabilityForWrite(
          userId,
          activeRecipientPqKeys.get(userId) ?? null,
          "vault.rotate",
        );
        // Hybrid wrap already asserted on the raw client blob before stamp.
        await tx.query(
          `
            INSERT INTO vault_keys (id, vault_id, user_id, encrypted_vault_key)
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (vault_id, user_id)
            DO UPDATE SET encrypted_vault_key = EXCLUDED.encrypted_vault_key,
                          created_at = now()
          `,
          [generateEntityId(), vaultId, userId, Buffer.from(serializeEncryptedBlobToStorage(rotatedMap.get(userId)!))],
        );
      }
      await this.appendVaultEventTx(
        tx,
        vaultId,
        actorId,
        "VAULT_KEY_ROTATION",
        payloadBlob,
        input,
      );
      revoked = true;
    });
      if (revoked) {
        this.auditEvents?.emit(
          buildAuditEvent({
            type: "vault.access.revoked",
            actorId,
            target: { id: vaultId, type: "vault" },
            result: "success",
          }),
        );
      }
      recordCryptoOperationOutcome(this.log, {
        operation,
        deployEnv: this.config.deployEnv,
        rolloutMode: this.config.cryptoRolloutMode,
        outcome: "success",
      });
    } catch (error) {
      incrementCryptoMetric(this.log, "crypto.rotation_failures_total", {
        operation,
        deploy_env: this.config.deployEnv,
        rollout_mode: this.config.cryptoRolloutMode,
        code: error instanceof VaultSharingServiceError ? error.code : "UNEXPECTED",
      });
      recordCryptoOperationOutcome(this.log, {
        operation,
        deployEnv: this.config.deployEnv,
        rolloutMode: this.config.cryptoRolloutMode,
        outcome: "error",
        code: error instanceof VaultSharingServiceError ? error.code : "UNEXPECTED",
      });
      throw error;
    } finally {
      stopTimer();
    }
  }

  async rotateVaultKey(vaultId: string, actorId: string, input: RotateVaultKeyInput): Promise<void> {
    const operation = "vault.rotate";
    const stopTimer = startCryptoOperationTimer(this.log, {
      operation,
      deployEnv: this.config.deployEnv,
      rolloutMode: this.config.cryptoRolloutMode,
    });
    const rolloutGateViolation = getCryptoRolloutGateViolation(this.config, operation);
    if (rolloutGateViolation) {
      recordCryptoOperationOutcome(this.log, {
        operation,
        deployEnv: this.config.deployEnv,
        rolloutMode: this.config.cryptoRolloutMode,
        outcome: "blocked",
        code: rolloutGateViolation.code,
      });
      stopTimer();
      throw new VaultSharingServiceError(
        rolloutGateViolation.code,
        rolloutGateViolation.statusCode,
        rolloutGateViolation.message,
        rolloutGateViolation.details,
      );
    }
    try {
    const acl = await this.ensureCanManageShares(vaultId, actorId);
    let payloadBlob = mergeEncryptedBlobMeta(
      parseBlobOrThrow(input.encryptedPayload, "encryptedPayload"),
      {
        entity: "vault_event_payload",
        event_type: "VAULT_KEY_ROTATION",
      },
    );
    const { rotatedMap, normalizedRotatedVaultKeys } =
      await this.parseAssertAndStampRotatedVaultKeys(input.rotatedVaultKeys);
    await this.enforceCriticalSignature({
      phase: "presented",
      vaultId,
      actorId,
      operation: "vault.rotate",
      eventType: "VAULT_KEY_ROTATION",
      signature: input.signature,
      blob: payloadBlob,
    });

    this.assertEncryptedBlobsMeetVaultFloor(vaultId, acl.vaultCryptoVersion, [
      payloadBlob,
      ...rotatedMap.values(),
    ]);

    const requestFingerprint = buildRotationRequestFingerprint({
      operation: "rotate_vault_key",
      reason: input.reason ?? null,
      payloadBlob,
      rotatedMap,
    });
    payloadBlob = mergeEncryptedBlobMeta(payloadBlob, {
      [ROTATION_REQUEST_FINGERPRINT_META_KEY]: requestFingerprint,
    });

    await this.enforceCriticalSignature({
      phase: "finalize",
      vaultId,
      actorId,
      operation: "vault.rotate",
      eventType: "VAULT_KEY_ROTATION",
      signature: input.signature,
      blob: payloadBlob,
    });

    await this.db.transaction(async (tx) => {
      const rotationGuard = await this.guardRotationAtomicityTx(
        tx,
        vaultId,
        input.baseVersion,
        input.idempotencyKey,
        requestFingerprint,
      );
      if (rotationGuard === "duplicate") {
        return;
      }

      const activeRecipients = await this.listActiveRecipients(tx, vaultId);
      const activeSet = new Set(activeRecipients);
      const activeRecipientPqKeys = await this.getUserPublicPqKeys(activeRecipients);

      for (const userId of activeSet) {
        if (!rotatedMap.has(userId)) {
          throw new VaultSharingServiceError(
            "VAULT_KEY_WRAP_INVALID",
            400,
            "rotatedVaultKeys must include all active recipients",
          );
        }
      }
      for (const userId of rotatedMap.keys()) {
        if (!activeSet.has(userId)) {
          throw new VaultSharingServiceError(
            "VAULT_KEY_WRAP_INVALID",
            400,
            "rotatedVaultKeys contains unknown recipient",
          );
        }
      }

      for (const userId of activeSet) {
        this.assertRecipientCapabilityForWrite(
          userId,
          activeRecipientPqKeys.get(userId) ?? null,
          "vault.rotate",
        );
        // Hybrid wrap already asserted on the raw client blob before stamp.
        await tx.query(
          `
            INSERT INTO vault_keys (id, vault_id, user_id, encrypted_vault_key)
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (vault_id, user_id)
            DO UPDATE SET encrypted_vault_key = EXCLUDED.encrypted_vault_key,
                          created_at = now()
          `,
          [generateEntityId(), vaultId, userId, Buffer.from(serializeEncryptedBlobToStorage(rotatedMap.get(userId)!))],
        );
      }
      await this.appendVaultEventTx(tx, vaultId, actorId, "VAULT_KEY_ROTATION", payloadBlob, input);
    });
      recordCryptoOperationOutcome(this.log, {
        operation,
        deployEnv: this.config.deployEnv,
        rolloutMode: this.config.cryptoRolloutMode,
        outcome: "success",
      });
    } catch (error) {
      incrementCryptoMetric(this.log, "crypto.rotation_failures_total", {
        operation,
        deploy_env: this.config.deployEnv,
        rollout_mode: this.config.cryptoRolloutMode,
        code: error instanceof VaultSharingServiceError ? error.code : "UNEXPECTED",
      });
      recordCryptoOperationOutcome(this.log, {
        operation,
        deployEnv: this.config.deployEnv,
        rolloutMode: this.config.cryptoRolloutMode,
        outcome: "error",
        code: error instanceof VaultSharingServiceError ? error.code : "UNEXPECTED",
      });
      throw error;
    } finally {
      stopTimer();
    }
  }

  async updateVaultMemberRole(
    vaultId: string,
    actorId: string,
    input: UpdateVaultMemberRoleInput,
  ): Promise<void> {
    const operation = "vault.member_role_update";
    const stopTimer = startCryptoOperationTimer(this.log, {
      operation,
      deployEnv: this.config.deployEnv,
      rolloutMode: this.config.cryptoRolloutMode,
    });
    const rolloutGateViolation = getCryptoRolloutGateViolation(this.config, operation);
    if (rolloutGateViolation) {
      recordCryptoOperationOutcome(this.log, {
        operation,
        deployEnv: this.config.deployEnv,
        rolloutMode: this.config.cryptoRolloutMode,
        outcome: "blocked",
        code: rolloutGateViolation.code,
      });
      stopTimer();
      throw new VaultSharingServiceError(
        rolloutGateViolation.code,
        rolloutGateViolation.statusCode,
        rolloutGateViolation.message,
        rolloutGateViolation.details,
      );
    }
    try {
    const acl = await this.ensureCanManageShares(vaultId, actorId);
    await this.assertSharedVaultWritable(acl);
    const memberId = normalizeWireUserId(input.memberId);
    if (!isEntityId(memberId)) {
      throw new VaultSharingServiceError(
        "VAULT_SHARE_INVALID_RECIPIENT",
        400,
        "memberId must be entity id",
      );
    }
    const wsOwnerUm = normalizeWireUserId(acl.workspaceOwnerId);
    const vaultOwnerUm = acl.vaultOwnerId != null ? normalizeWireUserId(acl.vaultOwnerId) : null;
    if (memberId === wsOwnerUm || memberId === vaultOwnerUm) {
      throw new VaultSharingServiceError(
        "VAULT_SHARE_FORBIDDEN",
        403,
        "cannot change role of implicit owner",
      );
    }
    if (!input.newRole || typeof input.newRole !== "string" || input.newRole.trim() === "") {
      throw new VaultSharingServiceError("VAULT_SHARE_BAD_REQUEST", 400, "newRole is required");
    }

    let payloadBlob = mergeEncryptedBlobMeta(
      parseBlobOrThrow(input.encryptedPayload, "encryptedPayload"),
      {
        entity: "vault_event_payload",
        event_type: "VAULT_KEY_ROTATION",
      },
    );
    const { rotatedMap, normalizedRotatedVaultKeys } =
      await this.parseAssertAndStampRotatedVaultKeys(input.rotatedVaultKeys);
    await this.enforceCriticalSignature({
      phase: "presented",
      vaultId,
      actorId,
      operation: "vault.member_role_update",
      eventType: "VAULT_KEY_ROTATION",
      signature: input.signature,
      blob: payloadBlob,
    });

    this.assertEncryptedBlobsMeetVaultFloor(vaultId, acl.vaultCryptoVersion, [
      payloadBlob,
      ...rotatedMap.values(),
    ]);

    const requestFingerprint = buildRotationRequestFingerprint({
      operation: "update_member_role",
      memberId,
      newRole: input.newRole,
      payloadBlob,
      rotatedMap,
    });
    payloadBlob = mergeEncryptedBlobMeta(payloadBlob, {
      [ROTATION_REQUEST_FINGERPRINT_META_KEY]: requestFingerprint,
    });

    await this.enforceCriticalSignature({
      phase: "finalize",
      vaultId,
      actorId,
      operation: "vault.member_role_update",
      eventType: "VAULT_KEY_ROTATION",
      signature: input.signature,
      blob: payloadBlob,
    });

    await this.db.transaction(async (tx) => {
      const rotationGuard = await this.guardRotationAtomicityTx(
        tx,
        vaultId,
        input.baseVersion,
        input.idempotencyKey,
        requestFingerprint,
      );
      if (rotationGuard === "duplicate") {
        return;
      }

      const membership = await tx.query<{ id: string }>(
        "SELECT id FROM vault_members WHERE vault_id = $1 AND user_id = $2::bigint",
        [vaultId, memberId],
      );
      if (!membership[0]) {
        throw new VaultSharingServiceError("MEMBERSHIP_CONFLICT", 409, "member not found in vault");
      }

      await tx.query(
        `
          UPDATE vault_members
          SET role = $3
          WHERE vault_id = $1 AND user_id = $2::bigint
        `,
        [vaultId, memberId, input.newRole],
      );

      const activeRecipients = await this.listActiveRecipients(tx, vaultId);
      const activeSet = new Set(activeRecipients);
      const activeRecipientPqKeys = await this.getUserPublicPqKeys(activeRecipients);

      for (const userId of activeSet) {
        if (!rotatedMap.has(userId)) {
          throw new VaultSharingServiceError(
            "VAULT_KEY_WRAP_INVALID",
            400,
            "rotatedVaultKeys must include all active recipients",
          );
        }
      }
      for (const userId of rotatedMap.keys()) {
        if (!activeSet.has(userId)) {
          throw new VaultSharingServiceError(
            "VAULT_KEY_WRAP_INVALID",
            400,
            "rotatedVaultKeys contains unknown recipient",
          );
        }
      }

      for (const userId of activeSet) {
        this.assertRecipientCapabilityForWrite(
          userId,
          activeRecipientPqKeys.get(userId) ?? null,
          "vault.rotate",
        );
        // Hybrid wrap already asserted on the raw client blob before stamp.
        await tx.query(
          `
            INSERT INTO vault_keys (id, vault_id, user_id, encrypted_vault_key)
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (vault_id, user_id)
            DO UPDATE SET encrypted_vault_key = EXCLUDED.encrypted_vault_key,
                          created_at = now()
          `,
          [generateEntityId(), vaultId, userId, Buffer.from(serializeEncryptedBlobToStorage(rotatedMap.get(userId)!))],
        );
      }
      await this.appendVaultEventTx(tx, vaultId, actorId, "VAULT_KEY_ROTATION", payloadBlob, input);
    });
      recordCryptoOperationOutcome(this.log, {
        operation,
        deployEnv: this.config.deployEnv,
        rolloutMode: this.config.cryptoRolloutMode,
        outcome: "success",
      });
    } catch (error) {
      incrementCryptoMetric(this.log, "crypto.rotation_failures_total", {
        operation,
        deploy_env: this.config.deployEnv,
        rollout_mode: this.config.cryptoRolloutMode,
        code: error instanceof VaultSharingServiceError ? error.code : "UNEXPECTED",
      });
      recordCryptoOperationOutcome(this.log, {
        operation,
        deployEnv: this.config.deployEnv,
        rolloutMode: this.config.cryptoRolloutMode,
        outcome: "error",
        code: error instanceof VaultSharingServiceError ? error.code : "UNEXPECTED",
      });
      throw error;
    } finally {
      stopTimer();
    }
  }

  private async appendVaultEventTx(
    tx: QueryExecutor,
    vaultId: string,
    actorId: string,
    eventType: "VAULT_SHARE" | "VAULT_KEY_ROTATION",
    encryptedPayload: EncryptedBlob,
    input: {
      baseVersion: number;
      idempotencyKey?: string;
      clientCreatedAt?: string;
    },
  ): Promise<void> {
    const vaultLock = await tx.query<{
      id: string;
      crypto_version: number;
      event_version: number;
    }>("SELECT id, crypto_version, event_version FROM vaults WHERE id = $1 FOR UPDATE", [vaultId]);
    if (!vaultLock[0]) {
      throw new VaultSharingServiceError("VAULT_NOT_FOUND", 404, "vault not found");
    }
    const vaultCryptoVersion = vaultLock[0].crypto_version;

    if (input.idempotencyKey) {
      const existing = await tx.query<{ id: string }>(
        `
          SELECT id
          FROM events
          WHERE vault_id = $1
            AND idempotency_key = $2::bigint
          FOR UPDATE
        `,
        [vaultId, input.idempotencyKey],
      );
      if (existing[0]) {
        return;
      }
    }

    const currentVersion = Number(vaultLock[0].event_version ?? 0);
    if (input.baseVersion !== currentVersion) {
      throw new VaultSharingServiceError("VERSION_MISMATCH", 409, "baseVersion is stale", {
        expectedBaseVersion: input.baseVersion,
        latestVersion: currentVersion,
      });
    }
    const nextVersion = currentVersion + 1;

    const payloadSchemaVersion = encryptedPayload.crypto_version;
    const policyViolation = getCryptoWritePolicyViolation(this.config, payloadSchemaVersion);
    if (policyViolation) {
      logCryptoPolicyViolation(this.log, {
        reason: "policy",
        deployEnv: this.config.deployEnv ?? "dev",
        vaultId,
        actorId,
        requestedVersion: payloadSchemaVersion,
      });
      throw new VaultSharingServiceError(
        policyViolation.code,
        policyViolation.statusCode,
        policyViolation.message,
        policyViolation.details,
      );
    }

    try {
      assertVaultCryptoFloor(vaultId, vaultCryptoVersion, payloadSchemaVersion);
    } catch (error) {
      if (error instanceof CryptoDowngradeInvariantError) {
        logCryptoPolicyViolation(this.log, {
          reason: "downgrade",
          deployEnv: this.config.deployEnv ?? "dev",
          vaultId,
          actorId,
          requestedVersion: error.requestedVersion,
          establishedMaxVersion: error.establishedMaxVersion,
        });
        throw new VaultSharingServiceError(
          CRYPTO_DOWNGRADE_NOT_ALLOWED,
          CRYPTO_DOWNGRADE_STATUS_CODE,
          `crypto profile downgrade blocked: vault requires at least v${error.establishedMaxVersion}`,
          buildCryptoDowngradeDetails(
            vaultId,
            error.establishedMaxVersion,
            error.requestedVersion,
          ),
        );
      }
      throw error;
    }

    const maxSchemaRows = await tx.query<{ m: number | null }>(
      "SELECT MAX(payload_schema_version) AS m FROM events WHERE vault_id = $1",
      [vaultId],
    );
    const establishedMax = maxSchemaRows[0]?.m ?? null;
    try {
      assertPayloadSchemaMonotonic(vaultId, establishedMax, payloadSchemaVersion);
    } catch (error) {
      if (error instanceof CryptoDowngradeInvariantError) {
        logCryptoPolicyViolation(this.log, {
          reason: "downgrade",
          deployEnv: this.config.deployEnv ?? "dev",
          vaultId,
          actorId,
          requestedVersion: error.requestedVersion,
          establishedMaxVersion: error.establishedMaxVersion,
        });
        throw new VaultSharingServiceError(
          CRYPTO_DOWNGRADE_NOT_ALLOWED,
          CRYPTO_DOWNGRADE_STATUS_CODE,
          `crypto profile downgrade blocked: vault stream requires at least v${error.establishedMaxVersion}`,
          buildCryptoDowngradeDetails(
            vaultId,
            error.establishedMaxVersion,
            error.requestedVersion,
          ),
        );
      }
      throw error;
    }

    await tx.query(
      `
        INSERT INTO events (
          id, vault_id, actor_id, event_type, encrypted_payload, version,
          payload_schema_version, idempotency_key, client_created_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      `,
      [
        generateEntityId(),
        vaultId,
        actorId,
        eventType,
        Buffer.from(serializeEncryptedBlobToStorage(encryptedPayload)),
        nextVersion,
        payloadSchemaVersion,
        input.idempotencyKey ?? null,
        input.clientCreatedAt ?? null,
      ],
    );

    await tx.query(
      `
        UPDATE vaults
        SET crypto_version = GREATEST(crypto_version, $2),
            event_version = $3,
            updated_at = now()
        WHERE id = $1
      `,
      [vaultId, payloadSchemaVersion, nextVersion],
    );
  }

  private async guardRotationAtomicityTx(
    tx: QueryExecutor,
    vaultId: string,
    baseVersion: number,
    idempotencyKey: string | undefined,
    requestFingerprint: string,
  ): Promise<"duplicate" | "proceed"> {
    const vaultRows = await tx.query<{ id: string }>(
      "SELECT id FROM vaults WHERE id = $1 FOR UPDATE",
      [vaultId],
    );
    if (!vaultRows[0]) {
      throw new VaultSharingServiceError("VAULT_NOT_FOUND", 404, "vault not found");
    }

    if (idempotencyKey) {
      const existingRows = await tx.query<{
        event_type: string;
        encrypted_payload: Buffer;
      }>(
        `
          SELECT event_type, encrypted_payload
          FROM events
          WHERE vault_id = $1
            AND idempotency_key = $2::bigint
          FOR UPDATE
        `,
        [vaultId, idempotencyKey],
      );
      const existing = existingRows[0];
      if (existing) {
        if (existing.event_type !== "VAULT_KEY_ROTATION") {
          throw new VaultSharingServiceError(
            "IDEMPOTENCY_KEY_CONFLICT",
            409,
            "idempotencyKey already used by a different event type",
          );
        }
        const existingBlob = decodeEncryptedBlobFromStorage(Uint8Array.from(existing.encrypted_payload));
        const existingFingerprint =
          typeof existingBlob.meta?.[ROTATION_REQUEST_FINGERPRINT_META_KEY] === "string"
            ? (existingBlob.meta?.[ROTATION_REQUEST_FINGERPRINT_META_KEY] as string)
            : null;
        if (!existingFingerprint || existingFingerprint !== requestFingerprint) {
          throw new VaultSharingServiceError(
            "IDEMPOTENCY_KEY_CONFLICT",
            409,
            "idempotencyKey reuse detected for a different rotation payload",
          );
        }
        return "duplicate";
      }
    }

    const tipRows = await tx.query<{ event_version: number }>(
      "SELECT event_version FROM vaults WHERE id = $1",
      [vaultId],
    );
    const currentVersion = Number(tipRows[0]?.event_version ?? 0);
    if (baseVersion !== currentVersion) {
      throw new VaultSharingServiceError("VERSION_MISMATCH", 409, "baseVersion is stale", {
        expectedBaseVersion: baseVersion,
        latestVersion: currentVersion,
      });
    }

    return "proceed";
  }

  private async ensureRecipientInWorkspace(workspaceId: string, userId: string): Promise<void> {
    const rows = await this.db.query<{ can_access: boolean }>(
      `
        SELECT EXISTS (
          SELECT 1
          FROM workspaces w
          LEFT JOIN workspace_members wm
            ON wm.workspace_id = w.id
           AND wm.user_id = $2
          WHERE w.id = $1
            AND (w.owner_id = $2 OR wm.user_id IS NOT NULL)
        ) AS can_access
      `,
      [workspaceId, userId],
    );
    if (!rows[0]?.can_access) {
      throw new VaultSharingServiceError(
        "VAULT_SHARE_INVALID_RECIPIENT",
        400,
        "recipient has no workspace access",
      );
    }
  }

  private async ensureCanManageShares(vaultId: string, userId: string): Promise<VaultAclMeta> {
    const vault = await this.vaults.findById(vaultId);
    if (!vault) {
      throw new VaultSharingServiceError("VAULT_NOT_FOUND", 404, "vault not found");
    }
    const canRead = await this.vaults.canReadVault(vaultId, userId);
    if (!canRead) {
      throw new VaultSharingServiceError("ACCESS_DENIED", 403, "access denied");
    }

    const rows = await this.db.query<{
      vault_id: string;
      workspace_id: string;
      workspace_owner_id: string;
      vault_owner_id: string | null;
      role: string | null;
    }>(
      `
        SELECT
          v.id AS vault_id,
          v.workspace_id,
          w.owner_id AS workspace_owner_id,
          v.owner_id AS vault_owner_id,
          vm.role
        FROM vaults v
        INNER JOIN workspaces w
          ON w.id = v.workspace_id
        LEFT JOIN vault_members vm
          ON vm.vault_id = v.id
         AND vm.user_id = $2
        WHERE v.id = $1
      `,
      [vaultId, userId],
    );
    const meta = rows[0];
    if (!meta) {
      throw new VaultSharingServiceError("VAULT_NOT_FOUND", 404, "vault not found");
    }
    const canManage =
      userId === meta.workspace_owner_id ||
      userId === meta.vault_owner_id ||
      (meta.role ? SHARE_MANAGER_ROLES.has(meta.role) : false);
    if (!canManage) {
      throw new VaultSharingServiceError(
        "VAULT_SHARE_FORBIDDEN",
        403,
        "sharing requires owner or admin role",
      );
    }

    return {
      vaultId: meta.vault_id,
      workspaceId: meta.workspace_id,
      workspaceOwnerId: meta.workspace_owner_id,
      vaultOwnerId: meta.vault_owner_id,
      vaultCryptoVersion: vault.cryptoVersion,
      vaultIsPersonal: vault.isPersonal === true,
    };
  }

  /** Granting access or changing permissions on a shared vault needs write access to `sharedVaults`. */
  private async assertSharedVaultWritable(acl: VaultAclMeta): Promise<void> {
    if (!this.planEntitlements || acl.vaultIsPersonal) {
      return;
    }
    const workspace = await this.planEntitlements.workspaces.findById(acl.workspaceId);
    if (!workspace) {
      throw new VaultSharingServiceError("WORKSPACE_NOT_FOUND", 404, "workspace not found");
    }
    const write = workspacePlanFeatureWriteDecision(
      this.planEntitlements.config,
      workspace,
      "sharedVaults",
    );
    if (write.allowed) {
      return;
    }
    if (write.code === "PLAN_LICENSE_LAPSED") {
      throw new VaultSharingServiceError(write.code, write.status, write.message);
    }
    throw new VaultSharingServiceError(
      "PLAN_FEATURE_REQUIRED",
      403,
      "shared vaults are not available on the current plan",
    );
  }

  private assertEncryptedBlobsMeetVaultFloor(
    vaultId: string,
    vaultCryptoVersion: number,
    blobs: EncryptedBlob[],
  ): void {
    for (const blob of blobs) {
      if (blob.crypto_version < vaultCryptoVersion) {
        throw new VaultSharingServiceError(
          CRYPTO_DOWNGRADE_NOT_ALLOWED,
          CRYPTO_DOWNGRADE_STATUS_CODE,
          `vault ciphertext crypto_version must be at least v${vaultCryptoVersion}`,
          buildCryptoDowngradeDetails(vaultId, vaultCryptoVersion, blob.crypto_version),
        );
      }
    }
  }

  private async ensureVaultReadable(vaultId: string, userId: string): Promise<void> {
    const vault = await this.vaults.findById(vaultId);
    if (!vault) {
      throw new VaultSharingServiceError("VAULT_NOT_FOUND", 404, "vault not found");
    }
    const canRead = await this.vaults.canReadVault(vaultId, userId);
    if (!canRead) {
      throw new VaultSharingServiceError("ACCESS_DENIED", 403, "access denied");
    }
  }

  private async getUserPublicPqKey(userId: string): Promise<string | null> {
    const canonical = normalizeWireUserId(userId);
    const rows = await this.db.query<{ public_pq_key: string | null }>(
      "SELECT public_pq_key FROM users WHERE id = $1::bigint",
      [canonical],
    );
    return rows[0]?.public_pq_key ?? null;
  }

  /**
   * `presented` verifies a signature that was sent, before later payload stamps.
   * `finalize` rejects a missing signature in strict mode after those checks,
   * immediately before the write. A presented signature is not verified again.
   * Verification goes through the ML-DSA new-write checker.
   */
  private async enforceCriticalSignature(input: {
    phase: "presented" | "finalize";
    vaultId: string;
    actorId: string;
    operation: "vault.share" | "vault.revoke" | "vault.rotate" | "vault.member_role_update";
    eventType: "VAULT_SHARE" | "VAULT_KEY_ROTATION";
    signature: unknown;
    blob: EncryptedBlob;
  }): Promise<void> {
    if (input.phase === "presented" && !input.signature) {
      return;
    }
    if (input.phase === "finalize" && input.signature) {
      return;
    }
    const signer = input.signature ? await this.getUserSigningKeys(input.actorId) : null;
    try {
      const envelope = enforceOperationSignature({
        rolloutMode: this.config.cryptoRolloutMode,
        operation: input.operation,
        signature: input.signature,
        payload: {
          vaultId: input.vaultId,
          eventType: input.eventType,
          encryptedBlob: input.blob,
        },
        signer,
      });
      if (envelope) {
        input.blob.meta = {
          ...input.blob.meta,
          signature: envelope,
        };
      }
    } catch (error) {
      if (error instanceof OperationSignatureError) {
        throw new VaultSharingServiceError(
          error.code,
          error.statusCode,
          error.message,
          error.details,
        );
      }
      throw error;
    }
  }

  private async getUserSigningKeys(userId: string): Promise<{
    publicKey: string;
    publicPqKey: string;
    publicMldsaKey: string | null;
  }> {
    const canonical = normalizeWireUserId(userId);
    const rows = await this.db.query<{
      public_key: string;
      public_pq_key: string | null;
      public_mldsa_key: string | null;
    }>(
      "SELECT public_key, public_pq_key, public_mldsa_key FROM users WHERE id = $1::bigint",
      [canonical],
    );
    if (!rows[0]?.public_key || !rows[0]?.public_pq_key) {
      throw new VaultSharingServiceError(
        SIGNATURE_INVALID,
        SIGNATURE_STATUS_CODE,
        "signer keys are unavailable",
      );
    }
    return {
      publicKey: rows[0].public_key,
      publicPqKey: rows[0].public_pq_key,
      publicMldsaKey: rows[0].public_mldsa_key,
    };
  }

  private async getUserPublicPqKeys(userIds: string[]): Promise<Map<string, string | null>> {
    const out = new Map<string, string | null>();
    if (userIds.length === 0) {
      return out;
    }
    const canonical = [...new Set(userIds.map((id) => normalizeWireUserId(id)))];
    const rows = await this.db.query<{ id: string; public_pq_key: string | null }>(
      "SELECT id, public_pq_key FROM users WHERE id = ANY($1::bigint[])",
      [canonical],
    );
    for (const row of rows) {
      out.set(normalizeWireUserId(String(row.id)), row.public_pq_key);
    }
    return out;
  }

  private assertHybridVaultKeyWrapPolicy(
    wrappedKeyBlob: EncryptedBlob,
    recipientUserId: string,
    recipientPublicPqKey: string | null,
  ): void {
    try {
      assertHybridVaultKeyWrapPolicyShared({
        wrappedKeyBlob,
        recipientUserId,
        recipientPublicPqKey,
      });
    } catch (error) {
      if (error instanceof VaultKeyWrapPolicyError) {
        throw new VaultSharingServiceError(
          error.code,
          error.statusCode,
          error.message,
          error.details,
        );
      }
      throw error;
    }
  }

  /** Stamp server-bound wrap meta only after hybrid policy accepted the raw client blob. */
  private stampVaultKeyWrapRecipient(
    raw: EncryptedBlob,
    recipientUserId: string,
  ): EncryptedBlob {
    const stamped = mergeEncryptedBlobMeta(raw, {
      entity: "vault_key_wrap",
      recipient_user_id: recipientUserId,
    });
    stamped.meta = {
      ...stamped.meta,
      recipient_user_id: recipientUserId,
    };
    return stamped;
  }

  /**
   * Parse rotated wraps, assert hybrid policy on each **raw** client blob, then stamp
   * `recipient_user_id` for storage. Assert-before-stamp matches enterprise shared-vaults.
   */
  private async parseAssertAndStampRotatedVaultKeys(
    entries: Array<{ userId: string; encryptedVaultKey: unknown }>,
  ): Promise<{
    rotatedMap: Map<string, EncryptedBlob>;
    normalizedRotatedVaultKeys: Array<{ userId: string; encryptedVaultKey: EncryptedBlob }>;
  }> {
    const rawByUid = new Map<string, EncryptedBlob>();
    for (const keyEntry of entries) {
      const uid = normalizeWireUserId(keyEntry.userId);
      if (!isEntityId(uid)) {
        throw new VaultSharingServiceError(
          "VAULT_SHARE_INVALID_RECIPIENT",
          400,
          "rotatedVaultKeys.userId must be entity id",
        );
      }
      rawByUid.set(
        uid,
        parseBlobOrThrow(keyEntry.encryptedVaultKey, "rotatedVaultKeys[].encryptedVaultKey"),
      );
    }
    const pqKeys = await this.getUserPublicPqKeys([...rawByUid.keys()]);
    const rotatedMap = new Map<string, EncryptedBlob>();
    const normalizedRotatedVaultKeys: Array<{ userId: string; encryptedVaultKey: EncryptedBlob }> =
      [];
    for (const [uid, raw] of rawByUid) {
      this.assertHybridVaultKeyWrapPolicy(raw, uid, pqKeys.get(uid) ?? null);
      const stamped = this.stampVaultKeyWrapRecipient(raw, uid);
      rotatedMap.set(uid, stamped);
      normalizedRotatedVaultKeys.push({
        userId: uid,
        encryptedVaultKey: stamped,
      });
    }
    return { rotatedMap, normalizedRotatedVaultKeys };
  }

  private assertRecipientCapabilityForWrite(
    recipientUserId: string,
    recipientPublicPqKey: string | null,
    operation: string,
  ): void {
    const capabilityDecision = evaluateCapabilityDecision({
      mode: this.config.cryptoRolloutMode,
      operation,
      requirements: [
        { subject: "user", capability: "pq_identity", present: Boolean(recipientPublicPqKey) },
      ],
    });
    recordCapabilityDecision(this.log, {
      operation,
      mode: capabilityDecision.mode,
      allowed: capabilityDecision.allowed,
      deployEnv: this.config.deployEnv,
      subject: "recipient",
    });
    if (capabilityDecision.allowed) {
      return;
    }
    logCryptoPolicyViolation(this.log, {
      reason: "capability",
      deployEnv: this.config.deployEnv ?? "dev",
      requestedVersion: 2,
      rolloutMode: capabilityDecision.mode,
      missingCapabilities: capabilityDecision.missing,
    });
    throw new VaultSharingServiceError(
      CRYPTO_CAPABILITY_REQUIRED,
      CRYPTO_CAPABILITY_REQUIRED_STATUS_CODE,
      "strict rollout mode requires PQ-capable recipient",
      buildCapabilityPolicyDetails({
        mode: capabilityDecision.mode,
        operation,
        missing: capabilityDecision.missing,
        subjectId: recipientUserId,
      }),
    );
  }

  private async listActiveRecipients(tx: QueryExecutor, vaultId: string): Promise<string[]> {
    const rows = await tx.query<{ user_id: string }>(
      `
        SELECT DISTINCT user_id
        FROM (
          SELECT w.owner_id AS user_id
          FROM vaults v
          INNER JOIN workspaces w
            ON w.id = v.workspace_id
          WHERE v.id = $1
          UNION ALL
          SELECT v.owner_id AS user_id
          FROM vaults v
          WHERE v.id = $1
            AND v.owner_id IS NOT NULL
          UNION ALL
          SELECT vm.user_id AS user_id
          FROM vault_members vm
          WHERE vm.vault_id = $1
        ) recipients
      `,
      [vaultId],
    );
    return rows
      .map((row) => normalizeWireUserId(String(row.user_id)))
      .filter((id) => isEntityId(id));
  }
}

function parseBlobOrThrow(value: unknown, fieldName: string): EncryptedBlob {
  try {
    return parseEncryptedBlobInput(value, {
      fieldName,
      maxPayloadBytes: 1024 * 1024,
      allowLegacyString: false,
    }).blob;
  } catch (error) {
    throw new VaultSharingServiceError("VAULT_KEY_WRAP_INVALID", 400, (error as Error).message);
  }
}

function buildRotationRequestFingerprint(input: {
  operation: "rotate_vault_key" | "revoke_access" | "update_member_role";
  payloadBlob: EncryptedBlob;
  rotatedMap: Map<string, EncryptedBlob>;
  recipientUserId?: string;
  memberId?: string;
  newRole?: string;
  reason?: "security_incident" | "manual" | null;
}): string {
  const rotatedEntries = [...input.rotatedMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([userId, blob]) => [userId, toCanonicalValue(blob)]);
  const fingerprintPayload = {
    operation: input.operation,
    recipientUserId: input.recipientUserId ?? null,
    memberId: input.memberId ?? null,
    newRole: input.newRole ?? null,
    reason: input.reason ?? null,
    payloadBlob: toCanonicalValue(input.payloadBlob),
    rotatedEntries,
  };
  const serialized = JSON.stringify(fingerprintPayload);
  return createHash("sha256").update(serialized).digest("hex");
}

function toCanonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => toCanonicalValue(entry));
  }
  if (value && typeof value === "object") {
    const objectValue = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(objectValue).sort()) {
      out[key] = toCanonicalValue(objectValue[key]);
    }
    return out;
  }
  return value;
}
