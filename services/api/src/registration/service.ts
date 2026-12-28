import {
  X25519_PUBLIC_KEY_LEN,
  buildX25519IdentityAttestationMessage,
  ed25519Verify,
} from "@okkey/crypto";

import type { AuthService } from "../auth/service.ts";
import type { ApiConfig } from "../config.ts";
import { effectiveDeploymentMode } from "../deployment-mode.ts";
import {
  CRYPTO_CAPABILITY_REQUIRED,
  CRYPTO_CAPABILITY_REQUIRED_STATUS_CODE,
  buildCapabilityPolicyDetails,
  evaluateCapabilityDecision,
} from "../crypto/capability-policy.ts";
import { getCryptoRolloutGateViolation } from "../crypto/rollout-gates.ts";
import { mergeEncryptedBlobMeta, parseEncryptedBlobInput, type EncryptedBlob } from "../crypto/encrypted-blob.ts";
import { logCryptoPolicyViolation } from "../crypto/policy-log.ts";
import {
  getCryptoWritePolicyViolation,
} from "../crypto/policy.ts";
import { ensureApiCryptoWasm } from "../crypto/wasm-runtime.ts";
import { generateEntityId, isEntityId } from "../entity-id.ts";
import type { Logger } from "../logger.ts";
import {
  recordCapabilityDecision,
  recordCryptoOperationOutcome,
  startCryptoOperationTimer,
} from "../observability/crypto-rollout.ts";
import type { SessionService } from "../session/service.ts";
import { createLoginVerifier, LOGIN_KEY_LEN } from "../crypto/login-verifier.ts";
import { SESSION_SCOPE_REGISTRATION_RECOVERY } from "../session/scopes.ts";
import { readInstanceSettings } from "../setup/instance-access.ts";
import { incrementFixedWindow } from "../storage/fixed-window-counter.ts";
import type { PostgresDatabase, QueryExecutor } from "../storage/postgres.ts";
import type { UsersRepository } from "../storage/repositories.ts";
import {
  WorkspaceMembersServiceError,
} from "../workspace-members/service.ts";
import { insertRegistrationBundle } from "./repository.ts";
import { assertOpaqueSplitKeyShare, assertSplitKeyShareB } from "./split-key-transport-policy.ts";

export type ConsumeInviteDuringRegistration = (
  tx: QueryExecutor,
  input: { tokenHash: string; userId: string; email: string },
) => Promise<{ workspaceId: string; vaultId: string }>;

const KDF_SALT_LEN = 16;
const ED25519_PK_LEN = 32;
/** ML-KEM-768 encapsulation key (FIPS 203). */
const MLKEM768_EK_LEN = 1184;
/** ML-DSA-65 verifying key (FIPS 204). */
const MLDSA65_PK_LEN = 1952;
/** Dedicated X25519 identity public key. */
const X25519_PK_LEN = 32;
/** Min `EncryptedBlob.payload` bytes: 24-byte nonce + AEAD ciphertext of v1 hybrid private bundle. */
const MIN_ENCRYPTED_USER_IDENTITY_PAYLOAD_LEN = 2473;
const SUPPORTED_KDF_PARAMS_VERSIONS = new Set([1, 2]);

export class RegistrationError extends Error {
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

export interface RegisterCompleteInput {
  authStateId: string;
  userPublicKey: string;
  userPublicPqKey: string;
  userPublicMldsaKey: string;
  /** Optional dedicated X25519 identity public key (base64). */
  userPublicX25519Key?: string | null;
  /**
   * Optional Ed25519 attestation over userId + X25519 public key.
   * When present with {@link userPublicX25519Key}, the key is stored at INSERT
   * after verification (same message as `POST /account/identity/x25519-key`).
   * Without a signature the public key is not stored; clients publish after registration.
   */
  userPublicX25519KeySignature?: string | null;
  /**
   * Client-chosen user id when {@link userPublicX25519KeySignature} is set.
   * Ignored when no signature is present.
   */
  requestedUserId?: string | null;
  encryptedPrivateKey: EncryptedBlob;
  serverKeyShare: Uint8Array;
  passwordKdfSalt: Uint8Array;
  passwordKdfParamsVersion: number;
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
  deviceCryptoCapable?: boolean;
  /** When set, used as the default workspace name instead of "Personal". */
  personalWorkspaceName?: string;
  /** When set, used as the personal vault name instead of {@link DEFAULT_PERSONAL_VAULT_NAME}. */
  personalVaultName?: string;
  firstName?: string | null;
  lastName?: string | null;
  /**
   * Preferred UI/email locale. Caller must pass a normalized supported tag or null.
   * Unknown/absent values are stored as NULL.
   */
  locale?: string | null;
  /** 32-byte client login key. Hashed before storage. Never the master password. */
  loginKey?: Uint8Array | null;
}

/** Public ids always returned; bootstrap token only on first successful completion. */
export interface RegisterCompleteResult {
  userId: string;
  workspaceId: string;
  vaultId: string;
  deviceId: string;
  deviceStatus: "trusted";
  /**
   * Workspace joined via invite during registration.
   * On SaaS this is distinct from the personal `workspaceId`.
   * On self-hosted invite registration, `workspaceId` is the instance workspace
   * and this field is omitted (same id).
   */
  acceptedWorkspaceId?: string;
  accessToken?: string;
  expiresAt?: string;
  tokenType?: "Bearer";
  /** Present when `accessToken` is issued; always `registration_recovery`. */
  scope?: typeof SESSION_SCOPE_REGISTRATION_RECOVERY;
}

/** Cached idempotency payload — never includes bearer material. */
interface RegisterCompleteCachedIds {
  userId: string;
  workspaceId: string;
  vaultId: string;
  deviceId: string;
  deviceStatus: "trusted";
  acceptedWorkspaceId?: string;
}

export interface RegistrationServiceDeps {
  authService: AuthService;
  users: Pick<UsersRepository, "findByEmail" | "hasAnyUsers">;
  postgres: PostgresDatabase;
  redis: {
    get(key: string): Promise<string | null>;
    setWithTtl(key: string, value: string, ttlSeconds: number): Promise<void>;
    setIfNotExistsWithTtl(key: string, value: string, ttlSeconds: number): Promise<boolean>;
    del(key: string): Promise<number>;
    incr(key: string): Promise<number>;
    expire(key: string, seconds: number): Promise<boolean>;
    ttl(key: string): Promise<number>;
  };
  sessionService: Pick<SessionService, "createSession">;
  config: ApiConfig;
  /**
   * When auth state carries `inviteTokenHash`, consume the invite in the same
   * transaction as account creation. Bound after WorkspaceMembersService exists.
   */
  consumeInviteDuringRegistration?: ConsumeInviteDuringRegistration;
  now?: () => Date;
  log?: Logger;
}

export function registrationResultRedisKey(authStateId: string): string {
  return `registration:result:${authStateId}`;
}

export class RegistrationService {
  private readonly authService: AuthService;
  private readonly users: Pick<UsersRepository, "findByEmail">;
  private readonly postgres: PostgresDatabase;
  private readonly redis: RegistrationServiceDeps["redis"];
  private readonly sessionService: Pick<SessionService, "createSession">;
  private readonly config: ApiConfig;
  private consumeInviteDuringRegistration: ConsumeInviteDuringRegistration | undefined;
  private readonly now: () => Date;
  private readonly log: Logger | undefined;

  constructor(deps: RegistrationServiceDeps) {
    this.authService = deps.authService;
    this.users = deps.users;
    this.postgres = deps.postgres;
    this.redis = deps.redis;
    this.sessionService = deps.sessionService;
    this.config = deps.config;
    this.consumeInviteDuringRegistration = deps.consumeInviteDuringRegistration;
    this.now = deps.now ?? (() => new Date());
    this.log = deps.log;
  }

  /** Late-bind invite consumption after WorkspaceMembersService is constructed. */
  setConsumeInviteDuringRegistration(fn: ConsumeInviteDuringRegistration): void {
    this.consumeInviteDuringRegistration = fn;
  }

  private async consumeRateLimit(
    key: string,
    limit: number,
    windowSeconds: number,
  ): Promise<void> {
    const count = await incrementFixedWindow(this.redis, key, windowSeconds);
    if (count > limit) {
      throw new RegistrationError("AUTH_RATE_LIMITED", 429, "rate limited");
    }
  }

  private async consumeRegisterCompleteRateLimits(
    requestIp: string | null,
    email: string | null,
  ): Promise<void> {
    if (requestIp) {
      await this.consumeRateLimit(
        `auth:rate:register-complete:ip:${requestIp}`,
        this.config.authRateLimitRegisterCompletePerIp,
        this.config.authRateLimitWindowSeconds,
      );
    }
    if (email) {
      await this.consumeRateLimit(
        `auth:rate:register-complete:email:${email}`,
        this.config.authRateLimitRegisterCompletePerEmail,
        this.config.authRateLimitWindowSeconds,
      );
    }
  }

  private parseCachedIds(raw: string): RegisterCompleteCachedIds | null {
    try {
      const parsed = JSON.parse(raw) as Partial<RegisterCompleteCachedIds>;
      if (
        parsed.userId &&
        parsed.workspaceId &&
        parsed.vaultId &&
        parsed.deviceId &&
        parsed.deviceStatus === "trusted"
      ) {
        return {
          userId: parsed.userId,
          workspaceId: parsed.workspaceId,
          vaultId: parsed.vaultId,
          deviceId: parsed.deviceId,
          deviceStatus: "trusted",
          ...(typeof parsed.acceptedWorkspaceId === "string" && parsed.acceptedWorkspaceId
            ? { acceptedWorkspaceId: parsed.acceptedWorkspaceId }
            : {}),
        };
      }
    } catch {
      /* ignore */
    }
    return null;
  }

  async completeRegistration(input: RegisterCompleteInput): Promise<RegisterCompleteResult> {
    const stopTimer = startCryptoOperationTimer(this.log, {
      operation: "registration.complete",
      deployEnv: this.config.deployEnv,
      rolloutMode: this.config.cryptoRolloutMode,
    });
    const rolloutGateViolation = getCryptoRolloutGateViolation(this.config, "registration.complete");
    if (rolloutGateViolation) {
      recordCryptoOperationOutcome(this.log, {
        operation: "registration.complete",
        deployEnv: this.config.deployEnv,
        rolloutMode: this.config.cryptoRolloutMode,
        outcome: "blocked",
        code: rolloutGateViolation.code,
      });
      stopTimer();
      throw new RegistrationError(
        rolloutGateViolation.code,
        rolloutGateViolation.statusCode,
        rolloutGateViolation.message,
        rolloutGateViolation.details,
      );
    }

    // Idempotent replay first (no rate-limit burn). Then auth-state / budgets.
    const cached = await this.redis.get(registrationResultRedisKey(input.authStateId));
    if (cached) {
      const ids = this.parseCachedIds(cached);
      if (ids) {
        recordCryptoOperationOutcome(this.log, {
          operation: "registration.complete",
          deployEnv: this.config.deployEnv,
          rolloutMode: this.config.cryptoRolloutMode,
          outcome: "success",
        });
        stopTimer();
        // Idempotent replay: public ids only — never re-mint or return a bearer.
        return ids;
      }
    }

    const authState = await this.authService.readAuthState(input.authStateId);
    if (!authState) {
      // Budget failed lookups by IP so missing/expired ids cannot be probed cheaply.
      await this.consumeRegisterCompleteRateLimits(input.requestIp, null);
      throw new RegistrationError(
        "AUTH_CHALLENGE_EXPIRED",
        410,
        "auth state expired or missing",
      );
    }
    await this.consumeRegisterCompleteRateLimits(input.requestIp, authState.email);
    if (authState.userId !== null) {
      throw new RegistrationError(
        "AUTH_CHALLENGE_INVALID",
        400,
        "auth state is not valid for new user registration",
      );
    }

    const existing = await this.users.findByEmail(authState.email);
    if (existing) {
      throw new RegistrationError(
        "REGISTRATION_ALREADY_COMPLETED",
        409,
        "user already registered for this email",
      );
    }

    this.validateCryptoPayload(input);
    const loginVerifier = this.loginVerifierFromKey(input.loginKey);

    const nowIso = this.now().toISOString();
    const userId = this.resolveRegistrationUserId(input);
    const verifiedX25519 = this.resolveVerifiedX25519ForRegistration({
      userId,
      userPublicKey: input.userPublicKey,
      userPublicX25519Key: input.userPublicX25519Key,
      userPublicX25519KeySignature: input.userPublicX25519KeySignature,
    });

    try {
      const encryptedPrivateKey = this.validateEncryptedPrivateKey(input.encryptedPrivateKey, {
        hasX25519Identity: Boolean(input.userPublicX25519Key?.trim()),
      });
      const inviteTokenHash = authState.inviteTokenHash?.trim() || null;
      const selfHosted = effectiveDeploymentMode(this.config) === "self_hosted";
      const catalogHasUsers = await this.users.hasAnyUsers();

      // Self-hosted: only the first owner (empty catalog / setup wizard) may create a workspace.
      // Every later registration requires a valid invite to the instance workspace.
      if (selfHosted && catalogHasUsers && !inviteTokenHash) {
        throw new RegistrationError(
          "REGISTRATION_INVITE_REQUIRED",
          403,
          "registration requires a valid invitation to the instance workspace",
        );
      }
      if (inviteTokenHash && !this.consumeInviteDuringRegistration) {
        throw new RegistrationError(
          "INVITE_ACCEPT_UNAVAILABLE",
          503,
          "invite registration is temporarily unavailable",
        );
      }

      const skipPersonalWorkspace = selfHosted && Boolean(inviteTokenHash);

      const bundle = await this.postgres.transaction(async (tx) => {
        if (selfHosted && inviteTokenHash) {
          await this.assertInviteTargetsInstanceWorkspace(tx, inviteTokenHash);
        }

        const created = await insertRegistrationBundle(tx, {
          userId,
          email: authState.email,
          publicKey: input.userPublicKey.trim(),
          publicPqKey: input.userPublicPqKey.trim(),
          publicMldsaKey: input.userPublicMldsaKey.trim(),
          publicX25519Key: verifiedX25519?.publicKey ?? null,
          publicX25519KeySignature: verifiedX25519?.signature ?? null,
          encryptedPrivateKey,
          serverKeyShare: input.serverKeyShare,
          passwordKdfSalt: input.passwordKdfSalt,
          passwordKdfParamsVersion: input.passwordKdfParamsVersion,
          deviceFingerprint: input.deviceFingerprint.trim().toLowerCase(),
          deviceName: input.deviceName.trim().slice(0, 255) || "Unknown device",
          devicePublicKey: input.devicePublicKey.trim(),
          deviceShare: input.deviceShare,
          platform: input.platform,
          osName: input.osName,
          osVersion: input.osVersion,
          appVersion: input.appVersion,
          clientType: input.clientType,
          userAgent: input.userAgent,
          requestIp: input.requestIp,
          nowIso,
          personalWorkspaceName: input.personalWorkspaceName,
          personalVaultName: input.personalVaultName,
          firstName: input.firstName ?? null,
          lastName: input.lastName ?? null,
          locale: input.locale ?? null,
          planTier: this.config.defaultWorkspacePlanTier,
          loginVerifier: loginVerifier?.verifier ?? null,
          loginVerifierSalt: loginVerifier?.salt ?? null,
          loginVerifierParamsVersion: loginVerifier?.paramsVersion ?? null,
          skipPersonalWorkspace,
        });
        let acceptedWorkspaceId: string | undefined;
        let workspaceId = created.workspaceId;
        let vaultId = created.vaultId;
        if (inviteTokenHash) {
          try {
            const accepted = await this.consumeInviteDuringRegistration!(tx, {
              tokenHash: inviteTokenHash,
              userId: created.userId,
              email: authState.email,
            });
            acceptedWorkspaceId = accepted.workspaceId;
            if (skipPersonalWorkspace) {
              // Self-hosted: the instance workspace is the only workspace.
              workspaceId = accepted.workspaceId;
              vaultId = accepted.vaultId;
            }
          } catch (error) {
            throw this.mapInviteRegistrationError(error);
          }
        }
        return {
          userId: created.userId,
          workspaceId,
          vaultId,
          deviceId: created.deviceId,
          acceptedWorkspaceId,
        };
      });

      const session = await this.sessionService.createSession(bundle.userId, {
        ttlSeconds: this.config.registrationBootstrapSessionTtlSeconds,
        scope: SESSION_SCOPE_REGISTRATION_RECOVERY,
        deviceId: bundle.deviceId,
      });

      const cachedIds: RegisterCompleteCachedIds = {
        userId: bundle.userId,
        workspaceId: bundle.workspaceId,
        vaultId: bundle.vaultId,
        deviceId: bundle.deviceId,
        deviceStatus: "trusted",
        ...(bundle.acceptedWorkspaceId
          ? { acceptedWorkspaceId: bundle.acceptedWorkspaceId }
          : {}),
      };

      // Persist public ids only — never cache the bootstrap bearer.
      await this.redis.setWithTtl(
        registrationResultRedisKey(input.authStateId),
        JSON.stringify(cachedIds),
        this.config.registrationResultTtlSeconds,
      );
      await this.authService.removeAuthState(input.authStateId);

      this.log?.info("registration.complete", {
        event: "registration_bootstrap_session_minted",
        user_id: bundle.userId,
        device_id: bundle.deviceId,
        scope: SESSION_SCOPE_REGISTRATION_RECOVERY,
        expires_at: session.expiresAt,
        request_ip: input.requestIp,
      });

      recordCryptoOperationOutcome(this.log, {
        operation: "registration.complete",
        deployEnv: this.config.deployEnv,
        rolloutMode: this.config.cryptoRolloutMode,
        outcome: "success",
      });

      return {
        ...cachedIds,
        accessToken: session.accessToken,
        expiresAt: session.expiresAt,
        tokenType: "Bearer",
        scope: SESSION_SCOPE_REGISTRATION_RECOVERY,
      };
    } catch (error) {
      recordCryptoOperationOutcome(this.log, {
        operation: "registration.complete",
        deployEnv: this.config.deployEnv,
        rolloutMode: this.config.cryptoRolloutMode,
        outcome: "error",
        code: error instanceof RegistrationError ? error.code : "UNEXPECTED",
      });
      if (isPgUniqueViolation(error)) {
        throw new RegistrationError(
          "REGISTRATION_CONFLICT",
          409,
          "registration conflict",
        );
      }
      throw error;
    } finally {
      stopTimer();
    }
  }

  private mapInviteRegistrationError(error: unknown): RegistrationError {
    if (error instanceof RegistrationError) {
      return error;
    }
    if (error instanceof WorkspaceMembersServiceError) {
      return new RegistrationError(error.code, error.statusCode, error.message);
    }
    return new RegistrationError(
      "INVITE_ACCEPT_FAILED",
      500,
      "could not accept invitation during registration",
    );
  }

  /**
   * Self-hosted invites must target the instance workspace only.
   * Before setup finish writes workspace_id, reject all invites (fail-closed).
   */
  private async assertInviteTargetsInstanceWorkspace(
    tx: QueryExecutor,
    tokenHash: string,
  ): Promise<void> {
    const settings = await readInstanceSettings(tx);
    if (!settings.workspaceId) {
      throw new RegistrationError(
        "INSTANCE_WORKSPACE_NOT_READY",
        409,
        "instance workspace is not ready for invitations",
      );
    }
    const inviteRows = await tx.query<{ workspace_id: string }>(
      `
        SELECT workspace_id
        FROM workspace_invitations
        WHERE token_hash = $1
        LIMIT 1
      `,
      [tokenHash],
    );
    const inviteWorkspaceId = inviteRows[0]?.workspace_id;
    if (!inviteWorkspaceId || String(inviteWorkspaceId) !== settings.workspaceId) {
      throw new RegistrationError(
        "INVITE_WORKSPACE_NOT_INSTANCE",
        403,
        "invitation does not target the instance workspace",
      );
    }
  }

  private loginVerifierFromKey(loginKey: Uint8Array | null | undefined) {
    if (!loginKey) {
      return null;
    }
    if (loginKey.length !== LOGIN_KEY_LEN) {
      throw new RegistrationError(
        "CRYPTO_PAYLOAD_INVALID",
        400,
        "login_key must be 32 bytes",
      );
    }
    return createLoginVerifier(loginKey);
  }

  private validateCryptoPayload(input: RegisterCompleteInput): void {
    try {
      assertOpaqueSplitKeyShare(input.serverKeyShare, "server_key_share");
      assertSplitKeyShareB(input.deviceShare);
    } catch (error: unknown) {
      throw new RegistrationError(
        "CRYPTO_PAYLOAD_INVALID",
        400,
        error instanceof Error ? error.message : "invalid split-key share",
      );
    }
    if (input.passwordKdfSalt.length !== KDF_SALT_LEN) {
      throw new RegistrationError(
        "CRYPTO_PAYLOAD_INVALID",
        400,
        "password_kdf_salt must be 16 bytes",
      );
    }
    if (!SUPPORTED_KDF_PARAMS_VERSIONS.has(input.passwordKdfParamsVersion)) {
      throw new RegistrationError(
        "CRYPTO_PAYLOAD_INVALID",
        400,
        "unsupported password_kdf_params_version",
      );
    }
    const kdfPolicyViolation = getCryptoWritePolicyViolation(
      this.config,
      input.passwordKdfParamsVersion,
    );
    if (kdfPolicyViolation) {
      logCryptoPolicyViolation(this.log, {
        reason: "policy",
        deployEnv: this.config.deployEnv,
        requestedVersion: input.passwordKdfParamsVersion,
      });
      throw new RegistrationError(
        kdfPolicyViolation.code,
        kdfPolicyViolation.statusCode,
        kdfPolicyViolation.message,
        kdfPolicyViolation.details,
      );
    }

    const pkBytes = decodeBase64Key(input.userPublicKey, "user_public_key");
    if (pkBytes.length !== ED25519_PK_LEN) {
      throw new RegistrationError(
        "CRYPTO_PAYLOAD_INVALID",
        400,
        "user_public_key must decode to 32 bytes",
      );
    }

    const pqBytes = decodeBase64Key(input.userPublicPqKey, "user_public_pq_key");
    if (pqBytes.length !== MLKEM768_EK_LEN) {
      throw new RegistrationError(
        "CRYPTO_PAYLOAD_INVALID",
        400,
        "user_public_pq_key must decode to 1184 bytes (ML-KEM-768)",
      );
    }
    const mldsaBytes = decodeBase64Key(input.userPublicMldsaKey, "user_public_mldsa_key");
    if (mldsaBytes.length !== MLDSA65_PK_LEN) {
      throw new RegistrationError(
        "CRYPTO_PAYLOAD_INVALID",
        400,
        "user_public_mldsa_key must decode to 1952 bytes (ML-DSA-65)",
      );
    }
    if (input.userPublicX25519Key != null && input.userPublicX25519Key.trim()) {
      const x25519Bytes = decodeBase64Key(input.userPublicX25519Key, "user_public_x25519_key");
      if (x25519Bytes.length !== X25519_PK_LEN) {
        throw new RegistrationError(
          "CRYPTO_PAYLOAD_INVALID",
          400,
          "user_public_x25519_key must decode to 32 bytes (X25519)",
        );
      }
    }
    if (input.userPublicX25519KeySignature != null && input.userPublicX25519KeySignature.trim()) {
      if (!input.userPublicX25519Key?.trim()) {
        throw new RegistrationError(
          "CRYPTO_PAYLOAD_INVALID",
          400,
          "user_public_x25519_key_signature requires user_public_x25519_key",
        );
      }
      const sigBytes = decodeBase64Key(
        input.userPublicX25519KeySignature,
        "user_public_x25519_key_signature",
      );
      if (sigBytes.length !== 64) {
        throw new RegistrationError(
          "CRYPTO_PAYLOAD_INVALID",
          400,
          "user_public_x25519_key_signature must decode to 64 bytes",
        );
      }
    }
    const capabilityDecision = evaluateCapabilityDecision({
      mode: this.config.cryptoRolloutMode,
      operation: "registration.complete",
      requirements: [
        { subject: "user", capability: "pq_identity", present: pqBytes.length === MLKEM768_EK_LEN },
        { subject: "device", capability: "pq_device", present: input.deviceCryptoCapable === true },
      ],
    });
    recordCapabilityDecision(this.log, {
      operation: "registration.complete",
      mode: capabilityDecision.mode,
      allowed: capabilityDecision.allowed,
      deployEnv: this.config.deployEnv,
      subject: "user",
    });
    recordCapabilityDecision(this.log, {
      operation: "registration.complete",
      mode: capabilityDecision.mode,
      allowed: capabilityDecision.allowed,
      deployEnv: this.config.deployEnv,
      subject: "device",
    });
    if (!capabilityDecision.allowed) {
      logCryptoPolicyViolation(this.log, {
        reason: "capability",
        deployEnv: this.config.deployEnv,
        requestedVersion: input.passwordKdfParamsVersion,
        rolloutMode: capabilityDecision.mode,
        missingCapabilities: capabilityDecision.missing,
      });
      throw new RegistrationError(
        CRYPTO_CAPABILITY_REQUIRED,
        CRYPTO_CAPABILITY_REQUIRED_STATUS_CODE,
        "strict rollout mode requires PQ-capable user/device",
        buildCapabilityPolicyDetails({
          mode: capabilityDecision.mode,
          operation: "registration.complete",
          missing: capabilityDecision.missing,
        }),
      );
    }

    if (!isValidFingerprint(input.deviceFingerprint)) {
      throw new RegistrationError(
        "CRYPTO_PAYLOAD_INVALID",
        400,
        "invalid device_fingerprint",
      );
    }
    if (!isValidBase64NonEmpty(input.devicePublicKey)) {
      throw new RegistrationError(
        "CRYPTO_PAYLOAD_INVALID",
        400,
        "invalid device_public_key",
      );
    }
  }

  private resolveRegistrationUserId(input: RegisterCompleteInput): string {
    const signature = input.userPublicX25519KeySignature?.trim() ?? "";
    const requested = input.requestedUserId?.trim() ?? "";
    if (!signature) {
      return generateEntityId();
    }
    if (!requested || !isEntityId(requested)) {
      throw new RegistrationError(
        "CRYPTO_PAYLOAD_INVALID",
        400,
        "user_id must be a snowflake entity id when attesting X25519 at registration",
      );
    }
    return requested;
  }

  /**
   * Store X25519 at registration only when the Ed25519 attestation verifies for
   * the user id being inserted (same message as `POST /account/identity/x25519-key`).
   * Key without signature is not stored.
   */
  private resolveVerifiedX25519ForRegistration(input: {
    userId: string;
    userPublicKey: string;
    userPublicX25519Key?: string | null;
    userPublicX25519KeySignature?: string | null;
  }): { publicKey: string; signature: string } | null {
    const publicKey = input.userPublicX25519Key?.trim() ?? "";
    const signature = input.userPublicX25519KeySignature?.trim() ?? "";
    if (!publicKey || !signature) {
      return null;
    }
    const x25519Bytes = decodeBase64Key(publicKey, "user_public_x25519_key");
    const sigBytes = decodeBase64Key(signature, "user_public_x25519_key_signature");
    const edBytes = decodeBase64Key(input.userPublicKey, "user_public_key");
    if (
      x25519Bytes.length !== X25519_PK_LEN ||
      x25519Bytes.length !== X25519_PUBLIC_KEY_LEN ||
      sigBytes.length !== 64 ||
      edBytes.length !== ED25519_PK_LEN
    ) {
      throw new RegistrationError(
        "CRYPTO_PAYLOAD_INVALID",
        400,
        "user_public_x25519_key attestation material is invalid",
      );
    }
    ensureApiCryptoWasm();
    const message = buildX25519IdentityAttestationMessage({
      userId: input.userId,
      x25519PublicKey: x25519Bytes,
    });
    let verified = false;
    try {
      verified = ed25519Verify(edBytes, message, sigBytes);
    } catch {
      verified = false;
    }
    if (!verified) {
      throw new RegistrationError(
        "CRYPTO_PAYLOAD_INVALID",
        400,
        "user_public_x25519_key_signature verification failed",
      );
    }
    return { publicKey, signature };
  }

  private validateEncryptedPrivateKey(
    value: EncryptedBlob,
    options?: { hasX25519Identity?: boolean },
  ): EncryptedBlob {
    let parsed: ReturnType<typeof parseEncryptedBlobInput>;
    try {
      parsed = parseEncryptedBlobInput(value, {
        fieldName: "encrypted_private_key",
        maxPayloadBytes: 1024 * 1024,
        allowLegacyString: false,
      });
    } catch (error) {
      throw new RegistrationError("CRYPTO_PAYLOAD_INVALID", 400, (error as Error).message);
    }
    if (parsed.payloadBytes.length < MIN_ENCRYPTED_USER_IDENTITY_PAYLOAD_LEN) {
      throw new RegistrationError("CRYPTO_PAYLOAD_INVALID", 400, "encrypted_private_key too short");
    }
    const blobPolicyViolation = getCryptoWritePolicyViolation(
      this.config,
      parsed.blob.crypto_version,
    );
    if (blobPolicyViolation) {
      logCryptoPolicyViolation(this.log, {
        reason: "policy",
        deployEnv: this.config.deployEnv,
        requestedVersion: parsed.blob.crypto_version,
      });
      throw new RegistrationError(
        blobPolicyViolation.code,
        blobPolicyViolation.statusCode,
        blobPolicyViolation.message,
        blobPolicyViolation.details,
      );
    }
    const hasX25519 = options?.hasX25519Identity === true;
    return mergeEncryptedBlobMeta(parsed.blob, {
      entity: "user_private_key_bundle",
      bundle_version: hasX25519 ? 4 : 3,
      identity: hasX25519
        ? "ed25519_mlkem768_mldsa65_x25519_v3"
        : "ed25519_mlkem768_mldsa65_v2",
      key_scope: "account",
    });
  }
}

function decodeBase64Key(value: string, label: string): Uint8Array {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new RegistrationError("CRYPTO_PAYLOAD_INVALID", 400, `${label} is empty`);
  }
  try {
    return Uint8Array.from(Buffer.from(trimmed, "base64"));
  } catch {
    throw new RegistrationError("CRYPTO_PAYLOAD_INVALID", 400, `${label} is not valid base64`);
  }
}

function isValidFingerprint(value: string): boolean {
  const trimmed = value.trim();
  // Legacy random hex (32–128 chars).
  if (/^[a-f0-9]{32,128}$/i.test(trimmed)) {
    return true;
  }
  // Structured: web_app-chrome-macos-14.5 (no IP/geo).
  return /^(web_app|mobile_app|desktop_app|extension)-[a-z0-9]+-[a-z0-9]+-[a-z0-9.]+$/i.test(
    trimmed,
  );
}

function isPgUniqueViolation(error: unknown): boolean {
  if (typeof error === "object" && error !== null && "code" in error) {
    return (error as { code: string }).code === "23505";
  }
  if (typeof error === "object" && error !== null && "cause" in error) {
    return isPgUniqueViolation((error as { cause: unknown }).cause);
  }
  return false;
}

function isValidBase64NonEmpty(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length % 4 !== 0) {
    return false;
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) {
    return false;
  }
  try {
    return Buffer.from(trimmed, "base64").length > 0;
  } catch {
    return false;
  }
}
