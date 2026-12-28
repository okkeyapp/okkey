import { isCurrentMasterPasswordPolicyVersion } from "@okkey/types";

import { decodeLoginKey } from "../crypto/login-verifier.ts";
import {
  CLIENT_UPGRADE_REQUIRED,
  CLIENT_UPGRADE_REQUIRED_MESSAGE,
  CLIENT_UPGRADE_REQUIRED_STATUS,
} from "../crypto/client-upgrade.ts";
import { normalizeSupportedLocaleTag } from "../email/locale.ts";
import { getHeader, json, readJsonBodyLimited, rethrowIfRequestBodyTooLarge, type RouteHandler } from "../http.ts";
import { SINGLE_ENCRYPTED_BLOB_JSON_BODY_MAX_BYTES } from "../request-body-limits.ts";
import { RegistrationError, type RegistrationService } from "../registration/service.ts";
import type { EncryptedBlob } from "../crypto/encrypted-blob.ts";
import { requestClientIp } from "../request-ip.ts";

interface RegisterCompleteBody {
  /** Wire may send non-strings; validated by {@link parseAuthStateId}. */
  auth_state_id?: unknown;
  user_public_key?: string;
  user_public_pq_key?: string;
  user_public_mldsa_key?: string;
  /** Optional dedicated X25519 identity public key. */
  user_public_x25519_key?: string;
  /** Optional Ed25519 attestation; required to store the X25519 key at registration. */
  user_public_x25519_key_signature?: string;
  /** Client-chosen user id when attesting X25519 at registration. */
  user_id?: string;
  encrypted_private_key?: unknown;
  server_key_share?: string;
  password_kdf_salt?: string;
  password_kdf_params_version?: number;
  /** Client attestation of the current new-password policy. Not a password or length. */
  master_password_policy_version?: unknown;
  device_public_key?: string;
  device_share?: string;
  device_fingerprint?: string;
  device_name?: string;
  platform?: string;
  os_name?: string;
  os_version?: string;
  app_version?: string;
  client_type?: string;
  user_agent?: string;
  /** Optional display name for the default personal workspace (client-localized label). */
  personal_workspace_name?: string;
  /** Optional display name for the personal vault (client-localized; independent of workspace). */
  personal_vault_name?: string;
  /** Optional; persisted for UI when client storage is cleared. */
  first_name?: string;
  last_name?: string;
  /** Optional UI locale; only supported tags are persisted. */
  locale?: unknown;
  /** Base64 32-byte login key. Not the master password. */
  login_key?: string;
  metadata?: {
    platform?: string;
    os_name?: string;
    os_version?: string;
    app_version?: string;
    client_type?: string;
    user_agent?: string;
    crypto_capable?: boolean;
  };
}

const PERSONAL_WORKSPACE_NAME_MAX_LEN = 128;
const PROFILE_NAME_MAX_LEN = 128;

/** Accept CSPRNG hex (32) or legacy snowflake decimal entity ids. */
function parseAuthStateId(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const t = raw.trim();
  if (!t) {
    return null;
  }
  if (/^[0-9a-f]{32}$/i.test(t) || /^\d{10,20}$/.test(t)) {
    return t;
  }
  return null;
}

function parsePersonalWorkspaceName(raw: string | undefined): string | null {
  if (raw === undefined) {
    return null;
  }
  const t = raw.trim();
  if (t.length === 0) {
    return null;
  }
  if (t.length > PERSONAL_WORKSPACE_NAME_MAX_LEN) {
    return null;
  }
  if (/[\u0000-\u001f\u007f]/.test(t)) {
    return null;
  }
  return t;
}

function parseOptionalProfileName(raw: string | undefined): string | null {
  if (raw === undefined) {
    return null;
  }
  const t = raw.trim();
  if (t.length === 0) {
    return null;
  }
  if (t.length > PROFILE_NAME_MAX_LEN) {
    return null;
  }
  if (/[\u0000-\u001f\u007f]/.test(t)) {
    return null;
  }
  return t;
}

/**
 * Persist only supported locales. Unknown / non-string / empty → null
 * (registration still succeeds; never store arbitrary strings).
 */
function parseOptionalLocale(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  return normalizeSupportedLocaleTag(raw);
}

function resolveMetadata(body: RegisterCompleteBody): {
  platform: string;
  osName: string;
  osVersion: string;
  appVersion: string;
  clientType: string;
  userAgent: string;
  deviceCryptoCapable: boolean;
} {
  const metadata = body.metadata ?? {};
  return {
    platform: metadata.platform ?? body.platform ?? "unknown",
    osName: metadata.os_name ?? body.os_name ?? "unknown",
    osVersion: metadata.os_version ?? body.os_version ?? "unknown",
    appVersion: metadata.app_version ?? body.app_version ?? "unknown",
    clientType: metadata.client_type ?? body.client_type ?? "unknown",
    userAgent: metadata.user_agent ?? body.user_agent ?? "",
    deviceCryptoCapable: metadata.crypto_capable === true,
  };
}

function decodeRequiredBase64(value: string | undefined): Uint8Array | null {
  if (!value?.trim()) {
    return null;
  }
  try {
    const buf = Uint8Array.from(Buffer.from(value.trim(), "base64"));
    return buf;
  } catch {
    return null;
  }
}

export function createRegisterCompleteRoute(
  registrationService: RegistrationService,
  trustedProxyHops = 0,
): RouteHandler {
  return async (ctx) => {
    let body: RegisterCompleteBody;
    try {
      body = await readJsonBodyLimited<RegisterCompleteBody>(ctx.req, SINGLE_ENCRYPTED_BLOB_JSON_BODY_MAX_BYTES);
    } catch (error) {
      rethrowIfRequestBodyTooLarge(error);
      json(
        ctx.res,
        400,
        errorPayload("REGISTRATION_BAD_REQUEST", "invalid json", ctx.requestId),
      );
      return;
    }

    const authStateId = parseAuthStateId(body.auth_state_id);
    if (!authStateId) {
      json(
        ctx.res,
        400,
        errorPayload(
          "REGISTRATION_BAD_REQUEST",
          "auth_state_id is required (opaque hex or legacy snowflake)",
          ctx.requestId,
        ),
      );
      return;
    }

    if (typeof body.user_public_mldsa_key !== "string" || !body.user_public_mldsa_key.trim()) {
      json(
        ctx.res,
        CLIENT_UPGRADE_REQUIRED_STATUS,
        errorPayload(CLIENT_UPGRADE_REQUIRED, CLIENT_UPGRADE_REQUIRED_MESSAGE, ctx.requestId),
      );
      return;
    }

    const requiredString = [
      ["user_public_key", body.user_public_key],
      ["user_public_pq_key", body.user_public_pq_key],
      ["encrypted_private_key", body.encrypted_private_key],
      ["server_key_share", body.server_key_share],
      ["password_kdf_salt", body.password_kdf_salt],
      ["device_public_key", body.device_public_key],
      ["device_share", body.device_share],
      ["device_fingerprint", body.device_fingerprint],
      ["device_name", body.device_name],
    ] as const;
    for (const [name, val] of requiredString) {
      if (!val || (typeof val === "string" && !val.trim())) {
        json(
          ctx.res,
          400,
          errorPayload(
            "REGISTRATION_BAD_REQUEST",
            `${name} is required`,
            ctx.requestId,
          ),
        );
        return;
      }
    }

    if (body.password_kdf_params_version === undefined) {
      json(
        ctx.res,
        400,
        errorPayload(
          "REGISTRATION_BAD_REQUEST",
          "password_kdf_params_version is required",
          ctx.requestId,
        ),
      );
      return;
    }

    if (!isCurrentMasterPasswordPolicyVersion(body.master_password_policy_version)) {
      json(
        ctx.res,
        400,
        errorPayload(
          "MASTER_PASSWORD_POLICY_REJECTED",
          "master_password_policy_version is not the current policy",
          ctx.requestId,
        ),
      );
      return;
    }

    if (!body.encrypted_private_key || typeof body.encrypted_private_key !== "object") {
      json(
        ctx.res,
        400,
        errorPayload(
          "REGISTRATION_BAD_REQUEST",
          "encrypted_private_key must be an EncryptedBlob object",
          ctx.requestId,
        ),
      );
      return;
    }

    const personalWorkspaceName = parsePersonalWorkspaceName(body.personal_workspace_name);
    if (
      body.personal_workspace_name !== undefined &&
      body.personal_workspace_name.trim() !== "" &&
      personalWorkspaceName === null
    ) {
      json(
        ctx.res,
        400,
        errorPayload(
          "REGISTRATION_BAD_REQUEST",
          "personal_workspace_name is invalid (length, control characters)",
          ctx.requestId,
        ),
      );
      return;
    }

    const personalVaultName = parsePersonalWorkspaceName(body.personal_vault_name);
    if (
      body.personal_vault_name !== undefined &&
      body.personal_vault_name.trim() !== "" &&
      personalVaultName === null
    ) {
      json(
        ctx.res,
        400,
        errorPayload(
          "REGISTRATION_BAD_REQUEST",
          "personal_vault_name is invalid (length, control characters)",
          ctx.requestId,
        ),
      );
      return;
    }

    const firstNameForDb = parseOptionalProfileName(body.first_name);
    if (
      body.first_name !== undefined &&
      body.first_name.trim() !== "" &&
      firstNameForDb === null
    ) {
      json(
        ctx.res,
        400,
        errorPayload(
          "REGISTRATION_BAD_REQUEST",
          "first_name is invalid (length, control characters)",
          ctx.requestId,
        ),
      );
      return;
    }

    const lastNameForDb = parseOptionalProfileName(body.last_name);
    if (
      body.last_name !== undefined &&
      body.last_name.trim() !== "" &&
      lastNameForDb === null
    ) {
      json(
        ctx.res,
        400,
        errorPayload(
          "REGISTRATION_BAD_REQUEST",
          "last_name is invalid (length, control characters)",
          ctx.requestId,
        ),
      );
      return;
    }

    let loginKey: Uint8Array | null = null;
    if (body.login_key !== undefined && body.login_key !== "") {
      loginKey = decodeLoginKey(body.login_key);
      if (!loginKey) {
        json(
          ctx.res,
          400,
          errorPayload("REGISTRATION_BAD_REQUEST", "login_key must be 32 bytes", ctx.requestId),
        );
        return;
      }
    }

    const srvShare = decodeRequiredBase64(body.server_key_share);
    const kdfSalt = decodeRequiredBase64(body.password_kdf_salt);
    const devShare = decodeRequiredBase64(body.device_share);

    if (!srvShare || !kdfSalt || !devShare) {
      json(
        ctx.res,
        400,
        errorPayload(
          "REGISTRATION_BAD_REQUEST",
          "invalid base64 in binary fields",
          ctx.requestId,
        ),
      );
      return;
    }

    const meta = resolveMetadata(body);
    const userAgent =
      meta.userAgent.trim() || getHeader(ctx.req, "user-agent") || "unknown";
    const locale = parseOptionalLocale(body.locale);

    try {
      const result = await registrationService.completeRegistration({
        authStateId,
        userPublicKey: body.user_public_key!.trim(),
        userPublicPqKey: body.user_public_pq_key!.trim(),
        userPublicMldsaKey: body.user_public_mldsa_key!.trim(),
        userPublicX25519Key:
          typeof body.user_public_x25519_key === "string" && body.user_public_x25519_key.trim()
            ? body.user_public_x25519_key.trim()
            : null,
        userPublicX25519KeySignature:
          typeof body.user_public_x25519_key_signature === "string" &&
          body.user_public_x25519_key_signature.trim()
            ? body.user_public_x25519_key_signature.trim()
            : null,
        requestedUserId:
          typeof body.user_id === "string" && body.user_id.trim() ? body.user_id.trim() : null,
        encryptedPrivateKey: body.encrypted_private_key as EncryptedBlob,
        serverKeyShare: srvShare,
        passwordKdfSalt: kdfSalt,
        passwordKdfParamsVersion: body.password_kdf_params_version,
        deviceFingerprint: body.device_fingerprint!.trim(),
        deviceName: body.device_name!.trim(),
        devicePublicKey: body.device_public_key!.trim(),
        deviceShare: devShare,
        platform: meta.platform,
        osName: meta.osName,
        osVersion: meta.osVersion,
        appVersion: meta.appVersion,
        clientType: meta.clientType,
        userAgent,
        requestIp: requestClientIp(ctx.req, trustedProxyHops),
        deviceCryptoCapable: meta.deviceCryptoCapable,
        personalWorkspaceName: personalWorkspaceName ?? undefined,
        personalVaultName: personalVaultName ?? undefined,
        firstName: firstNameForDb,
        lastName: lastNameForDb,
        locale,
        loginKey,
      });

      const bodyOut: Record<string, unknown> = {
        user_id: result.userId,
        workspace_id: result.workspaceId,
        vault_id: result.vaultId,
        device_id: result.deviceId,
        device_status: result.deviceStatus,
      };
      if (result.acceptedWorkspaceId) {
        bodyOut.accepted_workspace_id = result.acceptedWorkspaceId;
      }
      // Bootstrap bearer only on first success (idempotent replay omits it).
      if (result.accessToken && result.expiresAt && result.tokenType && result.scope) {
        bodyOut.access_token = result.accessToken;
        bodyOut.expires_at = result.expiresAt;
        bodyOut.token_type = result.tokenType;
        bodyOut.scope = result.scope;
      }
      json(ctx.res, 201, bodyOut);
    } catch (error) {
      handleRegistrationError(ctx.requestId, ctx.res, error);
    }
  };
}

function handleRegistrationError(
  requestId: string,
  res: Parameters<typeof json>[0],
  error: unknown,
): void {
  if (error instanceof RegistrationError) {
    json(res, error.statusCode, {
      error: error.code,
      message: error.message,
      requestId,
      ...(error.details ? { details: error.details } : {}),
    });
    return;
  }

  json(
    res,
    500,
    errorPayload("INTERNAL_SERVER_ERROR", "internal server error", requestId),
  );
}

function errorPayload(code: string, message: string, requestId: string) {
  return {
    error: code,
    message,
    requestId,
  };
}
