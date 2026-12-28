import {
  assertPayloadSchemaMonotonic,
  assertVaultCryptoFloor,
  DEFAULT_NEW_VAULT_CRYPTO_VERSION,
} from "../crypto/downgrade.ts";
import { entityIdFromDb, generateEntityId } from "../entity-id.ts";
import type {
  PlanFeatureOverrides,
  PlanTier,
  WorkspaceCapsulePolicies,
} from "@okkey/types";
import {
  canReclaimSoleTrustedDevice,
  normalizePlanTier,
  sanitizePlanFeatureOverrides,
  workspaceCapsulePoliciesFromDto,
  workspaceCapsulePoliciesToDto,
  type WorkspaceCapsulePoliciesDto,
} from "@okkey/types";
import type { QueryExecutor } from "./postgres.ts";
import { lockUserDevices, withUserDeviceLock } from "./user-device-lock.ts";
import {
  EntityNotFoundError,
  UniqueConstraintError,
  VersionConflictError,
} from "./errors.ts";

interface BaseRow {
  id: string;
  created_at: string;
  updated_at?: string;
}

function toUniqueError(error: unknown): Error {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "23505"
  ) {
    return new UniqueConstraintError("unique constraint violated");
  }
  return error instanceof Error ? error : new Error("storage operation failed");
}

export interface UserRecord {
  id: string;
  email: string;
  publicKey: string;
  /** ML-KEM-768 encapsulation key (base64 text); null for legacy rows */
  publicPqKey: string | null;
  /** ML-DSA-65 verifying key (base64 text); null until the account publishes one */
  publicMldsaKey?: string | null;
  /** Dedicated X25519 identity public key (base64 text); null until published */
  publicX25519Key?: string | null;
  /** Ed25519 attestation over userId + publicX25519Key (base64); null until published */
  publicX25519KeySignature?: string | null;
  /** Preferred language for email (`en` | `ru`); null if unset */
  locale: string | null;
  createdAt: string;
  updatedAt: string;
}

export class UsersRepository {
  private readonly db: QueryExecutor;

  constructor(db: QueryExecutor) {
    this.db = db;
  }

  async create(input: {
    email: string;
    publicKey: string;
    publicPqKey: string;
    encryptedPrivateKey: Uint8Array;
    serverKeyShare: Uint8Array;
    passwordKdfSalt: Uint8Array;
    passwordKdfParamsVersion: number;
  }): Promise<UserRecord> {
    try {
      const id = generateEntityId();
      const rows = await this.db.query<
        BaseRow & {
          email: string;
          public_key: string;
          public_pq_key: string | null;
          public_mldsa_key?: string | null;
          public_x25519_key?: string | null;
          public_x25519_key_sig?: string | null;
        }
      >(
        `
          INSERT INTO users (
            id,
            email,
            public_key,
            public_pq_key,
            encrypted_private_key,
            server_key_share,
            password_kdf_salt,
            password_kdf_params_version
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
          RETURNING id, email, public_key, public_pq_key, public_mldsa_key, public_x25519_key, public_x25519_key_sig, locale, created_at, updated_at
        `,
        [
          id,
          input.email,
          input.publicKey,
          input.publicPqKey,
          Buffer.from(input.encryptedPrivateKey),
          Buffer.from(input.serverKeyShare),
          Buffer.from(input.passwordKdfSalt),
          input.passwordKdfParamsVersion,
        ],
      );

      return mapUser(rows[0]);
    } catch (error) {
      throw toUniqueError(error);
    }
  }

  async findById(id: string): Promise<UserRecord | null> {
    const rows = await this.db.query<
      BaseRow & { email: string; public_key: string; public_pq_key: string | null; locale: string | null }
    >(
      "SELECT id, email, public_key, public_pq_key, public_mldsa_key, public_x25519_key, public_x25519_key_sig, locale, created_at, updated_at FROM users WHERE id = $1",
      [id],
    );
    return rows[0] ? mapUser(rows[0]) : null;
  }

  async findByEmail(email: string): Promise<UserRecord | null> {
    const rows = await this.db.query<
      BaseRow & { email: string; public_key: string; public_pq_key: string | null; locale: string | null }
    >(
      "SELECT id, email, public_key, public_pq_key, public_mldsa_key, public_x25519_key, public_x25519_key_sig, locale, created_at, updated_at FROM users WHERE lower(email) = lower($1)",
      [email],
    );
    return rows[0] ? mapUser(rows[0]) : null;
  }

  /** True when at least one user row exists (self-host first-run uses the inverse). */
  async hasAnyUsers(): Promise<boolean> {
    const rows = await this.db.query<{ exists: boolean }>(
      "SELECT EXISTS(SELECT 1 FROM users LIMIT 1) AS exists",
    );
    return Boolean(rows[0]?.exists);
  }

  async updateEmail(userId: string, email: string): Promise<UserRecord | null> {
    try {
      const rows = await this.db.query<
        BaseRow & { email: string; public_key: string; public_pq_key: string | null; locale: string | null }
      >(
        `
          UPDATE users
          SET
            email = $2::text,
            login_verifier = NULL,
            login_verifier_salt = NULL,
            login_verifier_params_version = NULL,
            updated_at = now()
          WHERE id = $1::bigint
          RETURNING id, email, public_key, public_pq_key, public_mldsa_key, locale, created_at, updated_at
        `,
        [userId, email],
      );
      return rows[0] ? mapUser(rows[0]) : null;
    } catch (error) {
      throw toUniqueError(error);
    }
  }

  /** Email + optional display names for authenticated client UI (not cryptographic). */
  async loadAccountProfile(userId: string): Promise<{
    email: string;
    firstName: string | null;
    lastName: string | null;
    locale: string | null;
    billingRegion: string | null;
    vaultIdleLockSeconds: number;
    masterPasswordChangedAt: string;
    productTourCompleted: boolean;
    productTourStep: number;
  } | null> {
    const rows = await this.db.query<{
      email: string;
      first_name: string | null;
      last_name: string | null;
      locale: string | null;
      billing_region: string | null;
      vault_idle_lock_seconds: number;
      master_password_changed_at: Date;
      product_tour_completed: boolean;
      product_tour_step: number;
    }>(
      `
        SELECT email, first_name, last_name, locale, billing_region, vault_idle_lock_seconds,
               master_password_changed_at, product_tour_completed, product_tour_step
        FROM users
        WHERE id = $1::bigint
      `,
      [userId],
    );
    const row = rows[0];
    if (!row) {
      return null;
    }
    return {
      email: row.email,
      firstName: row.first_name,
      lastName: row.last_name,
      locale: row.locale,
      billingRegion: row.billing_region,
      vaultIdleLockSeconds: row.vault_idle_lock_seconds,
      masterPasswordChangedAt: row.master_password_changed_at.toISOString(),
      productTourCompleted: Boolean(row.product_tour_completed),
      productTourStep: Number(row.product_tour_step) || 1,
    };
  }

  /** Records a successful client-side vault unlock (master password). No secrets are stored. */
  async recordVaultUnlock(userId: string): Promise<boolean> {
    const rows = await this.db.query<{ id: string }>(
      `
        UPDATE users
        SET last_vault_unlocked_at = now(), updated_at = now()
        WHERE id = $1::bigint
        RETURNING id
      `,
      [userId],
    );
    return Boolean(rows[0]);
  }

  async updateAccountProfile(userId: string, patch: {
    firstName?: string | null;
    lastName?: string | null;
    locale?: string | null;
    billingRegion?: string | null;
    vaultIdleLockSeconds?: number;
    productTourCompleted?: boolean;
    productTourStep?: number;
  }): Promise<{
    email: string;
    firstName: string | null;
    lastName: string | null;
    locale: string | null;
    billingRegion: string | null;
    vaultIdleLockSeconds: number;
    masterPasswordChangedAt: string;
    productTourCompleted: boolean;
    productTourStep: number;
  } | null> {
    const rows = await this.db.query<{
      email: string;
      first_name: string | null;
      last_name: string | null;
      locale: string | null;
      billing_region: string | null;
      vault_idle_lock_seconds: number;
      master_password_changed_at: Date;
      product_tour_completed: boolean;
      product_tour_step: number;
    }>(
      `
        UPDATE users
        SET
          first_name = CASE WHEN $2::boolean THEN $3::text ELSE first_name END,
          last_name = CASE WHEN $4::boolean THEN $5::text ELSE last_name END,
          locale = CASE WHEN $6::boolean THEN $7::text ELSE locale END,
          billing_region = CASE WHEN $8::boolean THEN $9::text ELSE billing_region END,
          vault_idle_lock_seconds = CASE WHEN $10::boolean THEN $11::integer ELSE vault_idle_lock_seconds END,
          product_tour_completed = CASE WHEN $12::boolean THEN $13::boolean ELSE product_tour_completed END,
          product_tour_step = CASE WHEN $14::boolean THEN $15::smallint ELSE product_tour_step END,
          updated_at = now()
        WHERE id = $1::bigint
        RETURNING email, first_name, last_name, locale, billing_region, vault_idle_lock_seconds,
                  master_password_changed_at, product_tour_completed, product_tour_step
      `,
      [
        userId,
        Object.prototype.hasOwnProperty.call(patch, "firstName"),
        patch.firstName ?? null,
        Object.prototype.hasOwnProperty.call(patch, "lastName"),
        patch.lastName ?? null,
        Object.prototype.hasOwnProperty.call(patch, "locale"),
        patch.locale ?? null,
        Object.prototype.hasOwnProperty.call(patch, "billingRegion"),
        patch.billingRegion ?? null,
        Object.prototype.hasOwnProperty.call(patch, "vaultIdleLockSeconds"),
        patch.vaultIdleLockSeconds ?? null,
        Object.prototype.hasOwnProperty.call(patch, "productTourCompleted"),
        patch.productTourCompleted ?? false,
        Object.prototype.hasOwnProperty.call(patch, "productTourStep"),
        patch.productTourStep ?? 1,
      ],
    );
    const row = rows[0];
    if (!row) {
      return null;
    }
    return {
      email: row.email,
      firstName: row.first_name,
      lastName: row.last_name,
      locale: row.locale,
      billingRegion: row.billing_region,
      vaultIdleLockSeconds: row.vault_idle_lock_seconds,
      masterPasswordChangedAt: row.master_password_changed_at.toISOString(),
      productTourCompleted: Boolean(row.product_tour_completed),
      productTourStep: Number(row.product_tour_step) || 1,
    };
  }

  /**
   * Rebalance split-key server share after client master-password change.
   * Does not accept or store master password / C / VaultKey.
   */
  async updateMasterPasswordShares(
    userId: string,
    input: {
      serverKeyShare: Uint8Array;
      passwordKdfSalt: Uint8Array;
      passwordKdfParamsVersion: number;
      /**
       * New login-key verifier. `null` clears a stale verifier so the previous
       * password cannot keep authenticating. Omit to leave the verifier as-is.
       */
      loginVerifier?: {
        verifier: Uint8Array;
        salt: Uint8Array;
        paramsVersion: number;
      } | null;
    },
  ): Promise<string | null> {
    const replaceVerifier = input.loginVerifier !== undefined;
    const verifier = input.loginVerifier?.verifier ?? null;
    const verifierSalt = input.loginVerifier?.salt ?? null;
    const verifierVersion = input.loginVerifier?.paramsVersion ?? null;
    const rows = await this.db.query<{ master_password_changed_at: Date }>(
      `
        UPDATE users
        SET
          server_key_share = $2::bytea,
          password_kdf_salt = $3::bytea,
          password_kdf_params_version = $4::smallint,
          login_verifier = CASE WHEN $5::boolean THEN $6::bytea ELSE login_verifier END,
          login_verifier_salt = CASE WHEN $5::boolean THEN $7::bytea ELSE login_verifier_salt END,
          login_verifier_params_version = CASE
            WHEN $5::boolean THEN $8::smallint
            ELSE login_verifier_params_version
          END,
          master_password_changed_at = now(),
          updated_at = now()
        WHERE id = $1::bigint
        RETURNING master_password_changed_at
      `,
      [
        userId,
        Buffer.from(input.serverKeyShare),
        Buffer.from(input.passwordKdfSalt),
        input.passwordKdfParamsVersion,
        replaceVerifier,
        verifier ? Buffer.from(verifier) : null,
        verifierSalt ? Buffer.from(verifierSalt) : null,
        verifierVersion,
      ],
    );
    const row = rows[0];
    return row ? row.master_password_changed_at.toISOString() : null;
  }

  /**
   * Store an ML-DSA-65 verifying key and the re-encrypted identity bundle.
   * Returns "stored" when the key is new or already equal, "conflict" when a different key is set,
   * or null when the user does not exist.
   */
  async setMlDsaIdentityKey(
    userId: string,
    input: { publicMldsaKey: string; encryptedPrivateKey: Uint8Array },
  ): Promise<"stored" | "conflict" | null> {
    const rows = await this.db.query<{ public_mldsa_key: string }>(
      `
        UPDATE users
        SET public_mldsa_key = $2::text,
            encrypted_private_key = $3::bytea,
            updated_at = now()
        WHERE id = $1::bigint
          AND (public_mldsa_key IS NULL OR public_mldsa_key = $2::text)
        RETURNING public_mldsa_key
      `,
      [userId, input.publicMldsaKey, Buffer.from(input.encryptedPrivateKey)],
    );
    if (rows[0]) {
      return "stored";
    }
    const existing = await this.db.query<{ id: string; public_mldsa_key: string | null }>(
      "SELECT id, public_mldsa_key FROM users WHERE id = $1::bigint",
      [userId],
    );
    if (!existing[0]) {
      return null;
    }
    return "conflict";
  }

  /**
   * Store a dedicated X25519 identity public key, its attestation signature, and the re-encrypted bundle.
   * Returns "stored" when the key is new or already equal, "conflict" when a different key is set,
   * or null when the user does not exist.
   */
  async setX25519IdentityKey(
    userId: string,
    input: {
      publicX25519Key: string;
      publicX25519KeySignature: string;
      encryptedPrivateKey: Uint8Array;
    },
  ): Promise<"stored" | "conflict" | null> {
    const rows = await this.db.query<{ public_x25519_key: string }>(
      `
        UPDATE users
        SET public_x25519_key = $2::text,
            public_x25519_key_sig = $3::text,
            encrypted_private_key = $4::bytea,
            updated_at = now()
        WHERE id = $1::bigint
          AND (public_x25519_key IS NULL OR public_x25519_key = $2::text)
        RETURNING public_x25519_key
      `,
      [
        userId,
        input.publicX25519Key,
        input.publicX25519KeySignature,
        Buffer.from(input.encryptedPrivateKey),
      ],
    );
    if (rows[0]) {
      return "stored";
    }
    const existing = await this.db.query<{ id: string; public_x25519_key: string | null }>(
      "SELECT id, public_x25519_key FROM users WHERE id = $1::bigint",
      [userId],
    );
    if (!existing[0]) {
      return null;
    }
    return "conflict";
  }

  async isTwoFactorEnabled(userId: string): Promise<boolean> {
    const rows = await this.db.query<{ enabled: boolean }>(
      "SELECT (two_factor_enabled_at IS NOT NULL) AS enabled FROM users WHERE id = $1",
      [userId],
    );
    return Boolean(rows[0]?.enabled);
  }

  /**
   * Login verifier for master-password sign-in. Null verifier means the account
   * exists but has not enrolled yet (email OTP remains the path until enroll).
   * Returns null when no user matches (callers must not distinguish that case).
   */
  async findLoginVerifierByEmail(email: string): Promise<{
    userId: string;
    verifier: Uint8Array | null;
    salt: Uint8Array | null;
    paramsVersion: number | null;
  } | null> {
    const rows = await this.db.query<{
      id: string;
      login_verifier: Buffer | null;
      login_verifier_salt: Buffer | null;
      login_verifier_params_version: number | null;
    }>(
      `
        SELECT id, login_verifier, login_verifier_salt, login_verifier_params_version
        FROM users
        WHERE lower(email) = lower($1)
      `,
      [email],
    );
    const row = rows[0];
    if (!row) {
      return null;
    }
    return {
      userId: row.id,
      verifier: row.login_verifier ? Uint8Array.from(row.login_verifier) : null,
      salt: row.login_verifier_salt ? Uint8Array.from(row.login_verifier_salt) : null,
      paramsVersion: row.login_verifier_params_version,
    };
  }

  async setLoginVerifier(
    userId: string,
    input: { verifier: Uint8Array; salt: Uint8Array; paramsVersion: number },
  ): Promise<boolean> {
    const rows = await this.db.query<{ id: string }>(
      `
        UPDATE users
        SET
          login_verifier = $2::bytea,
          login_verifier_salt = $3::bytea,
          login_verifier_params_version = $4::smallint,
          updated_at = now()
        WHERE id = $1::bigint
        RETURNING id
      `,
      [userId, Buffer.from(input.verifier), Buffer.from(input.salt), input.paramsVersion],
    );
    return Boolean(rows[0]);
  }

  async isLoginVerifierEnrolled(userId: string): Promise<boolean> {
    const rows = await this.db.query<{ enrolled: boolean }>(
      "SELECT (login_verifier IS NOT NULL) AS enrolled FROM users WHERE id = $1::bigint",
      [userId],
    );
    return Boolean(rows[0]?.enrolled);
  }

  /** Split-key + identity blob for re-hydrating a client after local storage was cleared (Bearer required). */
  async loadVaultUnlockRow(userId: string): Promise<{
    encryptedPrivateKey: Uint8Array;
    serverKeyShare: Uint8Array;
    passwordKdfSalt: Uint8Array;
    passwordKdfParamsVersion: number;
  } | null> {
    const rows = await this.db.query<{
      encrypted_private_key: Buffer;
      server_key_share: Buffer;
      password_kdf_salt: Buffer;
      password_kdf_params_version: number;
    }>(
      `
        SELECT encrypted_private_key, server_key_share, password_kdf_salt, password_kdf_params_version
        FROM users
        WHERE id = $1::bigint
      `,
      [userId],
    );
    const row = rows[0];
    if (!row) {
      return null;
    }
    return {
      encryptedPrivateKey: Uint8Array.from(row.encrypted_private_key),
      serverKeyShare: Uint8Array.from(row.server_key_share),
      passwordKdfSalt: Uint8Array.from(row.password_kdf_salt),
      passwordKdfParamsVersion: row.password_kdf_params_version,
    };
  }

  async setTwoFactorEnabled(userId: string, enabled: boolean): Promise<void> {
    if (enabled) {
      await this.db.query(
        "UPDATE users SET two_factor_enabled_at = now(), updated_at = now() WHERE id = $1",
        [userId],
      );
    } else {
      await this.db.query(
        "UPDATE users SET two_factor_enabled_at = NULL, updated_at = now() WHERE id = $1",
        [userId],
      );
    }
  }
}

export interface WorkspaceRecord {
  id: string;
  name: string;
  ownerId: string;
  planTier: PlanTier | string;
  planCustomOverride: boolean;
  planFeatureOverrides: PlanFeatureOverrides;
  deletedItemsRetentionDays: number;
  allowedFileExtensions: string[];
  maxFileSizeMb: number;
  filesInItemsEnabled: boolean;
  capsulePolicies: WorkspaceCapsulePolicies;
  tileColor: string | null;
  logoVaultId: string | null;
  logoAttachmentId: string | null;
  logoKeyVersion: number | null;
  logoUpdatedAt: string | null;
  clientSettingsKeyVersion: number | null;
  clientSettingsCiphertext: string | null;
  /** ISO timestamp when a plan-change / license request email was sent; null if never. */
  planChangeRequestSentAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * `workspaces.monitoring_card_settings` is read and written only by
 * `monitoring/repository.ts` (card-settings API), not by the workspace row mapper.
 */
const WORKSPACE_SELECT_COLUMNS =
  "id, name, owner_id, plan_tier, plan_custom_override, plan_feature_overrides, deleted_items_retention_days, allowed_file_extensions, max_file_size_mb, files_in_items_enabled, capsule_policies, tile_color, logo_vault_id, logo_attachment_id, logo_key_version, logo_updated_at, client_settings_key_version, client_settings_ciphertext, plan_change_request_sent_at, created_at, updated_at";

const WORKSPACE_SELECT_COLUMNS_W =
  "w.id, w.name, w.owner_id, w.plan_tier, w.plan_custom_override, w.plan_feature_overrides, w.deleted_items_retention_days, w.allowed_file_extensions, w.max_file_size_mb, w.files_in_items_enabled, w.capsule_policies, w.tile_color, w.logo_vault_id, w.logo_attachment_id, w.logo_key_version, w.logo_updated_at, w.client_settings_key_version, w.client_settings_ciphertext, w.plan_change_request_sent_at, w.created_at, w.updated_at";

type WorkspaceRow = BaseRow & {
  name: string;
  owner_id: string;
  plan_tier: string;
  plan_custom_override?: boolean | null;
  plan_feature_overrides?: unknown;
  deleted_items_retention_days: number;
  allowed_file_extensions: string[];
  max_file_size_mb: number;
  files_in_items_enabled: boolean;
  capsule_policies: unknown;
  tile_color: string | null;
  logo_vault_id: string | null;
  logo_attachment_id: string | null;
  logo_key_version?: number | null;
  logo_updated_at?: string | Date | null;
  client_settings_key_version?: number | null;
  client_settings_ciphertext?: unknown;
  plan_change_request_sent_at?: string | Date | null;
};

export class WorkspacesRepository {
  private readonly db: QueryExecutor;

  constructor(db: QueryExecutor) {
    this.db = db;
  }

  async create(input: {
    name: string;
    ownerId: string;
    planTier?: PlanTier | string;
  }): Promise<WorkspaceRecord> {
    const id = generateEntityId();
    const rows = await this.db.query<WorkspaceRow>(
      `
        INSERT INTO workspaces (id, name, owner_id, plan_tier)
        VALUES ($1, $2, $3, $4)
        RETURNING ${WORKSPACE_SELECT_COLUMNS}
      `,
      [id, input.name, input.ownerId, normalizePlanTier(input.planTier ?? "FREE")],
    );
    return mapWorkspace(rows[0]);
  }

  async countOwnedByUser(ownerId: string): Promise<number> {
    const rows = await this.db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM workspaces WHERE owner_id = $1`,
      [ownerId],
    );
    return Number(rows[0]?.count ?? 0);
  }

  async findById(id: string): Promise<WorkspaceRecord | null> {
    const rows = await this.db.query<WorkspaceRow>(
      `SELECT ${WORKSPACE_SELECT_COLUMNS} FROM workspaces WHERE id = $1`,
      [id],
    );
    return rows[0] ? mapWorkspace(rows[0]) : null;
  }

  /** Headcount of `workspace_members`, including the owner. Not the additional-seat quota. */
  async countMembers(workspaceId: string): Promise<number> {
    const rows = await this.db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM workspace_members WHERE workspace_id = $1`,
      [workspaceId],
    );
    return Number(rows[0]?.count ?? 0);
  }

  /**
   * Marks (or refreshes) the workspace plan-change request sent timestamp.
   * @returns true when a matching workspace row was updated.
   */
  async markPlanChangeRequestSent(workspaceId: string): Promise<boolean> {
    const rows = await this.db.query<{ id: string }>(
      `
        UPDATE workspaces
        SET plan_change_request_sent_at = now(), updated_at = now()
        WHERE id = $1
        RETURNING id
      `,
      [workspaceId],
    );
    return rows.length > 0;
  }

  async getDeletedItemsRetentionDays(id: string): Promise<number | null> {
    const rows = await this.db.query<{ deleted_items_retention_days: number }>(
      "SELECT deleted_items_retention_days FROM workspaces WHERE id = $1",
      [id],
    );
    return rows[0]?.deleted_items_retention_days ?? null;
  }

  async updateDeletedItemsRetentionDays(id: string, days: number): Promise<number> {
    const rows = await this.db.query<{ deleted_items_retention_days: number }>(
      `
        UPDATE workspaces
        SET deleted_items_retention_days = $2, updated_at = now()
        WHERE id = $1
        RETURNING deleted_items_retention_days
      `,
      [id, days],
    );
    if (!rows[0]) {
      throw new EntityNotFoundError("workspace", id);
    }
    return rows[0].deleted_items_retention_days;
  }

  async listByOwner(ownerId: string): Promise<WorkspaceRecord[]> {
    const rows = await this.db.query<WorkspaceRow>(
      `
        SELECT ${WORKSPACE_SELECT_COLUMNS}
        FROM workspaces
        WHERE owner_id = $1
        ORDER BY created_at ASC
      `,
      [ownerId],
    );
    return rows.map(mapWorkspace);
  }

  /** Workspaces where the user is owner or a workspace member (deduplicated). */
  async listAccessibleByUser(userId: string): Promise<WorkspaceRecord[]> {
    const rows = await this.db.query<WorkspaceRow>(
      `
        SELECT ${WORKSPACE_SELECT_COLUMNS}
        FROM (
          SELECT ${WORKSPACE_SELECT_COLUMNS_W}
          FROM workspaces w
          WHERE w.owner_id = $1
          UNION
          SELECT ${WORKSPACE_SELECT_COLUMNS_W}
          FROM workspaces w
          INNER JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.user_id = $1
        ) sub
        ORDER BY sub.created_at ASC
      `,
      [userId],
    );
    return rows.map(mapWorkspace);
  }

  async hasAccess(workspaceId: string, userId: string): Promise<boolean> {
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
    return Boolean(rows[0]?.can_access);
  }

  /** Workspace owner or member with builtin owner/admin role. */
  async isOwnerOrAdmin(workspaceId: string, userId: string): Promise<boolean> {
    const rows = await this.db.query<{ ok: boolean }>(
      `
        SELECT EXISTS (
          SELECT 1
          FROM workspaces w
          LEFT JOIN workspace_members wm
            ON wm.workspace_id = w.id
           AND wm.user_id = $2
          LEFT JOIN roles r
            ON r.id = wm.role_id
          WHERE w.id = $1
            AND (
              w.owner_id = $2
              OR COALESCE(r.builtin_key, '') IN ('owner', 'admin')
            )
        ) AS ok
      `,
      [workspaceId, userId],
    );
    return Boolean(rows[0]?.ok);
  }

  async updateGeneralSettings(
    workspaceId: string,
    input: {
      name?: string;
      tileColor?: string | null;
      logoVaultId?: string | null;
      logoAttachmentId?: string | null;
      deletedItemsRetentionDays?: number;
      allowedFileExtensions?: string[];
      maxFileSizeMb?: number;
      filesInItemsEnabled?: boolean;
      capsulePolicies?: WorkspaceCapsulePolicies;
    },
  ): Promise<WorkspaceRecord> {
    const sets: string[] = ["updated_at = now()"];
    const values: unknown[] = [workspaceId];
    let paramIndex = 2;

    if (input.name !== undefined) {
      sets.push(`name = $${paramIndex++}`);
      values.push(input.name);
    }
    if (input.tileColor !== undefined) {
      sets.push(`tile_color = $${paramIndex++}`);
      values.push(input.tileColor);
    }
    if (input.logoVaultId !== undefined) {
      sets.push(`logo_vault_id = $${paramIndex++}`);
      values.push(input.logoVaultId);
    }
    if (input.logoAttachmentId !== undefined) {
      sets.push(`logo_attachment_id = $${paramIndex++}`);
      values.push(input.logoAttachmentId);
    }
    if (input.deletedItemsRetentionDays !== undefined) {
      sets.push(`deleted_items_retention_days = $${paramIndex++}`);
      values.push(input.deletedItemsRetentionDays);
    }
    if (input.allowedFileExtensions !== undefined) {
      sets.push(`allowed_file_extensions = $${paramIndex++}`);
      values.push(input.allowedFileExtensions);
    }
    if (input.maxFileSizeMb !== undefined) {
      sets.push(`max_file_size_mb = $${paramIndex++}`);
      values.push(input.maxFileSizeMb);
    }
    if (input.filesInItemsEnabled !== undefined) {
      sets.push(`files_in_items_enabled = $${paramIndex++}`);
      values.push(input.filesInItemsEnabled);
    }
    if (input.capsulePolicies !== undefined) {
      sets.push(`capsule_policies = $${paramIndex++}::jsonb`);
      values.push(JSON.stringify(workspaceCapsulePoliciesToDto(input.capsulePolicies)));
    }

    const rows = await this.db.query<WorkspaceRow>(
      `
        UPDATE workspaces
        SET ${sets.join(", ")}
        WHERE id = $1
        RETURNING ${WORKSPACE_SELECT_COLUMNS}
      `,
      values,
    );
    if (!rows[0]) {
      throw new EntityNotFoundError("workspace", workspaceId);
    }
    return mapWorkspace(rows[0]);
  }

  async deleteOwnedWorkspace(workspaceId: string, ownerId: string): Promise<boolean> {
    const rows = await this.db.query<{ id: string }>(
      "DELETE FROM workspaces WHERE id = $1 AND owner_id = $2 RETURNING id",
      [workspaceId, ownerId],
    );
    return Boolean(rows[0]?.id);
  }
}

export interface VaultRecord {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  icon: string;
  isPersonal: boolean;
  ownerId: string | null;
  /** Minimum crypto profile for this vault; never decreases (see `assertVaultCryptoFloor`). */
  cryptoVersion: number;
  /** Present when listed with member counts for settings. */
  memberCount?: number;
  createdAt: string;
  updatedAt: string;
}

export class VaultsRepository {
  private readonly db: QueryExecutor;

  constructor(db: QueryExecutor) {
    this.db = db;
  }

  async create(input: {
    workspaceId: string;
    name: string;
    description?: string;
    icon?: string;
    isPersonal?: boolean;
    ownerId?: string | null;
  }): Promise<VaultRecord> {
    const id = generateEntityId();
    const rows = await this.db.query<
      BaseRow & {
        workspace_id: string;
        name: string;
        description: string;
        icon: string;
        is_personal: boolean;
        owner_id: string | null;
        crypto_version: number;
      }
    >(
      `
        INSERT INTO vaults (id, workspace_id, name, description, icon, is_personal, owner_id, crypto_version)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING id, workspace_id, name, description, icon, is_personal, owner_id, crypto_version, created_at, updated_at
      `,
      [
        id,
        input.workspaceId,
        input.name,
        input.description ?? "",
        input.icon ?? "",
        input.isPersonal ?? false,
        input.ownerId ?? null,
        DEFAULT_NEW_VAULT_CRYPTO_VERSION,
      ],
    );
    return mapVault(rows[0]);
  }

  async findById(id: string): Promise<VaultRecord | null> {
    const rows = await this.db.query<
      BaseRow & {
        workspace_id: string;
        name: string;
        description: string;
        icon: string;
        is_personal: boolean;
        owner_id: string | null;
        crypto_version: number;
      }
    >(
      `
        SELECT id, workspace_id, name, description, icon, is_personal, owner_id, crypto_version, created_at, updated_at
        FROM vaults
        WHERE id = $1
      `,
      [id],
    );
    return rows[0] ? mapVault(rows[0]) : null;
  }

  async updateMetadata(
    id: string,
    patch: { name?: string; description?: string; icon?: string },
  ): Promise<VaultRecord | null> {
    const rows = await this.db.query<
      BaseRow & {
        workspace_id: string;
        name: string;
        description: string;
        icon: string;
        is_personal: boolean;
        owner_id: string | null;
        crypto_version: number;
      }
    >(
      `
        UPDATE vaults
        SET
          name = COALESCE($2, name),
          description = COALESCE($3, description),
          icon = COALESCE($4, icon),
          updated_at = now()
        WHERE id = $1
        RETURNING id, workspace_id, name, description, icon, is_personal, owner_id, crypto_version, created_at, updated_at
      `,
      [id, patch.name ?? null, patch.description ?? null, patch.icon ?? null],
    );
    return rows[0] ? mapVault(rows[0]) : null;
  }

  async deleteById(id: string): Promise<boolean> {
    const rows = await this.db.query<{ id: string }>(
      `
        DELETE FROM vaults
        WHERE id = $1
          AND is_personal = false
        RETURNING id
      `,
      [id],
    );
    return Boolean(rows[0]);
  }

  async listByWorkspace(workspaceId: string): Promise<VaultRecord[]> {
    const rows = await this.db.query<
      BaseRow & {
        workspace_id: string;
        name: string;
        description: string;
        icon: string;
        is_personal: boolean;
        owner_id: string | null;
        crypto_version: number;
        member_count: number;
      }
    >(
      `
        SELECT
          v.id,
          v.workspace_id,
          v.name,
          v.description,
          v.icon,
          v.is_personal,
          v.owner_id,
          v.crypto_version,
          v.created_at,
          v.updated_at,
          (
            SELECT COUNT(*)::int
            FROM vault_members vm
            WHERE vm.vault_id = v.id
          ) AS member_count
        FROM vaults v
        WHERE v.workspace_id = $1
        ORDER BY v.is_personal DESC, v.created_at ASC
      `,
      [workspaceId],
    );
    return rows.map(mapVault);
  }

  async listAccessibleByWorkspace(
    workspaceId: string,
    userId: string,
  ): Promise<VaultRecord[]> {
    const rows = await this.db.query<
      BaseRow & {
        workspace_id: string;
        name: string;
        description: string;
        icon: string;
        is_personal: boolean;
        owner_id: string | null;
        crypto_version: number;
        member_count: number;
      }
    >(
      `
        SELECT DISTINCT
          v.id,
          v.workspace_id,
          v.name,
          v.description,
          v.icon,
          v.is_personal,
          v.owner_id,
          v.crypto_version,
          v.created_at,
          v.updated_at,
          (
            SELECT COUNT(*)::int
            FROM vault_members vm2
            WHERE vm2.vault_id = v.id
          ) AS member_count
        FROM vaults v
        LEFT JOIN vault_members vm
          ON vm.vault_id = v.id
         AND vm.user_id = $2
        LEFT JOIN workspaces w
          ON w.id = v.workspace_id
        WHERE v.workspace_id = $1
          AND (
            (v.is_personal = true AND v.owner_id = $2)
            OR vm.user_id IS NOT NULL
            OR (
              v.is_personal = false
              AND w.owner_id = $2
            )
          )
        ORDER BY v.is_personal DESC, v.created_at ASC
      `,
      [workspaceId, userId],
    );
    return rows.map(mapVault);
  }

  async canReadVault(vaultId: string, userId: string): Promise<boolean> {
    const rows = await this.db.query<{ can_read: boolean }>(
      `
        SELECT EXISTS (
          SELECT 1
          FROM vaults v
          LEFT JOIN vault_members vm
            ON vm.vault_id = v.id
           AND vm.user_id = $2
          LEFT JOIN workspaces w
            ON w.id = v.workspace_id
          WHERE v.id = $1
            AND (
              (v.is_personal = true AND v.owner_id = $2)
              OR vm.user_id IS NOT NULL
              OR (
                v.is_personal = false
                AND w.owner_id = $2
              )
            )
        ) AS can_read
      `,
      [vaultId, userId],
    );
    return Boolean(rows[0]?.can_read);
  }

  async canManageVaultSettings(vaultId: string, userId: string): Promise<boolean> {
    const rows = await this.db.query<{ can_manage: boolean }>(
      `
        SELECT EXISTS (
          SELECT 1
          FROM vaults v
          INNER JOIN workspaces w ON w.id = v.workspace_id
          LEFT JOIN vault_members vm
            ON vm.vault_id = v.id
           AND vm.user_id = $2
          LEFT JOIN workspace_members wm
            ON wm.workspace_id = v.workspace_id
           AND wm.user_id = $2
          LEFT JOIN roles r
            ON r.id = wm.role_id
          WHERE v.id = $1
            AND (
              w.owner_id = $2
              OR v.owner_id = $2
              OR COALESCE(vm.role, '') IN ('owner', 'admin')
              OR COALESCE(r.builtin_key, '') IN ('owner', 'admin')
            )
        ) AS can_manage
      `,
      [vaultId, userId],
    );
    return Boolean(rows[0]?.can_manage);
  }
}

export interface ItemRecord {
  id: string;
  vaultId: string;
  encryptedData: Uint8Array;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface DeviceRecord {
  id: string;
  userId: string;
  deviceFingerprint: string;
  deviceName: string;
  devicePublicKey: string;
  deviceShare: Uint8Array | null;
  platform: string;
  osName: string;
  osVersion: string;
  appVersion: string;
  clientType: string;
  userAgent: string;
  ipFirst: string;
  ipLast: string;
  status: "trusted" | "pending" | "revoked" | "blocked";
  createdAt: string;
  lastSeenAt: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  revokedAt: string | null;
  blockedUntil: string | null;
}

export interface DeviceApprovalState {
  kind:
    | "approved"
    | "rejected"
    | "expired"
    | "already_trusted"
    | "already_revoked"
    | "not_found"
    | "access_denied"
    | "share_required";
  device: DeviceRecord | null;
}

async function deleteSessionsForDevices(
  db: Pick<QueryExecutor, "query">,
  deviceIds: string[],
  options?: { exceptTokenHash?: string },
): Promise<void> {
  const ids = [...new Set(deviceIds.filter((id) => id.length > 0))];
  if (ids.length === 0) {
    return;
  }
  const exceptTokenHash = options?.exceptTokenHash?.trim();
  if (exceptTokenHash) {
    await db.query(
      `DELETE FROM sessions WHERE device_id = ANY($1::bigint[]) AND token_hash IS DISTINCT FROM $2`,
      [ids, exceptTokenHash],
    );
    return;
  }
  await db.query(`DELETE FROM sessions WHERE device_id = ANY($1::bigint[])`, [ids]);
}

/** Presented public key does not match the trusted device that already owns this fingerprint. */
export class TrustedDeviceKeyConflictError extends Error {
  readonly deviceId: string;

  constructor(deviceId: string) {
    super("trusted device keys cannot be replaced");
    this.name = "TrustedDeviceKeyConflictError";
    this.deviceId = deviceId;
  }
}

/**
 * Cap on `devices.status = 'pending'` rows for one account.
 * Trusted, blocked, and revoked rows do not count. Replacing the pending row
 * for a fingerprint that already has one does not consume another slot.
 */
export const MAX_PENDING_DEVICES_PER_ACCOUNT = 20;

/** Account already has {@link MAX_PENDING_DEVICES_PER_ACCOUNT} pending device rows. */
export class PendingDeviceLimitError extends Error {
  readonly limit: number;

  constructor(limit: number = MAX_PENDING_DEVICES_PER_ACCOUNT) {
    super("pending device limit reached");
    this.name = "PendingDeviceLimitError";
    this.limit = limit;
  }
}

/**
 * A pending recovery binding already belongs to another session.
 * The caller must not reuse or attach to that row.
 */
export class PendingRecoveryBindingSessionError extends Error {
  constructor() {
    super("pending recovery binding belongs to another session");
    this.name = "PendingRecoveryBindingSessionError";
  }
}

function sameSessionId(left: string, right: string): boolean {
  if (left === right) {
    return true;
  }
  if (!/^\d+$/.test(left) || !/^\d+$/.test(right)) {
    return false;
  }
  try {
    return BigInt(left) === BigInt(right);
  } catch {
    return false;
  }
}

function pendingRowOwnedBySession(
  creatingSessionId: string | null | undefined,
  callerSessionId: string | undefined,
): boolean {
  const owner = creatingSessionId?.trim() ?? "";
  if (owner.length === 0) {
    return true;
  }
  const caller = callerSessionId?.trim() ?? "";
  if (caller.length === 0) {
    return false;
  }
  return sameSessionId(owner, caller);
}

/**
 * Drop pending rows for this fingerprint whose public key differs and that this
 * session may replace. Rows owned by another session are left alone so the
 * caller gets its own pending row instead of attaching to theirs.
 * Sessions on replaced rows are deleted first: removing the device would only
 * detach them (`sessions.device_id` is `ON DELETE SET NULL`). The caller's
 * session is left so that delete detaches it and register can bind the new row.
 * Returns whether a same-key pending row was kept, and how many other pending rows were removed.
 */
async function replacePendingRowsForFingerprint(
  tx: Pick<QueryExecutor, "query">,
  input: {
    userId: string;
    deviceFingerprint: string;
    devicePublicKey: string;
    preserveSessionTokenHash?: string;
    creatingSessionId?: string;
  },
): Promise<{ keptSameKey: boolean; removed: number; foreignSameKey: boolean }> {
  const pending = await tx.query<{
    id: string;
    device_public_key: string;
    creating_session_id: string | null;
  }>(
    `
      SELECT id, device_public_key, creating_session_id::text AS creating_session_id
      FROM devices
      WHERE user_id = $1::bigint
        AND device_fingerprint = $2
        AND status = 'pending'
      FOR UPDATE
    `,
    [input.userId, input.deviceFingerprint],
  );
  const nextKey = input.devicePublicKey.trim();
  const sameKeyRows = pending.filter((row) => row.device_public_key.trim() === nextKey);
  const foreignSameKey = sameKeyRows.some(
    (row) => !pendingRowOwnedBySession(row.creating_session_id, input.creatingSessionId),
  );
  const keptSameKey =
    !foreignSameKey &&
    sameKeyRows.some((row) =>
      pendingRowOwnedBySession(row.creating_session_id, input.creatingSessionId),
    );
  const doomed = pending
    .filter((row) => row.device_public_key.trim() !== nextKey)
    .filter((row) => pendingRowOwnedBySession(row.creating_session_id, input.creatingSessionId))
    .map((row) => row.id);
  await deleteSessionsForDevices(tx, doomed, {
    exceptTokenHash: input.preserveSessionTokenHash,
  });
  if (doomed.length > 0) {
    await tx.query(
      `
        DELETE FROM devices
        WHERE id = ANY($1::bigint[])
          AND user_id = $2::bigint
          AND status = 'pending'
      `,
      [doomed, input.userId],
    );
  }
  return { keptSameKey, removed: doomed.length, foreignSameKey };
}

/**
 * Reject another pending insert once the account is at the cap.
 * The first device on an account is trusted, so a miss with no trusted row
 * does not consume a pending slot.
 */
async function assertCanInsertPendingDevice(
  tx: Pick<QueryExecutor, "query">,
  userId: string,
  options?: { trustedDeviceKnown?: boolean },
): Promise<void> {
  const rows = await tx.query<{ pending_n: string; trusted_n: string }>(
    `
      SELECT
        COUNT(*) FILTER (WHERE status = 'pending')::text AS pending_n,
        COUNT(*) FILTER (WHERE status = 'trusted')::text AS trusted_n
      FROM devices
      WHERE user_id = $1::bigint
    `,
    [userId],
  );
  const pending = Number(rows[0]?.pending_n ?? 0);
  const trusted = Number(rows[0]?.trusted_n ?? 0);
  const accountHasTrusted = options?.trustedDeviceKnown === true || trusted > 0;
  if (accountHasTrusted && pending >= MAX_PENDING_DEVICES_PER_ACCOUNT) {
    throw new PendingDeviceLimitError(MAX_PENDING_DEVICES_PER_ACCOUNT);
  }
}

function sameDeviceId(left: string, right: string): boolean {
  if (left === right) {
    return true;
  }
  if (!/^\d+$/.test(left) || !/^\d+$/.test(right)) {
    return false;
  }
  try {
    return BigInt(left) === BigInt(right);
  } catch {
    return false;
  }
}

export class DevicesRepository {
  private readonly db: QueryExecutor & {
    transaction<T>(fn: (tx: QueryExecutor) => Promise<T>): Promise<T>;
  };

  constructor(
    db: QueryExecutor & {
      transaction<T>(fn: (tx: QueryExecutor) => Promise<T>): Promise<T>;
    },
  ) {
    this.db = db;
  }

  /**
   * Rebind the user's only trusted device to a new fingerprint/public key
   * and keep device_share. Returns null, without writing, when reclaim
   * preconditions are not met.
   */
  async reclaimSoleTrusted(input: {
    userId: string;
    deviceFingerprint: string;
    deviceName: string;
    devicePublicKey: string;
    platform: string;
    osName: string;
    osVersion: string;
    appVersion: string;
    clientType: string;
    userAgent: string;
    requestIp: string;
    now: string;
    /** Id of the trusted row the caller claims to be rebinding. */
    previousDeviceId: string;
    /** Stored fingerprint the caller claims belongs to that row. */
    previousDeviceFingerprint: string;
    /** Device id bound to the caller's session, when the session has one. */
    sessionDeviceId: string;
  }): Promise<DeviceRecord | null> {
    return withUserDeviceLock(input.userId, () => this.db.transaction(async (tx) => {
      await lockUserDevices(tx, input.userId);
      const trusted = await tx.query<{
        id: string;
        device_fingerprint: string;
        client_type: string;
      }>(
        `
          SELECT id, device_fingerprint, client_type
          FROM devices
          WHERE user_id = $1::bigint AND status = 'trusted'
          FOR UPDATE
        `,
        [input.userId],
      );
      if (trusted.length !== 1) {
        return null;
      }
      const current = trusted[0];
      if (!current) {
        return null;
      }
      const previousDeviceId = input.previousDeviceId.trim();
      const sessionDeviceId = input.sessionDeviceId.trim();
      const previousFingerprint = input.previousDeviceFingerprint.trim().toLowerCase();
      const storedFingerprint = current.device_fingerprint.trim().toLowerCase();
      if (
        previousDeviceId === "" ||
        sessionDeviceId === "" ||
        previousFingerprint === "" ||
        !sameDeviceId(previousDeviceId, current.id) ||
        !sameDeviceId(sessionDeviceId, current.id) ||
        previousFingerprint !== storedFingerprint ||
        !canReclaimSoleTrustedDevice({
          storedFingerprint: current.device_fingerprint,
          storedClientType: current.client_type,
          nextFingerprint: input.deviceFingerprint,
          nextClientType: input.clientType,
        })
      ) {
        return null;
      }

      // Drop conflicting pending/revoked rows that would block fingerprint uniqueness.
      await tx.query(
        `
          DELETE FROM devices
          WHERE user_id = $1::bigint
            AND device_fingerprint = $2
            AND status <> 'trusted'
        `,
        [input.userId, input.deviceFingerprint],
      );

      const rows = await tx.query<{
        id: string;
        user_id: string;
        device_fingerprint: string;
        device_name: string;
        device_public_key: string;
        device_share: Buffer;
        platform: string;
        os_name: string;
        os_version: string;
        app_version: string;
        client_type: string;
        user_agent: string;
        ip_first: string;
        ip_last: string;
        status: "trusted" | "pending" | "revoked";
        created_at: string | Date;
        last_seen_at: string | Date | null;
        approved_by: string | null;
        approved_at: string | Date | null;
        rejected_at: string | Date | null;
        rejection_reason: string | null;
        revoked_at: string | Date | null;
      }>(
        `
          UPDATE devices
          SET
            device_fingerprint = $2,
            device_public_key = $3,
            device_name = $4,
            platform = $5,
            os_name = $6,
            os_version = $7,
            app_version = $8,
            client_type = $9,
            user_agent = $10,
            ip_last = $11,
            last_seen_at = $12::timestamptz,
            rejected_at = NULL,
            rejection_reason = NULL,
            revoked_at = NULL
          WHERE user_id = $1::bigint
            AND id = $13::bigint
            AND status = 'trusted'
          RETURNING
            id,
            user_id,
            device_fingerprint,
            device_name,
            device_public_key,
            device_share,
            platform,
            os_name,
            os_version,
            app_version,
            client_type,
            user_agent,
            ip_first,
            ip_last,
            status,
            created_at,
            last_seen_at,
            approved_by,
            approved_at,
            rejected_at,
            rejection_reason,
            revoked_at
        `,
        [
          input.userId,
          input.deviceFingerprint,
          input.devicePublicKey,
          input.deviceName,
          input.platform,
          input.osName,
          input.osVersion,
          input.appVersion,
          input.clientType,
          input.userAgent,
          input.requestIp,
          input.now,
          current.id,
        ],
      );

      return rows[0] ? mapDevice(rows[0]) : null;
    }));
  }

  /**
   * After master-password recovery on a fresh browser: revoke all other trusted
   * devices and upsert this fingerprint as the sole trusted device with a new B.
   */
  async claimTrustedAfterRecovery(input: {
    userId: string;
    deviceFingerprint: string;
    deviceName: string;
    devicePublicKey: string;
    deviceShare: Uint8Array;
    platform: string;
    osName: string;
    osVersion: string;
    appVersion: string;
    clientType: string;
    userAgent: string;
    requestIp: string;
    now: string;
  }): Promise<DeviceRecord> {
    return withUserDeviceLock(input.userId, () => this.db.transaction(async (tx) => {
      await lockUserDevices(tx, input.userId);
      const revokedDevices = await tx.query<{ id: string }>(
        `
          UPDATE devices
          SET
            status = 'revoked',
            revoked_at = $2::timestamptz,
            device_share = NULL
          WHERE user_id = $1::bigint
            AND status = 'trusted'
            AND device_fingerprint <> $3
          RETURNING id
        `,
        [input.userId, input.now, input.deviceFingerprint],
      );
      await deleteSessionsForDevices(
        tx,
        revokedDevices.map((row) => row.id),
      );

      await tx.query(
        `
          DELETE FROM devices
          WHERE user_id = $1::bigint
            AND device_fingerprint = $2
            AND status <> 'trusted'
        `,
        [input.userId, input.deviceFingerprint],
      );

      const existing = await tx.query<{ id: string }>(
        `
          SELECT id FROM devices
          WHERE user_id = $1::bigint AND device_fingerprint = $2 AND status = 'trusted'
          LIMIT 1
        `,
        [input.userId, input.deviceFingerprint],
      );

      if (existing[0]) {
        const rows = await tx.query<{
          id: string;
          user_id: string;
          device_fingerprint: string;
          device_name: string;
          device_public_key: string;
          device_share: Buffer;
          platform: string;
          os_name: string;
          os_version: string;
          app_version: string;
          client_type: string;
          user_agent: string;
          ip_first: string;
          ip_last: string;
          status: "trusted" | "pending" | "revoked";
          created_at: string | Date;
          last_seen_at: string | Date | null;
          approved_by: string | null;
          approved_at: string | Date | null;
          rejected_at: string | Date | null;
          rejection_reason: string | null;
          revoked_at: string | Date | null;
        }>(
          `
            UPDATE devices
            SET
              device_public_key = $3,
              device_name = $4,
              device_share = $5,
              platform = $6,
              os_name = $7,
              os_version = $8,
              app_version = $9,
              client_type = $10,
              user_agent = $11,
              ip_last = $12,
              last_seen_at = $13::timestamptz,
              status = 'trusted',
              rejected_at = NULL,
              rejection_reason = NULL,
              revoked_at = NULL
            WHERE id = $1 AND user_id = $2::bigint
            RETURNING
              id, user_id, device_fingerprint, device_name, device_public_key, device_share,
              platform, os_name, os_version, app_version, client_type, user_agent,
              ip_first, ip_last, status, created_at, last_seen_at, approved_by, approved_at,
              rejected_at, rejection_reason, revoked_at
          `,
          [
            existing[0].id,
            input.userId,
            input.devicePublicKey,
            input.deviceName,
            Buffer.from(input.deviceShare),
            input.platform,
            input.osName,
            input.osVersion,
            input.appVersion,
            input.clientType,
            input.userAgent,
            input.requestIp,
            input.now,
          ],
        );
        return mapDevice(rows[0]!);
      }

      const id = (await import("../entity-id.ts")).generateEntityId();
      const rows = await tx.query<{
        id: string;
        user_id: string;
        device_fingerprint: string;
        device_name: string;
        device_public_key: string;
        device_share: Buffer;
        platform: string;
        os_name: string;
        os_version: string;
        app_version: string;
        client_type: string;
        user_agent: string;
        ip_first: string;
        ip_last: string;
        status: "trusted" | "pending" | "revoked";
        created_at: string | Date;
        last_seen_at: string | Date | null;
        approved_by: string | null;
        approved_at: string | Date | null;
        rejected_at: string | Date | null;
        rejection_reason: string | null;
        revoked_at: string | Date | null;
      }>(
        `
          INSERT INTO devices (
            id, user_id, device_fingerprint, device_name, device_public_key, device_share,
            platform, os_name, os_version, app_version, client_type, user_agent,
            ip_first, ip_last, status, created_at, last_seen_at, approved_at
          ) VALUES (
            $1, $2::bigint, $3, $4, $5, $6,
            $7, $8, $9, $10, $11, $12,
            $13, $13, 'trusted', $14::timestamptz, $14::timestamptz, $14::timestamptz
          )
          RETURNING
            id, user_id, device_fingerprint, device_name, device_public_key, device_share,
            platform, os_name, os_version, app_version, client_type, user_agent,
            ip_first, ip_last, status, created_at, last_seen_at, approved_by, approved_at,
            rejected_at, rejection_reason, revoked_at
        `,
        [
          id,
          input.userId,
          input.deviceFingerprint,
          input.deviceName,
          input.devicePublicKey,
          Buffer.from(input.deviceShare),
          input.platform,
          input.osName,
          input.osVersion,
          input.appVersion,
          input.clientType,
          input.userAgent,
          input.requestIp,
          input.now,
        ],
      );
      return mapDevice(rows[0]!);
    }));
  }

  async registerOrUpdate(input: {
    userId: string;
    deviceFingerprint: string;
    deviceName: string;
    devicePublicKey: string;
    deviceShare: Uint8Array;
    platform: string;
    osName: string;
    osVersion: string;
    appVersion: string;
    clientType: string;
    userAgent: string;
    requestIp: string;
    now: string;
    /**
     * Recovery restore on a browser that lost its signing key. Insert a pending
     * row for the new public key without changing the trusted row. A previous
     * pending row for this fingerprint with a different public key is replaced
     * when owned by this session.
     */
    allowPendingAlongsideTrusted?: boolean;
    /**
     * Token hash of the caller. Sessions on a replaced pending row are deleted
     * except this one, which the device delete detaches so register can bind it.
     */
    preserveSessionTokenHash?: string;
    /**
     * Session that owns a pending recovery binding. Required when
     * `allowPendingAlongsideTrusted` is set so another session cannot reuse the row.
     */
    creatingSessionId?: string;
  }): Promise<DeviceRecord & { sendApprovalEmail: boolean; created: boolean }> {
    try {
      return await withUserDeviceLock(input.userId, () => this.db.transaction(async (tx) => {
      await lockUserDevices(tx, input.userId);
      // Serialize parallel registers of the same fingerprint so only one approval email is sent.
      await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
        `okkey-device-register:${input.userId}:${input.deviceFingerprint}`,
      ]);
      // Prefer upsert by fingerprint so the same browser (structured id) does not spawn
      // a second row when the local device public key was regenerated.
      const existingByFingerprint = await tx.query<{
        id: string;
        user_id: string;
        device_fingerprint: string;
        device_name: string;
        device_public_key: string;
        device_share: Buffer;
        platform: string;
        os_name: string;
        os_version: string;
        app_version: string;
        client_type: string;
        user_agent: string;
        ip_first: string;
        ip_last: string;
        status: "trusted" | "pending" | "revoked" | "blocked";
        created_at: string | Date;
        last_seen_at: string | Date | null;
        approved_by: string | null;
        approved_at: string | Date | null;
        rejected_at: string | Date | null;
        rejection_reason: string | null;
        revoked_at: string | Date | null;
        blocked_until: string | Date | null;
      }>(
        `
          SELECT
            id,
            user_id,
            device_fingerprint,
            device_name,
            device_public_key,
            device_share,
            platform,
            os_name,
            os_version,
            app_version,
            client_type,
            user_agent,
            ip_first,
            ip_last,
            status,
            created_at,
            last_seen_at,
            approved_by,
            approved_at,
            rejected_at,
            rejection_reason,
            revoked_at,
            blocked_until
          FROM devices
          WHERE user_id = $1::bigint
            AND device_fingerprint = $2
            AND status IN ('trusted', 'pending', 'blocked')
          ORDER BY
            CASE WHEN status = 'trusted' THEN 0 ELSE 1 END,
            COALESCE(last_seen_at, created_at) DESC
          LIMIT 1
        `,
        [input.userId, input.deviceFingerprint],
      );

      if (existingByFingerprint[0]) {
        const current = existingByFingerprint[0];
        if (current.status === "blocked") {
          if (current.blocked_until === null) {
            return { ...mapDevice(current), sendApprovalEmail: false, created: false };
          }
          const blockedUntilMs =
            current.blocked_until instanceof Date
              ? current.blocked_until.getTime()
              : new Date(current.blocked_until).getTime();
          if (blockedUntilMs > new Date(input.now).getTime()) {
            return { ...mapDevice(current), sendApprovalEmail: false, created: false };
          }
        }
        if (current.status === "trusted") {
          if (current.device_public_key.trim() !== input.devicePublicKey.trim()) {
            if (!input.allowPendingAlongsideTrusted) {
              throw new TrustedDeviceKeyConflictError(current.id);
            }
            const creatingSessionId = input.creatingSessionId?.trim() ?? "";
            if (creatingSessionId.length === 0) {
              throw new PendingRecoveryBindingSessionError();
            }
            const replaced = await replacePendingRowsForFingerprint(tx, {
              userId: input.userId,
              deviceFingerprint: input.deviceFingerprint,
              devicePublicKey: input.devicePublicKey,
              preserveSessionTokenHash: input.preserveSessionTokenHash,
              creatingSessionId,
            });
            if (replaced.foreignSameKey) {
              throw new PendingRecoveryBindingSessionError();
            }
            // Replacing an existing pending row does not consume another slot,
            // including when the account is already at the cap.
            if (!replaced.keptSameKey && replaced.removed === 0) {
              await assertCanInsertPendingDevice(tx, input.userId, {
                trustedDeviceKnown: true,
              });
            }
            const siblingId = generateEntityId();
            const sibling = await tx.query<{
              id: string;
              user_id: string;
              device_fingerprint: string;
              device_name: string;
              device_public_key: string;
              device_share: Buffer;
              platform: string;
              os_name: string;
              os_version: string;
              app_version: string;
              client_type: string;
              user_agent: string;
              ip_first: string;
              ip_last: string;
              status: "trusted" | "pending" | "revoked" | "blocked";
              created_at: string | Date;
              last_seen_at: string | Date | null;
              approved_by: string | null;
              approved_at: string | Date | null;
              rejected_at: string | Date | null;
              rejection_reason: string | null;
              revoked_at: string | Date | null;
              inserted: boolean;
            }>(
              `
                INSERT INTO devices (
                  id,
                  user_id,
                  device_fingerprint,
                  device_name,
                  device_public_key,
                  device_share,
                  platform,
                  os_name,
                  os_version,
                  app_version,
                  client_type,
                  user_agent,
                  ip_first,
                  ip_last,
                  status,
                  created_at,
                  creating_session_id
                )
                VALUES (
                  $1,
                  $2::bigint,
                  $3,
                  $4,
                  $5,
                  $6,
                  $7,
                  $8,
                  $9,
                  $10,
                  $11,
                  $12,
                  $13,
                  $13,
                  'pending',
                  $14::timestamptz,
                  $15::bigint
                )
                ON CONFLICT (user_id, device_fingerprint, device_public_key)
                DO UPDATE SET
                  device_name = EXCLUDED.device_name,
                  platform = EXCLUDED.platform,
                  os_name = EXCLUDED.os_name,
                  os_version = EXCLUDED.os_version,
                  app_version = EXCLUDED.app_version,
                  client_type = EXCLUDED.client_type,
                  user_agent = EXCLUDED.user_agent,
                  ip_last = EXCLUDED.ip_last,
                  status = CASE
                    WHEN devices.status = 'revoked' THEN 'pending'
                    ELSE devices.status
                  END,
                  creating_session_id = COALESCE(
                    devices.creating_session_id,
                    EXCLUDED.creating_session_id
                  )
                WHERE devices.status <> 'trusted'
                  AND (
                    devices.creating_session_id IS NULL
                    OR devices.creating_session_id = EXCLUDED.creating_session_id
                  )
                RETURNING
                  id,
                  user_id,
                  device_fingerprint,
                  device_name,
                  device_public_key,
                  device_share,
                  platform,
                  os_name,
                  os_version,
                  app_version,
                  client_type,
                  user_agent,
                  ip_first,
                  ip_last,
                  status,
                  created_at,
                  last_seen_at,
                  approved_by,
                  approved_at,
                  rejected_at,
                  rejection_reason,
                  revoked_at,
                  (xmax = 0) AS inserted
              `,
              [
                siblingId,
                input.userId,
                input.deviceFingerprint,
                input.deviceName,
                input.devicePublicKey,
                Buffer.from(input.deviceShare),
                input.platform,
                input.osName,
                input.osVersion,
                input.appVersion,
                input.clientType,
                input.userAgent,
                input.requestIp,
                input.now,
                creatingSessionId,
              ],
            );
            const row = sibling[0];
            if (!row) {
              throw new PendingRecoveryBindingSessionError();
            }
            if (row.status === "trusted") {
              throw new TrustedDeviceKeyConflictError(current.id);
            }
            return {
              ...mapDevice(row),
              sendApprovalEmail: false,
              created: row.inserted === true,
            };
          }
          const storedShare = current.device_share as Buffer | null;
          if (storedShare == null) {
            const filled = await tx.query<{
              id: string;
              user_id: string;
              device_fingerprint: string;
              device_name: string;
              device_public_key: string;
              device_share: Buffer | null;
              platform: string;
              os_name: string;
              os_version: string;
              app_version: string;
              client_type: string;
              user_agent: string;
              ip_first: string;
              ip_last: string;
              status: "trusted" | "pending" | "revoked" | "blocked";
              created_at: string | Date;
              last_seen_at: string | Date | null;
              approved_by: string | null;
              approved_at: string | Date | null;
              rejected_at: string | Date | null;
              rejection_reason: string | null;
              revoked_at: string | Date | null;
              blocked_until: string | Date | null;
            }>(
              `
                UPDATE devices
                SET
                  device_share = $3,
                  last_seen_at = $4::timestamptz,
                  ip_last = $5
                WHERE id = $1
                  AND user_id = $2::bigint
                  AND status = 'trusted'
                  AND device_share IS NULL
                RETURNING
                  id,
                  user_id,
                  device_fingerprint,
                  device_name,
                  device_public_key,
                  device_share,
                  platform,
                  os_name,
                  os_version,
                  app_version,
                  client_type,
                  user_agent,
                  ip_first,
                  ip_last,
                  status,
                  created_at,
                  last_seen_at,
                  approved_by,
                  approved_at,
                  rejected_at,
                  rejection_reason,
                  revoked_at,
                  blocked_until
              `,
              [
                current.id,
                input.userId,
                Buffer.from(input.deviceShare),
                input.now,
                input.requestIp,
              ],
            );
            if (filled[0]) {
              return {
                ...mapDevice(filled[0]),
                sendApprovalEmail: false,
                created: false,
              };
            }
          }
          await tx.query(
            `
              UPDATE devices
              SET last_seen_at = $3::timestamptz, ip_last = $4
              WHERE id = $1 AND user_id = $2::bigint AND status = 'trusted'
            `,
            [current.id, input.userId, input.now, input.requestIp],
          );
          return {
            ...mapDevice({
              ...current,
              last_seen_at: input.now,
              ip_last: input.requestIp,
            }),
            sendApprovalEmail: false,
            created: false,
          };
        }
        const hasOtherTrusted = await tx.query<{ n: string }>(
          `
            SELECT COUNT(*)::text AS n
            FROM devices
            WHERE user_id = $1::bigint
              AND status = 'trusted'
              AND id <> $2
          `,
          [input.userId, current.id],
        );
        const otherTrusted = Number(hasOtherTrusted[0]?.n ?? 0) > 0;
        const nextStatus =
          current.status === "trusted" ? "trusted" : otherTrusted ? "pending" : "trusted";

        const updated = await tx.query<{
          id: string;
          user_id: string;
          device_fingerprint: string;
          device_name: string;
          device_public_key: string;
          device_share: Buffer;
          platform: string;
          os_name: string;
          os_version: string;
          app_version: string;
          client_type: string;
          user_agent: string;
          ip_first: string;
          ip_last: string;
          status: "trusted" | "pending" | "revoked" | "blocked";
          created_at: string | Date;
          last_seen_at: string | Date | null;
          approved_by: string | null;
          approved_at: string | Date | null;
          rejected_at: string | Date | null;
          rejection_reason: string | null;
          revoked_at: string | Date | null;
          blocked_until: string | Date | null;
        }>(
          `
            UPDATE devices
            SET
              device_public_key = $3,
              device_share = $4,
              device_name = $5,
              platform = $6,
              os_name = $7,
              os_version = $8,
              app_version = $9,
              client_type = $10,
              user_agent = $11,
              status = $12,
              approved_at = CASE
                WHEN $12 = 'trusted' AND status <> 'trusted' THEN $13::timestamptz
                WHEN $12 = 'trusted' THEN COALESCE(approved_at, $13::timestamptz)
                ELSE approved_at
              END,
              last_seen_at = CASE
                WHEN $12 = 'trusted' THEN $13::timestamptz
                ELSE last_seen_at
              END,
              ip_last = CASE
                WHEN $12 = 'trusted' THEN $14
                ELSE ip_last
              END,
              rejected_at = CASE WHEN $12 = 'trusted' THEN NULL ELSE rejected_at END,
              rejection_reason = CASE WHEN $12 = 'trusted' THEN NULL ELSE rejection_reason END,
              revoked_at = CASE WHEN $12 = 'trusted' THEN NULL ELSE revoked_at END,
              blocked_until = NULL
            WHERE id = $1
              AND user_id = $2
            RETURNING
              id,
              user_id,
              device_fingerprint,
              device_name,
              device_public_key,
              device_share,
              platform,
              os_name,
              os_version,
              app_version,
              client_type,
              user_agent,
              ip_first,
              ip_last,
              status,
              created_at,
              last_seen_at,
              approved_by,
              approved_at,
              rejected_at,
              rejection_reason,
              revoked_at,
              blocked_until
          `,
          [
            current.id,
            input.userId,
            input.devicePublicKey,
            Buffer.from(input.deviceShare),
            input.deviceName,
            input.platform,
            input.osName,
            input.osVersion,
            input.appVersion,
            input.clientType,
            input.userAgent,
            nextStatus,
            input.now,
            input.requestIp,
          ],
        );
        const updatedDevice = mapDevice(updated[0]);
        return {
          ...updatedDevice,
          sendApprovalEmail:
            updatedDevice.status === "pending" && current.status !== "pending",
          created: false,
        };
      }

      await assertCanInsertPendingDevice(tx, input.userId);

      const id = generateEntityId();
      const rows = await tx.query<{
        id: string;
        user_id: string;
        device_fingerprint: string;
        device_name: string;
        device_public_key: string;
        device_share: Buffer;
        platform: string;
        os_name: string;
        os_version: string;
        app_version: string;
        client_type: string;
        user_agent: string;
        ip_first: string;
        ip_last: string;
        status: "trusted" | "pending" | "revoked";
        created_at: string | Date;
        last_seen_at: string | Date | null;
        approved_by: string | null;
        approved_at: string | Date | null;
        rejected_at: string | Date | null;
        rejection_reason: string | null;
        revoked_at: string | Date | null;
      }>(
        `
          INSERT INTO devices (
            id,
            user_id,
            device_fingerprint,
            device_name,
            device_public_key,
            device_share,
            platform,
            os_name,
            os_version,
            app_version,
            client_type,
            user_agent,
            ip_first,
            ip_last,
            status,
            last_seen_at,
            revoked_at
          )
          VALUES (
            $1,
            $2,
            $3,
            $4,
            $5,
            $6,
            $7,
            $8,
            $9,
            $10,
            $11,
            $12,
            $13,
            $13,
            CASE
              WHEN EXISTS (
                SELECT 1
                FROM devices AS existing
                WHERE existing.user_id = $2::bigint
                  AND existing.status = 'trusted'
              ) THEN 'pending'
              ELSE 'trusted'
            END,
            CASE
              WHEN EXISTS (
                SELECT 1
                FROM devices AS existing
                WHERE existing.user_id = $2::bigint
                  AND existing.status = 'trusted'
              ) THEN NULL
              ELSE $14::timestamptz
            END,
            NULL
          )
          ON CONFLICT (user_id, device_fingerprint, device_public_key)
          DO UPDATE SET
            device_share = EXCLUDED.device_share,
            device_name = EXCLUDED.device_name,
            platform = EXCLUDED.platform,
            os_name = EXCLUDED.os_name,
            os_version = EXCLUDED.os_version,
            app_version = EXCLUDED.app_version,
            client_type = EXCLUDED.client_type,
            user_agent = EXCLUDED.user_agent,
            status = CASE
              WHEN devices.status = 'trusted' THEN 'trusted'
              WHEN NOT EXISTS (
                SELECT 1
                FROM devices AS other
                WHERE other.user_id = devices.user_id
                  AND other.status = 'trusted'
                  AND other.id <> devices.id
              ) THEN 'trusted'
              ELSE 'pending'
            END,
            created_at = CASE
              WHEN devices.status = 'trusted' THEN devices.created_at
              ELSE $14::timestamptz
            END,
            approved_by = CASE
              WHEN devices.status = 'trusted' THEN devices.approved_by
              ELSE NULL
            END,
            approved_at = CASE
              WHEN devices.status = 'trusted' THEN devices.approved_at
              WHEN NOT EXISTS (
                SELECT 1
                FROM devices AS other
                WHERE other.user_id = devices.user_id
                  AND other.status = 'trusted'
                  AND other.id <> devices.id
              ) THEN $14::timestamptz
              ELSE NULL
            END,
            rejected_at = CASE
              WHEN devices.status = 'trusted' THEN devices.rejected_at
              ELSE NULL
            END,
            rejection_reason = CASE
              WHEN devices.status = 'trusted' THEN devices.rejection_reason
              ELSE NULL
            END,
            revoked_at = CASE
              WHEN devices.status = 'trusted' THEN devices.revoked_at
              ELSE NULL
            END,
            last_seen_at = CASE
              WHEN devices.status = 'trusted' THEN $14::timestamptz
              WHEN NOT EXISTS (
                SELECT 1
                FROM devices AS other
                WHERE other.user_id = devices.user_id
                  AND other.status = 'trusted'
                  AND other.id <> devices.id
              ) THEN $14::timestamptz
              ELSE devices.last_seen_at
            END,
            ip_last = CASE
              WHEN devices.status = 'trusted' THEN EXCLUDED.ip_last
              ELSE EXCLUDED.ip_last
            END
          RETURNING
            id,
            user_id,
            device_fingerprint,
            device_name,
            device_public_key,
            device_share,
            platform,
            os_name,
            os_version,
            app_version,
            client_type,
            user_agent,
            ip_first,
            ip_last,
            status,
            created_at,
            last_seen_at,
            approved_by,
            approved_at,
            rejected_at,
            rejection_reason,
            revoked_at
        `,
        [
          id,
          input.userId,
          input.deviceFingerprint,
          input.deviceName,
          input.devicePublicKey,
          Buffer.from(input.deviceShare),
          input.platform,
          input.osName,
          input.osVersion,
          input.appVersion,
          input.clientType,
          input.userAgent,
          input.requestIp,
          input.now,
        ],
      );

      const inserted = mapDevice(rows[0]);
      return {
        ...inserted,
        sendApprovalEmail: inserted.status === "pending",
        created: true,
      };
      }));
    } catch (error) {
      if (
        error instanceof TrustedDeviceKeyConflictError ||
        error instanceof PendingDeviceLimitError ||
        error instanceof PendingRecoveryBindingSessionError
      ) {
        throw error;
      }
      throw toUniqueError(error);
    }
  }

  /**
   * Share of the trusted device bound to the session. Does not search by fingerprint.
   * `null` means the device is missing. `{ share: null }` means the row is trusted
   * and its stored share was cleared.
   */
  async findTrustedDeviceShareById(
    userId: string,
    deviceId: string,
  ): Promise<{ share: Uint8Array | null } | null> {
    const rows = await this.db.query<{ device_share: Buffer | null }>(
      `
        SELECT device_share
        FROM devices
        WHERE id = $1
          AND user_id = $2::bigint
          AND status = 'trusted'
        LIMIT 1
      `,
      [deviceId, userId],
    );
    if (rows.length === 0) {
      return null;
    }
    const share = rows[0]?.device_share;
    return { share: share ? Uint8Array.from(share) : null };
  }

  /** Stored share bytes for every device of the user, including pending rows. */
  async listDeviceShares(userId: string): Promise<Uint8Array[]> {
    const rows = await this.db.query<{ device_share: Buffer }>(
      `
        SELECT device_share
        FROM devices
        WHERE user_id = $1::bigint
          AND device_share IS NOT NULL
      `,
      [userId],
    );
    return rows.map((row) => Uint8Array.from(row.device_share));
  }

  /**
   * Mark a pending device trusted with the share the client unwrapped locally
   * (passkey) or with a plugin-supplied hybrid share-B envelope
   * (`approvalMethod: "plugin"`). Does not read or copy any other row's
   * device_share. Callers must not pass the registration placeholder.
   */
  async approvePendingWithClientShare(input: {
    userId: string;
    deviceId: string;
    deviceShare: Uint8Array;
    now: string;
    /** Pending rows created before this instant are expired. */
    pendingCreatedBefore: string;
    /**
     * How this trust was granted. Defaults to `passkey` (PRF unwrap path).
     * `plugin` is enterprise `onDevicePendingApproval` auto-approve.
     */
    approvalMethod?: "passkey" | "plugin";
  }): Promise<"approved" | "not_found" | "not_pending" | "expired"> {
    const approvalMethod = input.approvalMethod === "plugin" ? "plugin" : "passkey";
    return withUserDeviceLock(input.userId, () => this.db.transaction(async (tx) => {
      await lockUserDevices(tx, input.userId);
      const rows = await tx.query<{
        user_id: string;
        status: string;
        created_at: string | Date;
      }>(
        `
          SELECT user_id, status, created_at
          FROM devices
          WHERE id = $1
          FOR UPDATE
        `,
        [input.deviceId],
      );
      const current = rows[0];
      if (!current || current.user_id !== input.userId) {
        return "not_found";
      }
      if (current.status !== "pending") {
        return "not_pending";
      }
      if (new Date(current.created_at).getTime() < new Date(input.pendingCreatedBefore).getTime()) {
        await tx.query(
          `
            UPDATE devices
            SET
              status = 'revoked',
              rejected_at = COALESCE(rejected_at, $2::timestamptz),
              rejection_reason = COALESCE(rejection_reason, 'approval expired'),
              revoked_at = COALESCE(revoked_at, $2::timestamptz),
              device_share = NULL
            WHERE id = $1
          `,
          [input.deviceId, input.now],
        );
        await deleteSessionsForDevices(tx, [input.deviceId]);
        return "expired";
      }
      const updated = await tx.query<{ id: string }>(
        `
          UPDATE devices
          SET
            status = 'trusted',
            device_share = $4,
            approval_method = $5,
            approved_by = $2,
            approved_at = $3::timestamptz,
            last_seen_at = $3::timestamptz,
            rejected_at = NULL,
            rejection_reason = NULL,
            revoked_at = NULL
          WHERE id = $1
            AND user_id = $2::bigint
            AND status = 'pending'
          RETURNING id
        `,
        [input.deviceId, input.userId, input.now, Buffer.from(input.deviceShare), approvalMethod],
      );
      return updated[0] ? "approved" : "not_pending";
    }));
  }

  async isTrustedDevice(userId: string, deviceId: string): Promise<boolean> {
    const rows = await this.db.query<{ is_trusted: boolean }>(
      `
        SELECT EXISTS (
          SELECT 1
          FROM devices
          WHERE id = $1
            AND user_id = $2
            AND status = 'trusted'
        ) AS is_trusted
      `,
      [deviceId, userId],
    );
    return Boolean(rows[0]?.is_trusted);
  }

  async resolveApproval(input: {
    deviceId: string;
    userId: string;
    action: "approve" | "reject";
    now: string;
    expiresAt: string;
    approvedBy: string;
    /** Trusted device that performs approval. */
    approverDeviceId?: string;
    /** Hybrid share envelope to store on the pending device. Required when action is approve. */
    deviceShare?: Uint8Array;
    rejectReason?: string;
  }): Promise<DeviceApprovalState> {
    return withUserDeviceLock(input.userId, () => this.db.transaction(async (tx) => {
      await lockUserDevices(tx, input.userId);
      const rows = await tx.query<{
        id: string;
        user_id: string;
        device_fingerprint: string;
        device_name: string;
        device_public_key: string;
        device_share: Buffer;
        platform: string;
        os_name: string;
        os_version: string;
        app_version: string;
        client_type: string;
        user_agent: string;
        ip_first: string;
        ip_last: string;
        status: "trusted" | "pending" | "revoked";
        created_at: string | Date;
        last_seen_at: string | Date | null;
        approved_by: string | null;
        approved_at: string | Date | null;
        rejected_at: string | Date | null;
        rejection_reason: string | null;
        revoked_at: string | Date | null;
      }>(
        `
          SELECT
            id,
            user_id,
            device_fingerprint,
            device_name,
            device_public_key,
            device_share,
            platform,
            os_name,
            os_version,
            app_version,
            client_type,
            user_agent,
            ip_first,
            ip_last,
            status,
            created_at,
            last_seen_at,
            approved_by,
            approved_at,
            rejected_at,
            rejection_reason,
            revoked_at
          FROM devices
          WHERE id = $1
          FOR UPDATE
        `,
        [input.deviceId],
      );

      const current = rows[0];
      if (!current) {
        return { kind: "not_found", device: null };
      }
      if (current.user_id !== input.userId) {
        return { kind: "access_denied", device: mapDevice(current) };
      }
      if (current.status === "trusted") {
        return { kind: "already_trusted", device: mapDevice(current) };
      }
      if (current.status === "revoked") {
        return { kind: "already_revoked", device: mapDevice(current) };
      }

      const createdAt = new Date(current.created_at);
      if (createdAt.getTime() < new Date(input.expiresAt).getTime()) {
        const expiredRows = await tx.query<{
          id: string;
          user_id: string;
          device_fingerprint: string;
          device_name: string;
          device_public_key: string;
          device_share: Buffer;
          platform: string;
          os_name: string;
          os_version: string;
          app_version: string;
          client_type: string;
          user_agent: string;
          ip_first: string;
          ip_last: string;
          status: "trusted" | "pending" | "revoked";
          created_at: string | Date;
          last_seen_at: string | Date | null;
          approved_by: string | null;
          approved_at: string | Date | null;
          rejected_at: string | Date | null;
          rejection_reason: string | null;
          revoked_at: string | Date | null;
        }>(
          `
            UPDATE devices
            SET
              status = 'revoked',
              rejected_at = COALESCE(rejected_at, $2::timestamptz),
              rejection_reason = COALESCE(rejection_reason, 'approval expired'),
              revoked_at = COALESCE(revoked_at, $2::timestamptz),
              device_share = NULL
            WHERE id = $1
            RETURNING
              id,
              user_id,
              device_fingerprint,
              device_name,
              device_public_key,
              device_share,
              platform,
              os_name,
              os_version,
              app_version,
              client_type,
              user_agent,
              ip_first,
              ip_last,
              status,
              created_at,
              last_seen_at,
              approved_by,
              approved_at,
              rejected_at,
              rejection_reason,
              revoked_at
          `,
          [input.deviceId, input.now],
        );
        await deleteSessionsForDevices(tx, [input.deviceId]);
        return { kind: "expired", device: mapDevice(expiredRows[0]) };
      }

      if (input.action === "approve") {
        if (!input.approverDeviceId) {
          return { kind: "access_denied", device: mapDevice(current) };
        }
        const deviceShare = input.deviceShare;
        if (!deviceShare || deviceShare.length === 0) {
          return { kind: "share_required", device: mapDevice(current) };
        }
        const approvedRows = await tx.query<{
          id: string;
          user_id: string;
          device_fingerprint: string;
          device_name: string;
          device_public_key: string;
          device_share: Buffer;
          platform: string;
          os_name: string;
          os_version: string;
          app_version: string;
          client_type: string;
          user_agent: string;
          ip_first: string;
          ip_last: string;
          status: "trusted" | "pending" | "revoked";
          created_at: string | Date;
          last_seen_at: string | Date | null;
          approved_by: string | null;
          approved_at: string | Date | null;
          rejected_at: string | Date | null;
          rejection_reason: string | null;
          revoked_at: string | Date | null;
        }>(
          `
            UPDATE devices AS pending
            SET
              status = 'trusted',
              device_share = $5,
              approval_method = 'device',
              approved_by = $2,
              approved_at = $3::timestamptz,
              last_seen_at = $3::timestamptz,
              rejected_at = NULL,
              rejection_reason = NULL,
              revoked_at = NULL
            FROM devices AS approver
            WHERE pending.id = $1
              AND approver.id = $4
              AND approver.user_id = pending.user_id
              AND approver.status = 'trusted'
            RETURNING
              pending.id,
              pending.user_id,
              pending.device_fingerprint,
              pending.device_name,
              pending.device_public_key,
              pending.device_share,
              pending.platform,
              pending.os_name,
              pending.os_version,
              pending.app_version,
              pending.client_type,
              pending.user_agent,
              pending.ip_first,
              pending.ip_last,
              pending.status,
              pending.created_at,
              pending.last_seen_at,
              pending.approved_by,
              pending.approved_at,
              pending.rejected_at,
              pending.rejection_reason,
              pending.revoked_at
          `,
          [input.deviceId, input.approvedBy, input.now, input.approverDeviceId, Buffer.from(deviceShare)],
        );
        if (!approvedRows[0]) {
          return { kind: "access_denied", device: mapDevice(current) };
        }
        return { kind: "approved", device: mapDevice(approvedRows[0]) };
      }

      const rejectedRows = await tx.query<{
        id: string;
        user_id: string;
        device_fingerprint: string;
        device_name: string;
        device_public_key: string;
        device_share: Buffer;
        platform: string;
        os_name: string;
        os_version: string;
        app_version: string;
        client_type: string;
        user_agent: string;
        ip_first: string;
        ip_last: string;
        status: "trusted" | "pending" | "revoked";
        created_at: string | Date;
        last_seen_at: string | Date | null;
        approved_by: string | null;
        approved_at: string | Date | null;
        rejected_at: string | Date | null;
        rejection_reason: string | null;
        revoked_at: string | Date | null;
      }>(
        `
          UPDATE devices
          SET
            status = 'revoked',
            rejected_at = $2::timestamptz,
            rejection_reason = $3,
            revoked_at = $2::timestamptz
          WHERE id = $1
          RETURNING
            id,
            user_id,
            device_fingerprint,
            device_name,
            device_public_key,
            device_share,
            platform,
            os_name,
            os_version,
            app_version,
            client_type,
            user_agent,
            ip_first,
            ip_last,
            status,
            created_at,
            last_seen_at,
            approved_by,
            approved_at,
            rejected_at,
            rejection_reason,
            revoked_at
        `,
        [input.deviceId, input.now, input.rejectReason ?? "rejected by user"],
      );
      // Keep the placeholder share (wrap public keys) and the Bearer, but unbind
      // the session from this revoked row so "Try again" can rebind to the
      // reopened pending device. Deleting the session forced a full sign-out;
      // leaving it bound made block/approve invisible to GET /devices.
      await tx.query(
        `
          UPDATE sessions
          SET device_id = NULL
          WHERE device_id = $1::bigint
        `,
        [input.deviceId],
      );
      return { kind: "rejected", device: mapDevice(rejectedRows[0]) };
    }));
  }

  async findOwnedDeviceAuth(
    userId: string,
    deviceId: string,
  ): Promise<{
    id: string;
    status: string;
    devicePublicKey: string;
    deviceShare: Uint8Array | null;
    deviceFingerprint: string;
  } | null> {
    const rows = await this.db.query<{
      id: string;
      status: string;
      device_public_key: string;
      device_share: Buffer | null;
      device_fingerprint: string;
    }>(
      `
        SELECT id, status, device_public_key, device_share, device_fingerprint
        FROM devices
        WHERE id = $1 AND user_id = $2
        LIMIT 1
      `,
      [deviceId, userId],
    );
    const row = rows[0];
    if (!row) {
      return null;
    }
    return {
      id: row.id,
      status: row.status,
      devicePublicKey: row.device_public_key,
      deviceShare: row.device_share ? Uint8Array.from(row.device_share) : null,
      deviceFingerprint: row.device_fingerprint,
    };
  }

  /**
   * Replace only the signing public key after a share-wrap proof.
   * The vault device share stays on the row. Status stays trusted or pending.
   */
  async rotateActiveDevicePublicKey(input: {
    userId: string;
    deviceId: string;
    devicePublicKey: string;
    now: string;
  }): Promise<DeviceRecord | null> {
    return withUserDeviceLock(input.userId, () => this.db.transaction(async (tx) => {
      await lockUserDevices(tx, input.userId);
      const rows = await tx.query<{
        id: string;
        user_id: string;
        device_fingerprint: string;
        device_name: string;
        device_public_key: string;
        device_share: Buffer;
        platform: string;
        os_name: string;
        os_version: string;
        app_version: string;
        client_type: string;
        user_agent: string;
        ip_first: string;
        ip_last: string;
        status: "trusted" | "pending" | "revoked" | "blocked";
        created_at: string | Date;
        last_seen_at: string | Date | null;
        approved_by: string | null;
        approved_at: string | Date | null;
        rejected_at: string | Date | null;
        rejection_reason: string | null;
        revoked_at: string | Date | null;
        blocked_until: string | Date | null;
      }>(
        `
          UPDATE devices
          SET device_public_key = $3,
              last_seen_at = $4::timestamptz
          WHERE id = $1
            AND user_id = $2
            AND status IN ('trusted', 'pending')
          RETURNING
            id, user_id, device_fingerprint, device_name, device_public_key, device_share,
            platform, os_name, os_version, app_version, client_type, user_agent,
            ip_first, ip_last, status, created_at, last_seen_at, approved_by, approved_at,
            rejected_at, rejection_reason, revoked_at, blocked_until
        `,
        [input.deviceId, input.userId, input.devicePublicKey, input.now],
      );
      return rows[0] ? mapDevice(rows[0]) : null;
    }));
  }

  /**
   * Lost device-key seed on an already-trusted install: replace the public key and
   * demote to pending so another trusted device must approve. Never silent-trust.
   */
  async requestKeyRebind(input: {
    userId: string;
    deviceId: string;
    devicePublicKey: string;
    deviceShare: Uint8Array;
    deviceName?: string;
    platform?: string;
    osName?: string;
    osVersion?: string;
    appVersion?: string;
    clientType?: string;
    userAgent?: string;
    requestIp?: string;
    now: string;
  }): Promise<
    | { kind: "not_found" }
    | { kind: "requires_recovery" }
    | { kind: "pending"; device: DeviceRecord; sendApprovalEmail: boolean }
  > {
    return withUserDeviceLock(input.userId, () => this.db.transaction(async (tx) => {
      await lockUserDevices(tx, input.userId);
      const rows = await tx.query<{
        id: string;
        user_id: string;
        device_fingerprint: string;
        device_name: string;
        device_public_key: string;
        device_share: Buffer;
        platform: string;
        os_name: string;
        os_version: string;
        app_version: string;
        client_type: string;
        user_agent: string;
        ip_first: string;
        ip_last: string;
        status: "trusted" | "pending" | "revoked" | "blocked";
        created_at: string | Date;
        last_seen_at: string | Date | null;
        approved_by: string | null;
        approved_at: string | Date | null;
        rejected_at: string | Date | null;
        rejection_reason: string | null;
        revoked_at: string | Date | null;
        blocked_until: string | Date | null;
      }>(
        `
          SELECT
            id, user_id, device_fingerprint, device_name, device_public_key, device_share,
            platform, os_name, os_version, app_version, client_type, user_agent,
            ip_first, ip_last, status, created_at, last_seen_at, approved_by, approved_at,
            rejected_at, rejection_reason, revoked_at, blocked_until
          FROM devices
          WHERE id = $1 AND user_id = $2::bigint
          FOR UPDATE
        `,
        [input.deviceId, input.userId],
      );
      const current = rows[0];
      if (!current || (current.status !== "trusted" && current.status !== "pending")) {
        return { kind: "not_found" };
      }

      const otherTrusted = await tx.query<{ n: string }>(
        `
          SELECT COUNT(*)::text AS n
          FROM devices
          WHERE user_id = $1::bigint
            AND status = 'trusted'
            AND id <> $2
        `,
        [input.userId, input.deviceId],
      );
      if (Number(otherTrusted[0]?.n ?? 0) < 1) {
        return { kind: "requires_recovery" };
      }

      const updated = await tx.query<{
        id: string;
        user_id: string;
        device_fingerprint: string;
        device_name: string;
        device_public_key: string;
        device_share: Buffer;
        platform: string;
        os_name: string;
        os_version: string;
        app_version: string;
        client_type: string;
        user_agent: string;
        ip_first: string;
        ip_last: string;
        status: "trusted" | "pending" | "revoked" | "blocked";
        created_at: string | Date;
        last_seen_at: string | Date | null;
        approved_by: string | null;
        approved_at: string | Date | null;
        rejected_at: string | Date | null;
        rejection_reason: string | null;
        revoked_at: string | Date | null;
        blocked_until: string | Date | null;
      }>(
        `
          UPDATE devices
          SET
            device_public_key = $3,
            device_share = $4,
            device_name = COALESCE($5, device_name),
            platform = COALESCE($6, platform),
            os_name = COALESCE($7, os_name),
            os_version = COALESCE($8, os_version),
            app_version = COALESCE($9, app_version),
            client_type = COALESCE($10, client_type),
            user_agent = COALESCE($11, user_agent),
            ip_last = COALESCE($12, ip_last),
            status = 'pending',
            approved_by = NULL,
            approved_at = NULL,
            rejected_at = NULL,
            rejection_reason = NULL,
            revoked_at = NULL,
            blocked_until = NULL,
            created_at = $13::timestamptz,
            last_seen_at = $13::timestamptz
          WHERE id = $1 AND user_id = $2::bigint
          RETURNING
            id, user_id, device_fingerprint, device_name, device_public_key, device_share,
            platform, os_name, os_version, app_version, client_type, user_agent,
            ip_first, ip_last, status, created_at, last_seen_at, approved_by, approved_at,
            rejected_at, rejection_reason, revoked_at, blocked_until
        `,
        [
          input.deviceId,
          input.userId,
          input.devicePublicKey.trim(),
          Buffer.from(input.deviceShare),
          input.deviceName ?? null,
          input.platform ?? null,
          input.osName ?? null,
          input.osVersion ?? null,
          input.appVersion ?? null,
          input.clientType ?? null,
          input.userAgent ?? null,
          input.requestIp ?? null,
          input.now,
        ],
      );
      await deleteSessionsForDevices(tx, [input.deviceId]);
      return {
        kind: "pending",
        device: mapDevice(updated[0]),
        sendApprovalEmail: true,
      };
    }));
  }

  /** Name and client metadata only. Caller must already have verified device-key possession. */
  async updateActiveDeviceMetadata(input: {
    userId: string;
    deviceId: string;
    now: string;
    deviceName?: string;
    platform?: string;
    osName?: string;
    osVersion?: string;
    appVersion?: string;
    clientType?: string;
    userAgent?: string;
    requestIp?: string;
  }): Promise<DeviceRecord | null> {
    return withUserDeviceLock(input.userId, () => this.db.transaction(async (tx) => {
      await lockUserDevices(tx, input.userId);
      const rows = await tx.query<{
        id: string;
        user_id: string;
        device_fingerprint: string;
        device_name: string;
        device_public_key: string;
        device_share: Buffer;
        platform: string;
        os_name: string;
        os_version: string;
        app_version: string;
        client_type: string;
        user_agent: string;
        ip_first: string;
        ip_last: string;
        status: "trusted" | "pending" | "revoked" | "blocked";
        created_at: string | Date;
        last_seen_at: string | Date | null;
        approved_by: string | null;
        approved_at: string | Date | null;
        rejected_at: string | Date | null;
        rejection_reason: string | null;
        revoked_at: string | Date | null;
        blocked_until: string | Date | null;
      }>(
        `
          UPDATE devices
          SET
            device_name = COALESCE($3, device_name),
            platform = COALESCE($4, platform),
            os_name = COALESCE($5, os_name),
            os_version = COALESCE($6, os_version),
            app_version = COALESCE($7, app_version),
            client_type = COALESCE($8, client_type),
            user_agent = COALESCE($9, user_agent),
            ip_last = COALESCE($10, ip_last),
            last_seen_at = $11::timestamptz
          WHERE id = $1
            AND user_id = $2
            AND status IN ('trusted', 'pending')
          RETURNING
            id, user_id, device_fingerprint, device_name, device_public_key, device_share,
            platform, os_name, os_version, app_version, client_type, user_agent,
            ip_first, ip_last, status, created_at, last_seen_at, approved_by, approved_at,
            rejected_at, rejection_reason, revoked_at, blocked_until
        `,
        [
          input.deviceId,
          input.userId,
          input.deviceName ?? null,
          input.platform ?? null,
          input.osName ?? null,
          input.osVersion ?? null,
          input.appVersion ?? null,
          input.clientType ?? null,
          input.userAgent ?? null,
          input.requestIp ?? null,
          input.now,
        ],
      );
      return rows[0] ? mapDevice(rows[0]) : null;
    }));
  }

  async listByUser(
    userId: string,
    statuses: Array<"trusted" | "pending" | "blocked"> = ["trusted", "pending"],
  ): Promise<DeviceRecord[]> {
    if (statuses.length === 0) {
      return [];
    }
    const rows = await this.db.query<{
      id: string;
      user_id: string;
      device_fingerprint: string;
      device_name: string;
      device_public_key: string;
      device_share: Buffer;
      platform: string;
      os_name: string;
      os_version: string;
      app_version: string;
      client_type: string;
      user_agent: string;
      ip_first: string;
      ip_last: string;
      status: "trusted" | "pending" | "revoked" | "blocked";
      created_at: string | Date;
      last_seen_at: string | Date | null;
      approved_by: string | null;
      approved_at: string | Date | null;
      rejected_at: string | Date | null;
      rejection_reason: string | null;
      revoked_at: string | Date | null;
      blocked_until: string | Date | null;
    }>(
      `
        SELECT
          id,
          user_id,
          device_fingerprint,
          device_name,
          device_public_key,
          device_share,
          platform,
          os_name,
          os_version,
          app_version,
          client_type,
          user_agent,
          ip_first,
          ip_last,
          status,
          created_at,
          last_seen_at,
          approved_by,
          approved_at,
          rejected_at,
          rejection_reason,
          revoked_at,
          blocked_until
        FROM devices
        WHERE user_id = $1
          AND status = ANY($2::text[])
        ORDER BY
          CASE WHEN status = 'pending' THEN 0 ELSE 1 END,
          COALESCE(last_seen_at, created_at) DESC,
          created_at DESC
      `,
      [userId, statuses],
    );
    return rows.map(mapDevice);
  }

  async renameDevice(input: {
    userId: string;
    deviceId: string;
    deviceName: string;
  }): Promise<DeviceRecord | null> {
    const rows = await this.db.query<{
      id: string;
      user_id: string;
      device_fingerprint: string;
      device_name: string;
      device_public_key: string;
      device_share: Buffer;
      platform: string;
      os_name: string;
      os_version: string;
      app_version: string;
      client_type: string;
      user_agent: string;
      ip_first: string;
      ip_last: string;
      status: "trusted" | "pending" | "revoked";
      created_at: string | Date;
      last_seen_at: string | Date | null;
      approved_by: string | null;
      approved_at: string | Date | null;
      rejected_at: string | Date | null;
      rejection_reason: string | null;
      revoked_at: string | Date | null;
    }>(
      `
        UPDATE devices
        SET device_name = $3
        WHERE id = $1
          AND user_id = $2
          AND status IN ('trusted', 'pending')
        RETURNING
          id,
          user_id,
          device_fingerprint,
          device_name,
          device_public_key,
          device_share,
          platform,
          os_name,
          os_version,
          app_version,
          client_type,
          user_agent,
          ip_first,
          ip_last,
          status,
          created_at,
          last_seen_at,
          approved_by,
          approved_at,
          rejected_at,
          rejection_reason,
          revoked_at
      `,
      [input.deviceId, input.userId, input.deviceName],
    );
    return rows[0] ? mapDevice(rows[0]) : null;
  }

  async revokeOwned(input: {
    userId: string;
    deviceId: string;
    now: string;
    reason?: string;
  }): Promise<DeviceRecord | null> {
    return withUserDeviceLock(input.userId, () => this.db.transaction(async (tx) => {
      await lockUserDevices(tx, input.userId);
      await tx.query(
        `SELECT id FROM devices WHERE id = $1 AND user_id = $2 FOR UPDATE`,
        [input.deviceId, input.userId],
      );
    const rows = await tx.query<{
      id: string;
      user_id: string;
      device_fingerprint: string;
      device_name: string;
      device_public_key: string;
      device_share: Buffer;
      platform: string;
      os_name: string;
      os_version: string;
      app_version: string;
      client_type: string;
      user_agent: string;
      ip_first: string;
      ip_last: string;
      status: "trusted" | "pending" | "revoked";
      created_at: string | Date;
      last_seen_at: string | Date | null;
      approved_by: string | null;
      approved_at: string | Date | null;
      rejected_at: string | Date | null;
      rejection_reason: string | null;
      revoked_at: string | Date | null;
    }>(
      `
        UPDATE devices
        SET
          status = 'revoked',
          rejected_at = COALESCE(rejected_at, $3::timestamptz),
          rejection_reason = COALESCE(
            NULLIF($4, ''),
            rejection_reason,
            CASE WHEN status = 'pending' THEN 'dismissed by user' ELSE 'revoked by user' END
          ),
          revoked_at = COALESCE(revoked_at, $3::timestamptz),
          device_share = NULL
        WHERE id = $1
          AND user_id = $2
          AND status IN ('trusted', 'pending')
        RETURNING
          id,
          user_id,
          device_fingerprint,
          device_name,
          device_public_key,
          device_share,
          platform,
          os_name,
          os_version,
          app_version,
          client_type,
          user_agent,
          ip_first,
          ip_last,
          status,
          created_at,
          last_seen_at,
          approved_by,
          approved_at,
          rejected_at,
          rejection_reason,
          revoked_at
      `,
      [input.deviceId, input.userId, input.now, input.reason ?? ""],
    );
    if (!rows[0]) {
      return null;
    }
    await deleteSessionsForDevices(tx, [input.deviceId]);
    return mapDevice(rows[0]);
    }));
  }

  async blockPending(input: {
    userId: string;
    deviceId: string;
    approverDeviceId: string;
    now: string;
    blockedUntil: string | null;
    reason?: string;
  }): Promise<DeviceRecord | null> {
    return withUserDeviceLock(input.userId, () => this.db.transaction(async (tx) => {
      await lockUserDevices(tx, input.userId);
      await tx.query(
        `SELECT id FROM devices WHERE id = $1 AND user_id = $2 AND status = 'pending' FOR UPDATE`,
        [input.deviceId, input.userId],
      );
    const rows = await tx.query<{
      id: string;
      user_id: string;
      device_fingerprint: string;
      device_name: string;
      device_public_key: string;
      device_share: Buffer;
      platform: string;
      os_name: string;
      os_version: string;
      app_version: string;
      client_type: string;
      user_agent: string;
      ip_first: string;
      ip_last: string;
      status: "trusted" | "pending" | "revoked" | "blocked";
      created_at: string | Date;
      last_seen_at: string | Date | null;
      approved_by: string | null;
      approved_at: string | Date | null;
      rejected_at: string | Date | null;
      rejection_reason: string | null;
      revoked_at: string | Date | null;
      blocked_until: string | Date | null;
    }>(
      `
        UPDATE devices AS pending
        SET
          status = 'blocked',
          blocked_until = $4::timestamptz,
          rejected_at = $3::timestamptz,
          rejection_reason = NULLIF($5, ''),
          approved_by = NULL,
          approved_at = NULL
        FROM devices AS approver
        WHERE pending.id = $1
          AND pending.user_id = $2
          AND pending.status = 'pending'
          AND approver.id = $6
          AND approver.user_id = pending.user_id
          AND approver.status = 'trusted'
        RETURNING
          pending.id,
          pending.user_id,
          pending.device_fingerprint,
          pending.device_name,
          pending.device_public_key,
          pending.device_share,
          pending.platform,
          pending.os_name,
          pending.os_version,
          pending.app_version,
          pending.client_type,
          pending.user_agent,
          pending.ip_first,
          pending.ip_last,
          pending.status,
          pending.created_at,
          pending.last_seen_at,
          pending.approved_by,
          pending.approved_at,
          pending.rejected_at,
          pending.rejection_reason,
          pending.revoked_at,
          pending.blocked_until
      `,
      [
        input.deviceId,
        input.userId,
        input.now,
        input.blockedUntil,
        input.reason ?? "",
        input.approverDeviceId,
      ],
    );
    if (!rows[0]) {
      return null;
    }
    await deleteSessionsForDevices(tx, [input.deviceId]);
    return mapDevice(rows[0]);
    }));
  }

  async unblockDevice(input: {
    userId: string;
    deviceId: string;
    now: string;
    trust: boolean;
  }): Promise<DeviceRecord | null> {
    if (input.trust) {
      const rows = await this.db.query<{
        id: string;
        user_id: string;
        device_fingerprint: string;
        device_name: string;
        device_public_key: string;
        device_share: Buffer;
        platform: string;
        os_name: string;
        os_version: string;
        app_version: string;
        client_type: string;
        user_agent: string;
        ip_first: string;
        ip_last: string;
        status: "trusted" | "pending" | "revoked" | "blocked";
        created_at: string | Date;
        last_seen_at: string | Date | null;
        approved_by: string | null;
        approved_at: string | Date | null;
        rejected_at: string | Date | null;
        rejection_reason: string | null;
        revoked_at: string | Date | null;
        blocked_until: string | Date | null;
      }>(
        `
          UPDATE devices
          SET
            status = 'trusted',
            approved_at = $3::timestamptz,
            blocked_until = NULL,
            rejected_at = NULL,
            rejection_reason = NULL,
            revoked_at = NULL
          WHERE id = $1
            AND user_id = $2
            AND status = 'blocked'
          RETURNING
            id,
            user_id,
            device_fingerprint,
            device_name,
            device_public_key,
            device_share,
            platform,
            os_name,
            os_version,
            app_version,
            client_type,
            user_agent,
            ip_first,
            ip_last,
            status,
            created_at,
            last_seen_at,
            approved_by,
            approved_at,
            rejected_at,
            rejection_reason,
            revoked_at,
            blocked_until
        `,
        [input.deviceId, input.userId, input.now],
      );
      return rows[0] ? mapDevice(rows[0]) : null;
    }

    const deleted = await this.db.query<{
      id: string;
      user_id: string;
      device_fingerprint: string;
      device_name: string;
      device_public_key: string;
      device_share: Buffer;
      platform: string;
      os_name: string;
      os_version: string;
      app_version: string;
      client_type: string;
      user_agent: string;
      ip_first: string;
      ip_last: string;
      status: "trusted" | "pending" | "revoked" | "blocked";
      created_at: string | Date;
      last_seen_at: string | Date | null;
      approved_by: string | null;
      approved_at: string | Date | null;
      rejected_at: string | Date | null;
      rejection_reason: string | null;
      revoked_at: string | Date | null;
      blocked_until: string | Date | null;
    }>(
      `
        DELETE FROM devices
        WHERE id = $1
          AND user_id = $2
          AND status = 'blocked'
        RETURNING
          id,
          user_id,
          device_fingerprint,
          device_name,
          device_public_key,
          device_share,
          platform,
          os_name,
          os_version,
          app_version,
          client_type,
          user_agent,
          ip_first,
          ip_last,
          status,
          created_at,
          last_seen_at,
          approved_by,
          approved_at,
          rejected_at,
          rejection_reason,
          revoked_at,
          blocked_until
      `,
      [input.deviceId, input.userId],
    );
    if (!deleted[0]) {
      return null;
    }
    return mapDevice({
      ...deleted[0],
      status: "revoked",
      blocked_until: null,
    });
  }

  async clearExpiredBlocks(userId: string, now: string): Promise<void> {
    await this.db.query(
      `
        DELETE FROM devices
        WHERE user_id = $1
          AND status = 'blocked'
          AND blocked_until IS NOT NULL
          AND blocked_until <= $2::timestamptz
      `,
      [userId, now],
    );
  }

  async savePendingOneTimeKeys(input: {
    userId: string;
    deviceId: string;
    x25519PublicKey: Uint8Array;
    mlkemPublicKey: Uint8Array;
  }): Promise<boolean> {
    const rows = await this.db.query<{ id: string }>(
      `
        UPDATE devices
        SET
          one_time_x25519_public = $3,
          one_time_mlkem_public = $4,
          share_delivery_envelope = NULL,
          share_delivery_expires_at = NULL,
          approved_by = NULL,
          approved_at = NULL
        WHERE id = $1::bigint
          AND user_id = $2::bigint
          AND status = 'pending'
        RETURNING id
      `,
      [
        input.deviceId,
        input.userId,
        Buffer.from(input.x25519PublicKey),
        Buffer.from(input.mlkemPublicKey),
      ],
    );
    return Boolean(rows[0]);
  }

  async listPendingOneTimeKeys(userId: string): Promise<
    Array<{
      deviceId: string;
      x25519PublicKey: Uint8Array;
      mlkemPublicKey: Uint8Array;
    }>
  > {
    const rows = await this.db.query<{
      id: string;
      one_time_x25519_public: Buffer;
      one_time_mlkem_public: Buffer;
    }>(
      `
        SELECT id, one_time_x25519_public, one_time_mlkem_public
        FROM devices
        WHERE user_id = $1::bigint
          AND status = 'pending'
          AND one_time_x25519_public IS NOT NULL
          AND one_time_mlkem_public IS NOT NULL
      `,
      [userId],
    );
    return rows.map((row) => ({
      deviceId: row.id,
      x25519PublicKey: Uint8Array.from(row.one_time_x25519_public),
      mlkemPublicKey: Uint8Array.from(row.one_time_mlkem_public),
    }));
  }

  /**
   * Store a hybrid envelope for a pending device that published a one-time key.
   * Does not copy share B and does not mark the device trusted.
   */
  async storeShareDelivery(input: {
    userId: string;
    deviceId: string;
    approverUserId: string;
    envelope: Uint8Array;
    now: string;
    pendingCreatedBefore: string;
    expiresAt: string;
  }): Promise<
    | { kind: "stored" }
    | { kind: "not_found" }
    | { kind: "expired" }
    | { kind: "not_pending" }
    | { kind: "already_trusted" }
    | { kind: "missing_one_time_key" }
  > {
    return this.db.transaction(async (tx) => {
      const rows = await tx.query<{
        id: string;
        status: string;
        created_at: string | Date;
        has_one_time_key: boolean;
        has_share_delivery: boolean;
      }>(
        `
          SELECT
            id,
            status,
            created_at,
            (
              one_time_x25519_public IS NOT NULL
              AND one_time_mlkem_public IS NOT NULL
            ) AS has_one_time_key,
            (share_delivery_envelope IS NOT NULL) AS has_share_delivery
          FROM devices
          WHERE id = $1::bigint
            AND user_id = $2::bigint
          FOR UPDATE
        `,
        [input.deviceId, input.userId],
      );
      const row = rows[0];
      if (!row) {
        return { kind: "not_found" };
      }
      if (row.status === "trusted") {
        return { kind: "already_trusted" };
      }
      if (row.status !== "pending") {
        return { kind: "not_pending" };
      }
      const createdMs = new Date(row.created_at).getTime();
      if (createdMs < new Date(input.pendingCreatedBefore).getTime()) {
        await tx.query(
          `
            UPDATE devices
            SET
              status = 'revoked',
              rejected_at = COALESCE(rejected_at, $2::timestamptz),
              rejection_reason = COALESCE(rejection_reason, 'approval expired'),
              revoked_at = COALESCE(revoked_at, $2::timestamptz),
              device_share = NULL,
              share_delivery_envelope = NULL,
              share_delivery_expires_at = NULL,
              one_time_x25519_public = NULL,
              one_time_mlkem_public = NULL
            WHERE id = $1::bigint
          `,
          [input.deviceId, input.now],
        );
        await deleteSessionsForDevices(tx, [input.deviceId]);
        return { kind: "expired" };
      }
      // Idempotent re-approve: envelope already waiting for the pending device to claim.
      if (row.has_share_delivery) {
        return { kind: "stored" };
      }
      if (!row.has_one_time_key) {
        return { kind: "missing_one_time_key" };
      }
      await tx.query(
        `
          UPDATE devices
          SET
            share_delivery_envelope = $3,
            share_delivery_expires_at = $4::timestamptz,
            approved_by = $5::bigint,
            approved_at = $6::timestamptz
          WHERE id = $1::bigint
            AND user_id = $2::bigint
            AND status = 'pending'
            AND share_delivery_envelope IS NULL
        `,
        [
          input.deviceId,
          input.userId,
          Buffer.from(input.envelope),
          input.expiresAt,
          input.approverUserId,
          input.now,
        ],
      );
      return { kind: "stored" };
    });
  }

  /**
   * Drop envelopes past their TTL. A device that is still pending also loses its
   * approval marks, so it shows up again for approvers. Trusted rows keep theirs.
   */
  async deleteExpiredShareDeliveries(userId: string, now: string): Promise<void> {
    await this.db.query(
      `
        UPDATE devices
        SET
          share_delivery_envelope = NULL,
          share_delivery_expires_at = NULL,
          approved_by = CASE WHEN status = 'pending' THEN NULL ELSE approved_by END,
          approved_at = CASE WHEN status = 'pending' THEN NULL ELSE approved_at END
        WHERE user_id = $1::bigint
          AND share_delivery_envelope IS NOT NULL
          AND share_delivery_expires_at IS NOT NULL
          AND share_delivery_expires_at <= $2::timestamptz
      `,
      [userId, now],
    );
  }

  /** Drop a stored envelope and the one-time public key. Share B is left as-is. */
  async clearShareDelivery(userId: string, deviceId: string): Promise<void> {
    await this.db.query(
      `
        UPDATE devices
        SET
          share_delivery_envelope = NULL,
          share_delivery_expires_at = NULL,
          one_time_x25519_public = NULL,
          one_time_mlkem_public = NULL
        WHERE id = $1::bigint
          AND user_id = $2::bigint
      `,
      [deviceId, userId],
    );
  }

  async readShareDelivery(input: {
    userId: string;
    deviceId: string;
    now: string;
  }): Promise<{ envelope: Uint8Array; expiresAt: string } | null> {
    const rows = await this.db.query<{
      share_delivery_envelope: Buffer | null;
      share_delivery_expires_at: string | Date | null;
      status: string;
    }>(
      `
        SELECT share_delivery_envelope, share_delivery_expires_at, status
        FROM devices
        WHERE id = $1::bigint
          AND user_id = $2::bigint
      `,
      [input.deviceId, input.userId],
    );
    const row = rows[0];
    if (!row || row.status !== "pending" || !row.share_delivery_envelope) {
      return null;
    }
    const expiresAt = row.share_delivery_expires_at instanceof Date
      ? row.share_delivery_expires_at.toISOString()
      : row.share_delivery_expires_at
        ? new Date(row.share_delivery_expires_at).toISOString()
        : null;
    if (!expiresAt || new Date(expiresAt).getTime() <= new Date(input.now).getTime()) {
      await this.deleteExpiredShareDeliveries(input.userId, input.now);
      return null;
    }
    return {
      envelope: Uint8Array.from(row.share_delivery_envelope),
      expiresAt,
    };
  }

  /**
   * Install the delivered share B and delete the envelope so it cannot be read again.
   */
  async confirmShareDelivery(input: {
    userId: string;
    deviceId: string;
    deviceShare: Uint8Array;
    now: string;
  }): Promise<"confirmed" | "not_found" | "expired"> {
    return this.db.transaction(async (tx) => {
      const rows = await tx.query<{
        share_delivery_expires_at: string | Date | null;
      }>(
        `
          SELECT share_delivery_expires_at
          FROM devices
          WHERE id = $1::bigint
            AND user_id = $2::bigint
            AND status = 'pending'
            AND share_delivery_envelope IS NOT NULL
          FOR UPDATE
        `,
        [input.deviceId, input.userId],
      );
      const row = rows[0];
      if (!row) {
        return "not_found";
      }
      const expiresMs = row.share_delivery_expires_at
        ? new Date(row.share_delivery_expires_at).getTime()
        : Number.NaN;
      if (!Number.isFinite(expiresMs) || expiresMs <= new Date(input.now).getTime()) {
        await tx.query(
          `
            UPDATE devices
            SET
              share_delivery_envelope = NULL,
              share_delivery_expires_at = NULL,
              approved_by = NULL,
              approved_at = NULL
            WHERE id = $1::bigint
              AND user_id = $2::bigint
              AND status = 'pending'
          `,
          [input.deviceId, input.userId],
        );
        return "expired";
      }
      await tx.query(
        `
          UPDATE devices
          SET
            device_share = $3,
            status = 'trusted',
            approved_at = COALESCE(approved_at, $4::timestamptz),
            last_seen_at = $4::timestamptz,
            rejected_at = NULL,
            rejection_reason = NULL,
            revoked_at = NULL,
            share_delivery_envelope = NULL,
            share_delivery_expires_at = NULL,
            one_time_x25519_public = NULL,
            one_time_mlkem_public = NULL
          WHERE id = $1::bigint
            AND user_id = $2::bigint
            AND status = 'pending'
        `,
        [input.deviceId, input.userId, Buffer.from(input.deviceShare), input.now],
      );
      return "confirmed";
    });
  }
}

export class ItemsRepository {
  private readonly db: QueryExecutor;

  constructor(db: QueryExecutor) {
    this.db = db;
  }

  async create(input: {
    vaultId: string;
    encryptedData: Uint8Array;
    version?: number;
  }): Promise<ItemRecord> {
    const id = generateEntityId();
    const rows = await this.db.query<
      BaseRow & { vault_id: string; encrypted_data: Buffer; version: number }
    >(
      `
        INSERT INTO items (id, vault_id, encrypted_data, version)
        VALUES ($1, $2, $3, $4)
        RETURNING id, vault_id, encrypted_data, version, created_at, updated_at
      `,
      [id, input.vaultId, Buffer.from(input.encryptedData), input.version ?? 1],
    );
    return mapItem(rows[0]);
  }

  async findById(id: string): Promise<ItemRecord | null> {
    const rows = await this.db.query<
      BaseRow & { vault_id: string; encrypted_data: Buffer; version: number }
    >(
      "SELECT id, vault_id, encrypted_data, version, created_at, updated_at FROM items WHERE id = $1",
      [id],
    );
    return rows[0] ? mapItem(rows[0]) : null;
  }

  async listByVault(vaultId: string): Promise<ItemRecord[]> {
    const rows = await this.db.query<
      BaseRow & { vault_id: string; encrypted_data: Buffer; version: number }
    >(
      `
        SELECT id, vault_id, encrypted_data, version, created_at, updated_at
        FROM items
        WHERE vault_id = $1
        ORDER BY created_at ASC
      `,
      [vaultId],
    );
    return rows.map(mapItem);
  }
}

export interface EventRecord {
  id: string;
  vaultId: string;
  actorId: string | null;
  eventType: string;
  encryptedPayload: Uint8Array;
  payloadSchemaVersion: number;
  idempotencyKey: string | null;
  clientCreatedAt: string | null;
  referencedItemId: string | null;
  /** Per-event soft-delete hint; null for legacy rows written before the column existed. */
  itemSoftDeleted: boolean | null;
  version: number;
  createdAt: string;
}

export class EventsRepository {
  private readonly db: QueryExecutor & {
    transaction<T>(fn: (tx: QueryExecutor) => Promise<T>): Promise<T>;
  };

  constructor(
    db: QueryExecutor & {
      transaction<T>(fn: (tx: QueryExecutor) => Promise<T>): Promise<T>;
    },
  ) {
    this.db = db;
  }

  async append(input: {
    vaultId: string;
    actorId?: string | null;
    eventType: string;
    encryptedPayload: Uint8Array;
    baseVersion: number;
    payloadSchemaVersion?: number;
    idempotencyKey?: string | null;
    clientCreatedAt?: string | null;
    referencedItemId?: string | null;
    itemSoftDeleted?: boolean | null;
  }): Promise<EventRecord> {
    return this.db.transaction(async (tx) => {
      const vaultRows = await tx.query<{
        id: string;
        crypto_version: number;
        event_version: number;
      }>("SELECT id, crypto_version, event_version FROM vaults WHERE id = $1 FOR UPDATE", [
        input.vaultId,
      ]);
      if (!vaultRows[0]) {
        throw new EntityNotFoundError("vault", input.vaultId);
      }
      const vaultCryptoVersion = vaultRows[0].crypto_version;

      if (input.idempotencyKey) {
        const existingRows = await tx.query<{
          id: string;
          vault_id: string;
          actor_id: string | null;
          event_type: string;
          encrypted_payload: Buffer;
          payload_schema_version: number;
          idempotency_key: string | null;
          client_created_at: string | null;
          referenced_item_id: string | null;
          item_soft_deleted: boolean | null;
          version: number;
          created_at: string;
        }>(
          `
            SELECT id, vault_id, actor_id, event_type, encrypted_payload,
                   payload_schema_version, idempotency_key, client_created_at,
                   referenced_item_id::text AS referenced_item_id, item_soft_deleted, version, created_at
            FROM events
            WHERE vault_id = $1 AND idempotency_key = $2::bigint
            FOR UPDATE
          `,
          [input.vaultId, input.idempotencyKey],
        );
        if (existingRows[0]) {
          return mapEvent(existingRows[0]);
        }
      }

      const currentVersion = Number(vaultRows[0].event_version ?? 0);
      if (input.baseVersion !== currentVersion) {
        throw new VersionConflictError(input.baseVersion, currentVersion);
      }

      const nextVersion = currentVersion + 1;
      const payloadSchemaVersion = input.payloadSchemaVersion ?? 2;

      assertVaultCryptoFloor(input.vaultId, vaultCryptoVersion, payloadSchemaVersion);

      const maxSchemaRows = await tx.query<{ m: number | null }>(
        "SELECT MAX(payload_schema_version) AS m FROM events WHERE vault_id = $1",
        [input.vaultId],
      );
      const establishedMax = maxSchemaRows[0]?.m ?? null;
      assertPayloadSchemaMonotonic(input.vaultId, establishedMax, payloadSchemaVersion);

      type EventRow = {
        id: string;
        vault_id: string;
        actor_id: string | null;
        event_type: string;
        encrypted_payload: Buffer;
        payload_schema_version: number;
        idempotency_key: string | null;
        client_created_at: string | null;
        referenced_item_id: string | null;
        item_soft_deleted: boolean | null;
        version: number;
        created_at: string;
      };

      const selectByIdempotency = () =>
        tx.query<EventRow>(
          `
            SELECT id, vault_id, actor_id, event_type, encrypted_payload,
                   payload_schema_version, idempotency_key, client_created_at,
                   referenced_item_id::text AS referenced_item_id, item_soft_deleted, version, created_at
            FROM events
            WHERE vault_id = $1 AND idempotency_key = $2::bigint
            FOR UPDATE
          `,
          [input.vaultId, input.idempotencyKey!],
        );

      let rows: EventRow[];
      const eventId = generateEntityId();
      try {
        rows = await tx.query<EventRow>(
          `
          INSERT INTO events (
            id, vault_id, actor_id, event_type, encrypted_payload, version,
            payload_schema_version, idempotency_key, client_created_at, referenced_item_id,
            item_soft_deleted
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
          RETURNING id, vault_id, actor_id, event_type, encrypted_payload,
                    payload_schema_version, idempotency_key, client_created_at,
                    referenced_item_id::text AS referenced_item_id, item_soft_deleted, version, created_at
        `,
          [
            eventId,
            input.vaultId,
            input.actorId ?? null,
            input.eventType,
            Buffer.from(input.encryptedPayload),
            nextVersion,
            payloadSchemaVersion,
            input.idempotencyKey ?? null,
            input.clientCreatedAt ?? null,
            input.referencedItemId ?? null,
            // Column is NOT NULL after migration 0042; omit/null → false (DEFAULT).
            input.itemSoftDeleted ?? false,
          ],
        );
      } catch (error) {
        if (
          input.idempotencyKey &&
          typeof error === "object" &&
          error !== null &&
          "code" in error &&
          (error as { code?: string }).code === "23505"
        ) {
          const retryRows = await selectByIdempotency();
          if (retryRows[0]) {
            return mapEvent(retryRows[0]);
          }
        }
        throw error;
      }

      await tx.query(
        `
          UPDATE vaults
          SET crypto_version = GREATEST(crypto_version, $2),
              event_version = $3,
              updated_at = now()
          WHERE id = $1
        `,
        [input.vaultId, payloadSchemaVersion, nextVersion],
      );

      return mapEvent(rows[0]);
    });
  }

  /**
   * Append many events in one transaction (vault row locked). Idempotent keys
   * short-circuit to the existing row without advancing the tip — same as
   * {@link append}. Non-idempotent inserts require contiguous `baseVersion`
   * values against the live tip as each row is written. A failure rolls the
   * whole batch back.
   */
  async appendBatch(
    inputs: Array<{
      vaultId: string;
      actorId?: string | null;
      eventType: string;
      encryptedPayload: Uint8Array;
      baseVersion: number;
      payloadSchemaVersion?: number;
      idempotencyKey?: string | null;
      clientCreatedAt?: string | null;
      referencedItemId?: string | null;
      itemSoftDeleted?: boolean | null;
    }>,
  ): Promise<EventRecord[]> {
    if (inputs.length === 0) {
      return [];
    }
    const vaultId = inputs[0]!.vaultId;
    for (const input of inputs) {
      if (input.vaultId !== vaultId) {
        throw new Error("appendBatch requires a single vaultId");
      }
    }

    return this.db.transaction(async (tx) => {
      const vaultRows = await tx.query<{
        id: string;
        crypto_version: number;
        event_version: number;
      }>("SELECT id, crypto_version, event_version FROM vaults WHERE id = $1 FOR UPDATE", [vaultId]);
      if (!vaultRows[0]) {
        throw new EntityNotFoundError("vault", vaultId);
      }
      let vaultCryptoVersion = vaultRows[0].crypto_version;

      let currentVersion = Number(vaultRows[0].event_version ?? 0);
      // A conflict rolls the whole batch back, so callers must rebase against the
      // tip that is actually committed. Using the in-transaction cursor would
      // advertise a version this batch inserted and then aborted.
      const committedVersion = currentVersion;

      const maxSchemaRows = await tx.query<{ m: number | null }>(
        "SELECT MAX(payload_schema_version) AS m FROM events WHERE vault_id = $1",
        [vaultId],
      );
      let establishedMax = maxSchemaRows[0]?.m ?? null;

      type EventRow = {
        id: string;
        vault_id: string;
        actor_id: string | null;
        event_type: string;
        encrypted_payload: Buffer;
        payload_schema_version: number;
        idempotency_key: string | null;
        client_created_at: string | null;
        referenced_item_id: string | null;
        item_soft_deleted: boolean | null;
        version: number;
        created_at: string;
      };

      const out: EventRecord[] = [];
      let maxPayloadSchemaWritten = vaultCryptoVersion;
      let insertedAny = false;

      const selectByIdempotency = (idempotencyKey: string) =>
        tx.query<EventRow>(
          `
            SELECT id, vault_id, actor_id, event_type, encrypted_payload,
                   payload_schema_version, idempotency_key, client_created_at,
                   referenced_item_id::text AS referenced_item_id, item_soft_deleted, version, created_at
            FROM events
            WHERE vault_id = $1 AND idempotency_key = $2::bigint
            FOR UPDATE
          `,
          [vaultId, idempotencyKey],
        );

      for (const input of inputs) {
        if (input.idempotencyKey) {
          const existingRows = await selectByIdempotency(input.idempotencyKey);
          if (existingRows[0]) {
            out.push(mapEvent(existingRows[0]));
            continue;
          }
        }

        if (input.baseVersion !== currentVersion) {
          throw new VersionConflictError(input.baseVersion, committedVersion);
        }

        const nextVersion = currentVersion + 1;
        const payloadSchemaVersion = input.payloadSchemaVersion ?? 2;
        assertVaultCryptoFloor(vaultId, vaultCryptoVersion, payloadSchemaVersion);
        assertPayloadSchemaMonotonic(vaultId, establishedMax, payloadSchemaVersion);

        const eventId = generateEntityId();
        let rows: EventRow[];
        try {
          rows = await tx.query<EventRow>(
            `
            INSERT INTO events (
              id, vault_id, actor_id, event_type, encrypted_payload, version,
              payload_schema_version, idempotency_key, client_created_at, referenced_item_id,
              item_soft_deleted
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
            RETURNING id, vault_id, actor_id, event_type, encrypted_payload,
                      payload_schema_version, idempotency_key, client_created_at,
                      referenced_item_id::text AS referenced_item_id, item_soft_deleted, version, created_at
          `,
            [
              eventId,
              vaultId,
              input.actorId ?? null,
              input.eventType,
              Buffer.from(input.encryptedPayload),
              nextVersion,
              payloadSchemaVersion,
              input.idempotencyKey ?? null,
              input.clientCreatedAt ?? null,
              input.referencedItemId ?? null,
              input.itemSoftDeleted ?? false,
            ],
          );
        } catch (error) {
          if (
            input.idempotencyKey &&
            typeof error === "object" &&
            error !== null &&
            "code" in error &&
            (error as { code?: string }).code === "23505"
          ) {
            const retryRows = await selectByIdempotency(input.idempotencyKey);
            if (retryRows[0]) {
              out.push(mapEvent(retryRows[0]));
              continue;
            }
          }
          throw error;
        }

        currentVersion = nextVersion;
        establishedMax =
          establishedMax == null
            ? payloadSchemaVersion
            : Math.max(establishedMax, payloadSchemaVersion);
        vaultCryptoVersion = Math.max(vaultCryptoVersion, payloadSchemaVersion);
        maxPayloadSchemaWritten = Math.max(maxPayloadSchemaWritten, payloadSchemaVersion);
        insertedAny = true;
        out.push(mapEvent(rows[0]!));
      }

      if (insertedAny) {
        await tx.query(
          `
            UPDATE vaults
            SET crypto_version = GREATEST(crypto_version, $2),
                event_version = $3,
                updated_at = now()
            WHERE id = $1
          `,
          [vaultId, maxPayloadSchemaWritten, currentVersion],
        );
      }

      return out;
    });
  }

  async deleteByVaultAndReferencedItemId(vaultId: string, referencedItemId: string): Promise<number> {
    const rows = await this.db.query<{ id: string }>(
      `
        DELETE FROM events
        WHERE vault_id = $1
          AND referenced_item_id = $2::bigint
          AND event_type <> 'ITEM_PURGE'
        RETURNING id
      `,
      [vaultId, referencedItemId],
    );
    return rows.length;
  }

  /**
   * Hard-purge item history while keeping ITEM_PURGE tombstones for sync.
   * Never deletes `ITEM_PURGE` rows (including siblings from a raced duplicate).
   */
  async deleteByVaultAndReferencedItemIdExcept(
    vaultId: string,
    referencedItemId: string,
    keepEventId: string,
  ): Promise<number> {
    const rows = await this.db.query<{ id: string }>(
      `
        DELETE FROM events
        WHERE vault_id = $1
          AND referenced_item_id = $2::bigint
          AND id <> $3::bigint
          AND event_type <> 'ITEM_PURGE'
        RETURNING id
      `,
      [vaultId, referencedItemId, keepEventId],
    );
    return rows.length;
  }

  /** Earliest ITEM_PURGE tombstone for this vault + item id, if any. */
  async findItemPurgeEvent(
    vaultId: string,
    referencedItemId: string,
  ): Promise<EventRecord | null> {
    const rows = await this.db.query<{
      id: string;
      vault_id: string;
      actor_id: string | null;
      event_type: string;
      encrypted_payload: Buffer;
      payload_schema_version: number;
      idempotency_key: string | null;
      client_created_at: string | null;
      referenced_item_id: string | null;
      item_soft_deleted: boolean | null;
      version: number;
      created_at: string;
    }>(
      `
        SELECT id, vault_id, actor_id, event_type, encrypted_payload,
               payload_schema_version, idempotency_key, client_created_at,
               referenced_item_id::text AS referenced_item_id, item_soft_deleted, version, created_at
        FROM events
        WHERE vault_id = $1
          AND referenced_item_id = $2::bigint
          AND event_type = 'ITEM_PURGE'
        ORDER BY version ASC
        LIMIT 1
      `,
      [vaultId, referencedItemId],
    );
    return rows[0] ? mapEvent(rows[0]) : null;
  }

  /** True when the vault event log has referenced this client item id (create/update/delete). */
  async hasReferencedItemId(vaultId: string, referencedItemId: string): Promise<boolean> {
    const rows = await this.db.query<{ exists: boolean }>(
      `
        SELECT EXISTS (
          SELECT 1
          FROM events
          WHERE vault_id = $1 AND referenced_item_id = $2::bigint
        ) AS exists
      `,
      [vaultId, referencedItemId],
    );
    return Boolean(rows[0]?.exists);
  }

  /** True when an ITEM_CREATE already exists for this vault + item id. */
  async hasItemCreateEvent(vaultId: string, referencedItemId: string): Promise<boolean> {
    const rows = await this.db.query<{ exists: boolean }>(
      `
        SELECT EXISTS (
          SELECT 1
          FROM events
          WHERE vault_id = $1
            AND referenced_item_id = $2::bigint
            AND event_type = 'ITEM_CREATE'
        ) AS exists
      `,
      [vaultId, referencedItemId],
    );
    return Boolean(rows[0]?.exists);
  }

  async findByIdempotencyKey(
    vaultId: string,
    idempotencyKey: string,
  ): Promise<EventRecord | null> {
    const rows = await this.db.query<{
      id: string;
      vault_id: string;
      actor_id: string | null;
      event_type: string;
      encrypted_payload: Buffer;
      payload_schema_version: number;
      idempotency_key: string | null;
      client_created_at: string | null;
      referenced_item_id: string | null;
      item_soft_deleted: boolean | null;
      version: number;
      created_at: string;
    }>(
      `
        SELECT id, vault_id, actor_id, event_type, encrypted_payload,
               payload_schema_version, idempotency_key, client_created_at,
               referenced_item_id::text AS referenced_item_id, item_soft_deleted, version, created_at
        FROM events
        WHERE vault_id = $1 AND idempotency_key = $2::bigint
        LIMIT 1
      `,
      [vaultId, idempotencyKey],
    );
    return rows[0] ? mapEvent(rows[0]) : null;
  }

  async listAfterVersion(vaultId: string, afterVersion: number): Promise<EventRecord[]> {
    const rows = await this.db.query<{
      id: string;
      vault_id: string;
      actor_id: string | null;
      event_type: string;
      encrypted_payload: Buffer;
      payload_schema_version: number;
      idempotency_key: string | null;
      client_created_at: string | null;
      referenced_item_id: string | null;
      item_soft_deleted: boolean | null;
      version: number;
      created_at: string;
    }>(
      `
        SELECT id, vault_id, actor_id, event_type, encrypted_payload,
               payload_schema_version, idempotency_key, client_created_at,
               referenced_item_id::text AS referenced_item_id, item_soft_deleted, version, created_at
        FROM events
        WHERE vault_id = $1 AND version > $2
        ORDER BY version ASC
      `,
      [vaultId, afterVersion],
    );
    return rows.map(mapEvent);
  }
}

export class TwoFactorRepository {
  private readonly db: QueryExecutor & {
    transaction<T>(fn: (tx: QueryExecutor) => Promise<T>): Promise<T>;
  };

  constructor(
    db: QueryExecutor & {
      transaction<T>(fn: (tx: QueryExecutor) => Promise<T>): Promise<T>;
    },
  ) {
    this.db = db;
  }

  async upsertTotpSecret(
    userId: string,
    encryptedSecret: Uint8Array,
    executor?: QueryExecutor,
  ): Promise<void> {
    const ex = executor ?? this.db;
    await ex.query(
      `
        INSERT INTO user_totp_credentials (user_id, encrypted_secret)
        VALUES ($1, $2)
        ON CONFLICT (user_id) DO UPDATE SET
          encrypted_secret = EXCLUDED.encrypted_secret,
          created_at = now()
      `,
      [userId, Buffer.from(encryptedSecret)],
    );
  }

  async enableTotpWithFreshBackupCodes(
    userId: string,
    encryptedSecret: Uint8Array,
    backupHashes: string[],
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      await this.deleteTotpForUser(userId, tx);
      await this.deleteBackupCodesForUser(userId, tx);
      await this.upsertTotpSecret(userId, encryptedSecret, tx);
      await this.insertBackupCodes(userId, backupHashes, tx);
    });
  }

  async disableTotpAndBackupCodes(userId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      await this.deleteTotpForUser(userId, tx);
      await this.deleteBackupCodesForUser(userId, tx);
    });
  }

  async getEncryptedTotpSecret(userId: string): Promise<Uint8Array | null> {
    const rows = await this.db.query<{ encrypted_secret: Buffer }>(
      "SELECT encrypted_secret FROM user_totp_credentials WHERE user_id = $1",
      [userId],
    );
    const row = rows[0];
    return row ? Uint8Array.from(row.encrypted_secret) : null;
  }

  async deleteTotpForUser(userId: string, executor?: QueryExecutor): Promise<void> {
    const ex = executor ?? this.db;
    await ex.query("DELETE FROM user_totp_credentials WHERE user_id = $1", [userId]);
  }

  async deleteBackupCodesForUser(userId: string, executor?: QueryExecutor): Promise<void> {
    const ex = executor ?? this.db;
    await ex.query("DELETE FROM user_backup_codes WHERE user_id = $1", [userId]);
  }

  async insertBackupCodes(
    userId: string,
    codeHashes: string[],
    executor?: QueryExecutor,
  ): Promise<void> {
    const ex = executor ?? this.db;
    for (const h of codeHashes) {
      await ex.query(
        "INSERT INTO user_backup_codes (id, user_id, code_hash) VALUES ($1, $2, $3)",
        [generateEntityId(), userId, h],
      );
    }
  }

  async countUnusedBackupCodes(userId: string): Promise<number> {
    const rows = await this.db.query<{ n: string }>(
      `
        SELECT count(*)::text AS n
        FROM user_backup_codes
        WHERE user_id = $1 AND used_at IS NULL
      `,
      [userId],
    );
    return Number(rows[0]?.n ?? "0");
  }

  async getLatestBackupCodesCreatedAt(userId: string): Promise<Date | null> {
    const rows = await this.db.query<{ created_at: Date | string }>(
      `
        SELECT max(created_at) AS created_at
        FROM user_backup_codes
        WHERE user_id = $1
      `,
      [userId],
    );
    const value = rows[0]?.created_at;
    if (!value) {
      return null;
    }
    return value instanceof Date ? value : new Date(value);
  }

  async consumeBackupCode(userId: string, codeHash: string): Promise<boolean> {
    const rows = await this.db.query<{ id: string }>(
      `
        UPDATE user_backup_codes AS ubc
        SET used_at = now()
        FROM (
          SELECT id FROM user_backup_codes
          WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL
          LIMIT 1
        ) AS picked
        WHERE ubc.id = picked.id
        RETURNING ubc.id
      `,
      [userId, codeHash],
    );
    return Boolean(rows[0]);
  }

  async replaceBackupCodesOnly(userId: string, backupHashes: string[]): Promise<void> {
    await this.db.transaction(async (tx) => {
      await this.deleteBackupCodesForUser(userId, tx);
      await this.insertBackupCodes(userId, backupHashes, tx);
      await tx.query(
        `
          UPDATE user_totp_credentials
          SET backup_codes_exported_at = NULL
          WHERE user_id = $1
        `,
        [userId],
      );
    });
  }

  async getBackupCodesExportedAt(userId: string): Promise<Date | null> {
    const rows = await this.db.query<{ backup_codes_exported_at: Date | string | null }>(
      `
        SELECT backup_codes_exported_at
        FROM user_totp_credentials
        WHERE user_id = $1
      `,
      [userId],
    );
    const value = rows[0]?.backup_codes_exported_at;
    if (!value) {
      return null;
    }
    return value instanceof Date ? value : new Date(value);
  }

  async ackBackupCodesExport(userId: string): Promise<Date | null> {
    const rows = await this.db.query<{ backup_codes_exported_at: Date | string | null }>(
      `
        UPDATE user_totp_credentials
        SET backup_codes_exported_at = now()
        WHERE user_id = $1
        RETURNING backup_codes_exported_at
      `,
      [userId],
    );
    const value = rows[0]?.backup_codes_exported_at;
    if (!value) {
      return null;
    }
    return value instanceof Date ? value : new Date(value);
  }
}

export class SessionsRepository {
  private readonly db: QueryExecutor;

  constructor(db: QueryExecutor) {
    this.db = db;
  }

  async createSession(input: {
    userId: string;
    tokenHash: string;
    expiresAtIso: string;
    deviceId?: string | null;
    scope?: string | null;
  }): Promise<{ id: string }> {
    const id = generateEntityId();
    const rows = await this.db.query<{ id: string }>(
      `
        INSERT INTO sessions (id, user_id, device_id, token_hash, expires_at, scope)
        VALUES ($1, $2, $3, $4, $5::timestamptz, $6)
        RETURNING id
      `,
      [
        id,
        input.userId,
        input.deviceId ?? null,
        input.tokenHash,
        input.expiresAtIso,
        input.scope ?? null,
      ],
    );
    const row = rows[0];
    if (!row) {
      throw new Error("session insert failed");
    }
    await this.db.query(
      `
        UPDATE devices
        SET last_seen_at = now()
        WHERE user_id = $1 AND status = 'trusted'
      `,
      [input.userId],
    );
    return { id: row.id };
  }

  async findValidByTokenHash(
    tokenHash: string,
    nowIso: string,
  ): Promise<{
    id: string;
    userId: string;
    deviceId: string | null;
    scope: string | null;
    expiresAt: string;
    recoveryProvedAt: string | null;
    recoveryChallenge: string | null;
    recoveryChallengeExpiresAt: string | null;
  } | null> {
    const rows = await this.db.query<{
      id: string;
      user_id: string;
      device_id: string | null;
      scope: string | null;
      expires_at: string | Date;
      recovery_proved_at: string | Date | null;
      recovery_challenge: string | null;
      recovery_challenge_expires_at: string | Date | null;
    }>(
      `
        SELECT id, user_id, device_id, scope, expires_at,
               recovery_proved_at, recovery_challenge, recovery_challenge_expires_at
        FROM sessions
        WHERE token_hash = $1 AND expires_at > $2::timestamptz
        LIMIT 1
      `,
      [tokenHash, nowIso],
    );
    const row = rows[0];
    if (!row) {
      return null;
    }
    const expiresAt =
      row.expires_at instanceof Date
        ? row.expires_at.toISOString()
        : new Date(row.expires_at).toISOString();
    const provedAt = row.recovery_proved_at;
    return {
      id: row.id,
      userId: row.user_id,
      deviceId: row.device_id,
      scope: row.scope,
      expiresAt,
      recoveryProvedAt:
        provedAt == null
          ? null
          : provedAt instanceof Date
            ? provedAt.toISOString()
            : new Date(provedAt).toISOString(),
      recoveryChallenge: row.recovery_challenge,
      recoveryChallengeExpiresAt:
        row.recovery_challenge_expires_at == null
          ? null
          : row.recovery_challenge_expires_at instanceof Date
            ? row.recovery_challenge_expires_at.toISOString()
            : new Date(row.recovery_challenge_expires_at).toISOString(),
    };
  }

  async bindDevice(input: {
    tokenHash: string;
    userId: string;
    deviceId: string;
    /** Recovery claim replaces a session still bound to the pre-claim device. */
    replaceExistingDevice?: boolean;
  }): Promise<boolean> {
    const db = this.db as QueryExecutor & {
      transaction<T>(fn: (tx: QueryExecutor) => Promise<T>): Promise<T>;
    };
    return withUserDeviceLock(input.userId, () => db.transaction(async (tx) => {
      await lockUserDevices(tx, input.userId);
      const devices = await tx.query<{
        status: string;
        creating_session_id: string | null;
      }>(
        `
          SELECT status, creating_session_id::text AS creating_session_id
          FROM devices
          WHERE id = $1 AND user_id = $2
          FOR UPDATE
        `,
        [input.deviceId, input.userId],
      );
      const device = devices[0];
      const status = device?.status;
      if (status !== "trusted" && status !== "pending") {
        return false;
      }
      const sessionRows = await tx.query<{ id: string; device_id: string | null }>(
        `
          SELECT id, device_id::text AS device_id
          FROM sessions
          WHERE token_hash = $1
            AND user_id = $2
            AND expires_at > now()
          FOR UPDATE
        `,
        [input.tokenHash, input.userId],
      );
      const session = sessionRows[0];
      if (!session) {
        return false;
      }
      const replaceExisting = input.replaceExistingDevice === true;
      const boundDeviceId = session.device_id?.trim() ?? "";
      if (
        !replaceExisting &&
        boundDeviceId.length > 0 &&
        !sameDeviceId(boundDeviceId, input.deviceId)
      ) {
        return false;
      }
      // Pending recovery bindings stay with the creating session only.
      if (
        status === "pending" &&
        !pendingRowOwnedBySession(device?.creating_session_id, session.id)
      ) {
        return false;
      }
      const rows = await tx.query<{ id: string }>(
        `
          UPDATE sessions
          SET device_id = $3
          WHERE id = $1
            AND user_id = $2
            AND expires_at > now()
          RETURNING id
        `,
        [session.id, input.userId, input.deviceId],
      );
      return rows.length > 0;
    }));
  }

  async deleteByDeviceId(input: { userId: string; deviceId: string }): Promise<number> {
    const rows = await this.db.query<{ id: string }>(
      `
        DELETE FROM sessions
        WHERE user_id = $1 AND device_id = $2
        RETURNING id
      `,
      [input.userId, input.deviceId],
    );
    return rows.length;
  }

  /** Delete every session for a user (bound and unbound). */
  async deleteByUserId(userId: string): Promise<number> {
    const rows = await this.db.query<{ id: string }>(
      `
        DELETE FROM sessions
        WHERE user_id = $1
        RETURNING id
      `,
      [userId],
    );
    return rows.length;
  }

  async markRecoveryProved(input: { tokenHash: string; userId: string }): Promise<boolean> {
    const rows = await this.db.query<{ id: string }>(
      `
        UPDATE sessions
        SET recovery_proved_at = now(),
            recovery_challenge = NULL,
            recovery_challenge_expires_at = NULL
        WHERE token_hash = $1
          AND user_id = $2
          AND expires_at > now()
        RETURNING id
      `,
      [input.tokenHash, input.userId],
    );
    return Boolean(rows[0]);
  }

  /**
   * Replace this session's single-use recovery challenge.
   * A session that already proved may start another restore on the same
   * access token. The proof grant and device binding are left in place.
   */
  async setRecoveryChallenge(input: {
    tokenHash: string;
    userId: string;
    challenge: string;
    expiresAtIso: string;
  }): Promise<boolean> {
    const rows = await this.db.query<{ id: string }>(
      `
        UPDATE sessions
        SET recovery_challenge = $3,
            recovery_challenge_expires_at = $4::timestamptz
        WHERE token_hash = $1
          AND user_id = $2
          AND device_id IS NOT NULL
          AND expires_at > now()
        RETURNING id
      `,
      [input.tokenHash, input.userId, input.challenge, input.expiresAtIso],
    );
    return Boolean(rows[0]);
  }

  /** Single-use: clear the challenge only if it is still the one presented. */
  async consumeRecoveryChallenge(input: {
    tokenHash: string;
    userId: string;
    challenge: string;
  }): Promise<boolean> {
    const rows = await this.db.query<{ id: string }>(
      `
        UPDATE sessions
        SET recovery_challenge = NULL,
            recovery_challenge_expires_at = NULL
        WHERE token_hash = $1
          AND user_id = $2
          AND device_id IS NOT NULL
          AND recovery_challenge = $3
          AND expires_at > now()
        RETURNING id
      `,
      [input.tokenHash, input.userId, input.challenge],
    );
    return Boolean(rows[0]);
  }

  async deleteByTokenHash(tokenHash: string): Promise<boolean> {
    const rows = await this.db.query<{ id: string }>(
      `
        DELETE FROM sessions
        WHERE token_hash = $1
        RETURNING id
      `,
      [tokenHash],
    );
    return Boolean(rows[0]);
  }
}

function mapUser(
  row: BaseRow & {
    email: string;
    public_key: string;
    public_pq_key?: string | null;
    public_mldsa_key?: string | null;
    public_x25519_key?: string | null;
    public_x25519_key_sig?: string | null;
    locale?: string | null;
  },
): UserRecord {
  return {
    id: row.id,
    email: row.email,
    publicKey: row.public_key,
    publicPqKey: row.public_pq_key ?? null,
    publicMldsaKey: row.public_mldsa_key ?? null,
    publicX25519Key: row.public_x25519_key ?? null,
    publicX25519KeySignature: row.public_x25519_key_sig ?? null,
    locale: row.locale ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at ?? row.created_at,
  };
}

function byteaToBase64(value: unknown): string | null {
  if (value == null) {
    return null;
  }
  if (typeof value === "string") {
    return value;
  }
  if (Buffer.isBuffer(value)) {
    return value.toString("base64");
  }
  if (value instanceof Uint8Array) {
    return Buffer.from(value).toString("base64");
  }
  return null;
}

function mapWorkspace(row: WorkspaceRow): WorkspaceRecord {
  const sentAt = row.plan_change_request_sent_at;
  return {
    id: row.id,
    name: row.name,
    ownerId: row.owner_id,
    planTier: normalizePlanTier(row.plan_tier),
    planCustomOverride: Boolean(row.plan_custom_override),
    planFeatureOverrides: sanitizePlanFeatureOverrides(row.plan_feature_overrides),
    deletedItemsRetentionDays: row.deleted_items_retention_days,
    allowedFileExtensions: row.allowed_file_extensions ?? [],
    maxFileSizeMb: Number(row.max_file_size_mb),
    filesInItemsEnabled: row.files_in_items_enabled ?? true,
    capsulePolicies: workspaceCapsulePoliciesFromDto(
      (row.capsule_policies ?? undefined) as Partial<WorkspaceCapsulePoliciesDto> | undefined,
    ),
    tileColor: row.tile_color,
    logoVaultId: row.logo_vault_id,
    logoAttachmentId: row.logo_attachment_id,
    logoKeyVersion: row.logo_key_version == null ? null : Number(row.logo_key_version),
    logoUpdatedAt:
      row.logo_updated_at == null
        ? null
        : typeof row.logo_updated_at === "string"
          ? row.logo_updated_at
          : row.logo_updated_at.toISOString(),
    clientSettingsKeyVersion:
      row.client_settings_key_version == null ? null : Number(row.client_settings_key_version),
    clientSettingsCiphertext: byteaToBase64(row.client_settings_ciphertext),
    planChangeRequestSentAt:
      sentAt == null
        ? null
        : typeof sentAt === "string"
          ? sentAt
          : sentAt.toISOString(),
    createdAt: row.created_at,
    updatedAt: row.updated_at ?? row.created_at,
  };
}

function mapVault(
  row: BaseRow & {
    workspace_id: string;
    name: string;
    description?: string;
    icon?: string;
    is_personal: boolean;
    owner_id: string | null;
    crypto_version: number;
    member_count?: number;
  },
): VaultRecord {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    name: row.name,
    description: row.description ?? "",
    icon: row.icon ?? "",
    isPersonal: row.is_personal,
    ownerId: row.owner_id,
    cryptoVersion: row.crypto_version,
    memberCount: row.member_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at ?? row.created_at,
  };
}

function mapItem(
  row: BaseRow & { vault_id: string; encrypted_data: Buffer; version: number },
): ItemRecord {
  return {
    id: row.id,
    vaultId: row.vault_id,
    encryptedData: Uint8Array.from(row.encrypted_data),
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at ?? row.created_at,
  };
}

function mapDevice(row: {
  id: string;
  user_id: string;
  device_fingerprint: string;
  device_name: string;
  device_public_key: string;
  device_share: Buffer | null;
  platform: string;
  os_name: string;
  os_version: string;
  app_version: string;
  client_type: string;
  user_agent: string;
  ip_first: string;
  ip_last: string;
  status: "trusted" | "pending" | "revoked" | "blocked";
  created_at: string | Date;
  last_seen_at: string | Date | null;
  approved_by: string | null;
  approved_at: string | Date | null;
  rejected_at: string | Date | null;
  rejection_reason: string | null;
  revoked_at: string | Date | null;
  blocked_until?: string | Date | null;
}): DeviceRecord {
  return {
    id: row.id,
    userId: row.user_id,
    deviceFingerprint: row.device_fingerprint,
    deviceName: row.device_name,
    devicePublicKey: row.device_public_key,
    deviceShare: row.device_share ? Uint8Array.from(row.device_share) : null,
    platform: row.platform,
    osName: row.os_name,
    osVersion: row.os_version,
    appVersion: row.app_version,
    clientType: row.client_type,
    userAgent: row.user_agent,
    ipFirst: row.ip_first,
    ipLast: row.ip_last,
    status: row.status,
    createdAt: toIsoString(row.created_at) ?? new Date(0).toISOString(),
    lastSeenAt: toIsoString(row.last_seen_at),
    approvedBy: row.approved_by,
    approvedAt: toIsoString(row.approved_at),
    rejectedAt: toIsoString(row.rejected_at),
    rejectionReason: row.rejection_reason,
    revokedAt: toIsoString(row.revoked_at),
    blockedUntil: toIsoString(row.blocked_until ?? null),
  };
}

function toIsoString(value: string | Date | null): string | null {
  if (value === null) {
    return null;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  return value;
}

function mapEvent(row: {
  id: string;
  vault_id: string;
  actor_id: string | null;
  event_type: string;
  encrypted_payload: Buffer;
  payload_schema_version?: number;
  idempotency_key?: string | null;
  client_created_at?: string | null;
  referenced_item_id?: string | null;
  item_soft_deleted?: boolean | null;
  version: number;
  created_at: string;
}): EventRecord {
  return {
    id: row.id,
    vaultId: row.vault_id,
    actorId: row.actor_id,
    eventType: row.event_type,
    encryptedPayload: Uint8Array.from(row.encrypted_payload),
    payloadSchemaVersion: row.payload_schema_version ?? 2,
    idempotencyKey: row.idempotency_key ?? null,
    clientCreatedAt: row.client_created_at ?? null,
    referencedItemId: row.referenced_item_id ?? null,
    itemSoftDeleted:
      row.item_soft_deleted === true
        ? true
        : row.item_soft_deleted === false
          ? false
          : null,
    version: row.version,
    createdAt: row.created_at,
  };
}
