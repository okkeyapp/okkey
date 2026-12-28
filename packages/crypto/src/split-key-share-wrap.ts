/**
 * Hybrid wrap for split-key share B.
 *
 * Share B is an XOR term of VaultKey (A ⊕ B ⊕ C). The user identity private
 * key is sealed under VaultKey, so this hop cannot be addressed to that
 * identity key. It is addressed to a device wrap key that lives outside the
 * vault, using the same `encrypt_hybrid` / `decrypt_hybrid` envelope as
 * vault-key wraps and a distinct AAD.
 *
 * Frame v1 uses Ed25519→X25519 conversion for ECDH (same Ed25519 key also
 * signs bind challenges). Frame v2 uses a dedicated X25519 key for ECDH and
 * keeps Ed25519 only for bind-challenge signatures.
 *
 * Stored bytes are either exactly 32 legacy bytes or a framed envelope.
 * New seals are framed v2 envelopes.
 */
import {
  decrypt_hybrid,
  ed25519_keypair,
  ed25519_public_to_x25519,
  ed25519_secret_to_x25519,
  encrypt_hybrid,
  random_bytes,
  x25519_keypair,
} from "@okkey/crypto-wasm";
import { mapWasmError } from "./errors.js";
import {
  encodeSplitKeyShareBFrame,
  classifySplitKeyShareBWire,
  splitKeyShareBEnvelope,
  splitKeyShareBFrameVersion,
  SPLIT_KEY_SHARE_B_LEGACY_LEN,
} from "./split-key-share-frame.js";
import { wipeBytes } from "./secret-buffer.js";
import {
  generateMlkem768KeypairMaterial,
  X25519_PUBLIC_KEY_LEN,
  X25519_SECRET_KEY_LEN,
} from "./user-identity-bundle.js";
import { ensureWasm } from "./wasm-init.js";

const SHARE_LEN = SPLIT_KEY_SHARE_B_LEGACY_LEN;

/** Distinct from `okkey-vault-key-wrap-v1`. */
export const SPLIT_KEY_SHARE_B_AAD = new TextEncoder().encode("okkey-split-key-share-b-v1");

export const SPLIT_KEY_SHARE_B_WRAP_SCHEME = "hybrid_ecc_pq_v1" as const;

export type SplitKeyShareWrapKey = {
  ed25519Seed: Uint8Array;
  ed25519PublicKey: Uint8Array;
  /** Dedicated X25519 secret for share-B ECDH (frame v2). */
  x25519Secret: Uint8Array;
  x25519PublicKey: Uint8Array;
  mlkemDecapsulationKey: Uint8Array;
  mlkemEncapsulationKey: Uint8Array;
};

export async function generateSplitKeyShareWrapKey(): Promise<SplitKeyShareWrapKey> {
  await ensureWasm();
  const ed = ed25519_keypair();
  const x25519 = x25519_keypair();
  const mlkem = await generateMlkem768KeypairMaterial();
  try {
    if (ed.length !== 64) {
      throw new Error("unexpected Ed25519 keypair length");
    }
    if (x25519.length !== X25519_SECRET_KEY_LEN + X25519_PUBLIC_KEY_LEN) {
      throw new Error("unexpected X25519 keypair length");
    }
    return {
      ed25519Seed: ed.slice(0, 32),
      ed25519PublicKey: ed.slice(32, 64),
      x25519Secret: x25519.slice(0, X25519_SECRET_KEY_LEN),
      x25519PublicKey: x25519.slice(X25519_SECRET_KEY_LEN),
      mlkemDecapsulationKey: mlkem.decapsulationKey,
      mlkemEncapsulationKey: mlkem.encapsulationKey,
    };
  } finally {
    wipeBytes(ed);
    wipeBytes(x25519);
  }
}

/**
 * Mint a dedicated X25519 pair onto an older wrap key that only had Ed25519+ML-KEM.
 * Returns the same object when X25519 material is already present.
 */
export async function ensureSplitKeyShareWrapKeyX25519(
  key: SplitKeyShareWrapKey,
): Promise<{ key: SplitKeyShareWrapKey; minted: boolean }> {
  if (
    key.x25519Secret?.length === X25519_SECRET_KEY_LEN &&
    key.x25519PublicKey?.length === X25519_PUBLIC_KEY_LEN
  ) {
    return { key, minted: false };
  }
  await ensureWasm();
  const material = x25519_keypair();
  try {
    if (material.length !== X25519_SECRET_KEY_LEN + X25519_PUBLIC_KEY_LEN) {
      throw new Error("unexpected X25519 keypair length");
    }
    return {
      key: {
        ed25519Seed: key.ed25519Seed,
        ed25519PublicKey: key.ed25519PublicKey,
        x25519Secret: material.slice(0, X25519_SECRET_KEY_LEN),
        x25519PublicKey: material.slice(X25519_SECRET_KEY_LEN),
        mlkemDecapsulationKey: key.mlkemDecapsulationKey,
        mlkemEncapsulationKey: key.mlkemEncapsulationKey,
      },
      minted: true,
    };
  } finally {
    wipeBytes(material);
  }
}

export async function wrapSplitKeyShareB(input: {
  share: Uint8Array;
  recipientEd25519PublicKey: Uint8Array;
  recipientMlkemEncapsulationKey: Uint8Array;
  /**
   * When set, write a v2 frame addressed to this X25519 public key.
   * When omitted, write a v1 frame using Ed25519→X25519 conversion (legacy peers).
   */
  recipientX25519PublicKey?: Uint8Array;
}): Promise<Uint8Array> {
  await ensureWasm();
  if (input.share.length !== SHARE_LEN) {
    throw new Error("device share must be 32 bytes");
  }
  if (input.recipientEd25519PublicKey.length !== 32) {
    throw new Error("recipient Ed25519 public key must be 32 bytes");
  }
  const useV2 = input.recipientX25519PublicKey != null;
  if (useV2 && input.recipientX25519PublicKey!.length !== X25519_PUBLIC_KEY_LEN) {
    throw new Error("recipient X25519 public key must be 32 bytes");
  }
  const shareCopy = input.share.slice();
  try {
    const recipientX25519 = useV2
      ? input.recipientX25519PublicKey!.slice()
      : ed25519_public_to_x25519(input.recipientEd25519PublicKey);
    let envelope: Uint8Array | null = null;
    try {
      try {
        envelope = encrypt_hybrid(
          new Uint8Array(32),
          recipientX25519,
          input.recipientMlkemEncapsulationKey,
          SPLIT_KEY_SHARE_B_AAD,
          shareCopy,
        );
      } catch (error) {
        throw mapWasmError("wrapSplitKeyShareB", error);
      }
      if (!envelope) {
        throw new Error("wrapSplitKeyShareB produced an empty envelope");
      }
      return encodeSplitKeyShareBFrame({
        ed25519PublicKey: input.recipientEd25519PublicKey,
        mlkemEncapsulationKey: input.recipientMlkemEncapsulationKey,
        envelope,
        ...(useV2 ? { x25519PublicKey: input.recipientX25519PublicKey } : {}),
      });
    } finally {
      wipeBytes(recipientX25519);
      if (envelope) {
        wipeBytes(envelope);
      }
    }
  } finally {
    wipeBytes(shareCopy);
  }
}

/**
 * Read share B. Exactly 32 bytes is the legacy plaintext.
 * A hybrid frame or bare envelope decrypts with the device wrap key.
 * Frame v2 requires `recipientX25519Secret`; frame v1 uses Ed25519→X25519.
 */
export async function openStoredSplitKeyShareB(input: {
  stored: Uint8Array;
  recipientEd25519Seed?: Uint8Array;
  recipientMlkemDecapsulationKey?: Uint8Array;
  recipientX25519Secret?: Uint8Array;
}): Promise<Uint8Array> {
  await ensureWasm();
  const kind = classifySplitKeyShareBWire(input.stored);
  if (kind === "legacy") {
    return input.stored.slice();
  }
  if (kind !== "hybrid") {
    throw new Error("invalid stored split-key share B");
  }
  const seed = input.recipientEd25519Seed;
  const dk = input.recipientMlkemDecapsulationKey;
  if (!dk || dk.length === 0) {
    throw new Error("device wrap key is required to open a hybrid share B");
  }
  const envelope = splitKeyShareBEnvelope(input.stored);
  if (!envelope) {
    throw new Error("invalid stored split-key share B");
  }
  const frameVersion = splitKeyShareBFrameVersion(input.stored);
  let x25519Private: Uint8Array;
  try {
    if (frameVersion === 2) {
      const secret = input.recipientX25519Secret;
      if (!secret || secret.length !== X25519_SECRET_KEY_LEN) {
        throw new Error("device X25519 wrap key is required to open a v2 share B");
      }
      x25519Private = secret.slice();
    } else {
      if (!seed || seed.length !== 32) {
        throw new Error("device wrap key is required to open a hybrid share B");
      }
      x25519Private = ed25519_secret_to_x25519(seed);
    }
  } catch (error) {
    if (error instanceof Error && /required to open/.test(error.message)) {
      throw error;
    }
    throw mapWasmError("openStoredSplitKeyShareB", error);
  }
  let share: Uint8Array;
  try {
    try {
      share = decrypt_hybrid(x25519Private, dk, SPLIT_KEY_SHARE_B_AAD, envelope);
    } catch (error) {
      throw mapWasmError("openStoredSplitKeyShareB", error);
    }
  } finally {
    wipeBytes(x25519Private);
  }
  if (share.length !== SHARE_LEN) {
    wipeBytes(share);
    throw new Error("hybrid share B plaintext must be 32 bytes");
  }
  return share;
}

/**
 * When `stored` is a v1 hybrid (or legacy plaintext), open it and reseal as v2
 * to `wrapKey`'s dedicated X25519. Returns null when already v2 or not openable.
 */
export async function rewrapSplitKeyShareBToV2(input: {
  stored: Uint8Array;
  wrapKey: SplitKeyShareWrapKey;
}): Promise<Uint8Array | null> {
  const ensured = await ensureSplitKeyShareWrapKeyX25519(input.wrapKey);
  const wrapKey = ensured.key;
  const kind = classifySplitKeyShareBWire(input.stored);
  if (kind == null) {
    return null;
  }
  if (kind === "hybrid" && splitKeyShareBFrameVersion(input.stored) === 2) {
    return null;
  }
  const opened = await openStoredSplitKeyShareB({
    stored: input.stored,
    recipientEd25519Seed: wrapKey.ed25519Seed,
    recipientMlkemDecapsulationKey: wrapKey.mlkemDecapsulationKey,
    recipientX25519Secret: wrapKey.x25519Secret,
  });
  try {
    return await wrapSplitKeyShareB({
      share: opened,
      recipientEd25519PublicKey: wrapKey.ed25519PublicKey,
      recipientMlkemEncapsulationKey: wrapKey.mlkemEncapsulationKey,
      recipientX25519PublicKey: wrapKey.x25519PublicKey,
    });
  } finally {
    wipeBytes(opened);
  }
}

/** Seal a fresh 32-byte share to a new device wrap key (frame v2). */
export async function sealSplitKeyShareB(share: Uint8Array): Promise<{
  wrapped: Uint8Array;
  shareWrap: SplitKeyShareWrapKey;
}> {
  if (share.length !== SHARE_LEN) {
    throw new Error("device share must be 32 bytes");
  }
  const shareWrap = await generateSplitKeyShareWrapKey();
  const wrapped = await wrapSplitKeyShareB({
    share,
    recipientEd25519PublicKey: shareWrap.ed25519PublicKey,
    recipientMlkemEncapsulationKey: shareWrap.mlkemEncapsulationKey,
    recipientX25519PublicKey: shareWrap.x25519PublicKey,
  });
  return { wrapped, shareWrap };
}

export async function randomSplitKeyShare(): Promise<Uint8Array> {
  await ensureWasm();
  return random_bytes(SHARE_LEN);
}

/** Wipe secret fields of a device wrap key. */
export function wipeSplitKeyShareWrapKey(key: SplitKeyShareWrapKey): void {
  wipeBytes(key.ed25519Seed);
  wipeBytes(key.ed25519PublicKey);
  wipeBytes(key.x25519Secret);
  wipeBytes(key.x25519PublicKey);
  wipeBytes(key.mlkemDecapsulationKey);
  wipeBytes(key.mlkemEncapsulationKey);
}
