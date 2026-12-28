import {
  CRYPTO_CAPABILITY_REQUIRED,
  CRYPTO_CAPABILITY_REQUIRED_STATUS_CODE,
  buildCapabilityPolicyDetails,
  evaluateCapabilityDecision,
} from "../crypto/capability-policy.ts";
import {
  CRYPTO_DOWNGRADE_NOT_ALLOWED,
  CRYPTO_DOWNGRADE_STATUS_CODE,
  buildCryptoDowngradeDetails,
} from "../crypto/downgrade.ts";
import { getCryptoRolloutGateViolation } from "../crypto/rollout-gates.ts";
import { logCryptoPolicyViolation } from "../crypto/policy-log.ts";
import {
  getCryptoWritePolicyViolation,
} from "../crypto/policy.ts";
import type { Logger } from "../logger.ts";
import {
  recordCapabilityDecision,
  recordCryptoOperationOutcome,
  startCryptoOperationTimer,
} from "../observability/crypto-rollout.ts";
import { CryptoDowngradeInvariantError, VersionConflictError } from "../storage/errors.ts";
import type {
  EventRecord,
  EventsRepository,
  VaultRecord,
  VaultsRepository,
  WorkspacesRepository,
} from "../storage/repositories.ts";
import type { VaultItemSoftDeletesRepository } from "../storage/vault-item-soft-deletes.ts";
import type { UsersRepository } from "../storage/repositories.ts";
import type { ApiConfig } from "../config.ts";
import {
  VaultProfileWriteGuardError,
  type VaultProfileWriteGuardService,
} from "../vault-profile-write-guard/service.ts";
import { SYNC_EVENTS_BATCH_MAX } from "@okkey/types";
import {
  decodeEncryptedBlobFromStorage,
  mergeEncryptedBlobMeta,
  parseEncryptedBlobInput,
  serializeEncryptedBlobToStorage,
  type EncryptedBlob,
} from "../crypto/encrypted-blob.ts";
import {
  enforceOperationSignature,
  OperationSignatureError,
} from "../crypto/signature-requirement.ts";
import { isEntityId } from "../entity-id.ts";
import { type PlanEntitlementRuntimeConfig } from "../plan-entitlements.ts";
import {
  PlanQuotaExceededError,
  type WorkspaceStorageQuotaService,
} from "../storage-quota/service.ts";
import {
  evaluateSharedVaultItemWriteGate,
  type SharedVaultItemMutation,
} from "./shared-vault-item-write-gate.ts";

const SYNC_EVENT_TYPES = new Set([
  "ITEM_CREATE",
  "ITEM_UPDATE",
  "ITEM_DELETE",
  "ITEM_PURGE",
  "VAULT_CREATE",
  "VAULT_SHARE",
  "VAULT_KEY_ROTATION",
  "DEVICE_ADD",
  "DEVICE_REMOVE",
]);

const ITEM_EVENT_TYPES = new Set(["ITEM_CREATE", "ITEM_UPDATE", "ITEM_DELETE", "ITEM_PURGE"]);

const EVENT_TYPES_REQUIRING_IDEMPOTENCY = new Set(["ITEM_CREATE", "ITEM_PURGE"]);

/** Max decoded ciphertext size per event (DoS guard). */
export const SYNC_MAX_ENCRYPTED_PAYLOAD_BYTES = 512 * 1024;

/** Re-export for route handlers — same value as `@okkey/types`. */
export { SYNC_EVENTS_BATCH_MAX };

type PreparedAppendInsert = {
  kind: "insert";
  storage: {
    vaultId: string;
    actorId: string;
    eventType: string;
    encryptedPayload: Uint8Array;
    baseVersion: number;
    payloadSchemaVersion: number;
    idempotencyKey?: string;
    clientCreatedAt?: string;
    referencedItemId: string | null;
    itemSoftDeleted: boolean | null;
  };
  itemDeletedAtMs?: number;
};

type PreparedAppendIdempotent = {
  kind: "idempotent";
  event: EventRecord;
  itemDeletedAtMs?: number;
};

/** Second+ ITEM_PURGE for the same item inside one batch — reuse the first response. */
type PreparedAppendBatchDuplicatePurge = {
  kind: "batch_duplicate_purge";
  referencedItemId: string;
  itemDeletedAtMs?: number;
};

type PreparedAppend =
  | PreparedAppendInsert
  | PreparedAppendIdempotent
  | PreparedAppendBatchDuplicatePurge;

export class SyncServiceError extends Error {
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

export interface SyncServiceDeps {
  vaults: Pick<VaultsRepository, "findById" | "canReadVault">;
  events: Pick<
    EventsRepository,
    | "listAfterVersion"
    | "append"
    | "deleteByVaultAndReferencedItemId"
    | "deleteByVaultAndReferencedItemIdExcept"
    | "hasItemCreateEvent"
    | "findByIdempotencyKey"
    | "findItemPurgeEvent"
  > & {
    appendBatch?: EventsRepository["appendBatch"];
  };
  softDeletes?: Pick<VaultItemSoftDeletesRepository, "upsert" | "remove" | "exists">;
  /** Hard-purge attachments + prior event history after an ITEM_PURGE tombstone. */
  itemPurge?: Pick<
    import("../item-purge/service.ts").ItemPurgeService,
    "purgeItem"
  >;
  users?: Pick<UsersRepository, "findById">;
  /** Required in production to gate ITEM_CREATE on shared vaults after EE→FREE. */
  workspaces?: Pick<WorkspacesRepository, "findById">;
  /** When set, SaaS item writes are rejected once encrypted content exceeds the plan ceiling. */
  storageQuota?: WorkspaceStorageQuotaService;
  /** When set, shared-vault writes are checked against the caller's vault access profile. */
  vaultProfileWriteGuard?: Pick<VaultProfileWriteGuardService, "assertSyncAppendAllowed">;
  config?: Partial<
    Pick<
      ApiConfig,
      | "allowedCryptoProfileVersions"
      | "deployEnv"
      | "cryptoRolloutMode"
      | "cryptoRolloutEnabled"
      | "cryptoRolloutState"
      | "cryptoRolloutStopWritePaths"
      | "deploymentMode"
      | "deploymentModeRequested"
      | "hostedDeploymentConfirmed"
      | "enterpriseModulesEnabled"
      | "enterpriseLicenseVerified"
      | "enterpriseLicenseLapsed"
    >
  >;
  log?: Logger;
}

export interface SyncEventResponse {
  id: string;
  vaultId: string;
  actorId: string | null;
  eventType: string;
  encryptedBlob: EncryptedBlob;
  signature?: unknown;
  idempotencyKey: string | null;
  clientCreatedAt: string | null;
  referencedItemId?: string | null;
  itemSoftDeleted?: boolean | null;
  version: number;
  createdAt: string;
}

export interface SyncAppendEventInput {
  eventType: string;
  encryptedBlob: unknown;
  signature?: unknown;
  baseVersion: number;
  idempotencyKey?: string;
  clientCreatedAt?: string;
  referencedItemId?: string;
  itemSoftDeleted?: boolean;
  itemDeletedAtMs?: number;
}

export class SyncService {
  private readonly vaults: SyncServiceDeps["vaults"];
  private readonly events: SyncServiceDeps["events"];
  private readonly softDeletes: SyncServiceDeps["softDeletes"];
  private readonly itemPurge: SyncServiceDeps["itemPurge"];
  private readonly users: SyncServiceDeps["users"];
  private readonly workspaces: SyncServiceDeps["workspaces"];
  private readonly storageQuota: SyncServiceDeps["storageQuota"];
  private readonly vaultProfileWriteGuard: SyncServiceDeps["vaultProfileWriteGuard"];
  /**
   * Shared runtime config (or a test partial). Do not snapshot via object
   * spread at construction — license / deployment flags are mutated later.
   */
  private readonly configSource: SyncServiceDeps["config"];
  private readonly log: Logger | undefined;

  constructor(deps: SyncServiceDeps) {
    this.vaults = deps.vaults;
    this.events = deps.events;
    this.softDeletes = deps.softDeletes;
    this.itemPurge = deps.itemPurge;
    this.users = deps.users;
    this.workspaces = deps.workspaces;
    this.storageQuota = deps.storageQuota;
    this.vaultProfileWriteGuard = deps.vaultProfileWriteGuard;
    this.configSource = deps.config;
    this.log = deps.log;
  }

  /** Merge defaults with the live shared config on every read. */
  private get config(): Pick<
    ApiConfig,
    | "allowedCryptoProfileVersions"
    | "deployEnv"
    | "cryptoRolloutMode"
    | "cryptoRolloutEnabled"
    | "cryptoRolloutState"
    | "cryptoRolloutStopWritePaths"
    | "deploymentMode"
    | "deploymentModeRequested"
    | "hostedDeploymentConfirmed"
    | "enterpriseModulesEnabled"
    | "enterpriseLicenseVerified"
    | "enterpriseLicenseLapsed"
  > {
    return {
      allowedCryptoProfileVersions: [2],
      deployEnv: "dev",
      cryptoRolloutMode: "compat",
      cryptoRolloutEnabled: true,
      cryptoRolloutState: "resume",
      cryptoRolloutStopWritePaths: [],
      deploymentMode: "self_hosted",
      deploymentModeRequested: "self_hosted",
      hostedDeploymentConfirmed: false,
      enterpriseModulesEnabled: false,
      enterpriseLicenseVerified: false,
      enterpriseLicenseLapsed: false,
      ...this.configSource,
    };
  }

  async listEvents(
    vaultId: string,
    userId: string,
    afterVersion: number,
  ): Promise<SyncEventResponse[]> {
    if (!isEntityId(vaultId.trim())) {
      throw new SyncServiceError("INVALID_VAULT_ID", 400, "vaultId must be a snowflake entity id");
    }
    if (!Number.isInteger(afterVersion) || afterVersion < 0) {
      throw new SyncServiceError(
        "SYNC_BAD_REQUEST",
        400,
        "afterVersion must be a non-negative integer",
      );
    }

    await this.ensureVaultReadable(vaultId, userId);
    const events = await this.events.listAfterVersion(vaultId, afterVersion);
    return events.map(mapEventToResponse);
  }

  async appendEvent(
    vaultId: string,
    userId: string,
    input: SyncAppendEventInput,
  ): Promise<SyncEventResponse> {
    if (!isEntityId(vaultId.trim())) {
      throw new SyncServiceError("INVALID_VAULT_ID", 400, "vaultId must be a snowflake entity id");
    }
    const operation = "sync.append";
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
      throw new SyncServiceError(
        rolloutGateViolation.code,
        rolloutGateViolation.statusCode,
        rolloutGateViolation.message,
        rolloutGateViolation.details,
      );
    }
    const vault = await this.ensureVaultReadable(vaultId, userId);


    try {
      const prepared = await this.prepareAppend(vaultId, userId, vault, input);
      if (prepared.kind === "idempotent") {
        recordCryptoOperationOutcome(this.log, {
          operation,
          deployEnv: this.config.deployEnv,
          rolloutMode: this.config.cryptoRolloutMode,
          outcome: "success",
        });
        return mapEventToResponse(prepared.event);
      }
      const created = await this.events.append(prepared.storage);
      await this.applySoftDeleteIndex(vaultId, created, prepared.itemDeletedAtMs);
      await this.applyItemPurgeCleanup(vaultId, created);
      recordCryptoOperationOutcome(this.log, {
        operation,
        deployEnv: this.config.deployEnv,
        rolloutMode: this.config.cryptoRolloutMode,
        outcome: "success",
      });
      return mapEventToResponse(created);
    } catch (error) {
      if (error instanceof SyncServiceError) {
        throw error;
      }
      this.rethrowAppendStorageError(error, vaultId, userId, operation);
    } finally {
      stopTimer();
    }
  }

  async appendEvents(
    vaultId: string,
    userId: string,
    inputs: SyncAppendEventInput[],
  ): Promise<SyncEventResponse[]> {
    if (!isEntityId(vaultId.trim())) {
      throw new SyncServiceError("INVALID_VAULT_ID", 400, "vaultId must be a snowflake entity id");
    }
    if (!Array.isArray(inputs) || inputs.length === 0) {
      throw new SyncServiceError("SYNC_BAD_REQUEST", 400, "events must be a non-empty array");
    }
    if (inputs.length > SYNC_EVENTS_BATCH_MAX) {
      throw new SyncServiceError(
        "SYNC_BAD_REQUEST",
        400,
        `events batch exceeds max of ${SYNC_EVENTS_BATCH_MAX}`,
      );
    }
    for (const input of inputs) {
      if (!input || typeof input !== "object") {
        throw new SyncServiceError("SYNC_BAD_REQUEST", 400, "each event must be an object");
      }
    }
    if (!this.events.appendBatch) {
      throw new SyncServiceError("INTERNAL_SERVER_ERROR", 500, "batch append is unavailable");
    }

    const operation = "sync.append";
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
      throw new SyncServiceError(
        rolloutGateViolation.code,
        rolloutGateViolation.statusCode,
        rolloutGateViolation.message,
        rolloutGateViolation.details,
      );
    }
    const vault = await this.ensureVaultReadable(vaultId, userId);

    try {
      const batchCreatedItemIds = new Set<string>();
      const batchPurgedItemIds = new Set<string>();
      const preparedList: PreparedAppend[] = [];
      for (const input of inputs) {
        const prepared = await this.prepareAppend(vaultId, userId, vault, input, {
          batchCreatedItemIds,
          batchPurgedItemIds,
        });
        preparedList.push(prepared);
        if (
          prepared.kind === "insert" &&
          prepared.storage.eventType === "ITEM_CREATE" &&
          prepared.storage.referencedItemId
        ) {
          batchCreatedItemIds.add(prepared.storage.referencedItemId);
        }
        if (
          prepared.kind === "insert" &&
          prepared.storage.eventType === "ITEM_PURGE" &&
          prepared.storage.referencedItemId
        ) {
          batchPurgedItemIds.add(prepared.storage.referencedItemId);
        }
      }

      const storageInputs: PreparedAppendInsert["storage"][] = [];
      for (const prepared of preparedList) {
        if (prepared.kind === "insert") {
          storageInputs.push(prepared.storage);
        }
      }

      const insertedRows =
        storageInputs.length > 0 ? await this.events.appendBatch(storageInputs) : [];
      if (insertedRows.length !== storageInputs.length) {
        throw new SyncServiceError(
          "INTERNAL_SERVER_ERROR",
          500,
          "appendBatch returned unexpected row count",
        );
      }

      const out: SyncEventResponse[] = new Array(preparedList.length);
      const firstPurgeByItemId = new Map<string, SyncEventResponse>();
      let insertCursor = 0;
      for (let i = 0; i < preparedList.length; i += 1) {
        const prepared = preparedList[i]!;
        if (prepared.kind === "idempotent") {
          out[i] = mapEventToResponse(prepared.event);
          if (prepared.event.eventType === "ITEM_PURGE" && prepared.event.referencedItemId) {
            firstPurgeByItemId.set(prepared.event.referencedItemId, out[i]!);
          }
          continue;
        }
        if (prepared.kind === "batch_duplicate_purge") {
          const prior = firstPurgeByItemId.get(prepared.referencedItemId);
          if (!prior) {
            throw new SyncServiceError(
              "INTERNAL_SERVER_ERROR",
              500,
              "duplicate ITEM_PURGE in batch without a prior purge response",
            );
          }
          out[i] = prior;
          continue;
        }
        const row = insertedRows[insertCursor]!;
        insertCursor += 1;
        await this.applySoftDeleteIndex(vaultId, row, prepared.itemDeletedAtMs);
        await this.applyItemPurgeCleanup(vaultId, row);
        out[i] = mapEventToResponse(row);
        if (row.eventType === "ITEM_PURGE" && row.referencedItemId) {
          firstPurgeByItemId.set(row.referencedItemId, out[i]!);
        }
      }
      recordCryptoOperationOutcome(this.log, {
        operation,
        deployEnv: this.config.deployEnv,
        rolloutMode: this.config.cryptoRolloutMode,
        outcome: "success",
      });
      return out;
    } catch (error) {
      if (error instanceof SyncServiceError) {
        throw error;
      }
      this.rethrowAppendStorageError(error, vaultId, userId, operation);
    } finally {
      stopTimer();
    }
  }

  private rethrowAppendStorageError(
    error: unknown,
    vaultId: string,
    userId: string,
    operation: string,
  ): never {
    if (error instanceof VersionConflictError) {
      throw new SyncServiceError("VERSION_MISMATCH", 409, "baseVersion is stale", {
        code: "VERSION_MISMATCH",
        expectedBaseVersion: error.expectedVersion,
        latestVersion: error.actualVersion,
      });
    }
    if (error instanceof CryptoDowngradeInvariantError) {
      logCryptoPolicyViolation(this.log, {
        reason: "downgrade",
        deployEnv: this.config.deployEnv ?? "dev",
        vaultId,
        actorId: userId,
        requestedVersion: error.requestedVersion,
        establishedMaxVersion: error.establishedMaxVersion,
      });
      throw new SyncServiceError(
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
    if (error instanceof SyncServiceError) {
      recordCryptoOperationOutcome(this.log, {
        operation,
        deployEnv: this.config.deployEnv,
        rolloutMode: this.config.cryptoRolloutMode,
        outcome: "error",
        code: error.code,
      });
      throw error;
    }
    recordCryptoOperationOutcome(this.log, {
      operation,
      deployEnv: this.config.deployEnv,
      rolloutMode: this.config.cryptoRolloutMode,
      outcome: "error",
      code: "UNEXPECTED",
    });
    throw error;
  }

  private async applySoftDeleteIndex(
    vaultId: string,
    created: EventRecord,
    itemDeletedAtMs?: number,
  ): Promise<void> {
    if (!this.softDeletes || !created.referencedItemId) {
      return;
    }
    const referencedItemId = created.referencedItemId;
    if (created.eventType === "ITEM_PURGE") {
      // Soft-delete index + prior history are cleared in applyItemPurgeCleanup.
      return;
    }
    const persistedSoftDelete =
      created.eventType === "ITEM_DELETE" || created.itemSoftDeleted === true;
    if (persistedSoftDelete) {
      await this.softDeletes.upsert({
        vaultId,
        itemId: referencedItemId,
        deletedAtMs: Math.trunc(itemDeletedAtMs ?? Date.now()),
      });
      return;
    }
    if (created.eventType === "ITEM_UPDATE" && created.itemSoftDeleted === false) {
      await this.softDeletes.remove(vaultId, referencedItemId);
    }
  }

  /** After ITEM_PURGE tombstone is appended, drop prior history and attachments. */
  private async applyItemPurgeCleanup(vaultId: string, created: EventRecord): Promise<void> {
    if (created.eventType !== "ITEM_PURGE" || !created.referencedItemId) {
      return;
    }
    if (this.itemPurge) {
      await this.itemPurge.purgeItem(vaultId, created.referencedItemId, {
        keepEventId: created.id,
      });
      return;
    }
    // Fallback when ItemPurgeService is not wired (unit tests without attachments).
    await this.events.deleteByVaultAndReferencedItemIdExcept(
      vaultId,
      created.referencedItemId,
      created.id,
    );
    await this.softDeletes?.remove(vaultId, created.referencedItemId);
  }

  private async prepareAppend(
    vaultId: string,
    userId: string,
    vault: VaultRecord,
    input: SyncAppendEventInput,
    options?: {
      batchCreatedItemIds?: ReadonlySet<string>;
      batchPurgedItemIds?: ReadonlySet<string>;
    },
  ): Promise<PreparedAppend> {
    if (!SYNC_EVENT_TYPES.has(input.eventType)) {
      throw new SyncServiceError("SYNC_INVALID_EVENT_TYPE", 400, "invalid eventType");
    }
    if (
      input.eventType === "ITEM_CREATE" ||
      input.eventType === "ITEM_UPDATE" ||
      input.eventType === "ITEM_DELETE" ||
      input.eventType === "ITEM_PURGE"
    ) {
      await this.assertSharedVaultItemMutationAllowed(vault, input.eventType, {
        itemSoftDeleted: input.itemSoftDeleted,
        referencedItemId: input.referencedItemId,
      });
    }
    if (!Number.isInteger(input.baseVersion) || input.baseVersion < 0) {
      throw new SyncServiceError(
        "SYNC_BAD_REQUEST",
        400,
        "baseVersion must be a non-negative integer",
      );
    }

    let parsedBlob: ReturnType<typeof parseEncryptedBlobInput>;
    try {
      parsedBlob = parseEncryptedBlobInput(input.encryptedBlob, {
        fieldName: "encryptedBlob",
        maxPayloadBytes: SYNC_MAX_ENCRYPTED_PAYLOAD_BYTES,
        allowLegacyString: false,
      });
    } catch (error) {
      const message = (error as Error).message;
      if (message.includes("exceeds")) {
        throw new SyncServiceError("PAYLOAD_TOO_LARGE", 413, message);
      }
      throw new SyncServiceError("SYNC_BAD_REQUEST", 400, message);
    }
    const normalizedBlob = mergeEncryptedBlobMeta(parsedBlob.blob, {
      entity: "sync_event",
      event_type: input.eventType,
    });
    const actor = input.signature && this.users ? await this.users.findById(userId) : null;
    try {
      const envelope = enforceOperationSignature({
        rolloutMode: this.config.cryptoRolloutMode,
        operation: "sync.append",
        eventType: input.eventType,
        signature: input.signature,
        payload: {
          vaultId,
          eventType: input.eventType,
          encryptedBlob: normalizedBlob,
        },
        signer:
          actor?.publicKey && actor.publicPqKey
            ? {
                publicKey: actor.publicKey,
                publicPqKey: actor.publicPqKey,
                publicMldsaKey: actor.publicMldsaKey ?? null,
              }
            : null,
      });
      if (envelope) {
        normalizedBlob.meta = {
          ...normalizedBlob.meta,
          signature: envelope,
        };
      }
    } catch (error) {
      if (error instanceof OperationSignatureError) {
        throw new SyncServiceError(error.code, error.statusCode, error.message, error.details);
      }
      throw error;
    }
    const policyViolation = getCryptoWritePolicyViolation(
      this.config,
      normalizedBlob.crypto_version,
    );
    if (policyViolation) {
      logCryptoPolicyViolation(this.log, {
        reason: "policy",
        deployEnv: this.config.deployEnv ?? "dev",
        vaultId,
        actorId: userId,
        requestedVersion: normalizedBlob.crypto_version,
      });
      throw new SyncServiceError(
        policyViolation.code,
        policyViolation.statusCode,
        policyViolation.message,
        policyViolation.details,
      );
    }
    await this.assertActorCapabilityForWrite(
      userId,
      "sync.append",
      normalizedBlob.crypto_version,
    );

    if (EVENT_TYPES_REQUIRING_IDEMPOTENCY.has(input.eventType)) {
      if (!input.idempotencyKey) {
        throw new SyncServiceError(
          "SYNC_BAD_REQUEST",
          400,
          "idempotencyKey is required for this eventType",
        );
      }
    }

    if (input.idempotencyKey !== undefined && input.idempotencyKey !== "") {
      if (!isEntityId(input.idempotencyKey)) {
        throw new SyncServiceError(
          "SYNC_BAD_REQUEST",
          400,
          "idempotencyKey must be a UUID",
        );
      }
    }

    // Same idempotency key → return the committed row (retry after 502 / drop).
    if (input.idempotencyKey) {
      const existingByKey = await this.events.findByIdempotencyKey(vaultId, input.idempotencyKey);
      if (existingByKey && existingByKey.eventType === input.eventType) {
        return {
          kind: "idempotent",
          event: existingByKey,
          itemDeletedAtMs: input.itemDeletedAtMs,
        };
      }
    }

    let referencedItemId: string | null = null;
    if (input.referencedItemId !== undefined && input.referencedItemId !== "") {
      if (!isEntityId(input.referencedItemId)) {
        throw new SyncServiceError(
          "SYNC_BAD_REQUEST",
          400,
          "referencedItemId must be a snowflake entity id",
        );
      }
      referencedItemId = input.referencedItemId;
    } else if (ITEM_EVENT_TYPES.has(input.eventType)) {
      throw new SyncServiceError(
        "SYNC_BAD_REQUEST",
        400,
        "referencedItemId is required for item events",
      );
    }

    // ITEM_PURGE is idempotent per item: a second purge (new key / retry) is a no-op success.
    if (input.eventType === "ITEM_PURGE" && referencedItemId) {
      const existingPurge = await this.events.findItemPurgeEvent(vaultId, referencedItemId);
      if (existingPurge) {
        return {
          kind: "idempotent",
          event: existingPurge,
          itemDeletedAtMs: input.itemDeletedAtMs,
        };
      }
      if (options?.batchPurgedItemIds?.has(referencedItemId)) {
        return {
          kind: "batch_duplicate_purge",
          referencedItemId,
          itemDeletedAtMs: input.itemDeletedAtMs,
        };
      }
    }

    // Idempotent replays above return committed rows without a new write.
    // Everything below may lead to an insert, so check the vault access profile.
    if (this.vaultProfileWriteGuard) {
      try {
        await this.vaultProfileWriteGuard.assertSyncAppendAllowed({
          vaultId,
          userId,
          eventType: input.eventType,
          referencedItemId: referencedItemId ?? undefined,
          itemSoftDeleted: input.itemSoftDeleted ?? undefined,
          batchCreatedItemIds: options?.batchCreatedItemIds,
        });
      } catch (error) {
        if (error instanceof VaultProfileWriteGuardError) {
          throw new SyncServiceError(error.code, error.statusCode, error.message);
        }
        throw error;
      }
    }

    const batchCreated = options?.batchCreatedItemIds;
    if (input.eventType === "ITEM_CREATE" && referencedItemId) {
      const alreadyCreated =
        (batchCreated?.has(referencedItemId) ?? false) ||
        (await this.events.hasItemCreateEvent(vaultId, referencedItemId));
      if (alreadyCreated) {
        if (input.idempotencyKey) {
          const existingByKey = await this.events.findByIdempotencyKey(
            vaultId,
            input.idempotencyKey,
          );
          if (
            existingByKey &&
            existingByKey.eventType === "ITEM_CREATE" &&
            existingByKey.referencedItemId === referencedItemId
          ) {
            return {
              kind: "idempotent",
              event: existingByKey,
              itemDeletedAtMs: input.itemDeletedAtMs,
            };
          }
        }
        throw new SyncServiceError(
          "SYNC_ITEM_ALREADY_EXISTS",
          409,
          "ITEM_CREATE already exists for this item id",
          { referencedItemId },
        );
      }
    }

    if (
      (input.eventType === "ITEM_UPDATE" ||
        input.eventType === "ITEM_DELETE" ||
        input.eventType === "ITEM_PURGE") &&
      referencedItemId
    ) {
      const hasCreate =
        (batchCreated?.has(referencedItemId) ?? false) ||
        (await this.events.hasItemCreateEvent(vaultId, referencedItemId));
      if (!hasCreate) {
        throw new SyncServiceError(
          "SYNC_ITEM_NOT_FOUND",
          404,
          "ITEM_UPDATE/ITEM_DELETE/ITEM_PURGE require an existing ITEM_CREATE for this item id",
          { referencedItemId },
        );
      }
    }

    if (input.eventType === "ITEM_PURGE" && referencedItemId) {
      if (!this.softDeletes) {
        throw new SyncServiceError(
          "INTERNAL_SERVER_ERROR",
          500,
          "soft-delete index is unavailable",
        );
      }
      const inTrash = await this.softDeletes.exists(vaultId, referencedItemId);
      if (!inTrash) {
        throw new SyncServiceError(
          "SYNC_ITEM_NOT_IN_TRASH",
          409,
          "ITEM_PURGE requires an item that is already in Recently deleted",
          { referencedItemId },
        );
      }
    }

    if (input.itemSoftDeleted === true) {
      if (
        input.itemDeletedAtMs === undefined ||
        !Number.isFinite(input.itemDeletedAtMs) ||
        input.itemDeletedAtMs <= 0
      ) {
        throw new SyncServiceError(
          "SYNC_BAD_REQUEST",
          400,
          "itemDeletedAtMs is required when itemSoftDeleted is true",
        );
      }
    }

    let clientCreatedAt: string | null = null;
    if (input.clientCreatedAt !== undefined && input.clientCreatedAt !== "") {
      const parsed = Date.parse(input.clientCreatedAt);
      if (Number.isNaN(parsed)) {
        throw new SyncServiceError(
          "SYNC_BAD_REQUEST",
          400,
          "clientCreatedAt must be a valid ISO-8601 date-time string",
        );
      }
      clientCreatedAt = new Date(parsed).toISOString();
    }

    let itemSoftDeleted: boolean | null = null;
    if (ITEM_EVENT_TYPES.has(input.eventType)) {
      if (input.eventType === "ITEM_PURGE") {
        // Purge tombstone is not a soft-delete; retention index is cleared separately.
        itemSoftDeleted = false;
      } else {
        itemSoftDeleted =
          input.eventType === "ITEM_DELETE" ? true : input.itemSoftDeleted === true;
      }
    }

    if (
      this.storageQuota &&
      (input.eventType === "ITEM_CREATE" || input.eventType === "ITEM_UPDATE") &&
      itemSoftDeleted !== true &&
      referencedItemId
    ) {
      const existingIdempotent = input.idempotencyKey
        ? await this.events.findByIdempotencyKey(vaultId, input.idempotencyKey)
        : null;
      if (!existingIdempotent) {
        const workspace = this.workspaces
          ? await this.workspaces.findById(vault.workspaceId)
          : null;
        if (workspace) {
          const nextPayloadBytes = serializeEncryptedBlobToStorage(normalizedBlob).byteLength;
          try {
            await this.storageQuota.assertVaultItemWrite({
              workspace,
              vaultId,
              referencedItemId,
              eventType: input.eventType,
              nextPayloadBytes,
            });
          } catch (error) {
            if (error instanceof PlanQuotaExceededError) {
              throw new SyncServiceError(
                error.code,
                error.statusCode,
                error.message,
                error.details,
              );
            }
            throw error;
          }
        }
      }
    }

    return {
      kind: "insert",
      storage: {
        vaultId,
        actorId: userId,
        eventType: input.eventType,
        encryptedPayload: serializeEncryptedBlobToStorage(normalizedBlob),
        baseVersion: input.baseVersion,
        payloadSchemaVersion: normalizedBlob.crypto_version,
        idempotencyKey: input.idempotencyKey,
        clientCreatedAt: clientCreatedAt ?? undefined,
        referencedItemId,
        itemSoftDeleted,
      },
      itemDeletedAtMs: input.itemDeletedAtMs,
    };
  }

  private async ensureVaultReadable(vaultId: string, userId: string): Promise<VaultRecord> {
    const vault = await this.vaults.findById(vaultId);
    if (!vault) {
      throw new SyncServiceError("VAULT_NOT_FOUND", 404, "vault not found");
    }

    const canRead = await this.vaults.canReadVault(vaultId, userId);
    if (!canRead) {
      throw new SyncServiceError("ACCESS_DENIED", 403, "access denied");
    }
    return vault;
  }

  /**
   * Shared-vault item CREATE / UPDATE / DELETE / PURGE:
   * - license / SaaS subscription lapse → CREATE and any UPDATE 402;
   *   ITEM_DELETE (Recently deleted) and PURGE stay allowed
   * - `sharedVaults` off → CREATE (incl. move-into) denied with 403; UPDATE/DELETE/PURGE stay allowed
   * Unit fixtures without a workspaces repo keep UPDATE/DELETE ungated when not lapsed.
   */
  private async assertSharedVaultItemMutationAllowed(
    vault: VaultRecord,
    eventType: SharedVaultItemMutation,
    options?: {
      itemSoftDeleted?: boolean | null;
      referencedItemId?: string | null;
    },
  ): Promise<void> {
    if (vault.isPersonal) {
      return;
    }
    const planConfig: PlanEntitlementRuntimeConfig = {
      deploymentMode: this.config.deploymentMode,
      deploymentModeRequested: this.config.deploymentModeRequested,
      hostedDeploymentConfirmed: this.config.hostedDeploymentConfirmed,
      enterpriseModulesEnabled: this.config.enterpriseModulesEnabled,
      enterpriseLicenseVerified: this.config.enterpriseLicenseVerified,
      ...(this.config.enterpriseLicenseLapsed === true
        ? { enterpriseLicenseLapsed: true }
        : {}),
    };

    // Lapse soft-lock (create/update) does not need a workspace row — config flag is enough.
    // ITEM_DELETE / PURGE stay allowed after lapse; CREATE still needs the feature gate when not lapsed.
    if (planConfig.enterpriseLicenseLapsed === true) {
      const decision = evaluateSharedVaultItemWriteGate({
        vault,
        workspace: null,
        config: planConfig,
        eventType,
        itemSoftDeleted: options?.itemSoftDeleted,
      });
      if (!decision.ok) {
        throw new SyncServiceError(decision.code, decision.statusCode, decision.message);
      }
      return;
    }

    if (eventType !== "ITEM_CREATE") {
      return;
    }

    if (!this.workspaces) {
      throw new SyncServiceError(
        "PLAN_FEATURE_REQUIRED",
        403,
        "shared vaults are not available on this plan",
      );
    }
    const workspace = await this.workspaces.findById(vault.workspaceId);
    const decision = evaluateSharedVaultItemWriteGate({
      vault,
      workspace,
      config: planConfig,
      eventType,
      itemSoftDeleted: options?.itemSoftDeleted,
    });
    if (!decision.ok) {
      throw new SyncServiceError(decision.code, decision.statusCode, decision.message);
    }
  }

  private async assertActorCapabilityForWrite(
    actorId: string,
    operation: string,
    requestedVersion: number,
  ): Promise<void> {
    const user = this.users ? await this.users.findById(actorId) : null;
    const capabilityDecision = evaluateCapabilityDecision({
      mode: this.config.cryptoRolloutMode,
      operation,
      requirements: [
        { subject: "user", capability: "pq_identity", present: Boolean(user?.publicPqKey) },
      ],
    });
    recordCapabilityDecision(this.log, {
      operation,
      mode: capabilityDecision.mode,
      allowed: capabilityDecision.allowed,
      deployEnv: this.config.deployEnv,
      subject: "user",
    });
    if (capabilityDecision.allowed) {
      return;
    }
    logCryptoPolicyViolation(this.log, {
      reason: "capability",
      deployEnv: this.config.deployEnv ?? "dev",
      actorId,
      requestedVersion,
      rolloutMode: capabilityDecision.mode,
      missingCapabilities: capabilityDecision.missing,
    });
    throw new SyncServiceError(
      CRYPTO_CAPABILITY_REQUIRED,
      CRYPTO_CAPABILITY_REQUIRED_STATUS_CODE,
      "strict rollout mode requires PQ-capable actor",
      buildCapabilityPolicyDetails({
        mode: capabilityDecision.mode,
        operation,
        missing: capabilityDecision.missing,
        subjectId: actorId,
      }),
    );
  }
}

function mapEventToResponse(event: EventRecord): SyncEventResponse {
  const encryptedBlob = decodeEncryptedBlobFromStorage(event.encryptedPayload, event.payloadSchemaVersion);
  const signature =
    encryptedBlob.meta &&
    typeof encryptedBlob.meta === "object" &&
    !Array.isArray(encryptedBlob.meta)
      ? encryptedBlob.meta.signature
      : undefined;
  return {
    id: event.id,
    vaultId: event.vaultId,
    actorId: event.actorId,
    eventType: event.eventType,
    encryptedBlob,
    signature,
    encryptedPayload: encryptedBlob.payload,
    payloadSchemaVersion: encryptedBlob.crypto_version,
    idempotencyKey: event.idempotencyKey,
    clientCreatedAt: event.clientCreatedAt,
    referencedItemId: event.referencedItemId,
    itemSoftDeleted: event.itemSoftDeleted,
    version: event.version,
    createdAt: event.createdAt,
  } as SyncEventResponse;
}
