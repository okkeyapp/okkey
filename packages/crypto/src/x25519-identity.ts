/**
 * Dedicated X25519 account identity for ECDH key wraps.
 * Public keys are published with an Ed25519 identity signature bound to userId.
 */
import { ed25519_sign, ed25519_verify, x25519_keypair, x25519_shared } from "@okkey/crypto-wasm";
import type { EncryptedBlobDto } from "@okkey/types";
import { mapWasmError } from "./errors.js";
import { ensureWasm } from "./wasm-init.js";
import { wipeBytes } from "./secret-buffer.js";
import {
  USER_IDENTITY_BUNDLE_IDENTITY_V3,
  X25519_PUBLIC_KEY_LEN,
  X25519_SECRET_KEY_LEN,
  encodeUserIdentityPrivateBundleV3,
  encryptUserIdentityPrivateBundle,
  userIdentityEncryptedBlobDtoFromPayload,
} from "./user-identity-bundle.js";

export const X25519_IDENTITY_UPLOAD_DOMAIN = "okkey-x25519-identity-key-upload-v1";
/** Public attestation verified by wrap callers (userId-bound). */
export const X25519_IDENTITY_ATTESTATION_DOMAIN = "okkey-x25519-identity-key-v1";

/** X25519 basepoint u-coordinate (9) for deriving the public key from a secret. */
const X25519_BASEPOINT = Uint8Array.from([
  9, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
]);

const encoder = new TextEncoder();

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const length = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** Canonical bytes covered by the Ed25519 identity signature on key upload. */
export function buildX25519IdentityUploadMessage(input: {
  userId: string;
  x25519PublicKey: Uint8Array;
  cryptoVersion: number;
  algorithm: string;
  encryptedPrivateKeyPayload: Uint8Array;
}): Uint8Array {
  if (!input.userId) {
    throw new Error("user id is required");
  }
  if (input.x25519PublicKey.length !== X25519_PUBLIC_KEY_LEN) {
    throw new Error("invalid x25519 public key");
  }
  if (!Number.isInteger(input.cryptoVersion) || input.cryptoVersion < 0 || input.cryptoVersion > 0xffff_ffff) {
    throw new Error("invalid crypto version");
  }
  const version = new Uint8Array(4);
  new DataView(version.buffer).setUint32(0, input.cryptoVersion, false);
  return concatBytes([
    encoder.encode(X25519_IDENTITY_UPLOAD_DOMAIN),
    new Uint8Array([0]),
    encoder.encode(input.userId),
    new Uint8Array([0]),
    input.x25519PublicKey,
    new Uint8Array([0]),
    version,
    new Uint8Array([0]),
    encoder.encode(input.algorithm),
    new Uint8Array([0]),
    input.encryptedPrivateKeyPayload,
  ]);
}

/** Attestation over userId + X25519 public key for wrap-time verification. */
export function buildX25519IdentityAttestationMessage(input: {
  userId: string;
  x25519PublicKey: Uint8Array;
}): Uint8Array {
  if (!input.userId) {
    throw new Error("user id is required");
  }
  if (input.x25519PublicKey.length !== X25519_PUBLIC_KEY_LEN) {
    throw new Error("invalid x25519 public key");
  }
  return concatBytes([
    encoder.encode(X25519_IDENTITY_ATTESTATION_DOMAIN),
    new Uint8Array([0]),
    encoder.encode(input.userId),
    new Uint8Array([0]),
    input.x25519PublicKey,
  ]);
}

export function verifyX25519IdentityAttestation(input: {
  userId: string;
  ed25519PublicKey: Uint8Array;
  x25519PublicKey: Uint8Array;
  signature: Uint8Array;
}): boolean {
  if (input.ed25519PublicKey.length !== 32) {
    throw new Error("ed25519 public key must be 32 bytes");
  }
  if (input.x25519PublicKey.length !== X25519_PUBLIC_KEY_LEN) {
    return false;
  }
  if (input.signature.length !== 64) {
    return false;
  }
  const message = buildX25519IdentityAttestationMessage({
    userId: input.userId,
    x25519PublicKey: input.x25519PublicKey,
  });
  try {
    return ed25519_verify(input.ed25519PublicKey, message, input.signature);
  } catch {
    return false;
  }
}

/** Derive the X25519 public key for a secret scalar (basepoint multiplication). */
export function x25519PublicFromSecret(secretKey: Uint8Array): Uint8Array {
  if (secretKey.length !== X25519_SECRET_KEY_LEN) {
    throw new Error("x25519 secret key must be 32 bytes");
  }
  return x25519_shared(secretKey, X25519_BASEPOINT);
}

export interface PreparedX25519IdentityUpgrade {
  publicKey: Uint8Array;
  /** Ed25519 signature over {@link buildX25519IdentityAttestationMessage}. */
  publicKeySignature: Uint8Array;
  encryptedPrivateKey: EncryptedBlobDto;
  /** Ed25519 signature over {@link buildX25519IdentityUploadMessage}. */
  signature: Uint8Array;
}

/**
 * Generate (or reuse) a dedicated X25519 keypair, re-encrypt the identity bundle as v3,
 * and sign the upload statement plus the public attestation.
 */
export async function prepareX25519IdentityUpgrade(input: {
  vaultKey: Uint8Array;
  userId: string;
  ed25519SecretKey: Uint8Array;
  mlkem768DecapsulationKey: Uint8Array;
  mldsa65Seed: Uint8Array;
  /** When set, publish this existing secret instead of generating a new keypair. */
  existingX25519SecretKey?: Uint8Array;
}): Promise<PreparedX25519IdentityUpgrade> {
  await ensureWasm();
  let material: Uint8Array | null = null;
  let secret: Uint8Array;
  let publicKey: Uint8Array;
  if (input.existingX25519SecretKey) {
    if (input.existingX25519SecretKey.length !== X25519_SECRET_KEY_LEN) {
      throw new Error("existing x25519 secret key must be 32 bytes");
    }
    secret = input.existingX25519SecretKey.slice();
    publicKey = mapWasmErrorOrThrow(() => x25519PublicFromSecret(secret));
  } else {
    material = x25519_keypair();
    if (material.length !== X25519_SECRET_KEY_LEN + X25519_PUBLIC_KEY_LEN) {
      throw new Error("unexpected x25519 keypair output length");
    }
    secret = material.slice(0, X25519_SECRET_KEY_LEN);
    publicKey = material.slice(X25519_SECRET_KEY_LEN);
  }

  const plaintext = encodeUserIdentityPrivateBundleV3(
    input.ed25519SecretKey,
    input.mlkem768DecapsulationKey,
    input.mldsa65Seed,
    secret,
  );
  try {
    const encrypted = await encryptUserIdentityPrivateBundle(input.vaultKey, plaintext);
    const encryptedPrivateKey = userIdentityEncryptedBlobDtoFromPayload(encrypted, {
      identity: USER_IDENTITY_BUNDLE_IDENTITY_V3,
    });
    const uploadMessage = buildX25519IdentityUploadMessage({
      userId: input.userId,
      x25519PublicKey: publicKey,
      cryptoVersion: encryptedPrivateKey.crypto_version,
      algorithm: encryptedPrivateKey.algorithm,
      encryptedPrivateKeyPayload: encrypted,
    });
    const attestationMessage = buildX25519IdentityAttestationMessage({
      userId: input.userId,
      x25519PublicKey: publicKey,
    });
    const signature = mapWasmErrorOrThrow(() => ed25519_sign(input.ed25519SecretKey, uploadMessage));
    const publicKeySignature = mapWasmErrorOrThrow(() =>
      ed25519_sign(input.ed25519SecretKey, attestationMessage),
    );
    return { publicKey, publicKeySignature, encryptedPrivateKey, signature };
  } finally {
    if (material) {
      wipeBytes(material);
    }
    wipeBytes(secret);
    wipeBytes(plaintext);
  }
}

function mapWasmErrorOrThrow<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    throw mapWasmError("x25519Identity", err);
  }
}
