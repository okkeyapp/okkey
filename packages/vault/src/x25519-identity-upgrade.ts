import {
  b64Encode,
  decryptUserIdentityFromEncryptedBlob,
  prepareX25519IdentityUpgrade,
  wipeBytes,
} from "@okkey/crypto";
import type { X25519IdentityKeyUploadRequestDto } from "@okkey/types";

import type { StoredVaultBundle } from "./vault-bundle.js";

function isHttpConflict(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === "object" &&
      "status" in error &&
      (error as { status?: unknown }).status === 409,
  );
}

function wipeIdentity(identity: {
  ed25519SecretKey: Uint8Array;
  mlkem768DecapsulationKey: Uint8Array;
  mldsa65Seed: Uint8Array | null;
  x25519SecretKey: Uint8Array | null;
}): void {
  wipeBytes(identity.ed25519SecretKey);
  wipeBytes(identity.mlkem768DecapsulationKey);
  if (identity.mldsa65Seed) {
    wipeBytes(identity.mldsa65Seed);
  }
  if (identity.x25519SecretKey) {
    wipeBytes(identity.x25519SecretKey);
  }
}

async function bundleHasX25519Secret(
  vaultKey: Uint8Array,
  bundle: StoredVaultBundle,
): Promise<boolean> {
  const identity = await decryptUserIdentityFromEncryptedBlob(
    vaultKey,
    bundle.encrypted_private_key.payload,
  );
  const present = Boolean(identity.x25519SecretKey && identity.x25519SecretKey.length > 0);
  wipeIdentity(identity);
  return present;
}

/**
 * On unlock, publish a dedicated X25519 identity key when missing, or re-publish
 * attestation for a key already present in the local bundle (e.g. after registration).
 * Failures leave the original bundle in place so unlock can continue.
 * Requires an ML-DSA seed (run {@link ensureMlDsaIdentityOnUnlock} first).
 */
export async function ensureX25519IdentityOnUnlock(input: {
  userId: string;
  vaultKey: Uint8Array;
  bundle: StoredVaultBundle;
  upload: (body: X25519IdentityKeyUploadRequestDto) => Promise<void>;
  readLatestBundle?: () => Promise<StoredVaultBundle | null>;
}): Promise<StoredVaultBundle> {
  try {
    const local = await decryptUserIdentityFromEncryptedBlob(
      input.vaultKey,
      input.bundle.encrypted_private_key.payload,
    );
    if (!local.mldsa65Seed || local.mldsa65Seed.length === 0) {
      wipeIdentity(local);
      return input.bundle;
    }

    const hadExistingX25519 = Boolean(local.x25519SecretKey && local.x25519SecretKey.length > 0);
    if (!hadExistingX25519 && input.readLatestBundle) {
      const latest = await input.readLatestBundle();
      if (
        latest &&
        latest.encrypted_private_key.payload !== input.bundle.encrypted_private_key.payload &&
        (await bundleHasX25519Secret(input.vaultKey, latest))
      ) {
        wipeIdentity(local);
        return latest;
      }
    }

    const prepared = await prepareX25519IdentityUpgrade({
      vaultKey: input.vaultKey,
      userId: input.userId,
      ed25519SecretKey: local.ed25519SecretKey,
      mlkem768DecapsulationKey: local.mlkem768DecapsulationKey,
      mldsa65Seed: local.mldsa65Seed,
      existingX25519SecretKey: local.x25519SecretKey ?? undefined,
    });
    wipeIdentity(local);
    const body: X25519IdentityKeyUploadRequestDto = {
      public_key: b64Encode(prepared.publicKey),
      public_key_signature: b64Encode(prepared.publicKeySignature),
      encrypted_private_key: prepared.encryptedPrivateKey,
      signature: b64Encode(prepared.signature),
    };
    try {
      await input.upload(body);
    } catch (error) {
      const conflict = isHttpConflict(error);
      if (conflict && input.readLatestBundle) {
        const latest = await input.readLatestBundle();
        if (latest && (await bundleHasX25519Secret(input.vaultKey, latest))) {
          return latest;
        }
      }
      return input.bundle;
    }
    // Existing v3 bundles already hold the secret; keep them to avoid AEAD churn.
    if (hadExistingX25519) {
      return input.bundle;
    }
    return {
      ...input.bundle,
      encrypted_private_key: prepared.encryptedPrivateKey,
    };
  } catch {
    return input.bundle;
  }
}
