/**
 * Client-side registration crypto: split-key VaultKey = A ⊕ B ⊕ C (32-byte XOR),
 * C = Argon2id(master_password, salt). Backend receives only A and encrypted artifacts.
 *
 * Share B is sealed to a device wrap key with hybrid X25519 + ML-KEM-768 before
 * it is stored or sent. The in-memory `deviceShare` stays the raw XOR term.
 * Readers still accept a legacy 32-byte share.
 */
import {
  b64_encode,
  ed25519_keypair,
  kdf_derive,
  mldsa65_keypair,
  mldsa65_public_key_len,
  mldsa65_seed_len,
  random_bytes,
  x25519_keypair,
} from "@okkey/crypto-wasm";
import { ensureWasm } from "./wasm-init.js";
import { sealSplitKeyShareB, type SplitKeyShareWrapKey } from "./split-key-share-wrap.js";
import {
  MIN_MASTER_PASSWORD_LENGTH,
  masterPasswordUtf8MeetsNewPasswordPolicy,
  type EncryptedBlobDto,
} from "@okkey/types";
import {
  MLDSA65_PUBLIC_KEY_LEN,
  MLDSA65_SEED_LEN,
  USER_IDENTITY_BUNDLE_IDENTITY_V3,
  X25519_PUBLIC_KEY_LEN,
  X25519_SECRET_KEY_LEN,
  encryptUserIdentityPrivateBundle,
  encodeUserIdentityPrivateBundleV3,
  generateMlkem768KeypairMaterial,
  userIdentityEncryptedBlobDtoFromPayload,
} from "./user-identity-bundle.js";
import { wipeBytes } from "./secret-buffer.js";

const SHARE_LEN = 32;
const KDF_SALT_LEN = 16;

/** Argon2id parameters shared by password KDF wire versions 1 and 2. */
export const OKKEY_PASSWORD_KDF_PARAMS_V1 = {
  mCost: 19456,
  tCost: 2,
  pCost: 1,
} as const;

/** New password KDF writes. Unlock still accepts stored version 1. */
export const OKKEY_PASSWORD_KDF_PARAMS_VERSION = 2 as const;

/**
 * Reject a master password that is being set (registration or change).
 * Unlock paths must not call this — existing shorter passwords stay valid.
 */
function assertNewMasterPasswordUtf8(masterPasswordUtf8: Uint8Array): void {
  let meetsPolicy = false;
  try {
    meetsPolicy = masterPasswordUtf8MeetsNewPasswordPolicy(masterPasswordUtf8);
  } catch {
    throw new Error("master password must be valid UTF-8");
  }
  if (!meetsPolicy) {
    throw new Error(
      `master password must be at least ${MIN_MASTER_PASSWORD_LENGTH} characters`,
    );
  }
}


function xor32(a: Uint8Array, b: Uint8Array, c: Uint8Array): Uint8Array {
  const out = new Uint8Array(SHARE_LEN);
  for (let i = 0; i < SHARE_LEN; i++) {
    out[i] = a[i] ^ b[i] ^ c[i];
  }
  return out;
}

export interface RegistrationSplitKeyMaterial {
  serverKeyShare: Uint8Array;
  /** Raw 32-byte XOR term. Stay in memory; do not persist or send this. */
  deviceShare: Uint8Array;
  /** Framed hybrid envelope of `deviceShare`. This is the stored / wire form. */
  wrappedDeviceShare: Uint8Array;
  /** Device wrap key for `wrappedDeviceShare`. Persist outside the vault bundle. */
  shareWrap: SplitKeyShareWrapKey;
  passwordKdfSalt: Uint8Array;
  passwordKdfParamsVersion: typeof OKKEY_PASSWORD_KDF_PARAMS_VERSION;
}

export interface RegistrationUserKeyMaterial {
  userPublicKey: Uint8Array;
  userPublicPqKey: Uint8Array;
  userPublicMlDsaKey: Uint8Array;
  /** Dedicated X25519 identity public key (32 bytes). */
  userPublicX25519Key: Uint8Array;
  encryptedPrivateKey: Uint8Array;
}

export async function buildRegistrationCryptoArtifacts(
  masterPasswordUtf8: Uint8Array,
): Promise<RegistrationSplitKeyMaterial & RegistrationUserKeyMaterial & { vaultKey: Uint8Array }> {
  assertNewMasterPasswordUtf8(masterPasswordUtf8);
  await ensureWasm();

  const vaultKey = random_bytes(SHARE_LEN);
  const serverShareA = random_bytes(SHARE_LEN);
  const passwordKdfSalt = random_bytes(KDF_SALT_LEN);

  const passwordShareC = kdf_derive(
    masterPasswordUtf8,
    passwordKdfSalt,
    OKKEY_PASSWORD_KDF_PARAMS_V1.mCost,
    OKKEY_PASSWORD_KDF_PARAMS_V1.tCost,
    OKKEY_PASSWORD_KDF_PARAMS_V1.pCost,
    SHARE_LEN,
  );

  const deviceShareB = xor32(serverShareA, passwordShareC, vaultKey);
  const sealedShare = await sealSplitKeyShareB(deviceShareB);

  const edSeedPk = ed25519_keypair();
  const signingPrivateKey = edSeedPk.slice(0, 32);
  const userPublicKey = edSeedPk.slice(32, 64);

  const mlkem = await generateMlkem768KeypairMaterial();
  const mldsaMaterial = mldsa65_keypair();
  const mldsaSeedLen = mldsa65_seed_len();
  const mldsaPublicLen = mldsa65_public_key_len();
  if (
    mldsaSeedLen !== MLDSA65_SEED_LEN ||
    mldsaPublicLen !== MLDSA65_PUBLIC_KEY_LEN ||
    mldsaMaterial.length !== mldsaSeedLen + mldsaPublicLen
  ) {
    throw new Error("unexpected ml-dsa keypair output length");
  }
  const mldsaSeed = mldsaMaterial.slice(0, mldsaSeedLen);
  const userPublicMlDsaKey = mldsaMaterial.slice(mldsaSeedLen);
  const x25519Material = x25519_keypair();
  if (x25519Material.length !== X25519_SECRET_KEY_LEN + X25519_PUBLIC_KEY_LEN) {
    throw new Error("unexpected x25519 keypair output length");
  }
  const x25519Secret = x25519Material.slice(0, X25519_SECRET_KEY_LEN);
  const userPublicX25519Key = x25519Material.slice(X25519_SECRET_KEY_LEN);
  const plaintextBundle = encodeUserIdentityPrivateBundleV3(
    signingPrivateKey,
    mlkem.decapsulationKey,
    mldsaSeed,
    x25519Secret,
  );
  const encryptedPrivateKey = await encryptUserIdentityPrivateBundle(vaultKey, plaintextBundle);
  wipeBytes(mldsaMaterial);
  wipeBytes(mldsaSeed);
  wipeBytes(x25519Material);
  wipeBytes(x25519Secret);
  wipeBytes(plaintextBundle);

  return {
    vaultKey,
    serverKeyShare: serverShareA,
    deviceShare: deviceShareB,
    wrappedDeviceShare: sealedShare.wrapped,
    shareWrap: sealedShare.shareWrap,
    passwordKdfSalt,
    passwordKdfParamsVersion: OKKEY_PASSWORD_KDF_PARAMS_VERSION,
    userPublicKey,
    userPublicPqKey: mlkem.encapsulationKey,
    userPublicMlDsaKey,
    userPublicX25519Key,
    encryptedPrivateKey,
  };
}

/**
 * Recover the 32-byte password share **C** from master password and KDF salt.
 */
export async function derivePasswordShareC(input: {
  masterPasswordUtf8: Uint8Array;
  passwordKdfSalt: Uint8Array;
  passwordKdfParamsVersion: number;
}): Promise<Uint8Array> {
  await ensureWasm();
  if (input.passwordKdfSalt.length !== KDF_SALT_LEN) {
    throw new Error("passwordKdfSalt must be 16 bytes");
  }
  if (input.passwordKdfParamsVersion !== 1 && input.passwordKdfParamsVersion !== 2) {
    throw new Error("unsupported passwordKdfParamsVersion for unlock");
  }
  return kdf_derive(
    input.masterPasswordUtf8,
    input.passwordKdfSalt,
    OKKEY_PASSWORD_KDF_PARAMS_V1.mCost,
    OKKEY_PASSWORD_KDF_PARAMS_V1.tCost,
    OKKEY_PASSWORD_KDF_PARAMS_V1.pCost,
    SHARE_LEN,
  );
}

/**
 * Recover `VaultKey` from master password and split-key shares (same XOR model as registration).
 * `passwordKdfParamsVersion` must be supported on the wire (`1` or `2`); Argon2id parameters match {@link OKKEY_PASSWORD_KDF_PARAMS_V1} for both in current Core.
 */
export async function reconstructVaultKeyWithMasterPassword(input: {
  masterPasswordUtf8: Uint8Array;
  serverKeyShare: Uint8Array;
  deviceShare: Uint8Array;
  passwordKdfSalt: Uint8Array;
  passwordKdfParamsVersion: number;
}): Promise<Uint8Array> {
  await ensureWasm();
  if (input.serverKeyShare.length !== SHARE_LEN || input.deviceShare.length !== SHARE_LEN) {
    throw new Error("serverKeyShare and deviceShare must be 32 bytes");
  }

  const passwordShareC = await derivePasswordShareC({
    masterPasswordUtf8: input.masterPasswordUtf8,
    passwordKdfSalt: input.passwordKdfSalt,
    passwordKdfParamsVersion: input.passwordKdfParamsVersion,
  });

  return xor32(input.serverKeyShare, input.deviceShare, passwordShareC);
}

export type RebalanceServerShareForNewPasswordResult = {
  /** New password share C' (caller must wipe after use). */
  passwordShareC: Uint8Array;
  /** New server share A' = VaultKey ⊕ B ⊕ C'. */
  serverKeyShare: Uint8Array;
  passwordKdfSalt: Uint8Array;
  passwordKdfParamsVersion: typeof OKKEY_PASSWORD_KDF_PARAMS_VERSION;
};

/**
 * Keep `VaultKey` and device share **B** fixed; derive new **C'** and rebalance server share **A'**.
 * Used for master-password change without re-wrapping vault items or identity.
 */
export async function rebalanceServerShareForNewPassword(input: {
  newMasterPasswordUtf8: Uint8Array;
  vaultKey: Uint8Array;
  deviceShare: Uint8Array;
  passwordKdfParamsVersion?: number;
}): Promise<RebalanceServerShareForNewPasswordResult> {
  assertNewMasterPasswordUtf8(input.newMasterPasswordUtf8);
  await ensureWasm();
  if (input.vaultKey.length !== SHARE_LEN || input.deviceShare.length !== SHARE_LEN) {
    throw new Error("vaultKey and deviceShare must be 32 bytes");
  }
  const paramsVersion = input.passwordKdfParamsVersion ?? OKKEY_PASSWORD_KDF_PARAMS_VERSION;
  if (paramsVersion !== 1 && paramsVersion !== 2) {
    throw new Error("unsupported passwordKdfParamsVersion for password change");
  }

  const passwordKdfSalt = random_bytes(KDF_SALT_LEN);
  const passwordShareC = await derivePasswordShareC({
    masterPasswordUtf8: input.newMasterPasswordUtf8,
    passwordKdfSalt,
    passwordKdfParamsVersion: paramsVersion,
  });
  const serverKeyShare = xor32(input.vaultKey, input.deviceShare, passwordShareC);

  return {
    passwordShareC,
    serverKeyShare,
    passwordKdfSalt,
    passwordKdfParamsVersion: OKKEY_PASSWORD_KDF_PARAMS_VERSION,
  };
}

export function registrationArtifactsToWire(
  material: RegistrationSplitKeyMaterial & RegistrationUserKeyMaterial,
): {
  user_public_key: string;
  user_public_pq_key: string;
  user_public_mldsa_key: string;
  user_public_x25519_key: string;
  encrypted_private_key: EncryptedBlobDto;
  server_key_share: string;
  password_kdf_salt: string;
  password_kdf_params_version: number;
} {
  return {
    user_public_key: b64_encode(material.userPublicKey),
    user_public_pq_key: b64_encode(material.userPublicPqKey),
    user_public_mldsa_key: b64_encode(material.userPublicMlDsaKey),
    user_public_x25519_key: b64_encode(material.userPublicX25519Key),
    encrypted_private_key: userIdentityEncryptedBlobDtoFromPayload(material.encryptedPrivateKey, {
      identity: USER_IDENTITY_BUNDLE_IDENTITY_V3,
    }),
    server_key_share: b64_encode(material.serverKeyShare),
    password_kdf_salt: b64_encode(material.passwordKdfSalt),
    password_kdf_params_version: material.passwordKdfParamsVersion,
  };
}
