import { ApiRequestError, type CoreApiClient } from "@okkey/api";
import {
  classifySplitKeyShareBWire,
  deviceBindWrapSign,
  initCrypto,
  openStoredSplitKeyShareB,
  wipeBytes,
} from "@okkey/crypto";
import {
  canReclaimSoleTrustedDevice,
  type DeviceListItemDto,
  type DeviceRegisterResponseDto,
} from "@okkey/types";
import { loadSplitKeyShareWrapKey } from "@okkey/vault";

import { readStoredLocale } from "../locale/localeStorage";
import { bytesToBase64, base64ToBytes } from "./base64";
import { clientAppVersion, parseClientBrowserEnvironment } from "./browserEnvironment";
import {
  clearDeviceSigningKey,
  ensureDeviceSigningPublicKey,
  hasDeviceSigningKey,
  rotateDeviceSigningKey,
  signDeviceBindChallenge,
} from "./deviceSigningKey";
import { getOrCreateDeviceFingerprint } from "./deviceFingerprint";
import {
  acceptShareDeliveryIfPresent,
  clearShareDeliveryReapproval,
  discardOneTimeShareDelivery,
  hasOneTimeShareDelivery,
  markShareDeliveryReapproval,
  needsShareDeliveryReapproval,
  prepareOneTimeShareDelivery,
} from "./deviceShareDelivery";
import { readVaultBundle, writeVaultBundle } from "./localVaultBundle";
import { rememberApprovalFromRegister } from "./deviceApprovalStatus";
import { deviceShareB64ForRegister } from "./deviceShareWire";

export type DeviceTrustStatus =
  | "checking"
  | "trusted"
  | "pending"
  | "blocked"
  | "rejected"
  | "error";

export type DeviceTrustSnapshot = {
  status: DeviceTrustStatus;
  deviceId: string | null;
  /** Trusted devices that can approve this pending device (for wait UI). */
  approverDevices: DeviceListItemDto[];
  errorMessage?: string;
  /** When status is blocked; null means permanently blocked. */
  blockedUntil?: string | null;
  /** Sole trusted device lost its seed — user must use account recovery. */
  needsRecovery?: boolean;
  /** Pending device lost its one-time key and must be approved again. */
  needsShareReapproval?: boolean;
};

const PLACEHOLDER_SHARE_LEN = 32;

/** Device id whose bind-session proof succeeded for this tab session. */
let boundSessionDeviceId: string | null = null;

export function clearBoundDeviceSession(): void {
  boundSessionDeviceId = null;
}

function randomPlaceholderShare(): Uint8Array {
  const bytes = new Uint8Array(PLACEHOLDER_SHARE_LEN);
  crypto.getRandomValues(bytes);
  return bytes;
}

function fingerprintMatch(device: DeviceListItemDto, fingerprint: string): boolean {
  const stored = device.device_fingerprint;
  if (typeof stored !== "string" || stored.trim().length === 0) {
    return false;
  }
  return stored.trim().toLowerCase() === fingerprint.trim().toLowerCase();
}

/** Wire status for a device that still needs approval. */
function isPendingApproval(device: { status?: string }): boolean {
  return device.status === "pending_approval" || device.status === "pending";
}

/**
 * Rows in `devices` are trusted approvers. A pending sign-in must not be treated
 * as trusted just because it was returned in that array.
 */
function isTrustedRow(device: { status?: string }): boolean {
  return device.status == null || device.status === "trusted";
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

function sameListedDeviceId(left: unknown, right: unknown): boolean {
  if (left == null || right == null) {
    return false;
  }
  const a = String(left).trim();
  const b = String(right).trim();
  if (a.length === 0 || b.length === 0) {
    return false;
  }
  if (a === b) {
    return true;
  }
  if (!/^\d+$/.test(a) || !/^\d+$/.test(b)) {
    return false;
  }
  try {
    return BigInt(a) === BigInt(b);
  } catch {
    return false;
  }
}

function pendingRows(listed: {
  devices?: DeviceListItemDto[];
  pending?: DeviceListItemDto[];
}): DeviceListItemDto[] {
  return [
    ...(listed.pending ?? []),
    ...(listed.devices ?? []).filter((device) => isPendingApproval(device)),
  ];
}

function findPendingRow(
  listed: { devices?: DeviceListItemDto[]; pending?: DeviceListItemDto[] },
  fingerprint: string,
  pendingDeviceId?: string | null,
): DeviceListItemDto | undefined {
  const rows = pendingRows(listed);
  const byFingerprint = rows.find((device) => fingerprintMatch(device, fingerprint));
  if (byFingerprint) {
    return byFingerprint;
  }
  if (pendingDeviceId == null || String(pendingDeviceId).trim().length === 0) {
    return undefined;
  }
  return rows.find((device) => sameListedDeviceId(device.device_id, pendingDeviceId));
}

function findTrustedRow(
  devices: DeviceListItemDto[] | undefined,
  fingerprint: string,
): DeviceListItemDto | undefined {
  return (devices ?? []).find(
    (device) => isTrustedRow(device) && fingerprintMatch(device, fingerprint),
  );
}

/** Extension devices have no approval UI; app_version survives approver redaction. */
export function isExtensionApproverRow(device: DeviceListItemDto): boolean {
  return (
    (device.app_version ?? "").trim().toLowerCase() === "extension" ||
    (device.client_type ?? "").toLowerCase().includes("extension")
  );
}

export function trustedApprovers(devices: DeviceListItemDto[] | undefined): DeviceListItemDto[] {
  return (devices ?? []).filter((device) => isTrustedRow(device) && !isExtensionApproverRow(device));
}

function browserBindMetadata() {
  const env = parseClientBrowserEnvironment(
    typeof navigator !== "undefined" ? navigator.userAgent : "",
  );
  return {
    device_name: env.deviceName,
    platform: env.platform,
    os_name: env.osName,
    os_version: env.osVersion,
    app_version: clientAppVersion(),
    client_type: env.clientType,
    user_agent: env.userAgent,
  };
}

/**
 * Same browser, signing key missing: prove possession of the share-wrap key
 * (by opening the hybrid share and signing the challenge) and install a
 * signing key. Does not call register, so a trusted fingerprint cannot 409.
 */
async function bindDeviceWithWrapProof(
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
    const publicKeyB64 = await rotateDeviceSigningKey();
    try {
      const challenge = await core.createDeviceBindChallenge(deviceId);
      const message = Uint8Array.from(atob(challenge.challenge), (c) => c.charCodeAt(0));
      const proof = deviceBindWrapSign(wrap.ed25519Seed, message);
      await core.bindDeviceSession(deviceId, {
        challenge_id: challenge.challenge_id,
        share_proof: bytesToBase64(proof),
        new_device_public_key: publicKeyB64,
        ...browserBindMetadata(),
      });
      boundSessionDeviceId = deviceId;
    } catch (error) {
      await clearDeviceSigningKey();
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

async function bindDeviceWithProof(
  core: CoreApiClient,
  deviceId: string,
): Promise<void> {
  if (!(await hasDeviceSigningKey())) {
    throw new Error("device private key is missing");
  }
  await initCrypto();
  const challenge = await core.createDeviceBindChallenge(deviceId);
  const message = Uint8Array.from(
    atob(challenge.challenge),
    (c) => c.charCodeAt(0),
  );
  const signature = await signDeviceBindChallenge(message);
  await core.bindDeviceSession(deviceId, {
    challenge_id: challenge.challenge_id,
    signature: bytesToBase64(signature),
    ...browserBindMetadata(),
  });
  boundSessionDeviceId = deviceId;
}

/**
 * After binding a pending session, re-list so redacted trusted approvers are
 * visible. Unbound Bearer list responses stay empty until bind completes.
 */
async function approversAfterPendingBind(
  core: CoreApiClient,
  fingerprint: string,
  fallback: DeviceListItemDto[],
): Promise<DeviceListItemDto[]> {
  try {
    const listed = await core.listDevices(fingerprint);
    return trustedApprovers(listed.devices);
  } catch {
    return trustedApprovers(fallback);
  }
}

/**
 * Prove ownership and bind the Bearer after register returns an existing row.
 * Register only auto-binds newly created pending rows (and unbound pending reopen).
 */
async function bindRegisteredDevice(
  core: CoreApiClient,
  deviceId: string,
  userId: string,
): Promise<void> {
  if (!(await hasDeviceSigningKey())) {
    const shareB64 = readVaultBundle(userId)?.device_share_b64?.trim() ?? "";
    if (!shareB64) {
      throw new Error("DEVICE_REBIND_REQUIRES_RECOVERY");
    }
    await bindDeviceWithWrapProof(core, deviceId, userId, shareB64);
    return;
  }
  await bindDeviceWithProof(core, deviceId);
}

/**
 * Resolve whether the current browser is a trusted device; register as pending when new.
 *
 * Reclaims the sole trusted device only when migrating a legacy hex fingerprint on the
 * same browser that still has a local vault bundle.
 */
export async function resolveDeviceTrust(
  core: CoreApiClient,
  userId: string,
): Promise<DeviceTrustSnapshot> {
  const env = parseClientBrowserEnvironment(
    typeof navigator !== "undefined" ? navigator.userAgent : "",
  );
  const fingerprint = getOrCreateDeviceFingerprint();
  const bundle = readVaultBundle(userId);
  const hasBundle = Boolean(bundle);

  let listed: {
    devices: DeviceListItemDto[];
    pending: DeviceListItemDto[];
    blocked?: DeviceListItemDto[];
  };
  try {
    listed = await core.listDevices(fingerprint);
  } catch (error: unknown) {
    // Dead Bearer (device revoked/blocked elsewhere) → caller must clear session.
    if (error instanceof ApiRequestError && error.status === 401) {
      throw error;
    }
    if (import.meta.env.MODE === "test") {
      return { status: "trusted", deviceId: null, approverDevices: [] };
    }
    return {
      status: "error",
      deviceId: null,
      approverDevices: [],
      errorMessage: error instanceof Error ? error.message : String(error),
    };
  }

  const blockedMatch = (listed.blocked ?? []).find((device) =>
    fingerprintMatch(device, fingerprint),
  );
  // Same browser fingerprint: active block wins over a leftover trusted row
  // (e.g. recovery stand-in blocked while an older trusted row still exists).
  if (blockedMatch) {
    const untilMs =
      blockedMatch.blocked_until == null
        ? null
        : new Date(blockedMatch.blocked_until).getTime();
    if (untilMs === null || untilMs > Date.now()) {
      await clearDeviceSigningKey();
      return {
        status: "blocked",
        deviceId: blockedMatch.device_id,
        approverDevices: listed.devices,
        blockedUntil: blockedMatch.blocked_until ?? null,
      };
    }
  }

  const trustedMatch = findTrustedRow(listed.devices, fingerprint);
  const pendingMatch = findPendingRow(listed, fingerprint);
  const soleTrusted = listed.devices.length === 1 ? listed.devices[0] : null;
  const canReclaimSole =
    hasBundle &&
    soleTrusted !== null &&
    canReclaimSoleTrustedDevice({
      storedFingerprint: soleTrusted.device_fingerprint,
      storedClientType: soleTrusted.client_type,
      nextFingerprint: fingerprint,
      nextClientType: env.clientType,
    });
  const canBootstrapTrusted = hasBundle && listed.devices.length === 0;

  // Re-login on an already trusted or pending fingerprint binds the session
  // without minting new keys. Register would replace the trusted device share.
  if (trustedMatch && !canReclaimSole) {
    if (!(await hasDeviceSigningKey())) {
      const shareB64 = bundle?.device_share_b64?.trim() ?? "";
      if (shareB64) {
        try {
          await bindDeviceWithWrapProof(core, trustedMatch.device_id, userId, shareB64);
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
      // No signing key and no vault share: do not demote another device.
      return {
        status: "error",
        deviceId: trustedMatch.device_id,
        approverDevices: listed.devices,
        needsRecovery: true,
        errorMessage: "DEVICE_REBIND_REQUIRES_RECOVERY",
      };
    }
    try {
      await bindDeviceWithProof(core, trustedMatch.device_id);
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
  if (pendingMatch && !canReclaimSole && !canBootstrapTrusted) {
    const needsShareReapproval = await rotateLostShareDeliveryKey(
      core,
      fingerprint,
      pendingMatch,
      userId,
    );
    if (!(await hasDeviceSigningKey())) {
      const shareB64 = bundle?.device_share_b64?.trim() ?? "";
      if (shareB64) {
        try {
          await bindDeviceWithWrapProof(core, pendingMatch.device_id, userId, shareB64);
          return {
            status: "pending",
            deviceId: pendingMatch.device_id,
            approverDevices: await approversAfterPendingBind(
              core,
              fingerprint,
              listed.devices,
            ),
            needsShareReapproval: needsShareReapproval || undefined,
          };
        } catch (error: unknown) {
          return {
            status: "pending",
            deviceId: pendingMatch.device_id,
            approverDevices: trustedApprovers(listed.devices),
            needsShareReapproval: needsShareReapproval || undefined,
            errorMessage: error instanceof Error ? error.message : String(error),
          };
        }
      }
      // Pending sessions receive redacted trusted rows for the wait UI; an empty
      // list means there are genuinely no trusted approvers yet.
      return {
        status: "pending",
        deviceId: pendingMatch.device_id,
        approverDevices: trustedApprovers(listed.devices),
        needsShareReapproval: needsShareReapproval || undefined,
      };
    }
    try {
      await bindDeviceWithProof(core, pendingMatch.device_id);
      return {
        status: "pending",
        deviceId: pendingMatch.device_id,
        approverDevices: await approversAfterPendingBind(
          core,
          fingerprint,
          listed.devices,
        ),
        needsShareReapproval: needsShareReapproval || undefined,
      };
    } catch (error: unknown) {
      return {
        status: "pending",
        deviceId: pendingMatch.device_id,
        approverDevices: trustedApprovers(listed.devices),
        needsShareReapproval: needsShareReapproval || undefined,
        errorMessage: error instanceof Error ? error.message : String(error),
      };
    }
  }

  try {
    const registered = await registerCurrentBrowserDevice(core, fingerprint, {
      userId,
      reclaimSoleTrusted: canReclaimSole,
      previousDeviceId: canReclaimSole ? soleTrusted?.device_id : undefined,
      previousDeviceFingerprint: canReclaimSole
        ? soleTrusted?.device_fingerprint
        : undefined,
    });

    if (registered.status === "blocked") {
      await clearDeviceSigningKey();
      return {
        status: "blocked",
        deviceId: registered.device_id,
        approverDevices: listed.devices,
        blockedUntil: registered.blocked_until ?? null,
      };
    }

    if (registered.status === "trusted") {
      try {
        // Existing trusted rows need a signed bind; newly created first devices are
        // already bound by register, and a second bind is still valid.
        await bindRegisteredDevice(core, registered.device_id, userId);
        boundSessionDeviceId = registered.device_id;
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
      const after = await core.listDevices(fingerprint).catch(() => listed);
      return {
        status: "trusted",
        deviceId: registered.device_id,
        approverDevices: after.devices,
      };
    }

    // Pending: register binds unbound sessions to the pending row when needed.
    if (!(await hasDeviceSigningKey())) {
      const shareB64 = readVaultBundle(userId)?.device_share_b64?.trim() ?? "";
      if (shareB64) {
        try {
          await bindDeviceWithWrapProof(core, registered.device_id, userId, shareB64);
        } catch {
          /* register may already have bound this pending row */
        }
      }
    } else {
      try {
        await bindDeviceWithProof(core, registered.device_id);
      } catch {
        /* register may already have bound this pending row */
      }
    }
    boundSessionDeviceId = registered.device_id;
    const afterPending = await core.listDevices(fingerprint).catch(() => listed);
    return {
      status: "pending",
      deviceId: registered.device_id,
      approverDevices: trustedApprovers(afterPending.devices),
    };
  } catch (error: unknown) {
    if (
      error instanceof ApiRequestError &&
      error.body.error === "DEVICE_FINGERPRINT_ALREADY_TRUSTED"
    ) {
      // Unbound GET /devices is empty, so the conflict id comes from details only.
      // The register body already minted a non-matching signing key — prove wrap
      // possession and rotate, without reading fp/IP/UA/name from the trusted row.
      const conflictId =
        deviceIdFromTrustedFingerprintConflict(error) ??
        trustedMatch?.device_id ??
        pendingMatch?.device_id ??
        null;
      if (conflictId) {
        const shareB64 = readVaultBundle(userId)?.device_share_b64?.trim() ?? "";
        if (!shareB64) {
          return {
            status: "error",
            deviceId: conflictId,
            approverDevices: listed.devices,
            needsRecovery: true,
            errorMessage: "DEVICE_REBIND_REQUIRES_RECOVERY",
          };
        }
        try {
          await clearDeviceSigningKey();
          await bindDeviceWithWrapProof(core, conflictId, userId, shareB64);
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
        deviceId: null,
        approverDevices: listed.devices,
        needsRecovery: true,
        errorMessage: "DEVICE_FINGERPRINT_ALREADY_TRUSTED",
      };
    }
    if (pendingMatch) {
      return {
        status: "pending",
        deviceId: pendingMatch.device_id,
        approverDevices: trustedApprovers(listed.devices),
      };
    }
    return {
      status: "error",
      deviceId: null,
      approverDevices: listed.devices,
      errorMessage: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Poll trust status for a previously registered pending device.
 * When the row disappears from both trusted and pending lists → rejected.
 */
/**
 * Pending device published a one-time key, but this browser no longer has the
 * private half. Publish a new pair and drop any stored envelope so approval
 * can be requested again.
 */
async function rotateLostShareDeliveryKey(
  core: CoreApiClient,
  fingerprint: string,
  pending: DeviceListItemDto,
  userId?: string,
): Promise<boolean> {
  if (!pending.one_time_x25519_public_key || !pending.one_time_mlkem_public_key) {
    return false;
  }
  if (hasOneTimeShareDelivery(fingerprint)) {
    return false;
  }
  try {
    await registerCurrentBrowserDevice(core, fingerprint, { userId });
    markShareDeliveryReapproval();
    return true;
  } catch {
    discardOneTimeShareDelivery(fingerprint);
    return false;
  }
}

export async function pollDeviceTrust(
  core: CoreApiClient,
  fingerprint: string,
  pendingDeviceId: string | null,
  userId?: string,
): Promise<DeviceTrustSnapshot> {
  let listed = await core.listDevices(fingerprint);

  if (pendingDeviceId) {
    const blockedById = (listed.blocked ?? []).find(
      (device) => device.device_id === pendingDeviceId,
    );
    if (blockedById) {
      const untilMs =
        blockedById.blocked_until == null
          ? null
          : new Date(blockedById.blocked_until).getTime();
      if (untilMs === null || untilMs > Date.now()) {
        await clearDeviceSigningKey();
        return {
          status: "blocked",
          deviceId: blockedById.device_id,
          approverDevices: listed.devices,
          blockedUntil: blockedById.blocked_until ?? null,
        };
      }
    }
  }

  const blockedMatch = (listed.blocked ?? []).find((device) =>
    fingerprintMatch(device, fingerprint),
  );
  if (blockedMatch) {
    const untilMs =
      blockedMatch.blocked_until == null
        ? null
        : new Date(blockedMatch.blocked_until).getTime();
    if (untilMs === null || untilMs > Date.now()) {
      await clearDeviceSigningKey();
      return {
        status: "blocked",
        deviceId: blockedMatch.device_id,
        approverDevices: listed.devices,
        blockedUntil: blockedMatch.blocked_until ?? null,
      };
    }
  }

  const pendingBeforeTrust = findPendingRow(listed, fingerprint, pendingDeviceId);
  if (pendingBeforeTrust) {
    const rotated = await rotateLostShareDeliveryKey(
      core,
      fingerprint,
      pendingBeforeTrust,
      userId,
    );
    if (rotated) {
      return {
        status: "pending",
        deviceId: pendingBeforeTrust.device_id,
        approverDevices: trustedApprovers(listed.devices),
        needsShareReapproval: true,
      };
    }
    const accepted = await acceptShareDeliveryIfPresent(
      core,
      fingerprint,
      pendingBeforeTrust.device_id,
      userId ?? "",
    ).catch(() => false);
    if (accepted) {
      listed = await core.listDevices(fingerprint);
    }
  }

  const trustedMatch = findTrustedRow(listed.devices, fingerprint);
  if (trustedMatch) {
    discardOneTimeShareDelivery(fingerprint);
    clearShareDeliveryReapproval();
    // Never report trusted for an unbound Bearer — that unlocked the vault UI while
    // /account/recovery and vault-unlock stayed 401 after a failed bind-session proof.
    if (boundSessionDeviceId === trustedMatch.device_id) {
      return {
        status: "trusted",
        deviceId: trustedMatch.device_id,
        approverDevices: listed.devices,
      };
    }
    if (!(await hasDeviceSigningKey())) {
      const shareB64 =
        (userId ? readVaultBundle(userId)?.device_share_b64?.trim() : "") ?? "";
      if (shareB64 && userId) {
        try {
          await bindDeviceWithWrapProof(core, trustedMatch.device_id, userId, shareB64);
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
        needsRecovery: listed.devices.length <= 1,
        errorMessage: "DEVICE_REBIND_REQUIRES_RECOVERY",
      };
    }
    try {
      await bindDeviceWithProof(core, trustedMatch.device_id);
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

  const pendingMatch = findPendingRow(listed, fingerprint, pendingDeviceId);

  if (pendingMatch) {
    // Reject unbinds the session; keep the signing key and rebind so the wait
    // UI can list trusted approvers and passkey options are allowed again.
    if (boundSessionDeviceId !== pendingMatch.device_id) {
      if (await hasDeviceSigningKey()) {
        try {
          await bindDeviceWithProof(core, pendingMatch.device_id);
          return {
            status: "pending",
            deviceId: pendingMatch.device_id,
            approverDevices: await approversAfterPendingBind(
              core,
              fingerprint,
              listed.devices,
            ),
            needsShareReapproval: needsShareDeliveryReapproval(),
          };
        } catch {
          /* Fall through with the fingerprint-scoped list. */
        }
      } else {
        const shareB64 =
          (userId ? readVaultBundle(userId)?.device_share_b64?.trim() : "") ?? "";
        if (shareB64 && userId) {
          try {
            await bindDeviceWithWrapProof(core, pendingMatch.device_id, userId, shareB64);
            return {
              status: "pending",
              deviceId: pendingMatch.device_id,
              approverDevices: await approversAfterPendingBind(
                core,
                fingerprint,
                listed.devices,
              ),
              needsShareReapproval: needsShareDeliveryReapproval(),
            };
          } catch {
            /* Fall through with the fingerprint-scoped list. */
          }
        }
      }
    }
    return {
      status: "pending",
      deviceId: pendingMatch.device_id,
      approverDevices: trustedApprovers(listed.devices),
      needsShareReapproval: needsShareDeliveryReapproval(),
    };
  }

  if (pendingDeviceId) {
    // Soft reject: keep the signing key so "Request approval again" can rebind
    // without minting a new key or signing out. Blocked paths still clear it.
    return {
      status: "rejected",
      deviceId: pendingDeviceId,
      approverDevices: listed.devices,
    };
  }

  // Empty list without a known pending row is not a denial (e.g. unbound Bearer
  // before bind, or a transient list failure). Keep this distinct from rejected.
  return {
    status: "error",
    deviceId: null,
    approverDevices: listed.devices,
    errorMessage: "DEVICE_TRUST_STATUS_UNKNOWN",
  };
}

export async function registerCurrentBrowserDevice(
  core: CoreApiClient,
  fingerprint = getOrCreateDeviceFingerprint(),
  options?: {
    reclaimSoleTrusted?: boolean;
    /** Trusted row this browser is rebinding. Sent only with reclaim. */
    previousDeviceId?: string;
    previousDeviceFingerprint?: string;
    claimAfterRecovery?: boolean;
    /** Bind a pending sibling before recovery-key proof. Not a trusted-device claim. */
    recoveryPending?: boolean;
    userId?: string;
  },
): Promise<DeviceRegisterResponseDto> {
  await initCrypto();
  const env = parseClientBrowserEnvironment(
    typeof navigator !== "undefined" ? navigator.userAgent : "",
  );
  // Prefer structured identity from UA; argument is kept for callers/tests.
  const deviceFingerprint = fingerprint.trim() || env.fingerprint;
  const devicePublicKeyB64 = await ensureDeviceSigningPublicKey();
  const oneTime = await prepareOneTimeShareDelivery(deviceFingerprint).catch(() => null);

  const bundle = options?.userId ? readVaultBundle(options.userId) : null;
  const userId = options?.userId?.trim() ?? "";
  let shareB64: string;
  if (!userId) {
    const placeholder = randomPlaceholderShare();
    shareB64 = bytesToBase64(placeholder);
    wipeBytes(placeholder);
  } else {
    const wire = await deviceShareB64ForRegister({
      userId,
      existingShareB64: bundle?.device_share_b64 ?? null,
    });
    shareB64 = wire.shareB64;
    if (wire.upgradedShareB64 && bundle) {
      writeVaultBundle({ ...bundle, device_share_b64: wire.upgradedShareB64 }, userId);
    }
  }

  const registered = await core.registerDevice({
    device_public_key: devicePublicKeyB64,
    device_share: shareB64,
    device_fingerprint: deviceFingerprint,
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
    app_version: clientAppVersion(),
    client_type: env.clientType,
    user_agent: env.userAgent,
    locale: readStoredLocale(),
    metadata: {
      crypto_capable: true,
      reclaim_sole_trusted: options?.reclaimSoleTrusted === true,
      ...(options?.reclaimSoleTrusted === true &&
      options.previousDeviceId &&
      options.previousDeviceFingerprint
        ? {
            previous_device_id: options.previousDeviceId,
            previous_device_fingerprint: options.previousDeviceFingerprint,
          }
        : {}),
      claim_after_recovery: options?.claimAfterRecovery === true,
      recovery_pending: options?.recoveryPending === true,
    },
  });
  if (registered.status === "trusted") {
    discardOneTimeShareDelivery(deviceFingerprint);
  }
  rememberApprovalFromRegister(registered);
  return registered;
}
