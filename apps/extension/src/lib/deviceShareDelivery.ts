/**
 * One-time key for extension device-approval share delivery.
 * Private keys stay in extension storage until the server accepts receipt.
 */
import type { CoreApiClient } from "@okkey/api";

async function envelopeB64ForPlaintextShare(userId: string, share: Uint8Array): Promise<string> {
  const { envelopeB64ForPlaintextShare: encode } = await import("@okkey/vault/device-share-wire");
  return encode({ userId, share });
}
import {
  generateOneTimeDeliveryKeyPair,
  initCrypto,
  openDeviceShareDelivery,
  wipeBytes,
  wipeOneTimeDeliveryPrivateKeys,
  type OneTimeDeliveryKeyPair,
} from "@okkey/crypto";

import {
  clearShareDeliveryKey,
  readShareDeliveryKey,
  readShareDeliveryReapproval,
  writeShareDeliveryKey,
  writeShareDeliveryReapproval,
} from "./storage.ts";

/** Duck-typed so extension unit tests can load this file without `@okkey/api` dist. */
function isMissingShareDeliveryError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) {
    return false;
  }
  const candidate = err as { name?: unknown; status?: unknown };
  return (
    candidate.name === "ApiRequestError" &&
    (candidate.status === 404 || candidate.status === 410)
  );
}

export type ExtensionShareDeliveryStage = "fetch" | "open" | "wrap" | "confirm";

/**
 * A share delivery claim failed for a reason other than "envelope not ready yet".
 * Carries only the stage and the HTTP status / server error code, never keys,
 * shares, envelopes, or error message text.
 */
export class ExtensionShareDeliveryError extends Error {
  readonly stage: ExtensionShareDeliveryStage;
  readonly status?: number;
  readonly code?: string;

  constructor(stage: ExtensionShareDeliveryStage, cause: unknown) {
    super(`share delivery ${stage} failed`);
    this.name = "ExtensionShareDeliveryError";
    this.stage = stage;
    const candidate = (typeof cause === "object" && cause !== null ? cause : {}) as {
      status?: unknown;
      body?: { error?: unknown };
    };
    if (typeof candidate.status === "number") {
      this.status = candidate.status;
    }
    if (typeof candidate.body?.error === "string") {
      this.code = candidate.body.error;
    }
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64.trim());
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export type PreparedExtensionDeliveryKey = {
  x25519PublicB64: string;
  mlkemPublicB64: string;
};

export async function hasExtensionShareDeliveryKey(fingerprint: string): Promise<boolean> {
  const stored = await readShareDeliveryKey();
  return Boolean(stored && stored.fingerprint === fingerprint);
}

export async function extensionShareDeliveryReapproval(): Promise<boolean> {
  return readShareDeliveryReapproval();
}

export async function discardExtensionShareDeliveryKey(fingerprint?: string): Promise<void> {
  const stored = await readShareDeliveryKey();
  if (!stored) {
    return;
  }
  if (fingerprint && stored.fingerprint !== fingerprint) {
    return;
  }
  const x25519PrivateKey = base64ToBytes(stored.x25519PrivateB64);
  const mlkemPrivateKey = base64ToBytes(stored.mlkemPrivateB64);
  wipeOneTimeDeliveryPrivateKeys({ x25519PrivateKey, mlkemPrivateKey });
  await clearShareDeliveryKey();
}

export async function prepareExtensionShareDelivery(
  fingerprint: string,
  generate: () => Promise<OneTimeDeliveryKeyPair> = generateOneTimeDeliveryKeyPair,
  init: () => Promise<void> = initCrypto,
): Promise<PreparedExtensionDeliveryKey | null> {
  await init();
  const pair = await generate();
  try {
    await writeShareDeliveryKey({
      fingerprint,
      x25519PrivateB64: bytesToBase64(pair.x25519PrivateKey),
      mlkemPrivateB64: bytesToBase64(pair.mlkemPrivateKey),
    });
    return {
      x25519PublicB64: bytesToBase64(pair.x25519PublicKey),
      mlkemPublicB64: bytesToBase64(pair.mlkemPublicKey),
    };
  } finally {
    wipeOneTimeDeliveryPrivateKeys(pair);
  }
}

const claimsInFlight = new Map<string, Promise<boolean>>();

/**
 * Decrypt a waiting envelope and confirm receipt.
 * Returns `true` after the server deletes the envelope and trusts the device.
 * Returns `false` while nothing is waiting (null envelope, 404, 410) or when
 * another extension context already confirmed it.
 * Any other failure throws {@link ExtensionShareDeliveryError}.
 *
 * Concurrent calls for the same device share one attempt, so popup polling and a
 * resolve at popup open cannot decrypt and confirm the same envelope twice.
 */
export function claimExtensionShareDelivery(
  core: CoreApiClient,
  fingerprint: string,
  deviceId: string,
  open: typeof openDeviceShareDelivery = openDeviceShareDelivery,
  init: () => Promise<void> = initCrypto,
  userId = "",
  encodeShare?: (share: Uint8Array, userId: string) => Promise<string>,
): Promise<boolean> {
  const key = `${fingerprint}\n${deviceId}`;
  const running = claimsInFlight.get(key);
  if (running) {
    return running;
  }
  const attempt = claimExtensionShareDeliveryOnce(
    core,
    fingerprint,
    deviceId,
    open,
    init,
    userId,
    encodeShare,
  ).finally(() => {
    claimsInFlight.delete(key);
  });
  claimsInFlight.set(key, attempt);
  return attempt;
}

async function claimExtensionShareDeliveryOnce(
  core: CoreApiClient,
  fingerprint: string,
  deviceId: string,
  open: typeof openDeviceShareDelivery,
  init: () => Promise<void>,
  userId: string,
  encodeShare?: (share: Uint8Array, userId: string) => Promise<string>,
): Promise<boolean> {
  const stored = await readShareDeliveryKey();
  if (!stored || stored.fingerprint !== fingerprint) {
    return false;
  }
  let delivery: { share_delivery_envelope: string | null };
  try {
    delivery = await core.getDeviceShareDelivery(deviceId);
  } catch (error: unknown) {
    // Older servers answered "not ready yet" with 404/410; keep treating those as empty.
    if (isMissingShareDeliveryError(error)) {
      return false;
    }
    throw new ExtensionShareDeliveryError("fetch", error);
  }
  const envelopeB64 = delivery.share_delivery_envelope?.trim() ?? "";
  if (!envelopeB64) {
    return false;
  }
  const x25519PrivateKey = base64ToBytes(stored.x25519PrivateB64);
  const mlkemPrivateKey = base64ToBytes(stored.mlkemPrivateB64);
  let share: Uint8Array | null = null;
  try {
    try {
      await init();
      share = await open({
        envelope: base64ToBytes(envelopeB64),
        x25519PrivateKey,
        mlkemPrivateKey,
        deviceId,
      });
    } catch (error: unknown) {
      throw new ExtensionShareDeliveryError("open", error);
    }
    let wireB64: string;
    try {
      wireB64 = encodeShare
        ? await encodeShare(share, userId)
        : await envelopeB64ForPlaintextShare(userId, share);
    } catch (error: unknown) {
      throw new ExtensionShareDeliveryError("wrap", error);
    }
    try {
      await core.confirmDeviceShareDelivery(deviceId, wireB64);
    } catch (error: unknown) {
      // The envelope is gone: another extension context (popup or background)
      // already confirmed it, or it expired. The next poll sees the real state.
      if (isMissingShareDeliveryError(error)) {
        return false;
      }
      throw new ExtensionShareDeliveryError("confirm", error);
    }
    await discardExtensionShareDeliveryKey(fingerprint);
    await writeShareDeliveryReapproval(false);
    return true;
  } finally {
    wipeBytes(x25519PrivateKey);
    wipeBytes(mlkemPrivateKey);
    if (share) {
      wipeBytes(share);
    }
  }
}

export async function markExtensionShareDeliveryReapproval(): Promise<void> {
  await writeShareDeliveryReapproval(true);
}
