/**
 * Wire layout for split-key share B.
 *
 * Legacy rows are exactly 32 opaque bytes.
 * Framed rows carry recipient wrap public keys plus a hybrid envelope
 * (`hybrid_ecc_pq_v1` / `encrypt_hybrid`).
 *
 * v1: OKSB | 1 | ed25519Pk(32) | mlkemEk(1184) | envelope
 *     ECDH uses Ed25519→X25519 conversion of the bind-signing key.
 * v2: OKSB | 2 | ed25519Pk(32) | x25519Pk(32) | mlkemEk(1184) | envelope
 *     ECDH uses a dedicated X25519 wrap key; Ed25519 remains for bind proofs.
 */

export const SPLIT_KEY_SHARE_B_LEGACY_LEN = 32;

/** ASCII "OKSB". */
export const SPLIT_KEY_SHARE_B_FRAME_MAGIC = [0x4f, 0x4b, 0x53, 0x42] as const;
/** Legacy frame: Ed25519 public used for both bind and ECDH conversion. */
export const SPLIT_KEY_SHARE_B_FRAME_VERSION = 1;
/** Dedicated X25519 wrap public key in the frame header. */
export const SPLIT_KEY_SHARE_B_FRAME_VERSION_V2 = 2;

export const SPLIT_KEY_SHARE_B_ED25519_PUBLIC_LEN = 32;
export const SPLIT_KEY_SHARE_B_X25519_PUBLIC_LEN = 32;
export const SPLIT_KEY_SHARE_B_MLKEM_EK_LEN = 1184;

/** version || kdf || aead || reserved || x25519 pk || ml-kem ct || nonce */
export const HYBRID_ENVELOPE_FIXED_HEADER_LEN = 1148;
const HYBRID_ENVELOPE_TAG_LEN = 16;
const HYBRID_ENVELOPE_CIPHERTEXT_MAX = 128;

export const HYBRID_ENVELOPE_MIN_LEN = HYBRID_ENVELOPE_FIXED_HEADER_LEN + HYBRID_ENVELOPE_TAG_LEN;
export const HYBRID_ENVELOPE_MAX_LEN = HYBRID_ENVELOPE_FIXED_HEADER_LEN + HYBRID_ENVELOPE_CIPHERTEXT_MAX;

/** Prefix length for frame version 1. */
export const SPLIT_KEY_SHARE_B_FRAME_PREFIX_LEN =
  SPLIT_KEY_SHARE_B_FRAME_MAGIC.length +
  1 +
  SPLIT_KEY_SHARE_B_ED25519_PUBLIC_LEN +
  SPLIT_KEY_SHARE_B_MLKEM_EK_LEN;

/** Prefix length for frame version 2 (adds dedicated X25519 public key). */
export const SPLIT_KEY_SHARE_B_FRAME_PREFIX_LEN_V2 =
  SPLIT_KEY_SHARE_B_FRAME_MAGIC.length +
  1 +
  SPLIT_KEY_SHARE_B_ED25519_PUBLIC_LEN +
  SPLIT_KEY_SHARE_B_X25519_PUBLIC_LEN +
  SPLIT_KEY_SHARE_B_MLKEM_EK_LEN;

export type SplitKeyShareBWireKind = "legacy" | "hybrid";

export type SplitKeyShareBFrameVersion = 1 | 2;

export type SplitKeyShareBWrapPublicKeys = {
  ed25519PublicKey: Uint8Array;
  mlkemEncapsulationKey: Uint8Array;
  /** Present on frame version 2. */
  x25519PublicKey?: Uint8Array;
  frameVersion: SplitKeyShareBFrameVersion;
};

/** Hybrid envelope KDF ids: 1 = legacy SHA-256, 2 = SHA3-256 transcript. */
function hybridEnvelopeHeaderOk(envelope: Uint8Array): boolean {
  if (envelope.length < HYBRID_ENVELOPE_MIN_LEN || envelope.length > HYBRID_ENVELOPE_MAX_LEN) {
    return false;
  }
  const kdfId = envelope[1];
  return (
    envelope[0] === 1 &&
    (kdfId === 1 || kdfId === 2) &&
    envelope[2] === 1 &&
    envelope[3] === 0
  );
}

function magicOk(bytes: Uint8Array): boolean {
  if (bytes.length < SPLIT_KEY_SHARE_B_FRAME_MAGIC.length) {
    return false;
  }
  for (let i = 0; i < SPLIT_KEY_SHARE_B_FRAME_MAGIC.length; i += 1) {
    if (bytes[i] !== SPLIT_KEY_SHARE_B_FRAME_MAGIC[i]) {
      return false;
    }
  }
  return true;
}

function prefixLenForVersion(version: SplitKeyShareBFrameVersion): number {
  return version === 2
    ? SPLIT_KEY_SHARE_B_FRAME_PREFIX_LEN_V2
    : SPLIT_KEY_SHARE_B_FRAME_PREFIX_LEN;
}

/** Frame version for a framed hybrid share, or null when not a framed OKSB row. */
export function splitKeyShareBFrameVersion(
  bytes: Uint8Array,
): SplitKeyShareBFrameVersion | null {
  if (!magicOk(bytes) || bytes.length < SPLIT_KEY_SHARE_B_FRAME_MAGIC.length + 1) {
    return null;
  }
  const version = bytes[SPLIT_KEY_SHARE_B_FRAME_MAGIC.length];
  if (version !== SPLIT_KEY_SHARE_B_FRAME_VERSION && version !== SPLIT_KEY_SHARE_B_FRAME_VERSION_V2) {
    return null;
  }
  const framed = version as SplitKeyShareBFrameVersion;
  const prefix = prefixLenForVersion(framed);
  if (bytes.length < prefix + HYBRID_ENVELOPE_MIN_LEN) {
    return null;
  }
  return hybridEnvelopeHeaderOk(bytes.subarray(prefix)) ? framed : null;
}

/**
 * Encode a framed hybrid share-B envelope.
 * Omit `x25519PublicKey` for version 1; pass it for version 2.
 */
export function encodeSplitKeyShareBFrame(input: {
  ed25519PublicKey: Uint8Array;
  mlkemEncapsulationKey: Uint8Array;
  envelope: Uint8Array;
  x25519PublicKey?: Uint8Array;
}): Uint8Array {
  if (input.ed25519PublicKey.length !== SPLIT_KEY_SHARE_B_ED25519_PUBLIC_LEN) {
    throw new Error("share B recipient Ed25519 public key must be 32 bytes");
  }
  if (input.mlkemEncapsulationKey.length !== SPLIT_KEY_SHARE_B_MLKEM_EK_LEN) {
    throw new Error("share B recipient ML-KEM encapsulation key has unexpected length");
  }
  if (!hybridEnvelopeHeaderOk(input.envelope)) {
    throw new Error("share B hybrid envelope header is invalid");
  }
  const version: SplitKeyShareBFrameVersion =
    input.x25519PublicKey != null ? SPLIT_KEY_SHARE_B_FRAME_VERSION_V2 : SPLIT_KEY_SHARE_B_FRAME_VERSION;
  if (version === 2) {
    if (
      !input.x25519PublicKey ||
      input.x25519PublicKey.length !== SPLIT_KEY_SHARE_B_X25519_PUBLIC_LEN
    ) {
      throw new Error("share B recipient X25519 public key must be 32 bytes");
    }
  }
  const prefixLen = prefixLenForVersion(version);
  const out = new Uint8Array(prefixLen + input.envelope.length);
  out.set(SPLIT_KEY_SHARE_B_FRAME_MAGIC, 0);
  out[SPLIT_KEY_SHARE_B_FRAME_MAGIC.length] = version;
  let offset = SPLIT_KEY_SHARE_B_FRAME_MAGIC.length + 1;
  out.set(input.ed25519PublicKey, offset);
  offset += SPLIT_KEY_SHARE_B_ED25519_PUBLIC_LEN;
  if (version === 2 && input.x25519PublicKey) {
    out.set(input.x25519PublicKey, offset);
    offset += SPLIT_KEY_SHARE_B_X25519_PUBLIC_LEN;
  }
  out.set(input.mlkemEncapsulationKey, offset);
  offset += SPLIT_KEY_SHARE_B_MLKEM_EK_LEN;
  out.set(input.envelope, offset);
  return out;
}

export function splitKeyShareBEnvelope(bytes: Uint8Array): Uint8Array | null {
  const version = splitKeyShareBFrameVersion(bytes);
  if (version != null) {
    return bytes.subarray(prefixLenForVersion(version));
  }
  if (hybridEnvelopeHeaderOk(bytes)) {
    return bytes;
  }
  return null;
}

export function splitKeyShareBWrapPublicKeys(
  bytes: Uint8Array,
): SplitKeyShareBWrapPublicKeys | null {
  const version = splitKeyShareBFrameVersion(bytes);
  if (version == null) {
    return null;
  }
  const edStart = SPLIT_KEY_SHARE_B_FRAME_MAGIC.length + 1;
  const edEnd = edStart + SPLIT_KEY_SHARE_B_ED25519_PUBLIC_LEN;
  if (version === 1) {
    const pqStart = edEnd;
    return {
      ed25519PublicKey: bytes.slice(edStart, edEnd),
      mlkemEncapsulationKey: bytes.slice(pqStart, pqStart + SPLIT_KEY_SHARE_B_MLKEM_EK_LEN),
      frameVersion: 1,
    };
  }
  const xEnd = edEnd + SPLIT_KEY_SHARE_B_X25519_PUBLIC_LEN;
  const pqStart = xEnd;
  return {
    ed25519PublicKey: bytes.slice(edStart, edEnd),
    x25519PublicKey: bytes.slice(edEnd, xEnd),
    mlkemEncapsulationKey: bytes.slice(pqStart, pqStart + SPLIT_KEY_SHARE_B_MLKEM_EK_LEN),
    frameVersion: 2,
  };
}

/** `legacy` is exactly 32 bytes. `hybrid` is a framed or bare envelope. */
export function classifySplitKeyShareBWire(bytes: Uint8Array): SplitKeyShareBWireKind | null {
  if (bytes.length === SPLIT_KEY_SHARE_B_LEGACY_LEN) {
    return "legacy";
  }
  return splitKeyShareBEnvelope(bytes) ? "hybrid" : null;
}
