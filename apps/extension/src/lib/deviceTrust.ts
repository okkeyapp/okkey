import { ApiRequestError, type CoreApiClient } from "@okkey/api";
import {
  classifySplitKeyShareBWire,
  deviceBindWrapSign,
  initCrypto,
  openStoredSplitKeyShareB,
  wipeBytes,
} from "@okkey/crypto";
import { deviceShareB64ForRegister } from "@okkey/vault/device-share-wire";
import { loadSplitKeyShareWrapKey } from "@okkey/vault/split-key-share-wrap-store";
import type { DeviceListItemDto, DeviceRegisterResponseDto } from "@okkey/types";

import {
  isServerUnreachableError,
  isSessionOrDeviceAuthFailure,
  isUnauthorizedApiError,
} from "./apiErrors.ts";
import { parseBrowserEnvironment } from "./browserEnvironment.ts";
import {
  claimExtensionShareDelivery,
  discardExtensionShareDeliveryKey,
  ExtensionShareDeliveryError,
  type ExtensionShareDeliveryStage,
  extensionShareDeliveryReapproval,
  hasExtensionShareDeliveryKey,
  markExtensionShareDeliveryReapproval,
  prepareExtensionShareDelivery,
} from "./deviceShareDelivery.ts";
import {
  clearExtensionDeviceSigningKey,
  ensureExtensionDeviceSigningPublicKey,
  hasExtensionDeviceSigningKey,
  rotateExtensionDeviceSigningKey,
  signExtensionDeviceBindChallenge,
} from "./deviceSigningKey.ts";
import { loadExtensionLocale } from "./locale.ts";
import {
  clearDeviceDeferred,
  clearExtensionSessionArea,
  clearSessionAfterLostDeviceTrust,
  readDeviceDeferred,
  readDeviceFingerprint,
  clearShareDeliveryKey,
  readDeviceId,
  readSession,
  readShareDeliveryKey,
  writeDeviceDeferred,
  writeDeviceFingerprint,
  writeDeviceId,
  writeShareDeliveryKey,
} from "./storage.ts";
import { readExtensionVaultBundle } from "./vaultStorage.ts";

export type DeviceTrustStatus =
  | "checking"
  | "trusted"
  | "pending"
  | "blocked"
  | "rejected"
  | "error";

/** Diagnostic-only summary of a failed share delivery claim. Never holds secrets. */
export type ExtensionClaimErrorInfo = {
  stage: ExtensionShareDeliveryStage | "unknown";
  status?: number;
  code?: string;
};

export type DeviceTrustSnapshot = {
  status: DeviceTrustStatus;
  deviceId: string | null;
  approverDevices: DeviceListItemDto[];
  errorMessage?: string;
  blockedUntil?: string | null;
  needsRecovery?: boolean;
  /** Pending install lost its one-time key and must be approved again. */
  needsShareReapproval?: boolean;
  /**
   * Pending install received an approval but could not finish claiming it
   * (not the normal "not approved yet" case). The pending screen offers retry.
   */
  claimError?: ExtensionClaimErrorInfo;
  /**
   * When `status === "error"`: true only for transport failure / timeout / 5xx.
   * Auth answers (401/403/404) are thrown instead. Other server-side failures
   * leave this unset/false so the popup does not fail open to offline unlock.
   */
  serverUnreachable?: boolean;
};

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

/** device_id from DEVICE_FINGERPRINT_ALREADY_TRUSTED — no other metadata. */
function deviceIdFromTrustedFingerprintConflict(error: ApiRequestError): string | null {
  const details = error.body.details;
  if (!details || typeof details !== "object") {
    return null;
  }
  const id = details.device_id;
  return typeof id === "string" && id.trim() !== "" ? id.trim() : null;
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value.trim());
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/**
 * Signing key missing: prove share-wrap possession and install a signing key.
 */
async function bindExtensionDeviceWithWrapProof(
  core: CoreApiClient,
  deviceId: string,
  userId: string,
  shareB64: string,
): Promise<void> {
  await initCrypto();
  const share = base64ToBytes(shareB64);
  let wrap: Awaited<ReturnType<typeof loadSplitKeyShareWrapKey>> = null;
  try {
    const kind = classifySplitKeyShareBWire(share);
    if (kind !== "hybrid") {
      throw new Error("DEVICE_REBIND_REQUIRES_RECOVERY");
    }
    wrap = await loadSplitKeyShareWrapKey(userId);
    if (!wrap) {
      throw new Error("DEVICE_REBIND_REQUIRES_RECOVERY");
    }
    const opened = await openStoredSplitKeyShareB({
      stored: share,
      recipientEd25519Seed: wrap.ed25519Seed,
      recipientMlkemDecapsulationKey: wrap.mlkemDecapsulationKey,
      recipientX25519Secret: wrap.x25519Secret,
    });
    wipeBytes(opened);
    const publicKeyB64 = await rotateExtensionDeviceSigningKey();
    const env = parseBrowserEnvironment(
      typeof navigator !== "undefined" ? navigator.userAgent : "",
      { channel: "Extension" },
    );
    try {
      const challenge = await core.createDeviceBindChallenge(deviceId);
      const message = Uint8Array.from(atob(challenge.challenge), (c) => c.charCodeAt(0));
      const proof = deviceBindWrapSign(wrap.ed25519Seed, message);
      await core.bindDeviceSession(deviceId, {
        challenge_id: challenge.challenge_id,
        share_proof: bytesToBase64(proof),
        new_device_public_key: publicKeyB64,
        device_name: env.deviceName,
        platform: env.platform,
        os_name: env.osName,
        os_version: env.osVersion,
        app_version: "extension",
        client_type: env.clientType,
        user_agent: env.userAgent,
      });
    } catch (error) {
      await clearExtensionDeviceSigningKey();
      throw error;
    }
  } finally {
    wipeBytes(share);
    if (wrap) {
      wipeBytes(wrap.ed25519Seed);
      wipeBytes(wrap.mlkemDecapsulationKey);
      wipeBytes(wrap.ed25519PublicKey);
      wipeBytes(wrap.mlkemEncapsulationKey);
      wipeBytes(wrap.x25519Secret);
      wipeBytes(wrap.x25519PublicKey);
    }
  }
}

async function bindExtensionDeviceWithProof(
  core: CoreApiClient,
  deviceId: string,
): Promise<void> {
  if (!(await hasExtensionDeviceSigningKey())) {
    throw new Error("device private key is missing");
  }
  await initCrypto();
  const env = parseBrowserEnvironment(
    typeof navigator !== "undefined" ? navigator.userAgent : "",
    { channel: "Extension" },
  );
  const challenge = await core.createDeviceBindChallenge(deviceId);
  const message = Uint8Array.from(atob(challenge.challenge), (c) => c.charCodeAt(0));
  const signature = await signExtensionDeviceBindChallenge(message);
  await core.bindDeviceSession(deviceId, {
    challenge_id: challenge.challenge_id,
    signature: bytesToBase64(signature),
    device_name: env.deviceName,
    platform: env.platform,
    os_name: env.osName,
    os_version: env.osVersion,
    app_version: "extension",
    client_type: env.clientType,
    user_agent: env.userAgent,
  });
}

function fingerprintMatch(device: DeviceListItemDto, fingerprint: string): boolean {
  return device.device_fingerprint.trim().toLowerCase() === fingerprint.trim().toLowerCase();
}

async function ensureFingerprint(): Promise<string> {
  const existing = await readDeviceFingerprint();
  if (existing) {
    return existing;
  }
  const env = parseBrowserEnvironment(
    typeof navigator !== "undefined" ? navigator.userAgent : "",
    { channel: "Extension" },
  );
  await writeDeviceFingerprint(env.fingerprint);
  return env.fingerprint;
}

export async function registerExtensionDevice(
  core: CoreApiClient,
  options?: {
    userId?: string;
    existingShareB64?: string;
    prepareShareDelivery?: (
      fingerprint: string,
    ) => Promise<{ x25519PublicB64: string; mlkemPublicB64: string } | null>;
    initCrypto?: () => Promise<void>;
    signingPublicKey?: () => Promise<string>;
    buildDeviceShare?: (input: {
      userId: string;
      existingShareB64?: string | null;
    }) => Promise<{ shareB64: string }>;
  },
): Promise<DeviceRegisterResponseDto> {
  const env = parseBrowserEnvironment(
    typeof navigator !== "undefined" ? navigator.userAgent : "",
    { channel: "Extension" },
  );
  const fingerprint = await ensureFingerprint();
  await (options?.initCrypto ?? initCrypto)();
  const devicePublicKeyB64 = options?.signingPublicKey
    ? await options.signingPublicKey()
    : await ensureExtensionDeviceSigningPublicKey();

  const locale = await loadExtensionLocale();
  // The server only accepts a hybrid share envelope, so a user id is mandatory.
  const userId = options?.userId?.trim() || (await readSession())?.user_id?.trim() || "";
  if (!userId) {
    throw new Error("DEVICE_SHARE_UNAVAILABLE");
  }
  const wire = await (options?.buildDeviceShare ?? deviceShareB64ForRegister)({
    userId,
    existingShareB64: options?.existingShareB64,
  });
  // Preparing a key replaces the stored private key. Keep the previous one so a failed
  // registration does not leave the server holding a public key we can no longer open.
  const previousKey = await readShareDeliveryKey();
  const prepare = options?.prepareShareDelivery ?? prepareExtensionShareDelivery;
  const oneTime = await prepare(fingerprint).catch(() => null);
  const body = {
    device_public_key: devicePublicKeyB64,
    device_share: wire.shareB64,
    device_fingerprint: fingerprint,
    ...(oneTime
      ? {
          one_time_x25519_public_key: oneTime.x25519PublicB64,
          one_time_mlkem_public_key: oneTime.mlkemPublicB64,
        }
      : {}),
    device_name: env.deviceName,
    platform: env.platform,
    os_name: env.osName,
    os_version: env.osVersion,
    app_version: "extension",
    client_type: env.clientType,
    user_agent: env.userAgent,
    // Explicit body locale: browsers ignore Accept-Language set via fetch.
    locale,
    metadata: {
      crypto_capable: true,
    },
  };
  let result: DeviceRegisterResponseDto;
  try {
    result = await core.registerDevice(body);
  } catch (error: unknown) {
    if (oneTime) {
      if (previousKey) {
        await writeShareDeliveryKey(previousKey);
      } else {
        await clearShareDeliveryKey();
      }
    }
    throw error;
  }
  await writeDeviceId(result.device_id);
  await clearDeviceDeferred();
  if (result.status === "trusted") {
    await discardExtensionShareDeliveryKey(fingerprint);
  }
  return result;
}

/** Best-effort revoke so web pending "New device" popup disappears on extension sign-out. */
export async function revokeExtensionDeviceBestEffort(
  core: CoreApiClient,
  deviceId: string | null | undefined,
): Promise<void> {
  const id = deviceId?.trim();
  if (!id) {
    return;
  }
  try {
    // sign_out allows revoking the caller device (blocked by default on the API).
    await core.revokeDevice(id, "signed out from extension", {
      signOut: true,
      callerDeviceId: id,
    });
  } catch {
    // Ignore — local wipe still proceeds.
  }
}

export async function markExtensionDeviceDeferred(deviceId: string | null): Promise<void> {
  await writeDeviceDeferred(deviceId);
}

type ResolveTrustDeps = {
  register?: typeof registerExtensionDevice;
  bindWithWrapProof?: typeof bindExtensionDeviceWithWrapProof;
  claim?: typeof claimExtensionShareDelivery;
};

function describeClaimError(error: unknown): ExtensionClaimErrorInfo {
  if (error instanceof ExtensionShareDeliveryError) {
    return {
      stage: error.stage,
      ...(error.status !== undefined ? { status: error.status } : {}),
      ...(error.code !== undefined ? { code: error.code } : {}),
    };
  }
  return { stage: "unknown" };
}

/** Diagnostics only: stage, HTTP status and server code. No keys, shares or envelopes. */
function logClaimFailure(info: ExtensionClaimErrorInfo): void {
  console.warn("[okkey] device approval claim failed", info);
}

/** The pending session is not bound to this device (or to another one). */
function isShareDeliveryForbidden(error: unknown): boolean {
  return (
    error instanceof ExtensionShareDeliveryError &&
    error.status === 403 &&
    error.code === "DEVICE_SHARE_DELIVERY_FORBIDDEN"
  );
}

async function rebindPendingSessionForClaim(
  core: CoreApiClient,
  deviceId: string,
): Promise<boolean> {
  if (!(await hasExtensionDeviceSigningKey())) {
    return false;
  }
  try {
    await bindExtensionDeviceWithProof(core, deviceId);
    return true;
  } catch {
    return false;
  }
}

/**
 * Claim a waiting approval. "Not approved yet" is a normal `claimed: false`.
 * Real failures are logged and returned as `claimError` so the pending screen can
 * show them. A 403 because the session lost its device binding is retried once
 * after proving possession of the device signing key.
 */
async function claimPendingApproval(
  core: CoreApiClient,
  fingerprint: string,
  deviceId: string,
  userId: string,
  deps?: ResolveTrustDeps,
): Promise<{ claimed: boolean; claimError?: ExtensionClaimErrorInfo }> {
  const claim = deps?.claim ?? claimExtensionShareDelivery;
  const run = () => claim(core, fingerprint, deviceId, undefined, undefined, userId);
  try {
    return { claimed: await run() };
  } catch (error: unknown) {
    let failure = error;
    if (isShareDeliveryForbidden(error) && (await rebindPendingSessionForClaim(core, deviceId))) {
      try {
        return { claimed: await run() };
      } catch (retryError: unknown) {
        failure = retryError;
      }
    }
    const info = describeClaimError(failure);
    logClaimFailure(info);
    return { claimed: false, claimError: info };
  }
}

/**
 * Resolve whether this extension install is trusted; register as pending when new.
 *
 * After a trusted device dismisses ("Не сейчас"), we keep a deferred flag and do **not**
 * auto-register again — mirrors web rejected UX until explicit retry.
 */
export async function resolveExtensionDeviceTrust(
  core: CoreApiClient,
  options?: {
    forceRegister?: boolean;
    deviceShareB64?: string;
    userId?: string;
    /** Injection seam for unit tests; production callers omit it. */
    deps?: ResolveTrustDeps;
  },
): Promise<DeviceTrustSnapshot> {
  const register = options?.deps?.register ?? registerExtensionDevice;
  const bindWithWrapProof = options?.deps?.bindWithWrapProof ?? bindExtensionDeviceWithWrapProof;
  const fingerprint = await ensureFingerprint();
  const deferred = options?.forceRegister ? null : await readDeviceDeferred();
  const previousDeviceId = await readDeviceId();

  let listed: {
    devices: DeviceListItemDto[];
    pending: DeviceListItemDto[];
    blocked?: DeviceListItemDto[];
  };
  try {
    listed = await core.listDevices(fingerprint);
  } catch (error: unknown) {
    // Expired/revoked Bearer, forbidden, or unknown device — wipe; never offline unlock.
    if (isSessionOrDeviceAuthFailure(error)) {
      throw error;
    }
    return {
      status: "error",
      deviceId: null,
      approverDevices: [],
      errorMessage: error instanceof Error ? error.message : String(error),
      serverUnreachable: isServerUnreachableError(error),
    };
  }

  const blockedMatch = (listed.blocked ?? []).find((device) =>
    fingerprintMatch(device, fingerprint),
  );
  if (blockedMatch) {
    const untilMs =
      blockedMatch.blocked_until == null ? null : new Date(blockedMatch.blocked_until).getTime();
    if (untilMs === null || untilMs > Date.now()) {
      await clearDeviceDeferred();
      await clearExtensionDeviceSigningKey();
      // Lost trusted status (blocked) — do not keep vaultKey in session storage.
      await clearSessionAfterLostDeviceTrust(previousDeviceId);
      return {
        status: "blocked",
        deviceId: blockedMatch.device_id,
        approverDevices: listed.devices,
        blockedUntil: blockedMatch.blocked_until ?? null,
      };
    }
  }

  const trustedMatch = listed.devices.find((device) => fingerprintMatch(device, fingerprint));

  if (trustedMatch) {
    await discardExtensionShareDeliveryKey(fingerprint);
    if (!(await hasExtensionDeviceSigningKey())) {
      const shareB64 = options?.deviceShareB64?.trim() ?? "";
      const userId = options?.userId?.trim() ?? "";
      if (shareB64 && userId) {
        try {
          await bindExtensionDeviceWithWrapProof(core, trustedMatch.device_id, userId, shareB64);
          await writeDeviceId(trustedMatch.device_id);
          await clearDeviceDeferred();
          return {
            status: "trusted",
            deviceId: trustedMatch.device_id,
            approverDevices: listed.devices,
          };
        } catch (error: unknown) {
          const errorMessage = error instanceof Error ? error.message : String(error);
          return {
            status: "error",
            deviceId: trustedMatch.device_id,
            approverDevices: listed.devices,
            needsRecovery: errorMessage === "DEVICE_REBIND_REQUIRES_RECOVERY" ? true : undefined,
            errorMessage,
          };
        }
      }
      return {
        status: "error",
        deviceId: trustedMatch.device_id,
        approverDevices: listed.devices,
        needsRecovery: true,
        errorMessage: "DEVICE_REBIND_REQUIRES_RECOVERY",
      };
    }
    try {
      await bindExtensionDeviceWithProof(core, trustedMatch.device_id);
      await writeDeviceId(trustedMatch.device_id);
      await clearDeviceDeferred();
      return {
        status: "trusted",
        deviceId: trustedMatch.device_id,
        approverDevices: listed.devices,
      };
    } catch (error: unknown) {
      return {
        status: "error",
        deviceId: trustedMatch.device_id,
        approverDevices: listed.devices,
        errorMessage: error instanceof Error ? error.message : String(error),
      };
    }
  }

  // Previously known install is no longer trusted (revoked / removed). Drop unlock
  // session and pending-save material so a later re-approval cannot restore vaultKey
  // without master password / PIN. Keep account session for pending approval UX.
  await clearSessionAfterLostDeviceTrust(previousDeviceId);

  const pendingMatch = listed.pending.find((device) => fingerprintMatch(device, fingerprint));
  if (pendingMatch) {
    const rotated = await rotateLostExtensionShareDeliveryKey(core, fingerprint, pendingMatch, {
      userId: options?.userId,
      deviceShareB64: options?.deviceShareB64,
    });
    if (rotated) {
      await writeDeviceId(pendingMatch.device_id);
      return {
        status: "pending",
        deviceId: pendingMatch.device_id,
        approverDevices: listed.devices,
        needsShareReapproval: true,
      };
    }
    const claimResult = await claimPendingApproval(
      core,
      fingerprint,
      pendingMatch.device_id,
      options?.userId ?? "",
      options?.deps,
    );
    if (claimResult.claimed) {
      return {
        status: "trusted",
        deviceId: pendingMatch.device_id,
        approverDevices: listed.devices,
      };
    }
    const claimFailure = claimResult.claimError ? { claimError: claimResult.claimError } : {};
    const needsShareReapproval = await extensionShareDeliveryReapproval();
    if (!(await hasExtensionDeviceSigningKey())) {
      const shareB64 = options?.deviceShareB64?.trim() ?? "";
      const userId = options?.userId?.trim() ?? "";
      if (shareB64 && userId) {
        try {
          await bindExtensionDeviceWithWrapProof(core, pendingMatch.device_id, userId, shareB64);
          await writeDeviceId(pendingMatch.device_id);
          await clearDeviceDeferred();
          return {
            status: "pending",
            deviceId: pendingMatch.device_id,
            approverDevices: listed.devices,
            needsShareReapproval,
            ...claimFailure,
          };
        } catch (error: unknown) {
          await writeDeviceId(pendingMatch.device_id);
          return {
            status: "pending",
            deviceId: pendingMatch.device_id,
            approverDevices: listed.devices,
            errorMessage: error instanceof Error ? error.message : String(error),
            ...claimFailure,
          };
        }
      }
      return {
        status: "pending",
        deviceId: pendingMatch.device_id,
        approverDevices: listed.devices,
        needsRecovery: listed.devices.length < 1,
        errorMessage: listed.devices.length < 1 ? "DEVICE_REBIND_REQUIRES_RECOVERY" : undefined,
        ...claimFailure,
      };
    }
    try {
      await bindExtensionDeviceWithProof(core, pendingMatch.device_id);
      await writeDeviceId(pendingMatch.device_id);
      await clearDeviceDeferred();
      return {
        status: "pending",
        deviceId: pendingMatch.device_id,
        approverDevices: listed.devices,
        needsShareReapproval,
        ...claimFailure,
      };
    } catch (error: unknown) {
      await writeDeviceId(pendingMatch.device_id);
      await clearDeviceDeferred();
      return {
        status: "pending",
        deviceId: pendingMatch.device_id,
        approverDevices: listed.devices,
        errorMessage: error instanceof Error ? error.message : String(error),
        ...claimFailure,
      };
    }
  }

  // Dismissed on a trusted device — stay deferred until the user requests again.
  if (deferred) {
    return {
      status: "rejected",
      deviceId: deferred.deviceId,
      approverDevices: listed.devices,
    };
  }

  try {
    const registered = await register(core, {
      userId: options?.userId,
      existingShareB64: options?.deviceShareB64,
    });
    if (registered.status === "blocked") {
      await clearExtensionDeviceSigningKey();
      return {
        status: "blocked",
        deviceId: registered.device_id,
        approverDevices: listed.devices,
        blockedUntil: registered.blocked_until ?? null,
      };
    }
    if (registered.status === "trusted") {
      const shareB64 = options?.deviceShareB64?.trim() ?? "";
      const userId = options?.userId?.trim() ?? "";
      try {
        if (!(await hasExtensionDeviceSigningKey())) {
          if (!shareB64 || !userId) {
            return {
              status: "error",
              deviceId: registered.device_id,
              approverDevices: listed.devices,
              needsRecovery: true,
              errorMessage: "DEVICE_REBIND_REQUIRES_RECOVERY",
            };
          }
          await bindExtensionDeviceWithWrapProof(core, registered.device_id, userId, shareB64);
        } else {
          await bindExtensionDeviceWithProof(core, registered.device_id);
        }
      } catch (error: unknown) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        return {
          status: "error",
          deviceId: registered.device_id,
          approverDevices: listed.devices,
          needsRecovery: errorMessage === "DEVICE_REBIND_REQUIRES_RECOVERY" ? true : undefined,
          errorMessage,
        };
      }
      await writeDeviceId(registered.device_id);
      await clearDeviceDeferred();
      const afterTrusted = await core.listDevices(fingerprint).catch(() => listed);
      return {
        status: "trusted",
        deviceId: registered.device_id,
        approverDevices: afterTrusted.devices,
      };
    }
    // Pending: register binds unbound sessions when needed; bind proof covers
    // the case where the row already existed without an auto-bind.
    if (!(await hasExtensionDeviceSigningKey())) {
      const shareB64 = options?.deviceShareB64?.trim() ?? "";
      const userId = options?.userId?.trim() ?? "";
      if (shareB64 && userId) {
        try {
          await bindExtensionDeviceWithWrapProof(core, registered.device_id, userId, shareB64);
        } catch {
          /* register may already have bound this pending row */
        }
      }
    } else {
      try {
        await bindExtensionDeviceWithProof(core, registered.device_id);
      } catch {
        /* register may already have bound this pending row */
      }
    }
    await writeDeviceId(registered.device_id);
    const after = await core.listDevices(fingerprint).catch(() => listed);
    return {
      status: "pending",
      deviceId: registered.device_id,
      approverDevices: after.devices,
    };
  } catch (error: unknown) {
    if (
      error instanceof ApiRequestError &&
      error.body.error === "DEVICE_FINGERPRINT_ALREADY_TRUSTED"
    ) {
      const conflictId = deviceIdFromTrustedFingerprintConflict(error);
      const shareB64 = options?.deviceShareB64?.trim() ?? "";
      const userId = options?.userId?.trim() ?? "";
      if (conflictId && shareB64 && userId) {
        try {
          await clearExtensionDeviceSigningKey();
          await bindWithWrapProof(core, conflictId, userId, shareB64);
          await writeDeviceId(conflictId);
          await clearDeviceDeferred();
          const after = await core.listDevices(fingerprint).catch(() => listed);
          return {
            status: "trusted",
            deviceId: conflictId,
            approverDevices: after.devices,
          };
        } catch (bindError: unknown) {
          const errorMessage =
            bindError instanceof Error ? bindError.message : String(bindError);
          return {
            status: "error",
            deviceId: conflictId,
            approverDevices: listed.devices,
            needsRecovery:
              errorMessage === "DEVICE_REBIND_REQUIRES_RECOVERY" ? true : undefined,
            errorMessage,
          };
        }
      }
      return {
        status: "error",
        deviceId: conflictId,
        approverDevices: listed.devices,
        needsRecovery: true,
        errorMessage: "DEVICE_FINGERPRINT_ALREADY_TRUSTED",
      };
    }
    return {
      status: "error",
      deviceId: null,
      approverDevices: listed.devices,
      errorMessage: error instanceof Error ? error.message : String(error),
      serverUnreachable: isServerUnreachableError(error),
    };
  }
}

/** Explicit re-request after deferred / rejected — same as web retryDeviceRegistration. */
export async function retryExtensionDeviceRegistration(
  core: CoreApiClient,
  deviceShareB64?: string,
  userId?: string,
  deps?: ResolveTrustDeps,
): Promise<DeviceTrustSnapshot> {
  await clearDeviceDeferred();
  return resolveExtensionDeviceTrust(core, {
    forceRegister: true,
    deviceShareB64,
    userId,
    deps,
  });
}

/**
 * Pending install could not finish an approval it received: publish a fresh one-time
 * key for the same pending row. The server drops the old envelope and approval, so
 * the request shows up again on trusted devices.
 */
export async function requestExtensionShareReapproval(
  core: CoreApiClient,
  options?: { deviceShareB64?: string; userId?: string },
): Promise<DeviceTrustSnapshot> {
  await registerExtensionDevice(core, {
    userId: options?.userId,
    existingShareB64: options?.deviceShareB64,
  });
  await markExtensionShareDeliveryReapproval();
  const snapshot = await resolveExtensionDeviceTrust(core, {
    deviceShareB64: options?.deviceShareB64,
    userId: options?.userId,
  });
  return snapshot.status === "pending"
    ? { ...snapshot, needsShareReapproval: true, claimError: undefined }
    : snapshot;
}

/**
 * Background / autofill trust probe: list devices and confirm this install is still
 * trusted. Does **not** auto-register (unlike `resolveExtensionDeviceTrust`).
 *
 * When the device was revoked in web, the account Bearer often still works (200),
 * so unlock session would otherwise keep serving autofill until the popup opens.
 * On untrusted / blocked → clear session storage (vaultKey, pending saves).
 *
 * @returns `trusted` | `untrusted` (session cleared) | `error` (transient; leave session)
 */
export async function probeExtensionDeviceTrusted(
  core: CoreApiClient,
): Promise<"trusted" | "untrusted" | "error"> {
  const fingerprint = await ensureFingerprint();
  let listed: {
    devices: DeviceListItemDto[];
    pending: DeviceListItemDto[];
    blocked?: DeviceListItemDto[];
  };
  try {
    listed = await core.listDevices(fingerprint);
  } catch (error: unknown) {
    if (isUnauthorizedApiError(error)) {
      throw error;
    }
    return "error";
  }

  const blockedMatch = (listed.blocked ?? []).find((device) =>
    fingerprintMatch(device, fingerprint),
  );
  if (blockedMatch) {
    const untilMs =
      blockedMatch.blocked_until == null ? null : new Date(blockedMatch.blocked_until).getTime();
    if (untilMs === null || untilMs > Date.now()) {
      await clearDeviceDeferred();
      await clearExtensionDeviceSigningKey();
      await clearExtensionSessionArea();
      return "untrusted";
    }
  }

  const trustedMatch = listed.devices.find((device) => fingerprintMatch(device, fingerprint));
  if (trustedMatch) {
    await writeDeviceId(trustedMatch.device_id);
    await clearDeviceDeferred();
    return "trusted";
  }

  // Revoked / pending / unknown — drop unlock material so autofill cannot continue.
  await clearExtensionSessionArea();
  return "untrusted";
}

async function rotateLostExtensionShareDeliveryKey(
  core: CoreApiClient,
  fingerprint: string,
  pending: DeviceListItemDto,
  identity?: { userId?: string; deviceShareB64?: string },
): Promise<boolean> {
  if (!pending.one_time_x25519_public_key || !pending.one_time_mlkem_public_key) {
    return false;
  }
  if (await hasExtensionShareDeliveryKey(fingerprint)) {
    return false;
  }
  try {
    await registerExtensionDevice(core, {
      userId: identity?.userId,
      existingShareB64: identity?.deviceShareB64,
    });
    await markExtensionShareDeliveryReapproval();
    return true;
  } catch {
    await discardExtensionShareDeliveryKey(fingerprint);
    return false;
  }
}

export async function pollExtensionDeviceTrust(
  core: CoreApiClient,
  pendingDeviceId: string | null,
  deps?: ResolveTrustDeps,
): Promise<DeviceTrustSnapshot> {
  const fingerprint = await ensureFingerprint();
  const listed = await core.listDevices(fingerprint);

  const blockedMatch =
    (pendingDeviceId
      ? (listed.blocked ?? []).find((d) => d.device_id === pendingDeviceId)
      : undefined) ??
    (listed.blocked ?? []).find((device) => fingerprintMatch(device, fingerprint));

  if (blockedMatch) {
    const untilMs =
      blockedMatch.blocked_until == null ? null : new Date(blockedMatch.blocked_until).getTime();
    if (untilMs === null || untilMs > Date.now()) {
      await clearDeviceDeferred();
      await clearExtensionDeviceSigningKey();
      await clearExtensionSessionArea();
      return {
        status: "blocked",
        deviceId: blockedMatch.device_id,
        approverDevices: listed.devices,
        blockedUntil: blockedMatch.blocked_until ?? null,
      };
    }
  }

  const pendingForDelivery =
    listed.pending.find((device) => fingerprintMatch(device, fingerprint)) ??
    (pendingDeviceId
      ? listed.pending.find((device) => device.device_id === pendingDeviceId)
      : undefined);
  let claimError: ExtensionClaimErrorInfo | undefined;
  if (pendingForDelivery) {
    const session = await readSession();
    const rotated = await rotateLostExtensionShareDeliveryKey(
      core,
      fingerprint,
      pendingForDelivery,
      {
        userId: session?.user_id,
        deviceShareB64: session?.user_id
          ? (await readExtensionVaultBundle(session.user_id))?.device_share_b64
          : undefined,
      },
    );
    if (rotated) {
      await clearExtensionSessionArea();
      return {
        status: "pending",
        deviceId: pendingForDelivery.device_id,
        approverDevices: listed.devices,
        needsShareReapproval: true,
      };
    }
    const claimResult = await claimPendingApproval(
      core,
      fingerprint,
      pendingForDelivery.device_id,
      session?.user_id ?? "",
      deps,
    );
    claimError = claimResult.claimError;
    if (claimResult.claimed) {
      const refreshed = await core.listDevices(fingerprint);
      const trustedAfter = refreshed.devices.find((device) =>
        fingerprintMatch(device, fingerprint),
      );
      if (trustedAfter) {
        await writeDeviceId(trustedAfter.device_id);
        await clearDeviceDeferred();
        return {
          status: "trusted",
          deviceId: trustedAfter.device_id,
          approverDevices: refreshed.devices,
        };
      }
    }
  }

  const trustedMatch = listed.devices.find((device) => fingerprintMatch(device, fingerprint));
  if (trustedMatch) {
    await discardExtensionShareDeliveryKey(fingerprint);
    await writeDeviceId(trustedMatch.device_id);
    await clearDeviceDeferred();
    return {
      status: "trusted",
      deviceId: trustedMatch.device_id,
      approverDevices: listed.devices,
    };
  }

  // Still not trusted while polling — keep session storage free of vaultKey.
  await clearExtensionSessionArea();

  const pendingMatch =
    listed.pending.find((device) => fingerprintMatch(device, fingerprint)) ??
    (pendingDeviceId
      ? listed.pending.find((device) => device.device_id === pendingDeviceId)
      : undefined);

  if (pendingMatch) {
    await clearDeviceDeferred();
    return {
      status: "pending",
      deviceId: pendingMatch.device_id,
      approverDevices: listed.devices,
      needsShareReapproval: await extensionShareDeliveryReapproval(),
      ...(claimError ? { claimError } : {}),
    };
  }

  const deferred = await readDeviceDeferred();
  const rejectedId = pendingDeviceId ?? deferred?.deviceId ?? null;
  if (rejectedId && !deferred) {
    await writeDeviceDeferred(rejectedId);
  }
  if (rejectedId) {
    await clearExtensionDeviceSigningKey();
    return {
      status: "rejected",
      deviceId: rejectedId,
      approverDevices: listed.devices,
    };
  }

  // Empty list without a known pending/deferred row is not a denial.
  return {
    status: "error",
    deviceId: null,
    approverDevices: listed.devices,
    errorMessage: "DEVICE_TRUST_STATUS_UNKNOWN",
  };
}
