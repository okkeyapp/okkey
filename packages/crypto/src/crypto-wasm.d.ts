declare module "@okkey/crypto-wasm" {
  export default function init(module_or_path?: unknown): Promise<void>;
  export function random_bytes(len: number): Uint8Array;
  export function kdf_derive(password: Uint8Array, salt: Uint8Array, mCost: number, tCost: number, pCost: number, outLen: number): Uint8Array;
  export function aead_encrypt(alg: string, key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, plaintext: Uint8Array): Uint8Array;
  export function aead_decrypt(alg: string, key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, ciphertext: Uint8Array): Uint8Array;
  export function ed25519_keypair(): Uint8Array;
  export function ed25519_public_key(seed: Uint8Array): Uint8Array;
  export function ed25519_sign(privateKey: Uint8Array, message: Uint8Array): Uint8Array;
  export function ed25519_verify(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean;
  export function hybrid_sign_v1(
    privateKey: Uint8Array,
    signerPqPublicKey: Uint8Array,
    context: Uint8Array,
    message: Uint8Array,
  ): Uint8Array;
  export function hybrid_verify_v1(
    publicKey: Uint8Array,
    signerPqPublicKey: Uint8Array,
    context: Uint8Array,
    message: Uint8Array,
    signature: Uint8Array,
  ): boolean;
  export function mldsa65_seed_len(): number;
  export function mldsa65_public_key_len(): number;
  export function mldsa65_signature_len(): number;
  export function hybrid_signature_v2_len(): number;
  /** `[seed (32) || ML-DSA-65 public key]`. */
  export function mldsa65_keypair(): Uint8Array;
  export function mldsa65_public_key(seed: Uint8Array): Uint8Array;
  export function mldsa65_sign(seed: Uint8Array, message: Uint8Array): Uint8Array;
  export function mldsa65_verify(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean;
  /** Ed25519 signature || ML-DSA-65 signature. */
  export function hybrid_sign_v2(
    ed25519PrivateKey: Uint8Array,
    mldsaSeed: Uint8Array,
    signerPqPublicKey: Uint8Array,
    context: Uint8Array,
    message: Uint8Array,
  ): Uint8Array;
  export function hybrid_verify_v2(
    ed25519PublicKey: Uint8Array,
    mldsaPublicKey: Uint8Array,
    signerPqPublicKey: Uint8Array,
    context: Uint8Array,
    message: Uint8Array,
    signature: Uint8Array,
  ): boolean;
  export function x25519_keypair(): Uint8Array;
  export function x25519_shared(privateKey: Uint8Array, peerPublicKey: Uint8Array): Uint8Array;
  /** Ed25519 SigningKey seed → X25519 private scalar bytes. */
  export function ed25519_secret_to_x25519(ed25519Seed: Uint8Array): Uint8Array;
  /** Ed25519 verifying key → X25519 public key. */
  export function ed25519_public_to_x25519(ed25519Public: Uint8Array): Uint8Array;
  export function b64_encode(data: Uint8Array): string;
  export function b64_decode(s: string): Uint8Array;
  export function sha256(data: Uint8Array): Uint8Array;
  export function mlkem768_decapsulation_key_len(): number;
  export function mlkem768_encapsulation_key_len(): number;
  /** `[decapsulation_key || encapsulation_key]` (fixed ML-KEM-768 lengths). */
  export function mlkem768_keypair(): Uint8Array;
  /** Alias for ML-KEM-768 keypair used by hybrid/PQ flow. */
  export function generate_pq_keys(): Uint8Array;
  export function hybrid_envelope_fixed_header_len(): number;
  export function hybrid_envelope_version(): number;
  export function hybrid_envelope_kdf_id(): number;
  export function hybrid_envelope_legacy_kdf_id(): number;
  export function hybrid_envelope_kdf_id_supported(kdf_id: number): boolean;
  export function hybrid_envelope_aead_id(): number;
  export function hybrid_envelope_ecc_public_key_len(): number;
  export function hybrid_envelope_pq_ciphertext_len(): number;
  export function hybrid_envelope_nonce_len(): number;
  export function encrypt_hybrid(
    senderPrivateKey: Uint8Array,
    recipientPublicKey: Uint8Array,
    recipientPqPublicKey: Uint8Array,
    aad: Uint8Array,
    plaintext: Uint8Array,
  ): Uint8Array;
  export function encrypt_hybrid_v1_kdf(
    senderPrivateKey: Uint8Array,
    recipientPublicKey: Uint8Array,
    recipientPqPublicKey: Uint8Array,
    aad: Uint8Array,
    plaintext: Uint8Array,
  ): Uint8Array;
  export function decrypt_hybrid(
    recipientPrivateKey: Uint8Array,
    recipientPqPrivateKey: Uint8Array,
    aad: Uint8Array,
    envelope: Uint8Array,
  ): Uint8Array;
}
