import {
  random_bytes,
  kdf_derive,
  aead_encrypt,
  aead_decrypt,
  ed25519_keypair,
  ed25519_sign,
  ed25519_verify,
  hybrid_sign_v1,
  hybrid_sign_v2,
  hybrid_verify_v1,
  hybrid_verify_v2,
  mldsa65_keypair,
  x25519_keypair,
  x25519_shared,
  ed25519_secret_to_x25519,
  ed25519_public_to_x25519,
  b64_encode,
  b64_decode,
  sha256,
  generate_pq_keys,
  hybrid_envelope_fixed_header_len,
  hybrid_envelope_version,
  hybrid_envelope_kdf_id,
  hybrid_envelope_legacy_kdf_id,
  hybrid_envelope_kdf_id_supported,
  hybrid_envelope_aead_id,
  hybrid_envelope_ecc_public_key_len,
  hybrid_envelope_pq_ciphertext_len,
  hybrid_envelope_nonce_len,
  encrypt_hybrid,
  encrypt_hybrid_v1_kdf,
  decrypt_hybrid,
} from "@okkey/crypto-wasm";
import { CryptoSdkError, mapWasmError } from "./errors.js";
export { initCrypto } from "./wasm-init.js";
export { registerWasmModulePath, ensureWasm } from "./wasm-init.js";
import {
  decodeHybridEnvelopeV1,
  encodeHybridEnvelopeV1,
  isSupportedHybridKdfId,
  type HybridEnvelopeConfig,
  type HybridEnvelopeView,
} from "./hybrid-envelope.js";
export { isSupportedHybridKdfId };

export type AeadAlg = "aes-256-gcm" | "xchacha20-poly1305";


function withWasmError<T>(op: string, fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    throw mapWasmError(op, err);
  }
}

export function randomBytes(len: number): Uint8Array {
  return withWasmError("randomBytes", () => random_bytes(len));
}

export function kdfDerive(password: Uint8Array, salt: Uint8Array, params: { mCost: number; tCost: number; pCost: number }, outLen: number): Uint8Array {
  return withWasmError("kdfDerive", () => kdf_derive(password, salt, params.mCost, params.tCost, params.pCost, outLen));
}

export function aeadEncrypt(alg: AeadAlg, key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, plaintext: Uint8Array): Uint8Array {
  return withWasmError("aeadEncrypt", () => aead_encrypt(alg, key, nonce, aad, plaintext));
}

export function aeadDecrypt(alg: AeadAlg, key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, ciphertext: Uint8Array): Uint8Array {
  return withWasmError("aeadDecrypt", () => aead_decrypt(alg, key, nonce, aad, ciphertext));
}

export function ed25519Keypair(): Uint8Array {
  return withWasmError("ed25519Keypair", () => ed25519_keypair());
}

export function ed25519Sign(privateKey: Uint8Array, message: Uint8Array): Uint8Array {
  return withWasmError("ed25519Sign", () => ed25519_sign(privateKey, message));
}

export function ed25519Verify(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean {
  return withWasmError("ed25519Verify", () => ed25519_verify(publicKey, message, signature));
}

export function hybridSignV1(
  privateKey: Uint8Array,
  signerPqPublicKey: Uint8Array,
  context: Uint8Array,
  message: Uint8Array,
): Uint8Array {
  return withWasmError("hybridSignV1", () =>
    hybrid_sign_v1(privateKey, signerPqPublicKey, context, message));
}

export function hybridVerifyV1(
  publicKey: Uint8Array,
  signerPqPublicKey: Uint8Array,
  context: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array,
): boolean {
  return withWasmError("hybridVerifyV1", () =>
    hybrid_verify_v1(publicKey, signerPqPublicKey, context, message, signature));
}

export function mldsa65Keypair(): Uint8Array {
  return withWasmError("mldsa65Keypair", () => mldsa65_keypair());
}

export function hybridSignV2(
  ed25519PrivateKey: Uint8Array,
  mldsaSeed: Uint8Array,
  signerPqPublicKey: Uint8Array,
  context: Uint8Array,
  message: Uint8Array,
): Uint8Array {
  return withWasmError("hybridSignV2", () =>
    hybrid_sign_v2(ed25519PrivateKey, mldsaSeed, signerPqPublicKey, context, message));
}

export function hybridVerifyV2(
  ed25519PublicKey: Uint8Array,
  mldsaPublicKey: Uint8Array,
  signerPqPublicKey: Uint8Array,
  context: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array,
): boolean {
  return withWasmError("hybridVerifyV2", () =>
    hybrid_verify_v2(
      ed25519PublicKey,
      mldsaPublicKey,
      signerPqPublicKey,
      context,
      message,
      signature,
    ));
}

export function x25519Keypair(): Uint8Array {
  return withWasmError("x25519Keypair", () => x25519_keypair());
}

export function x25519Shared(privateKey: Uint8Array, peerPublicKey: Uint8Array): Uint8Array {
  return withWasmError("x25519Shared", () => x25519_shared(privateKey, peerPublicKey));
}

export function ed25519SecretToX25519(ed25519Seed: Uint8Array): Uint8Array {
  return withWasmError("ed25519SecretToX25519", () => ed25519_secret_to_x25519(ed25519Seed));
}

export function ed25519PublicToX25519(ed25519Public: Uint8Array): Uint8Array {
  return withWasmError("ed25519PublicToX25519", () => ed25519_public_to_x25519(ed25519Public));
}

export function b64Encode(data: Uint8Array): string {
  return b64_encode(data);
}

export function b64Decode(s: string): Uint8Array {
  return withWasmError("b64Decode", () => b64_decode(s));
}

export function sha256Digest(data: Uint8Array): Uint8Array {
  return sha256(data);
}

/**
 * Sign a bind-session challenge with the share-wrap Ed25519 seed.
 * The seed never leaves the device; the matching public key is in the hybrid share frame.
 */
export function deviceBindWrapSign(wrapEd25519Seed: Uint8Array, message: Uint8Array): Uint8Array {
  if (wrapEd25519Seed.length !== 32) {
    throw new Error("share-wrap Ed25519 seed must be 32 bytes");
  }
  return ed25519Sign(wrapEd25519Seed, message);
}

export function generatePQKeys(): Uint8Array {
  return withWasmError("generatePQKeys", () => generate_pq_keys());
}

export function hybridEnvelopeFixedHeaderLen(): number {
  return withWasmError("hybridEnvelopeFixedHeaderLen", () => hybrid_envelope_fixed_header_len());
}

export function getHybridEnvelopeConfig(): HybridEnvelopeConfig {
  return withWasmError("getHybridEnvelopeConfig", () => ({
    version: hybrid_envelope_version(),
    kdfId: hybrid_envelope_kdf_id(),
    legacyKdfId: hybrid_envelope_legacy_kdf_id(),
    aeadId: hybrid_envelope_aead_id(),
    eccPublicKeyLen: hybrid_envelope_ecc_public_key_len(),
    pqCiphertextLen: hybrid_envelope_pq_ciphertext_len(),
    nonceLen: hybrid_envelope_nonce_len(),
    fixedHeaderLen: hybrid_envelope_fixed_header_len(),
  }));
}

export function isHybridKdfIdSupported(kdfId: number): boolean {
  return withWasmError("isHybridKdfIdSupported", () => hybrid_envelope_kdf_id_supported(kdfId));
}

export function decodeHybridEnvelope(
  envelope: Uint8Array,
): HybridEnvelopeView {
  return decodeHybridEnvelopeV1(envelope, getHybridEnvelopeConfig());
}

export function encodeHybridEnvelope(parts: {
  header: {
    version: number;
    kdfId: number;
    aeadId: number;
    reserved: number;
  };
  eccEphemeralPublicKey: Uint8Array;
  pqCiphertext: Uint8Array;
  nonce: Uint8Array;
  ciphertext: Uint8Array;
}): Uint8Array {
  return encodeHybridEnvelopeV1(parts, getHybridEnvelopeConfig());
}

export function encryptHybrid(
  senderPrivateKey: Uint8Array,
  recipientPublicKey: Uint8Array,
  recipientPqPublicKey: Uint8Array,
  aad: Uint8Array,
  plaintext: Uint8Array,
): Uint8Array {
  return withWasmError("encryptHybrid", () =>
    encrypt_hybrid(senderPrivateKey, recipientPublicKey, recipientPqPublicKey, aad, plaintext));
}

/** Emit a hybrid envelope with legacy KDF id = 1 (compatibility / migration tests). */
export function encryptHybridV1Kdf(
  senderPrivateKey: Uint8Array,
  recipientPublicKey: Uint8Array,
  recipientPqPublicKey: Uint8Array,
  aad: Uint8Array,
  plaintext: Uint8Array,
): Uint8Array {
  return withWasmError("encryptHybridV1Kdf", () =>
    encrypt_hybrid_v1_kdf(
      senderPrivateKey,
      recipientPublicKey,
      recipientPqPublicKey,
      aad,
      plaintext,
    ));
}

export function decryptHybrid(
  recipientPrivateKey: Uint8Array,
  recipientPqPrivateKey: Uint8Array,
  aad: Uint8Array,
  envelope: Uint8Array,
): Uint8Array {
  return withWasmError("decryptHybrid", () =>
    decrypt_hybrid(recipientPrivateKey, recipientPqPrivateKey, aad, envelope));
}

/** @deprecated use `generatePQKeys` */
export const generatePqKeys = generatePQKeys;
/** @deprecated use `encryptHybrid` */
export const encryptHybridEnvelope = encryptHybrid;
/** @deprecated use `decryptHybrid` */
export const decryptHybridEnvelope = decryptHybrid;
export type { HybridEnvelopeConfig, HybridEnvelopeView } from "./hybrid-envelope.js";
export { CryptoSdkError };

export {
  buildRegistrationCryptoArtifacts,
  reconstructVaultKeyWithMasterPassword,
  rebalanceServerShareForNewPassword,
  OKKEY_PASSWORD_KDF_PARAMS_V1,
  OKKEY_PASSWORD_KDF_PARAMS_VERSION,
  derivePasswordShareC,
  registrationArtifactsToWire,
  type RegistrationSplitKeyMaterial,
  type RegistrationUserKeyMaterial,
  type RebalanceServerShareForNewPasswordResult,
} from "./registration.js";

export {
  LOGIN_KDF_DOMAIN,
  LOGIN_KDF_SALT_DOMAIN,
  deriveLoginKey,
  loginKdfSaltForEmail,
  normalizeLoginEmail,
} from "./login-key.js";

export {
  SPLIT_KEY_SHARE_B_AAD,
  SPLIT_KEY_SHARE_B_WRAP_SCHEME,
  generateSplitKeyShareWrapKey,
  ensureSplitKeyShareWrapKeyX25519,
  wrapSplitKeyShareB,
  openStoredSplitKeyShareB,
  rewrapSplitKeyShareBToV2,
  sealSplitKeyShareB,
  randomSplitKeyShare,
  wipeSplitKeyShareWrapKey,
  type SplitKeyShareWrapKey,
} from "./split-key-share-wrap.js";

export {
  SPLIT_KEY_SHARE_B_LEGACY_LEN,
  SPLIT_KEY_SHARE_B_FRAME_PREFIX_LEN,
  SPLIT_KEY_SHARE_B_FRAME_PREFIX_LEN_V2,
  SPLIT_KEY_SHARE_B_FRAME_VERSION,
  SPLIT_KEY_SHARE_B_FRAME_VERSION_V2,
  classifySplitKeyShareBWire,
  encodeSplitKeyShareBFrame,
  splitKeyShareBEnvelope,
  splitKeyShareBFrameVersion,
  splitKeyShareBWrapPublicKeys,
  type SplitKeyShareBFrameVersion,
  type SplitKeyShareBWireKind,
  type SplitKeyShareBWrapPublicKeys,
} from "./split-key-share-frame.js";

export {
  CAPSULE_GUEST_KEY_DELIVERY_LEGACY_FRAGMENT,
  CAPSULE_GUEST_KEY_HYBRID_RECIPIENT,
  exportCapsuleGuestKeyFragment,
  readCapsuleGuestKey,
} from "./capsule-guest-key.js";

export { encryptVaultItemPayload, decryptVaultItemPayload } from "./vault-item.js";
export {
  encryptAttachmentPayload,
  decryptAttachmentPayload,
  type AttachmentAadContext,
  type EncryptedAttachmentPayload,
} from "./attachment.js";
export {
  generateCapsuleKey,
  encryptCapsulePayload,
  decryptCapsulePayload,
  encryptCapsuleMetadata,
  decryptCapsuleMetadata,
  wrapCapsuleKeyForOwner,
  unwrapCapsuleKeyForOwner,
  encodeCapsuleKeyFragment,
  decodeCapsuleKeyFragment,
} from "./capsule.js";

export {
  derivePersonalVaultMetadataKey,
  derivePersonalWorkspaceMetadataKey,
  encryptPersonalVaultMetadataPayload,
  decryptPersonalVaultMetadataPayload,
} from "./personal-vault-metadata.js";

export {
  generateRecoverySecret,
  recoveryPossessionPublicKey,
  signRecoveryPossessionMessage,
  wrapVaultKeyWithRecoverySecret,
  unwrapVaultKeyWithRecoverySecret,
} from "./vault-recovery-key.js";

export {
  RECOVERY_POSSESSION_PROOF_PURPOSE,
  recoveryPossessionProofMessageBytes,
  recoveryPossessionPublicKeyB64,
  signRecoveryPossessionProof,
  type RecoveryPossessionProofMessage,
} from "./recovery-possession.js";

export {
  deviceShareDeliveryAad,
  generateOneTimeDeliveryKeyPair,
  wipeOneTimeDeliveryPrivateKeys,
  sealDeviceShareForOneTimeKey,
  openDeviceShareDelivery,
  type OneTimeDeliveryKeyPair,
} from "./device-share-delivery.js";

export {
  wrapUnlockMaterialWithPin,
  unwrapUnlockMaterialWithPin,
  wrapUnlockMaterialWithBioKey,
  unwrapUnlockMaterialWithBioKey,
  deriveBioWrapKeyFromPrf,
  generateBioPrfSalt,
  generateDeviceBioWrapKey,
  DEVICE_BIO_PRF_SALT_LEN,
  type PinUnlockWrap,
} from "./device-unlock-wrap.js";

export {
  PASSKEY_SHARE_WRAP_MAX_LEN,
  PASSKEY_SHARE_WRAP_OVERHEAD,
  PASSKEY_SHARE_WRAP_SALT_LEN,
  PASSKEY_SHARE_WRAP_VERSION,
  openPasskeyShareWrap,
  sealPasskeyShareWrap,
} from "./passkey-share-wrap.js";

export {
  HYBRID_VAULT_KEY_WRAP_SCHEME,
  VAULT_KEY_WRAP_AAD,
  PER_USER_X25519_ECC_MODE,
  PER_USER_ECC_MODE,
  INTERIM_STATIC_ECC_MODE,
  generateSharedVaultKey,
  wrapVaultKeyForRecipient,
  unwrapVaultKeyForSelf,
  vaultKeyWrapNeedsX25519Upgrade,
  createOpaqueVaultEventPayload,
  type VaultKeyWrapEccMode,
  type WrapVaultKeyForRecipientInput,
  type UnwrapVaultKeyInput,
} from "./vault-key-wrap.js";

export {
  HYBRID_WORKSPACE_KEY_WRAP_SCHEME,
  WORKSPACE_KEY_WRAP_ENTITY,
  WORKSPACE_KEY_WRAP_ECC_MODE,
  WORKSPACE_KEY_WRAP_X25519_ECC_MODE,
  WORKSPACE_CIPHERTEXT_VERSION_LEN,
  generateWorkspaceKey,
  wrapWorkspaceKeyForMember,
  unwrapWorkspaceKeyForSelf,
  workspaceKeyWrapNeedsX25519Upgrade,
  encryptWorkspaceScopedBytes,
  decryptWorkspaceScopedBytes,
  reencryptWorkspaceScopedBytes,
  readWorkspaceCiphertextKeyVersion,
  type WorkspaceScopedDomain,
  type WrapWorkspaceKeyInput,
  type UnwrapWorkspaceKeyInput,
} from "./workspace-key.js";

export {
  OKKEY_CRYPTO_PROFILE_V2,
  MLKEM768_ENCAPSULATION_KEY_LEN,
  MLKEM768_DECAPSULATION_KEY_LEN,
  MLDSA65_SEED_LEN,
  MLDSA65_PUBLIC_KEY_LEN,
  MLDSA65_SIGNATURE_LEN,
  X25519_SECRET_KEY_LEN,
  X25519_PUBLIC_KEY_LEN,
  USER_IDENTITY_BUNDLE_IDENTITY_V1,
  USER_IDENTITY_BUNDLE_IDENTITY_V2,
  USER_IDENTITY_BUNDLE_IDENTITY_V3,
  USER_IDENTITY_PRIVATE_BUNDLE_V1_LEN,
  USER_IDENTITY_PRIVATE_BUNDLE_V2_LEN,
  USER_IDENTITY_PRIVATE_BUNDLE_V3_LEN,
  USER_IDENTITY_ENCRYPTED_PRIVATE_MIN_PAYLOAD_BYTES,
  USER_IDENTITY_SK_AAD,
  UnsupportedIdentityBundleError,
  encodeUserIdentityPrivateBundleV1,
  encodeUserIdentityPrivateBundleV2,
  encodeUserIdentityPrivateBundleV3,
  decodeUserIdentityPrivateBundleV1,
  decodeUserIdentityPrivateBundle,
  generateMlkem768KeypairMaterial,
  userIdentityBundleMetaVersion,
  type UserIdentityBundleIdentity,
  type DecodedUserIdentityPrivateBundle,
  encryptUserIdentityPrivateBundle,
  decryptUserIdentityPrivateBundle,
  decryptUserIdentityFromEncryptedBlob,
  userIdentityEncryptedBlobDtoFromPayload,
} from "./user-identity-bundle.js";

export {
  ED25519_SIGNATURE_LEN,
  HYBRID_SIGNATURE_ENVELOPE_VERSION_V1,
  HYBRID_SIGNATURE_ENVELOPE_VERSION_V2,
  HYBRID_SIGNATURE_ALGORITHM_V1,
  HYBRID_SIGNATURE_ALGORITHM_V2,
  HYBRID_SIGNATURE_REQUIRED_CONTEXTS,
  buildHybridSignaturePayloadBytes,
  buildHybridSignatureEnvelopeV1,
  buildHybridSignatureEnvelopeV2,
  verifyHybridSignatureEnvelopeV1,
  verifyHybridSignatureEnvelopeV2,
  type HybridSignatureEnvelope,
  type HybridSignatureEnvelopeV1,
  type HybridSignatureEnvelopeV2,
} from "./hybrid-signature.js";

export {
  MLDSA_IDENTITY_UPLOAD_DOMAIN,
  buildMlDsaIdentityUploadMessage,
  prepareMlDsaIdentityUpgrade,
  type PreparedMlDsaIdentityUpgrade,
} from "./mldsa-identity.js";

export {
  X25519_IDENTITY_UPLOAD_DOMAIN,
  X25519_IDENTITY_ATTESTATION_DOMAIN,
  buildX25519IdentityUploadMessage,
  buildX25519IdentityAttestationMessage,
  verifyX25519IdentityAttestation,
  x25519PublicFromSecret,
  prepareX25519IdentityUpgrade,
  type PreparedX25519IdentityUpgrade,
} from "./x25519-identity.js";

export { getCryptoConfig, listCryptoConfigs, type CryptoConfig } from "./config/index.js";
export { wipeBytes, withSensitiveBytes, withSensitiveBytesAsync } from "./secret-buffer.js";

export {
  VAULT_UNLOCK_ATTESTATION_PURPOSE,
  VAULT_UNLOCK_ATTESTATION_MAX_AGE_MS,
  vaultUnlockAttestationMessageBytes,
  buildVaultUnlockAttestation,
  type VaultUnlockAttestation,
} from "./vault-unlock-attestation.js";
