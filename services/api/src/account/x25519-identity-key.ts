import {
  X25519_PUBLIC_KEY_LEN,
  buildX25519IdentityAttestationMessage,
  buildX25519IdentityUploadMessage,
  ed25519Verify,
} from "@okkey/crypto";
import {
  mergeEncryptedBlobMeta,
  parseEncryptedBlobInput,
  serializeEncryptedBlobToStorage,
  type EncryptedBlob,
} from "../crypto/encrypted-blob.ts";
import { ensureApiCryptoWasm } from "../crypto/wasm-runtime.ts";
import type { UsersRepository } from "../storage/repositories.ts";

/** nonce(24) + v3 plaintext(2497) + tag(16) */
const MIN_ENCRYPTED_USER_IDENTITY_PAYLOAD_LEN = 2537;

export class X25519IdentityKeyError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, statusCode: number, message: string) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class X25519IdentityKeyService {
  private readonly users: Pick<UsersRepository, "findById" | "setX25519IdentityKey">;

  constructor(users: Pick<UsersRepository, "findById" | "setX25519IdentityKey">) {
    this.users = users;
  }

  async upload(input: {
    userId: string;
    publicKeyBase64: string;
    publicKeySignatureBase64: string;
    encryptedPrivateKey: unknown;
    signatureBase64: string;
  }): Promise<{ public_x25519_key: string; status: "stored" }> {
    const publicKey = decodeBase64(input.publicKeyBase64);
    if (!publicKey || publicKey.length !== X25519_PUBLIC_KEY_LEN) {
      throw new X25519IdentityKeyError(
        "X25519_KEY_INVALID",
        400,
        "public_key must decode to 32 bytes (X25519)",
      );
    }
    const publicKeySignature = decodeBase64(input.publicKeySignatureBase64);
    if (!publicKeySignature || publicKeySignature.length !== 64) {
      throw new X25519IdentityKeyError(
        "X25519_KEY_INVALID",
        400,
        "public_key_signature must decode to 64 bytes",
      );
    }
    const signature = decodeBase64(input.signatureBase64);
    if (!signature || signature.length !== 64) {
      throw new X25519IdentityKeyError("X25519_KEY_INVALID", 400, "signature must decode to 64 bytes");
    }

    let parsed: ReturnType<typeof parseEncryptedBlobInput>;
    try {
      parsed = parseEncryptedBlobInput(input.encryptedPrivateKey, {
        fieldName: "encrypted_private_key",
        maxPayloadBytes: 1024 * 1024,
        allowLegacyString: false,
      });
    } catch (error) {
      throw new X25519IdentityKeyError("X25519_KEY_INVALID", 400, (error as Error).message);
    }
    if (parsed.payloadBytes.length < MIN_ENCRYPTED_USER_IDENTITY_PAYLOAD_LEN) {
      throw new X25519IdentityKeyError("X25519_KEY_INVALID", 400, "encrypted_private_key too short");
    }
    const blob = mergeEncryptedBlobMeta(parsed.blob, {
      entity: "user_private_key_bundle",
      bundle_version: 4,
      identity: "ed25519_mlkem768_mldsa65_x25519_v3",
      key_scope: "account",
    });

    const user = await this.users.findById(input.userId);
    if (!user?.publicKey) {
      throw new X25519IdentityKeyError("USER_NOT_FOUND", 404, "user not found");
    }
    const identityPublicKey = decodeBase64(user.publicKey);
    if (!identityPublicKey || identityPublicKey.length !== 32) {
      throw new X25519IdentityKeyError("X25519_KEY_INVALID", 400, "account identity key is unavailable");
    }

    ensureApiCryptoWasm();
    const uploadMessage = buildX25519IdentityUploadMessage({
      userId: input.userId,
      x25519PublicKey: publicKey,
      cryptoVersion: blob.crypto_version,
      algorithm: blob.algorithm,
      encryptedPrivateKeyPayload: parsed.payloadBytes,
    });
    let uploadVerified = false;
    try {
      uploadVerified = ed25519Verify(identityPublicKey, uploadMessage, signature);
    } catch {
      uploadVerified = false;
    }
    if (!uploadVerified) {
      throw new X25519IdentityKeyError("X25519_KEY_INVALID", 400, "identity signature verification failed");
    }

    const attestationMessage = buildX25519IdentityAttestationMessage({
      userId: input.userId,
      x25519PublicKey: publicKey,
    });
    let attestationVerified = false;
    try {
      attestationVerified = ed25519Verify(identityPublicKey, attestationMessage, publicKeySignature);
    } catch {
      attestationVerified = false;
    }
    if (!attestationVerified) {
      throw new X25519IdentityKeyError(
        "X25519_KEY_INVALID",
        400,
        "public key attestation verification failed",
      );
    }

    const stored = await this.users.setX25519IdentityKey(input.userId, {
      publicX25519Key: input.publicKeyBase64.trim(),
      publicX25519KeySignature: input.publicKeySignatureBase64.trim(),
      encryptedPrivateKey: serializeEncryptedBlobToStorage(blob),
    });
    if (stored === null) {
      throw new X25519IdentityKeyError("USER_NOT_FOUND", 404, "user not found");
    }
    if (stored === "conflict") {
      throw new X25519IdentityKeyError("X25519_KEY_CONFLICT", 409, "x25519 identity key is already set");
    }
    return { public_x25519_key: input.publicKeyBase64.trim(), status: "stored" };
  }
}

function decodeBase64(value: string): Uint8Array | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const bytes = Uint8Array.from(Buffer.from(trimmed, "base64"));
    if (bytes.length === 0) {
      return null;
    }
    return bytes;
  } catch {
    return null;
  }
}

export type { EncryptedBlob };
